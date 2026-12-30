import type { Ice } from './protocol'

/**
 * La vía rápida de los archivos: varias conexiones directas solo para ellos, aparte de la llamada.
 *
 * La tubería normal del navegador reenvía ella lo que se pierde, y en cuanto llena la línea se queda a 1 Mb/s hasta quince
 * segundos. Aquí las tuberías van sueltas, sin reenvío, y de eso se ocupa esto: quien recibe dice qué le falta y con cuánta
 * cola le llega, y quien manda lo repite y ajusta el ritmo. Son varias porque cada una, a mucha distancia, da poco de sí.
 *
 * No depende de la llamada: si se cuelga con algo a medias, sigue.
 */
const LANES = 4
const HEAD = 21
/** Milisegundos de cola que se permiten. Con más, la voz llega tarde y la imagen se aparta. */
const CALM = 20
/** Bytes por delante de lo que el otro ya tiene seguido, o ya ha guardado. */
const AHEAD = 48e6
const BLOCK = 2 ** 20
/** Bytes por segundo. */
const [LEAST, MOST] = [30_000, 250e6]
/** Sin saber nada del otro este rato, se da por rota. */
export const SILENCE = 12_000

export type RoadSay =
  | { t: 'road'; tag: string; i: number; offer: string }
  | { t: 'road'; tag: string; i: number; answer: string }
  | { t: 'road'; tag: string; i: number; mine: boolean; ice: RTCIceCandidateInit }

interface Links {
  ice: Ice[]
  avoid(): Promise<string[]>
  /** Por la llamada: solo para ponerse de acuerdo. */
  say(m: RoadSay): void
}

/** Lo que cuenta quien recibe. Puede perderse: el siguiente lo dice todo otra vez. */
interface Report {
  now: number
  /** Bytes que han llegado en total, lo menos que ha tardado un trozo, y el sello del último con lo que lleva esperando. */
  seen: number
  low: number | null
  echo: number
  held: number
  files: { n: number; upTo: number; top: number; stored: number; gaps: [number, number][]; stop?: boolean }[]
}

const addressOf = (line: string) => line.split(' ')[4] ?? ''

/** Las conexiones, iguales en los dos lados. Las abre quien manda. */
class Lanes {
  readonly tag: string
  data: RTCDataChannel[] = []
  talk: RTCDataChannel | null = null
  closed = false
  onOpen = () => {}
  onData = (_: ArrayBuffer) => {}
  onTalk = (_: string) => {}
  #pcs: RTCPeerConnection[] = []
  #early: { i: number; ice: RTCIceCandidateInit }[] = []
  #links: Links
  #leads: boolean

  constructor(tag: string, links: Links, leads: boolean) {
    this.tag = tag
    this.#links = links
    this.#leads = leads
    if (leads) for (let i = 0; i < LANES; i++) void this.#offer(i).catch(e => console.warn('vía', e))
  }

  #make(i: number) {
    const pc = new RTCPeerConnection({ iceServers: this.#links.ice })
    this.#pcs[i] = pc
    const loose = { negotiated: true, ordered: false, maxRetransmits: 0 }
    const pipe = pc.createDataChannel('datos', { ...loose, id: 0 })
    pipe.binaryType = 'arraybuffer'
    pipe.onmessage = e => this.onData(e.data)
    pipe.onopen = () => {
      this.data.push(pipe)
      this.onOpen()
    }
    pipe.onclose = () => (this.data = this.data.filter(p => p !== pipe))
    // Cualquiera de ellas vale para hablar: si una no se abre, se usa otra.
    const talk = pc.createDataChannel('habla', { ...loose, id: 1 })
    talk.onmessage = e => this.onTalk(e.data)
    talk.onopen = () => (this.talk ??= talk)
    talk.onclose = () => this.talk === talk && (this.talk = null)
    pc.onicecandidate = ({ candidate }) => candidate && !this.closed && this.#links.say({ t: 'road', tag: this.tag, i, mine: this.#leads, ice: candidate.toJSON() })
    return pc
  }

  async #offer(i: number) {
    const pc = this.#make(i)
    await pc.setLocalDescription(await pc.createOffer())
    this.#links.say({ t: 'road', tag: this.tag, i, offer: pc.localDescription!.sdp })
  }

  async hear(m: RoadSay) {
    if (this.closed || !(m.i >= 0 && m.i < LANES)) return
    if ('ice' in m) {
      if (this.#pcs[m.i]?.remoteDescription) await this.#seek(m)
      else this.#early.push(m)
      return
    }
    const sdp = await this.#reachable('offer' in m ? m.offer : m.answer)
    if (this.closed) return
    if ('offer' in m) {
      const pc = this.#make(m.i)
      await pc.setRemoteDescription({ type: 'offer', sdp })
      await pc.setLocalDescription(await pc.createAnswer())
      this.#links.say({ t: 'road', tag: this.tag, i: m.i, answer: pc.localDescription!.sdp })
    } else await this.#pcs[m.i]?.setRemoteDescription({ type: 'answer', sdp })
    const early = this.#early.filter(e => e.i === m.i)
    this.#early = this.#early.filter(e => e.i !== m.i)
    for (const e of early) await this.#seek(e)
  }

  async #reachable(sdp: string) {
    const avoid = await this.#links.avoid()
    return sdp
      .split('\r\n')
      .filter(line => !line.startsWith('a=candidate:') || !avoid.includes(addressOf(line)))
      .join('\r\n')
  }

  async #seek({ i, ice }: { i: number; ice: RTCIceCandidateInit }) {
    const avoid = await this.#links.avoid()
    if (!avoid.includes(addressOf(ice.candidate ?? ''))) await this.#pcs[i]?.addIceCandidate(ice).catch(() => {})
  }

  say(text: string) {
    if (this.talk?.readyState !== 'open') this.talk = null
    try {
      this.talk?.send(text)
    } catch {
      // Se repetirá.
    }
  }

  close() {
    this.closed = true
    this.onOpen = this.onData = this.onTalk = () => {}
    for (const pc of this.#pcs) pc?.close()
    this.data = []
    this.talk = null
  }
}

/* Mandar */

export interface Load {
  n: number
  /** Un archivo, o algo que se lee como si lo fuera. */
  blob: { readonly size: number; slice(from: number, to: number): { arrayBuffer(): Promise<ArrayBuffer> } }
  /** Desde dónde se ha pedido. */
  from: number
  /** Bytes seguidos que ya tiene. */
  progress(upTo: number): void
  /** `lack`: ya no se puede leer. */
  over(how: 'done' | 'stopped' | 'lack' | 'broken'): void
}

interface Trip {
  load: Load
  /** Lo siguiente que no ha salido nunca. */
  at: number
  upTo: number
  stored: number
  /** Lo que ha salido y no consta que haya llegado, y lo que hay que repetir. */
  out: Map<number, { size: number; when: number }>
  again: number[]
}

export class Sending {
  readonly #lanes: Lanes
  #trips: Trip[] = []
  #blocks = new Map<string, Uint8Array>()
  #busy = false
  #timer = 0
  /** Bytes por segundo que se mandan, y los que llegan de verdad. */
  #rate: number
  #real = 0
  #credit = 0
  #filled = performance.now()
  #starting = true
  #born = performance.now()
  #heard = performance.now()
  #ticked = 0
  #rtt = 100
  /** Lo que tarda un trozo sin cola: lo mínimo de este rato y del anterior, por si cambia de red. */
  #base = [Infinity, Infinity]
  #turned = performance.now()
  #before = { now: 0, seen: 0 }
  #out = 0
  #lost = 0
  #loss = 0
  #calmUntil = 0
  /** Hasta cuándo subir despacio. */
  #careful = 0
  #queue = 0
  /** Lo menos que ha tardado un trozo desde el último ajuste. */
  #low = Infinity
  #edge = Infinity
  #edged = 0
  #peak = 0
  #onEmpty: () => void
  /** Se está enseñando la pantalla: se sube poco a poco y casi sin cola, que un acelerón la deja borrosa. */
  gentle = false

  constructor(tag: string, links: Links, rate: number, onEmpty: () => void) {
    this.#rate = clamp(rate)
    this.#onEmpty = onEmpty
    this.#lanes = new Lanes(tag, links, true)
    this.#lanes.onOpen = () => void this.#pump()
    this.#lanes.onTalk = text => this.#report(JSON.parse(text))
    this.#timer = window.setInterval(() => this.#watch(), 250)
  }

  get tag() {
    return this.#lanes.tag
  }
  get active() {
    return this.#trips.length > 0
  }
  get rate() {
    return this.#real
  }
  hear(m: RoadSay) {
    return this.#lanes.hear(m)
  }

  add(load: Load) {
    this.#trips.push({ load, at: load.from, upTo: load.from, stored: load.from, out: new Map(), again: [] })
    this.#heard = performance.now()
    void this.#pump()
  }

  drop(n: number) {
    const trip = this.#trips.find(t => t.load.n === n)
    if (trip) this.#end(trip, 'stopped')
  }

  /** A la llamada le falta sitio: se afloja, sin bajar de un tercio de lo que ha llegado a ir. */
  yield() {
    const now = performance.now()
    this.#careful = now + 1000
    // Sin cola no es este archivo quien estorba: basta con no correr más.
    if (this.#queue < CALM / 2 && this.#loss < 0.05) return
    // Lo que fue demasiado se recuerda: cerca de ahí se sube con tiento, que la imagen tarda en recuperarse.
    if (now - this.#calmUntil > 1500) [this.#edge, this.#edged] = [this.#real || this.#rate, now]
    this.#rate = clamp(Math.max(Math.min(this.#rate, this.#real || this.#rate) * 0.85, this.#peak * 0.35))
    this.#starting = false
    this.#calmUntil = now + 900
  }

  close() {
    clearInterval(this.#timer)
    const trips = this.#trips
    this.#trips = []
    this.#blocks.clear()
    this.#lanes.close()
    for (const t of trips) t.load.over('broken')
  }

  #end(trip: Trip, how: Parameters<Load['over']>[0]) {
    if (!this.#trips.includes(trip)) return
    this.#trips = this.#trips.filter(t => t !== trip)
    for (const key of this.#blocks.keys()) if (key.startsWith(`${trip.load.n}:`)) this.#blocks.delete(key)
    trip.load.over(how)
    if (!this.#trips.length) this.#onEmpty()
  }

  #watch() {
    if (!this.#trips.length) return
    const now = performance.now()
    if (now - this.#heard > SILENCE && now - this.#born > SILENCE) return this.close()
    // Se ha perdido el final, o lo que contaba el otro: se repite lo que lleva demasiado sin confirmarse.
    const late = Math.max(700, 4 * this.#rtt)
    if (now - this.#heard > late / 2)
      for (const trip of this.#trips)
        for (const [at, piece] of trip.out) if (now - piece.when > late && trip.again.length < 8 && !trip.again.includes(at)) trip.again.push(at)
    void this.#pump()
  }

  #report(r: Report) {
    if (r.now <= this.#before.now) return
    const now = performance.now()
    this.#heard = now
    this.#rtt = this.#rtt * 0.8 + Math.max(1, now - r.echo - r.held) * 0.2
    for (const f of r.files) {
      const trip = this.#trips.find(t => t.load.n === f.n)
      if (!trip) continue
      if (f.stop) {
        this.#end(trip, 'stopped')
        continue
      }
      trip.upTo = Math.max(trip.upTo, f.upTo)
      trip.stored = f.stored
      for (const [at, piece] of trip.out) {
        const missing = at >= f.top || f.gaps.some(([a, b]) => at >= a && at < b)
        if (at < f.upTo || !missing) trip.out.delete(at)
        // Las vías no van a la par: solo falta de verdad si ya ha dado tiempo. Del final no se sabe nada, y se espera más.
        else if (now - piece.when > (at < f.top ? this.#rtt * 1.3 + 40 : this.#rtt * 3 + 300) && !trip.again.includes(at)) {
          trip.again.push(at)
          this.#lost += piece.size
        }
      }
      trip.load.progress(trip.upTo)
      if (trip.upTo >= trip.load.blob.size) this.#end(trip, 'done')
    }
    this.#tune(r, now)
    void this.#pump()
  }

  #tune(r: Report, now: number) {
    if (r.low !== null) this.#base[1] = Math.min(this.#base[1]!, r.low)
    if (now - this.#turned > 15_000) {
      this.#base = [this.#base[1]!, Infinity]
      this.#turned = now
    }
    const { now: was, seen } = this.#before
    if (!was) return void (this.#before = r)
    if (r.low !== null) this.#low = Math.min(this.#low, r.low)
    if (r.now - was < 45) return
    const came = ((r.seen - seen) / (r.now - was)) * 1000
    this.#before = r
    this.#real = this.#real * 0.7 + came * 0.3
    this.#peak = Math.max(this.#peak * 0.999, this.#real)
    // Entre varios avisos, el mejor: un tirón suelto de la página no es cola de la red.
    if (now - this.#ticked < Math.max(120, this.#rtt) || this.#low === Infinity) return
    const queue = (this.#queue = Math.max(0, this.#low - Math.min(...this.#base)))
    this.#low = Infinity
    this.#ticked = now
    if (this.#out > 0) this.#loss = this.#loss * 0.6 + (this.#lost / this.#out) * 0.4
    this.#out = this.#lost = 0
    if (this.#starting) {
      if (queue < (this.gentle ? CALM / 3 : CALM * 1.5) && this.#loss < 0.08) {
        if (this.#real > this.#rate * 0.45) this.#rate = clamp(this.#rate * (this.gentle ? 1.12 : 1.4))
        return
      }
      // Lo que acaba de llegar, con la línea llena, es lo que cabe.
      this.#starting = false
      this.#real = Math.max(this.#real, came)
      this.#rate = clamp(this.#real * 0.9)
      return
    }
    if (queue > 5 * CALM || this.#loss > 0.15) {
      this.#rate = clamp(Math.min(this.#rate, this.#real * 0.85))
      this.#loss = 0
      return
    }
    const calm = this.gentle ? CALM / 2 : CALM
    const room = Math.max(-1, Math.min(1, (calm - queue) / calm))
    if (room < 0) this.#rate = clamp(this.#rate * (1 + 0.1 * room))
    else if (now > this.#calmUntil && this.#real > this.#rate * 0.6) {
      // Con muy poco no molesta a nadie: de ahí se sale deprisa.
      const near = (now < this.#careful && this.#rate > 400e3) || this.#rate > this.#edge * 0.85 && now - this.#edged < 25_000
      this.#rate = clamp(this.#rate * (1 + (near ? 0.012 : this.gentle ? 0.03 : 0.07) * room))
    }
  }

  async #pump() {
    if (this.#busy) return
    this.#busy = true
    try {
      while (this.#trips.length && this.#lanes.data.length) {
        const now = performance.now()
        const size = Math.round(Math.min(16_000, Math.max(1100, this.#rate / 100)))
        // Si el reloj de la página va a saltos, se recupera un poco, sin soltarlo todo de golpe.
        this.#credit = Math.min(this.#credit + (this.#rate * (now - this.#filled)) / 1000, Math.max(size, this.#rate * 0.06))
        this.#filled = now
        if (this.#credit <= 0) {
          await rest()
          continue
        }
        const lane = this.#lanes.data.reduce((a, b) => (b.bufferedAmount < a.bufferedAmount ? b : a))
        const free = lane.bufferedAmount < Math.min(128e3, Math.max(2 * size, this.#rate / 10))
        const next = free ? this.#next(size) : null
        if (!next) {
          if (free && !this.#trips.some(t => t.out.size || t.at < t.load.blob.size)) break
          this.#credit = Math.min(this.#credit, size)
          await rest()
          continue
        }
        const { trip, at, long } = next
        const bytes = await this.#read(trip, at, long).catch(() => null)
        if (!this.#trips.includes(trip)) continue
        if (!bytes) {
          this.#end(trip, 'lack')
          continue
        }
        const packet = new Uint8Array(HEAD + bytes.length)
        const head = new DataView(packet.buffer)
        head.setUint32(0, trip.load.n)
        head.setFloat64(4, at)
        head.setFloat64(12, performance.now())
        // Si ha tenido que esperar aquí, lo que tarde no dice nada de la red.
        head.setUint8(20, lane.bufferedAmount < 2 * size ? 1 : 0)
        packet.set(bytes, HEAD)
        try {
          lane.send(packet)
        } catch {
          trip.again.push(at)
          trip.out.set(at, { size: long, when: 0 })
          await rest()
          continue
        }
        trip.out.set(at, { size: long, when: performance.now() })
        this.#credit -= packet.length
        this.#out += long
      }
    } finally {
      this.#busy = false
    }
  }

  /** Lo que falta antes que lo nuevo. Y primero el archivo al que menos le quede: una foto no espera a un vídeo de dos gigas. */
  #next(size: number) {
    const trips = [...this.#trips].sort((a, b) => a.load.blob.size - a.upTo - (b.load.blob.size - b.upTo))
    for (const trip of trips) {
      while (trip.again.length) {
        const at = trip.again.shift()!
        const piece = trip.out.get(at)
        if (piece) return { trip, at, long: piece.size }
      }
      const at = trip.at
      const end = trip.load.blob.size
      if (at >= end || at - Math.min(trip.upTo, trip.stored) > AHEAD) continue
      // Sin cruzar de bloque: así cada trozo sale de una sola lectura.
      const long = Math.min(size, end - at, BLOCK - (at % BLOCK))
      trip.at += long
      return { trip, at, long }
    }
    return null
  }

  async #read({ load }: Trip, at: number, long: number) {
    const from = at - (at % BLOCK)
    const key = `${load.n}:${from}`
    let block = this.#blocks.get(key)
    if (!block) {
      block = new Uint8Array(await load.blob.slice(from, from + BLOCK).arrayBuffer())
      this.#blocks.set(key, block)
      if (this.#blocks.size > 64) this.#blocks.delete(this.#blocks.keys().next().value!)
    }
    return block.subarray(at - from, at - from + long)
  }
}

const clamp = (rate: number) => Math.min(MOST, Math.max(LEAST, rate))

/** Un respiro de un par de milisegundos. Con la página escondida los relojes van de segundo en segundo: este canal, no. */
const { port1, port2 } = new MessageChannel()
let waiting: (() => void)[] = []
port1.onmessage = () => {
  const all = waiting
  waiting = []
  for (const go of all) go()
}
function rest() {
  return new Promise<void>(done => {
    if (!document.hidden) return void setTimeout(done, 2)
    const until = performance.now() + 4
    const go = () => (performance.now() < until ? (waiting.push(go), port2.postMessage(0)) : done())
    waiting.push(go)
    port2.postMessage(0)
  })
}

/* Recibir */

export interface Unload {
  size: number
  from: number
  /** Los bytes, en orden. Se cumple cuando están guardados. */
  add(bytes: Uint8Array): Promise<unknown>
}

interface Bay {
  it: Unload
  upTo: number
  top: number
  stored: number
  held: Map<number, Uint8Array>
}

export class Receiving {
  readonly #lanes: Lanes
  #bays = new Map<number, Bay>()
  #known: (n: number) => Unload | null
  /** Los que ya están, por si no se ha enterado quien los manda. */
  #done = new Map<number, number>()
  #touched = new Set<number>()
  #seen = 0
  #low: number | null = null
  #echo = 0
  #echoed = 0
  #told = 0
  #timer: number
  heard = performance.now()

  /** `known` dice qué hacer con lo que llega con ese número, o nada si ya no se quiere. */
  constructor(tag: string, links: Links, known: (n: number) => Unload | null) {
    this.#known = known
    this.#lanes = new Lanes(tag, links, false)
    this.#lanes.onData = data => this.#land(data)
    this.#timer = window.setInterval(() => (this.#touched.size || this.#bays.size) && this.#tell(), 60)
  }

  get tag() {
    return this.#lanes.tag
  }
  hear(m: RoadSay) {
    return this.#lanes.hear(m)
  }
  forget(n: number) {
    this.#bays.delete(n)
  }
  close() {
    clearInterval(this.#timer)
    this.#bays.clear()
    this.#lanes.close()
  }

  #land(data: ArrayBuffer) {
    if (data.byteLength <= HEAD) return
    const now = performance.now()
    const head = new DataView(data)
    const [n, at, stamp, clean] = [head.getUint32(0), head.getFloat64(4), head.getFloat64(12), head.getUint8(20)]
    this.heard = now
    this.#seen += data.byteLength
    if (stamp > this.#echo) [this.#echo, this.#echoed] = [stamp, now]
    if (clean) this.#low = Math.min(this.#low ?? Infinity, now - stamp)
    this.#touched.add(n)
    this.#keep(n, at, new Uint8Array(data, HEAD))
    if (now - this.#told > 45) this.#tell()
  }

  #keep(n: number, at: number, bytes: Uint8Array) {
    if (this.#done.has(n)) return
    let bay = this.#bays.get(n)
    if (!bay) {
      const it = this.#known(n)
      if (!it) return
      bay = { it, upTo: it.from, top: it.from, stored: it.from, held: new Map() }
      this.#bays.set(n, bay)
    }
    if (!(at >= bay.upTo) || at + bytes.length > bay.it.size || at > bay.upTo + 2 * AHEAD || bay.held.has(at)) return
    bay.held.set(at, bytes)
    bay.top = Math.max(bay.top, at + bytes.length)
    const row: Uint8Array[] = []
    let long = 0
    for (let next = bay.held.get(bay.upTo); next; next = bay.held.get(bay.upTo)) {
      bay.held.delete(bay.upTo)
      bay.upTo += next.length
      long += next.length
      row.push(next)
    }
    if (!row.length) return
    if (bay.upTo === bay.it.size) {
      this.#done.set(n, bay.it.size)
      this.#bays.delete(n)
    }
    const whole = row.length === 1 ? row[0]! : join(row, long)
    const here = bay
    void here.it.add(whole).then(() => (here.stored += long))
  }

  #tell() {
    const now = performance.now()
    this.#told = now
    const files: Report['files'] = []
    for (const n of new Set([...this.#touched, ...this.#bays.keys()])) {
      const bay = this.#bays.get(n)
      const done = this.#done.get(n)
      if (bay) files.push({ n, upTo: bay.upTo, stored: bay.stored, ...gaps(bay) })
      else if (done !== undefined) files.push({ n, upTo: done, top: done, stored: done, gaps: [] })
      else files.push({ n, upTo: 0, top: 0, stored: 0, gaps: [], stop: true })
    }
    this.#touched.clear()
    const report: Report = { now, seen: this.#seen, low: this.#low, echo: this.#echo, held: now - this.#echoed, files }
    this.#low = null
    this.#lanes.say(JSON.stringify(report))
  }
}

function join(row: Uint8Array[], long: number) {
  const whole = new Uint8Array(long)
  let at = 0
  for (const one of row) {
    whole.set(one, at)
    at += one.length
  }
  return whole
}

/** Los huecos, de menor a mayor. Los de más allá, en el siguiente repaso: el mensaje ha de caber en un par de paquetes. */
function gaps(bay: Bay) {
  const all: [number, number][] = []
  let at = bay.upTo
  for (const start of [...bay.held.keys()].sort((a, b) => a - b)) {
    if (start > at) all.push([at, start])
    at = Math.max(at, start + bay.held.get(start)!.length)
  }
  return all.length > 120 ? { gaps: all.slice(0, 120), top: all[120]![0] } : { gaps: all, top: bay.top }
}
