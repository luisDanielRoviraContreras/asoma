import { reactive, ref, shallowReactive, shallowRef, watch } from 'vue'
import { attend, backlog, call, currentIce, headrooms, makeRoom, openChat, say, tell } from './call'
import { desktop, playSaved, save, spareIps, type Saving } from './desk'
import { media, phone } from './media'
import { notify } from './notice'
import { lighten, plan, type Lightening } from './light'
import { health, Pace, rest, start } from './pace'
import type { Attached, Line } from './protocol'
import { Receiving, Sending, SILENCE, type RoadSay } from './road'

/**
 * Los archivos del chat. El servidor solo reparte su ficha; lo que llevan dentro va directo de una persona a otra, cuando
 * alguien lo pide y sin tope de tamaño. No se quedan guardados en ningún sitio: mientras dure la llamada los tiene quien
 * los mandó y quien los haya recibido, y cualquiera de ellos se los puede pasar a los demás.
 */
export interface Stuff {
  /** `there`: aún lo tienen otros. `lost`: ya no lo tiene nadie. */
  state: 'there' | 'coming' | 'here' | 'lost' | 'failed'
  /** Bytes que han llegado. */
  got: number
  /** Para enseñarla, si es una foto. */
  url: string
  /** Dónde se ha guardado, en la app. */
  path: string
  why: string
  /** Lo que he mandado: cuánto lleva cada quien, de 0 a 1. */
  given: Record<string, number>
}

const all = shallowReactive(new Map<string, Stuff>())
export function stuff(file: Attached): Stuff {
  const known = all.get(file.id)
  if (known) return known
  const one = reactive<Stuff>({ state: 'there', got: 0, url: '', path: '', why: '', given: {} })
  all.set(file.id, one)
  return one
}

/** Las que se ven en el chat sin tener que pedirlas. */
export const isPhoto = (f: Attached) => /^image\/(png|jpeg|gif|webp|avif)$/.test(f.type) && !!f.w && !!f.h && f.size <= 40e6

/** Lo que tengo entero y puedo pasar a otros. */
const have = new Map<string, Blob>()

type Say =
  /** Quiero ese archivo desde ese byte. Sus trozos llevarán delante este número. */
  | { t: 'want'; n: number; id: string; from: number; road?: boolean }
  /** No lo tengo. */
  | { t: 'lack'; n: number }
  /** Ya no lo quiero. */
  | { t: 'stop'; n: number }
  /** Me ha llegado el siguiente trozo de los que me debes. */
  | { t: 'got' }
  /** Para abrir la vía rápida. */
  | RoadSay
const send = (to: string, m: Say) => tell(to, 'files', JSON.stringify(m))

/* Mandar */

/** Lo que está preparado para salir con el próximo mensaje. */
export interface Ready {
  file: File
  url: string
  /** Lo que pesaría más ligero, si se puede. */
  light: number
  /** Lo que lleva hecho. Si no se está haciendo, nada. */
  part: number | null
  /** Se manda en cuanto esté. */
  go: boolean
}
export const ready = shallowRef<Ready[]>([])
const plans = new WeakMap<Ready, NonNullable<Awaited<ReturnType<typeof plan>>>>()
const works = new Map<Ready, Lightening>()
/** Alguien arrastra archivos por encima de la ventana. */
export const over = ref(false)
/** La foto que se está viendo a toda la ventana. */
export const viewing = shallowRef<Line | null>(null)

export async function attach(list: Iterable<File>) {
  const files = await Promise.all([...list].slice(0, 30).map(friendly))
  if (!files.length) return
  const fresh = files.map((file): Ready => shallowReactive({ file, url: file.type.startsWith('image/') ? URL.createObjectURL(file) : '', light: 0, part: null, go: false }))
  ready.value = [...ready.value, ...fresh]
  for (const one of fresh)
    void plan(one.file).then(to => {
      if (!to || one.go) return
      plans.set(one, to)
      one.light = to.size
    })
  openChat(true)
}
/** Empieza a hacerlo más ligero ya, mientras se escribe el mensaje. O lo deja como estaba. */
export function lightly(one: Ready, on: boolean) {
  const to = plans.get(one)
  if (!on) {
    works.get(one)?.stop()
    works.delete(one)
    one.part = null
    return
  }
  if (!to || works.has(one)) return
  one.part = 0
  const work = lighten(one.file, to, part => works.get(one) === work && (one.part = part))
  works.set(one, work)
  work.done
    .then(file => {
      if (works.get(one) !== work || !file) return
      // Si al final no ha adelgazado, el original.
      if (file.size < one.file.size) one.file = file
      one.light = 0
    })
    .catch(e => {
      console.warn('vídeo', e)
      if (works.get(one) !== work) return
      one.light = 0
      notify('Ese vídeo no se ha podido aligerar. Va el original.', 5000)
    })
    .finally(() => {
      if (works.get(one) !== work) return
      works.delete(one)
      one.part = null
      if (one.go) void sendReady()
    })
}
export function detach(i: number) {
  const [gone] = ready.value.slice(i, i + 1)
  if (gone) lightly(gone, false)
  if (gone?.url) URL.revokeObjectURL(gone.url)
  ready.value = ready.value.filter((_, j) => j !== i)
}

/** Lo que se suelta sobre la ventana. Una carpeta llega como un archivo que no se puede leer. */
export function drop(data: DataTransfer) {
  const entries = [...data.items].filter(i => i.kind === 'file').map(i => ({ file: i.getAsFile(), folder: i.webkitGetAsEntry?.()?.isDirectory }))
  if (entries.some(e => e.folder)) notify('Las carpetas no se pueden mandar así. Comprímela y manda el archivo.', 5000)
  void attach(entries.flatMap(e => (e.file && !e.folder ? [e.file] : [])))
}

/** Las fotos del iPhone vienen en un formato que casi nadie sabe abrir. El propio iPhone la pasa a JPEG. */
async function friendly(file: File) {
  if (!/\.hei[cf]$/i.test(file.name) && !/^image\/hei[cf]/.test(file.type)) return file
  try {
    const picture = await createImageBitmap(file)
    const canvas = new OffscreenCanvas(picture.width, picture.height)
    canvas.getContext('2d')!.drawImage(picture, 0, 0)
    const jpeg = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.92 })
    return new File([jpeg], file.name.replace(/\.hei[cf]$/i, '.jpg'), { type: jpeg.type })
  } catch {
    return file
  }
}

async function measure(url: string) {
  const img = new Image()
  img.src = url
  try {
    await img.decode()
    return { w: img.naturalWidth, h: img.naturalHeight }
  } catch {
    return {}
  }
}

/** Manda lo que hay preparado. Lo que no salga, sigue preparado. */
export async function sendReady() {
  for (const one of ready.value) {
    // El que aún se está aligerando sale solo cuando acabe.
    one.go = true
    if (one.part !== null) continue
    const { file, url } = one
    const id = crypto.randomUUID().replaceAll('-', '')
    const card: Attached = { id, name: file.name, size: file.size, type: file.type, ...(url && (await measure(url))) }
    have.set(id, file)
    Object.assign(stuff(card), { state: 'here', url })
    if (!say('', card)) return (one.go = false), have.delete(id), all.delete(id), false
    ready.value = ready.value.filter(r => r !== one)
  }
  return true
}

interface Going {
  n: number
  id: string
  blob: Blob
  at: number
}
interface Flow {
  queue: Going[]
  /** Trozos que ya han salido y aún no se sabe que hayan llegado, en orden. */
  out: { one: Going; upTo: number; size: number; when: number; clean: boolean }[]
  pace: Pace
  timer: number
  busy: boolean
  block: { one: Going; from: number; bytes: Uint8Array } | null
}
const flows = new Map<string, Flow>()
const flowTo = (to: string) => {
  let flow = flows.get(to)
  if (!flow) flows.set(to, (flow = { queue: [], out: [], pace: new Pace(), timer: 0, busy: false, block: null }))
  return flow
}
/** Esa conexión ya no está: lo que iba por ella se ha perdido. */
function dropFlow(to: string) {
  const flow = flows.get(to)
  if (!flow) return
  clearTimeout(flow.timer)
  rest(flow.pace)
  flows.delete(to)
}

/** Se lee de mega en mega: pedirle al disco cada trocito es más lento que mandarlo. */
async function read(flow: Flow, one: Going, size: number) {
  let block = flow.block
  if (block?.one !== one || one.at < block.from || one.at >= block.from + block.bytes.length) {
    block = { one, from: one.at, bytes: new Uint8Array(await one.blob.slice(one.at, one.at + 2 ** 20).arrayBuffer()) }
    flow.block = block
  }
  return block.bytes.subarray(one.at - block.from, one.at - block.from + size)
}

async function pump(to: string) {
  const flow = flowTo(to)
  if (flow.busy) return
  flow.busy = true
  clearTimeout(flow.timer)
  await start(flow.pace)
  while (flows.get(to) === flow) {
    flow.queue = flow.queue.filter(g => g.at < g.blob.size)
    // Primero al que menos le falte: una foto no espera a que acabe un vídeo de dos gigas.
    const one = flow.queue.reduce<Going | null>((a, b) => (a && a.blob.size - a.at <= b.blob.size - b.at ? a : b), null)
    if (!one) {
      if (!flow.out.length) rest(flow.pace)
      break
    }
    const waiting = backlog(to, 'files')
    const wait = waiting > 2 * flow.pace.size ? Infinity : flow.pace.wait()
    if (wait > 1) {
      // Si hay algo por el camino, al llegar también se vuelve por aquí.
      if (wait < Infinity || !flow.out.length) flow.timer = window.setTimeout(() => void pump(to), Math.min(wait, 200))
      break
    }
    const bytes = await read(flow, one, flow.pace.size).catch(() => null)
    // Mientras se leía se ha podido ir la persona, cancelar o volver a empezar.
    if (flows.get(to) !== flow) return
    if (!flow.queue.includes(one)) continue
    if (!bytes) {
      // Lo han borrado o movido del disco.
      have.delete(one.id)
      flow.queue = flow.queue.filter(g => g !== one)
      send(to, { t: 'lack', n: one.n })
      continue
    }
    const packet = new Uint8Array(4 + bytes.length)
    new DataView(packet.buffer).setUint32(0, one.n)
    packet.set(bytes, 4)
    if (!tell(to, 'files', packet.buffer)) break
    one.at += bytes.length
    flow.pace.sent(bytes.length)
    flow.out.push({ one, upTo: one.at, size: bytes.length, when: performance.now(), clean: !waiting })
  }
  flow.busy = false
}

/** Ha llegado un trozo. */
function arrived(to: string) {
  const flow = flowTo(to)
  const mark = flow.out.shift()
  if (!mark) return
  flow.pace.arrived(mark.size, performance.now() - mark.when, mark.clean)
  const who = call.others.find(o => o.id === to)
  const given = all.get(mark.one.id)?.given
  if (who && given) given[who.name] = mark.upTo / mark.one.blob.size
  void pump(to)
}

/* Por la vía rápida */

/** Una por persona a la que se manda y otra por persona de la que se recibe. Siguen aunque se cuelgue. */
const outs = new Map<string, Sending>()
const ins = new Map<string, Receiving>()
const links = (to: string) => ({ ice: currentIce(), avoid: spareIps, say: (m: RoadSay) => void send(to, m) })
/** Con menos, ni la cámara se aparta. */
const BIG = 15e6

/** Lo que está saliendo o llegando ahora: con nombre, para enseñarlo si ya se ha colgado. */
export interface Trip {
  file: Attached
  who: string
  out: boolean
  part: number
  /** Bytes por segundo. */
  speed: number
  stop(): void
}
export const trips = shallowReactive(new Map<string, Trip>())

async function haul(to: string, n: number, id: string, blob: Blob, from: number) {
  const who = call.others.find(o => o.id === to)?.name ?? ''
  const file = call.chat.find(l => l.file?.id === id)?.file
  let road = outs.get(to)
  if (!road) {
    const { free } = await health()
    road = outs.get(to)
    if (!road) {
      const made = new Sending(crypto.randomUUID().slice(0, 12), links(to), free / 8, () => {
        makeRoom(to, false)
        // Por si viene otro detrás: abrirla cuesta un momento.
        setTimeout(() => outs.get(to) === made && !made.active && (outs.delete(to), made.close()), 20_000)
      })
      made.gentle = !!media.screen
      outs.set(to, (road = made))
      yieldToCall(to, made)
    }
  }
  const here = road
  if (blob.size - from > BIG) {
    makeRoom(to, true)
    // A la cámara le cuesta un momento encogerse: si se empieza antes, no caben las dos y se queda parada.
    await new Promise(r => setTimeout(r, 700))
  }
  const given = all.get(id)?.given
  const key = `${to}:${n}`
  const trip: Trip | null = file ? reactive({ file, who, out: true, part: from / blob.size, speed: 0, stop: () => here.drop(n) }) : null
  if (trip) trips.set(key, trip)
  here.add({
    n,
    blob,
    from,
    progress(upTo) {
      if (given && who) given[who] = upTo / blob.size
      if (trip) Object.assign(trip, { part: upTo / blob.size, speed: here.rate })
    },
    over(how) {
      trips.delete(key)
      if (how === 'broken' && outs.get(to) === here) outs.delete(to)
      if (how === 'broken') makeRoom(to, false)
      if (how !== 'lack') return
      have.delete(id)
      send(to, { t: 'lack', n })
    },
  })
}

/** La voz y la pantalla van antes: si les falta sitio, el archivo afloja. */
function yieldToCall(to: string, road: Sending) {
  const timer = setInterval(async () => {
    if (outs.get(to) !== road) return clearInterval(timer)
    if (!road.active || call.phase !== 'in') return
    const now = (await headrooms()).find(h => h.id === to)
    if (!now) return
    road.gentle = !!media.screen
    // La pantalla, con esto, ya se lee bien. Sin ella la cara ya va pequeña: esa y la voz tienen que caber enteras.
    const need = now.wants > 1e6 ? Math.min(0.8 * now.wants, 2.8e6) : now.wants
    if ((now.fits ?? now.sends * 1.5) < need) road.yield()
  }, 300)
}

function take(from: string, tag: string) {
  const old = ins.get(from)
  if (old?.tag === tag) return old
  old?.close()
  const road: Receiving = new Receiving(tag, links(from), n => {
    const job = [...comings.values()].find(j => j.n === n && j.from === from)
    if (!job) return null
    return { size: job.file.size, from: job.upTo, add: bytes => store(job, bytes, n) }
  })
  ins.set(from, road)
  return road
}

/** Si por la vía rápida no llega nada, se pide por la de siempre. */
setInterval(() => {
  const now = performance.now()
  for (const job of comings.values()) {
    if (!job.road || now - Math.max(job.asked, ins.get(job.from)?.heard ?? 0) < SILENCE) continue
    ins.get(job.from)?.close()
    ins.delete(job.from)
    if (call.others.some(o => o.id === job.from)) ask(job, false)
    else end(job, { state: 'failed', why: 'Se ha cortado' })
  }
}, 1000)

/* Traer */

interface Coming {
  file: Attached
  /** Quién lo mandó. */
  by: string
  /** A quién se le ha pedido, y con qué número. */
  from: string
  n: number
  /** Bytes recibidos, aunque aún se estén guardando. */
  upTo: number
  /** Quienes no lo tienen. */
  not: Set<string>
  sink: Sink
  work: Promise<unknown>
  /** Viene por la vía rápida, y cuándo se pidió. */
  road: boolean
  asked: number
  seen: { at: number; got: number }
}
/** Dónde se va dejando lo que llega. */
interface Sink {
  add(bytes: Uint8Array): Promise<unknown> | void
  end(): Promise<{ blob?: Blob; path?: string }>
  stop(): void
}
const comings = new Map<string, Coming>()
let count = 0

/** En la memoria del navegador. Cada poco se junta en una pieza, que el navegador puede pasar al disco. */
function memory(type: string): Sink {
  const packed: Blob[] = []
  let loose: Uint8Array<ArrayBuffer>[] = []
  let weight = 0
  const pack = () => {
    packed.push(new Blob(loose))
    loose = []
    weight = 0
  }
  return {
    add(bytes) {
      loose.push(bytes as Uint8Array<ArrayBuffer>)
      weight += bytes.length
      if (weight > 8e6) pack()
    },
    async end() {
      pack()
      return { blob: new Blob(packed, { type }) }
    },
    stop() {},
  }
}
function disk(saving: Saving): Sink {
  return { add: saving.write, end: async () => ({ path: await saving.end() }), stop: saving.stop }
}

/** Pide un archivo. En la app va directo a Descargas; en el navegador, cuando está entero. Las fotos se quedan a la vista. */
export async function bring({ file, from }: Line) {
  const one = file && stuff(file)
  if (!one || one.state === 'coming' || one.state === 'here') return
  const coming = () => all.get(file.id) === one && one.state === 'coming'
  Object.assign(one, { state: 'coming', got: 0, why: '' })
  try {
    const sink = desktop && !isPhoto(file) ? disk(await save(file.name)) : memory(file.type)
    // Mientras se abría, se ha podido cancelar o colgar.
    if (!coming()) return sink.stop()
    const job: Coming = { file, by: from, from: '', n: 0, upTo: 0, not: new Set(), sink, work: Promise.resolve(), road: false, asked: 0, seen: { at: performance.now(), got: 0 } }
    comings.set(file.id, job)
    if (file.size) ask(job)
    else await finish(job)
  } catch (e) {
    Object.assign(one, { state: 'failed', why: String(e) })
  }
}

/** Primero a quien lo mandó. Si ya no está o no lo tiene, a los demás. */
function ask(job: Coming, road = true) {
  const next = call.others.filter(o => !job.not.has(o.id)).sort((a, b) => Number(b.id === job.by) - Number(a.id === job.by))[0]
  if (!next) return end(job, { state: 'lost' })
  job.from = next.id
  job.n = ++count
  job.road = road
  job.asked = performance.now()
  const n = job.n
  if (road) trips.set(job.file.id, reactive({ file: job.file, who: next.name, out: false, part: job.upTo / job.file.size, speed: 0, stop: () => cancel(job.file) }))
  else trips.delete(job.file.id)
  // Si aún no hay conexión con esa persona, se le pide cuando la haya.
  send(next.id, { t: 'want', n, id: job.file.id, from: job.upTo, road })
}

function end(job: Coming, how: Partial<Stuff>) {
  ins.get(job.from)?.forget(job.n)
  trips.delete(job.file.id)
  comings.delete(job.file.id)
  job.sink.stop()
  Object.assign(stuff(job.file), how)
}

export function cancel(file: Attached) {
  const job = comings.get(file.id)
  if (job?.from) send(job.from, { t: 'stop', n: job.n })
  if (job) end(job, { state: 'there', got: 0 })
  else stuff(file).state = 'there'
}

async function finish(job: Coming) {
  if (comings.get(job.file.id) !== job) return
  const { blob, path = '' } = await job.sink.end()
  comings.delete(job.file.id)
  trips.delete(job.file.id)
  const photo = blob && isPhoto(job.file)
  if (blob) have.set(job.file.id, blob)
  Object.assign(stuff(job.file), { state: 'here', got: job.file.size, path, url: photo ? URL.createObjectURL(blob) : '' })
  // En el teléfono hace falta un toque para guardarlo donde se quiera.
  if (blob && !photo && !phone) download(blob, job.file.name)
}

function landed(from: string, data: ArrayBuffer) {
  const n = new DataView(data).getUint32(0)
  const job = [...comings.values()].find(j => j.n === n && j.from === from)
  if (!job) return void send(from, { t: 'got' })
  // Ha contestado por la de siempre: su versión no tiene la otra.
  job.road = false
  const bytes = new Uint8Array(data, 4, Math.min(data.byteLength - 4, job.file.size - job.upTo))
  // Se da por recibido cuando está guardado: con un disco lento, quien lo manda va más despacio.
  void store(job, bytes, n).finally(() => send(from, { t: 'got' }))
}

/** Guarda el trozo siguiente. */
function store(job: Coming, bytes: Uint8Array, n: number) {
  job.upTo += bytes.length
  const last = job.upTo === job.file.size
  return (job.work = job.work
    .then(async () => {
      await job.sink.add(bytes)
      stuff(job.file).got += bytes.length
      const trip = trips.get(job.file.id)
      const now = performance.now()
      if (trip && now - job.seen.at > 700) {
        trip.part = job.upTo / job.file.size
        trip.speed = ((job.upTo - job.seen.got) * 1000) / (now - job.seen.at)
        job.seen = { at: now, got: job.upTo }
      }
      if (last) await finish(job)
    })
    .catch(e => {
      if (comings.get(job.file.id) !== job) return
      if (!last) send(job.from, { t: 'stop', n })
      end(job, { state: 'failed', why: String(e) })
    }))
}

/** Una dirección para reproducirlo aquí mismo: de lo que hay en memoria o, en la app, de lo guardado en Descargas. */
export async function playable(file: Attached) {
  const blob = have.get(file.id)
  if (blob) return URL.createObjectURL(blob)
  const { path } = stuff(file)
  return path ? playSaved(path) : ''
}

/* Guardar lo que ya se tiene */

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const a = Object.assign(document.createElement('a'), { href: url, download: name })
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

export async function keep(file: Attached) {
  const blob = have.get(file.id)
  if (!blob) return
  if (desktop) {
    try {
      const saving = await save(file.name)
      for (let at = 0; at < blob.size; at += 2 ** 20) await saving.write(new Uint8Array(await blob.slice(at, at + 2 ** 20).arrayBuffer()))
      stuff(file).path = await saving.end()
    } catch (e) {
      notify(String(e), 5000)
    }
    return
  }
  const files = [new File([blob], file.name, { type: file.type })]
  // En el teléfono, su menú: guardarla en Fotos, en Archivos o mandarla a otra app.
  if (phone && navigator.canShare?.({ files })) return void navigator.share({ files }).catch(() => {})
  download(blob, file.name)
}

/* Lo que llega de los demás */

attend('files', {
  data(from, data) {
    if (typeof data !== 'string') return landed(from, data)
    const m = JSON.parse(data) as Say
    const mine = (n: number) => [...comings.values()].find(j => j.n === n && j.from === from)
    if (m.t === 'got') return arrived(from)
    if (m.t === 'road') {
      const mine = outs.get(from)
      if (mine?.tag === m.tag) return void mine.hear(m)
      // Lo que manda quien contesta es para la mía, y si no la conozco es de una que ya cerré.
      if ('answer' in m || ('ice' in m && !m.mine)) return
      return void take(from, m.tag).hear(m)
    }
    if (m.t === 'want') {
      const blob = have.get(m.id)
      if (!blob || m.from >= blob.size) return void send(from, { t: 'lack', n: m.n })
      if (m.road)
        return void haul(from, m.n, m.id, blob, m.from).catch(e => {
          console.warn('archivo', e)
          send(from, { t: 'lack', n: m.n })
        })
      flowTo(from).queue.push({ n: m.n, id: m.id, blob, at: m.from })
      return void pump(from)
    }
    if (m.t === 'stop') {
      outs.get(from)?.drop(m.n)
      const flow = flowTo(from)
      flow.queue = flow.queue.filter(g => g.n !== m.n)
      return
    }
    const job = mine(m.n)
    if (!job) return
    job.not.add(from)
    ask(job)
  },
  /** Conexión nueva con esa persona: lo que estaba a medias sigue por donde iba. */
  open(from) {
    dropFlow(from)
    for (const job of comings.values()) if (job.from === from && !job.road) ask(job)
  },
  gone(from) {
    dropFlow(from)
    for (const job of comings.values()) {
      // Lo de la vía rápida no necesita la llamada: sigue, y si se corta ya se verá.
      if (job.from !== from || job.road) continue
      job.not.add(from)
      ask(job)
    }
  },
})

watch(
  () => call.chat,
  lines => {
    for (const line of lines) if (line.file && isPhoto(line.file) && stuff(line.file).state === 'there') void bring(line)
  },
)

/** Se acabó la llamada: no queda nada. */
watch(
  () => call.phase,
  phase => {
    if (phase === 'in') return
    // Lo que va por la vía rápida sigue hasta el final.
    for (const [id, job] of comings) {
      if (job.road) continue
      job.sink.stop()
      comings.delete(id)
    }
    const going = new Set([...trips.values()].map(t => t.file.id))
    for (const [id, one] of all) {
      if (one.url) URL.revokeObjectURL(one.url)
      if (!going.has(id)) all.delete(id)
    }
    for (const to of [...flows.keys()]) dropFlow(to)
    have.clear()
    while (ready.value.length) detach(0)
  },
)
