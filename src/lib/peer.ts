import type { Ice, Signal } from './protocol'
import { Ladder } from './sharp'

/** Siempre los mismos cuatro carriles y en este orden. Encender o apagar algo no vuelve a negociar nada. */
export const SLOTS = ['mic', 'cam', 'screen', 'sound'] as const
export type Slot = (typeof SLOTS)[number]
export type Tracks = Record<Slot, MediaStreamTrack | null>
/** Lo que no es imagen ni sonido va por dos tuberías, también directas: los archivos del chat y lo que se señala y dibuja. */
export const PIPES = ['files', 'ink', 'hand', 'film'] as const
export type Pipe = (typeof PIPES)[number]
export type LinkState = 'connecting' | 'live' | 'reconnecting' | 'failed'

export interface Numbers {
  cam: Picture | null
  screen: Picture | null
  /** Mi pantalla, como le llega. */
  sent: Picture | null
  /** Megabits por segundo que llegan y que salen. */
  down: number
  up: number
  /** Ida y vuelta, en milisegundos. */
  ms: number
  /** Tanto por uno de paquetes perdidos. */
  loss: number
  relayed: boolean
}
export interface Picture {
  w: number
  h: number
  fps: number
}

/** Cómo le va a la llamada por una conexión, en bits por segundo. */
export interface Headroom {
  /** Lo que el navegador calcula que le cabe ahora. Firefox no lo dice. */
  fits?: number
  /** Lo que haría falta para verse del todo bien. */
  wants: number
  /** Lo que manda de verdad. */
  sends: number
}

interface Options {
  /** Quien llegó después monta la conexión y la repara. El otro contesta. */
  leads: boolean
  ice: Ice[]
  tracks: Tracks
  send(signal: Signal): void
  /** ¿Llegan ahora los mensajes a la otra persona? */
  reachable(): boolean
  /** De momento, sin el codificador de la tarjeta gráfica. */
  plain(): boolean
  /** Lo más alto que quiero mandar mi pantalla. */
  most(): number
  /** Direcciones por las que no hay que buscar a nadie. */
  avoid(): Promise<string[]>
  onState(state: LinkState): void
  onTracks(tracks: Record<Slot, MediaStreamTrack>): void
  /** Esa tubería está lista. Pasa otra vez si la conexión se monta de nuevo, y lo que hubiera en la anterior se ha perdido. */
  onPipe(pipe: Pipe): void
  onData(pipe: Pipe, data: string | ArrayBuffer): void
  /** La cámara ha dejado de mandar imagen: hay que abrirla otra vez. */
  onStuck(): void
}

/** Con el codificador en marcha, una cámara que en este rato no manda nada está atascada. */
const STUCK = 5_000
const FIRST_TRY = 12_000
const NEXT_TRY = 8_000
const TRIES = 5

/** La conexión directa con una persona: vídeo y sonido, sin pasar por ningún servidor. */
export class Peer {
  state: LinkState = 'connecting'
  #o: Options
  #pc: RTCPeerConnection | null = null
  #tag = ''
  #lanes: RTCRtpTransceiver[] = []
  #pipes = new Map<Pipe, RTCDataChannel>()
  #early: Extract<Signal, { k: 'candidate' }>[] = []
  #avoid: string[] = []
  #queue = primed()
  #closed = false
  /** Ya se han puesto de acuerdo y se ha dicho con qué códec se manda. */
  #settled = false
  #tries = 0
  #timer = 0
  #repaired = 0
  #tall = 0
  /** Lo que da su pantalla: mandarle más no se vería. */
  #show = Infinity
  /** Lo que el navegador calcula que cabe. */
  #fits: number | undefined
  #ladder = new Ladder()
  /** Con cuál se manda la pantalla, y si este ordenador no puede con el que mejor comprime. */
  #dense = false
  #tired = 0
  #hauling = false
  /** Se mueve tanto que con letra nítida iría a tirones: mientras siga así, cuenta como un vídeo. */
  #lively = false
  #flips = 0
  #shown = { at: 0, frames: 0, bytes: 0 }
  #before = { at: 0, down: 0, up: 0, lost: 0, got: 0 }
  #wants = new Map<Slot, number>()
  #sent = { at: 0, bytes: 0, rate: 0 }
  #flow = new Map<Slot, { track: MediaStreamTrack; sent: number; at: number; moved: boolean }>()
  #jams = new Map<Slot, number>()

  constructor(options: Options) {
    this.#o = options
    if (options.leads) this.#do(() => this.#begin())
    this.#look(FIRST_TRY)
  }

  receive(signal: Signal) {
    this.#do(() => this.#hear(signal))
  }

  /** Vuelve a intentarlo ya, si hace falta. */
  nudge() {
    if (this.state === 'live') return
    this.#tries = 0
    this.#repair()
  }

  /** Lo pide la persona: conexión nueva desde cero. */
  retry() {
    this.#tries = 0
    this.#set('connecting')
    if (this.#o.leads) this.#do(() => this.#begin())
    else this.#o.send({ k: 'again', fresh: true })
    this.#look(FIRST_TRY)
  }

  setIce(ice: Ice[]) {
    this.#o.ice = ice
    this.#pc?.setConfiguration(this.#rules())
  }

  setTrack(slot: Slot, track: MediaStreamTrack | null) {
    if (this.#o.tracks[slot] === track) return
    this.#o.tracks[slot] = track
    this.#do(async () => {
      if (slot === 'screen' && track) await this.#measure()
      await this.#load(slot)
      await this.#tune(slot)
      // Al compartir, la cámara deja sitio. Al terminar, lo recupera.
      if (slot === 'screen') await this.#tune('cam')
    })
  }

  async #measure() {
    if (this.#pc && this.state === 'live') this.#fits = (await statsOf(this.#pc)).pair?.availableOutgoingBitrate
  }

  /** Sale un archivo grande: la cámara va pequeña hasta que acabe, como al compartir. */
  makeRoom(on: boolean) {
    if (this.#hauling === on) return
    this.#hauling = on
    this.#do(() => this.#tune('cam'))
  }

  /** Repasa la calidad: ha cambiado lo que se manda o con qué se codifica. */
  retune() {
    this.#do(() => this.#tuneAll())
  }

  close() {
    this.#closed = true
    this.#drop()
    clearTimeout(this.#timer)
    this.#o.onState = this.#o.onTracks = this.#o.onStuck = this.#o.onPipe = this.#o.onData = this.#o.send = () => {}
    this.#o.reachable = () => false
  }

  /** Manda algo por una tubería. Dice si ha podido. */
  tell(name: Pipe, data: string | ArrayBuffer) {
    const pipe = this.#pipes.get(name)
    if (pipe?.readyState !== 'open') return false
    try {
      pipe.send(data as ArrayBuffer)
      return true
    } catch {
      return false
    }
  }

  /** Bytes que aún no han salido por esa tubería: esperan a los de antes. */
  backlog(name: Pipe) {
    return this.#pipes.get(name)?.bufferedAmount ?? 0
  }

  /** Volumen con el que llega su voz, de 0 a 1. */
  voice() {
    return this.#lanes[0]?.receiver.getSynchronizationSources?.()[0]?.audioLevel ?? 0
  }

  #do(step: () => Promise<unknown> | void) {
    this.#queue = this.#queue.then(() => (this.#closed ? undefined : step())).then(
      () => {},
      e => console.warn('conexión', e),
    )
  }

  #set(state: LinkState) {
    if (this.state === state) return
    this.state = state
    this.#o.onState(state)
  }

  #rules(): RTCConfiguration {
    return { iceServers: this.#o.ice, bundlePolicy: 'max-bundle' }
  }

  #drop() {
    const pc = this.#pc
    this.#pc = null
    this.#lanes = []
    this.#pipes.clear()
    if (!pc) return
    pc.onicecandidate = pc.onconnectionstatechange = null
    pc.close()
  }

  #make() {
    const pc = new RTCPeerConnection(this.#rules())
    this.#settled = false
    const tag = this.#tag
    pc.onicecandidate = ({ candidate }) => {
      if (candidate) this.#o.send({ k: 'candidate', tag, candidate: candidate.toJSON() })
    }
    pc.onconnectionstatechange = () => {
      if (pc !== this.#pc) return
      if (pc.connectionState === 'connected') {
        this.#tries = 0
        clearTimeout(this.#timer)
        this.#set('live')
        this.#do(() => this.#tuneAll())
      } else if (pc.connectionState === 'disconnected') {
        // Muchas veces vuelve sola en un par de segundos.
        clearTimeout(this.#timer)
        this.#timer = window.setTimeout(() => {
          this.#set('reconnecting')
          this.#repair()
        }, 2500)
      } else if (pc.connectionState === 'failed') {
        this.#set(this.state === 'live' ? 'reconnecting' : this.state)
        this.#repair()
      }
    }
    // Los dos lados las abren igual y a la vez: no hay que esperar a que uno se las ofrezca al otro.
    PIPES.forEach((name, id) => {
      const pipe = pc.createDataChannel(name, { negotiated: true, id })
      pipe.binaryType = 'arraybuffer'
      pipe.onopen = () => pc === this.#pc && this.#o.onPipe(name)
      pipe.onmessage = e => pc === this.#pc && this.#o.onData(name, e.data)
      this.#pipes.set(name, pipe)
    })
    this.#pc = pc
    return pc
  }

  /* Montar */

  async #begin() {
    this.#drop()
    this.#tag = crypto.randomUUID().slice(0, 8)
    this.#repaired = performance.now()
    const pc = this.#make()
    const streams = groups()
    for (const slot of SLOTS) pc.addTransceiver(kindOf(slot), { direction: 'sendrecv', streams: [streams[slot]] })
    await this.#adopt()
    await this.#offer()
  }

  async #offer(iceRestart = false) {
    const pc = this.#pc
    if (!pc) return
    this.#repaired = performance.now()
    await describe(pc, await pc.createOffer({ iceRestart }))
    this.#o.send({ k: 'offer', tag: this.#tag, sdp: pc.localDescription!.sdp })
  }

  async #adopt() {
    this.#lanes = this.#pc!.getTransceivers().slice(0, SLOTS.length)
    await Promise.all(
      this.#lanes.map(async (lane, i) => {
        const slot = SLOTS[i]!
        const video = videoCodecs(slot === 'screen')
        if (kindOf(slot) === 'video' && video.length) {
          try {
            lane.setCodecPreferences(video)
          } catch {
            // Sin preferencias, eligen los navegadores.
          }
        }
        await this.#load(slot)
      }),
    )
    const [mic, cam, screen, sound] = this.#lanes.map(l => l.receiver.track)
    if (mic && cam && screen && sound) this.#o.onTracks({ mic, cam, screen, sound })
  }

  async #hear(s: Signal) {
    switch (s.k) {
      case 'size':
        this.#tall = s.tall
        this.#show = s.show || Infinity
        await this.#tune('screen')
        return this.#tune('cam')

      case 'again':
        // Los dos notan el corte a la vez: con una reparación basta.
        if (!this.#o.leads || (!s.fresh && performance.now() - this.#repaired < 4000)) return
        if (this.state !== 'live') this.#look(NEXT_TRY)
        return s.fresh || !this.#pc ? this.#begin() : this.#offer(true)

      case 'offer': {
        if (this.#o.leads) return
        const fresh = s.tag !== this.#tag || !this.#pc
        if (fresh) {
          this.#drop()
          this.#tag = s.tag
          this.#make()
          if (this.state === 'failed') this.#set('connecting')
        }
        const pc = this.#pc!
        await this.#hold()
        await pc.setRemoteDescription({ type: 'offer', sdp: eager(await this.#reachable(s.sdp)) })
        if (fresh) {
          const streams = groups()
          pc.getTransceivers().forEach((lane, i) => {
            const slot = SLOTS[i]
            if (!slot) return
            lane.direction = 'sendrecv'
            lane.sender.setStreams?.(streams[slot])
          })
          await this.#adopt()
        }
        await describe(pc, await pc.createAnswer())
        this.#o.send({ k: 'answer', tag: this.#tag, sdp: pc.localDescription!.sdp })
        await this.#flush()
        return this.#settle()
      }

      case 'answer': {
        const pc = this.#pc
        if (s.tag !== this.#tag || pc?.signalingState !== 'have-local-offer') return
        await this.#hold()
        await pc.setRemoteDescription({ type: 'answer', sdp: eager(await this.#reachable(s.sdp)) })
        await this.#flush()
        return this.#settle()
      }

      case 'candidate':
        if (s.tag === this.#tag && this.#pc?.remoteDescription) await this.#seek(s.candidate)
        else this.#early = [...this.#early.slice(-60), s]
    }
  }

  /** Lo que dice la otra persona, sin las direcciones por las que no hay que buscarla. */
  async #reachable(sdp: string) {
    this.#avoid = await this.#o.avoid()
    return sdp
      .split('\r\n')
      .filter(line => !line.startsWith('a=candidate:') || !this.#avoid.includes(addressOf(line)))
      .join('\r\n')
  }

  async #seek(candidate: RTCIceCandidateInit) {
    if (!this.#avoid.includes(addressOf(candidate.candidate ?? ''))) await this.#pc?.addIceCandidate(candidate).catch(() => {})
  }

  async #flush() {
    const early = this.#early.filter(s => s.tag === this.#tag)
    this.#early = []
    for (const s of early) await this.#seek(s.candidate)
  }

  /**
   * Al ponerse de acuerdo, Chrome olvida el códec que se le pidió y arranca el de la tarjeta gráfica. Hasta que se le repite
   * pasan unos milisegundos, y si justo entonces llega una imagen, se queda esperando a que despierte: siete segundos sin
   * red, sin voz y con la página congelada. Sin imagen no arranca nada, así que la cámara se pone después.
   */
  async #hold() {
    this.#settled = false
    for (const [i, slot] of SLOTS.entries()) if (this.#waits(slot)) await this.#lanes[i]?.sender.replaceTrack(null)
  }

  #settle() {
    this.#settled = true
    return this.#tuneAll()
  }

  #waits(slot: Slot) {
    return !this.#settled && kindOf(slot) === 'video' && this.#o.plain()
  }

  /** Pone en su carril lo que toca mandar. */
  async #load(slot: Slot) {
    const sender = this.#lanes[SLOTS.indexOf(slot)]?.sender
    const track = this.#o.tracks[slot]
    if (sender && sender.track !== track && !this.#waits(slot)) await sender.replaceTrack(track)
  }

  /* Reparar */

  #look(ms: number) {
    clearTimeout(this.#timer)
    this.#timer = window.setTimeout(() => this.#repair(), ms)
  }

  #repair() {
    if (this.state === 'live') return
    // Sin manera de hablarse no se gastan intentos.
    if (!this.#o.reachable()) return this.#look(1500)
    if (++this.#tries > TRIES) return this.#set('failed')
    const fresh = this.#tries > 2
    if (!this.#o.leads) this.#o.send({ k: 'again', fresh })
    else this.#do(() => (fresh || !this.#pc ? this.#begin() : this.#offer(true)))
    this.#look(NEXT_TRY)
  }

  /* Calidad */

  async #tuneAll() {
    for (const slot of SLOTS) {
      await this.#tune(slot)
      await this.#load(slot)
    }
  }

  /** Unos 0,1 bits por píxel: nítido con los codificadores de la tarjeta gráfica. */
  async #tune(slot: Slot) {
    const sender = this.#lanes[SLOTS.indexOf(slot)]?.sender
    const params = sender?.getParameters()
    const lane = params?.encodings?.[0]
    if (!sender || !params || !lane) return
    const want: RTCRtpEncodingParameters = {}
    if (slot === 'mic') Object.assign(want, { maxBitrate: 96_000, priority: 'high', networkPriority: 'high' })
    // Apagado cuando no hay nada que mandar: si no, el navegador le guarda su sitio y se lo quita a la cámara.
    if (slot === 'sound') Object.assign(want, { maxBitrate: 256_000, active: !!this.#o.tracks.sound })
    const { width = 1920, height = 1080, frameRate = 30 } = (kindOf(slot) === 'video' && this.#o.tracks[slot]?.getSettings()) || {}
    if (slot === 'cam') {
      // Mientras se comparte o sale un archivo grande, eso es lo importante: la cara va pequeña y gasta casi nada.
      const aside = !!this.#o.tracks.screen || this.#hauling
      const tight = !!this.#o.tracks.screen && (this.#fits ?? Infinity) < 1.5e6
      const tall = aside ? Math.min(this.#tall || 360, tight ? 180 : 360) : this.#tall
      const small = tall > 0 && tall <= 360
      const scale = tall ? Math.max(1, Math.min(width, height) / tall) : 1
      const fps = Math.min(frameRate, aside ? 15 : small ? 24 : 60)
      const bits = (width / scale) * (height / scale) * fps * 0.1
      want.scaleResolutionDownBy = scale
      want.maxFramerate = fps
      want.maxBitrate = aside ? (tight ? 9e4 : 2.5e5) : Math.round(Math.min(16e6, Math.max(small ? 5e5 : 2.5e6, bits)))
      want.priority = aside ? 'very-low' : 'low'
    }
    if (slot === 'screen') {
      const text = this.#o.tracks.screen?.contentHint !== 'motion' && !this.#lively
      // WebKit comprime con el procesador, y con más de 1440p no todos dan abasto.
      const able = this.#tired > 1 ? 1080 : WEBKIT ? 1440 : Infinity
      const most = Math.min(this.#o.most(), able, Math.max(720, this.#show))
      const step = this.#ladder.pick({ width, height, fps: frameRate, text, most }, this.#fits)
      const scale = Math.max(1, Math.min(width, height) / step.tall)
      want.scaleResolutionDownBy = scale
      want.maxFramerate = step.fps
      want.maxBitrate = Math.round(Math.min(20e6, Math.max(4e6, (width / scale) * (height / scale) * step.fps * 0.1)))
      want.priority = 'high'
      // Sin esto, el navegador la encoge en cuanto falta sitio.
      ;(params as { degradationPreference?: string }).degradationPreference = 'maintain-resolution'
      this.#dense = this.#tired < 2 && (this.#fits ?? Infinity) < (this.#dense ? 12e6 : 8e6)
    }
    this.#wants.set(slot, want.maxBitrate ?? 0)
    const coded = lane as { codec?: RTCRtpCodec }
    const known = (mime: string) => params.codecs.find(c => c.mimeType === mime) as RTCRtpCodec | undefined
    const plain = this.#o.plain() || (this.#jams.get(slot) ?? 0) > 1
    // Con poca conexión, el mismo texto ocupa la mitad con VP9. Si sobra, H.264, que lo hace la tarjeta gráfica.
    const codec = kindOf(slot) !== 'video' ? undefined : slot === 'screen' && this.#dense && known(DENSE) ? known(DENSE) : plain ? PLAIN : known('video/H264')
    const special = !!codec && codec.mimeType !== 'video/H264'
    const change =
      special || (slot === 'screen' && codec && !WEBKIT) ? coded.codec?.mimeType !== codec?.mimeType : !!coded.codec && coded.codec.mimeType !== 'video/H264'
    if (!change && Object.entries(want).every(([k, v]) => lane[k as keyof RTCRtpEncodingParameters] === v)) return
    Object.assign(lane, want)
    // Hay que decirlo con todas las letras: sin códec, Chrome sigue con el que llevaba.
    if (change) coded.codec = codec
    await sender.setParameters(params).catch(e => console.warn('calidad', slot, e))
  }

  /**
   * El codificador por hardware a veces se queda mudo sin dar error: se nota en que no sale imagen.
   * La primera vez se reabre la cámara; si no basta, se codifica por software.
   */
  #unstick(stats: any[]) {
    const now = performance.now()
    for (const slot of ['cam', 'screen'] as const) {
      const lane = this.#lanes[SLOTS.indexOf(slot)]
      const track = lane?.sender.track
      if (!lane || !track || track.muted) {
        this.#flow.delete(slot)
        continue
      }
      const sent = stats.find(s => s.type === 'outbound-rtp' && s.kind === 'video' && s.mid === lane.mid)?.framesSent ?? 0
      const was = this.#flow.get(slot)
      if (was?.track !== track || sent !== was.sent) {
        this.#flow.set(slot, { track, sent, at: now, moved: was?.track === track })
        continue
      }
      // Una pantalla quieta no manda nada y es normal. Una cámara siempre manda.
      if (now - was.at < STUCK || (slot === 'screen' && was.moved)) continue
      const jams = Math.max(slot === 'screen' ? 2 : 1, (this.#jams.get(slot) ?? 0) + 1)
      if (jams > 2) continue
      this.#jams.set(slot, jams)
      was.at = now
      if (jams === 1) this.#o.onStuck()
      else this.#do(() => this.#tune(slot))
    }
  }

  /** Imágenes de la cámara que han llegado hasta aquí. Nada, si no se está mandando o el navegador no lo dice. */
  async framesIn(): Promise<number | undefined> {
    const sender = this.#lanes[SLOTS.indexOf('cam')]?.sender
    if (this.state !== 'live' || !sender?.track) return
    for (const s of ((await sender.getStats()) as unknown as Map<string, any>).values()) if (s.type === 'media-source') return s.frames
  }

  /** Lo justo para saber si un archivo le está quitando sitio a la llamada. */
  async headroom(): Promise<Headroom | null> {
    const pc = this.#pc
    if (!pc || this.state !== 'live') return null
    const { pair, total } = await statsOf(pc)
    const [at, bytes, was] = [performance.now(), total('outbound-rtp', 'bytesSent'), this.#sent]
    if (at - was.at > 100) this.#sent = { at, bytes, rate: bytes >= was.bytes ? ((bytes - was.bytes) * 8000) / (at - was.at) : 0 }
    const sends = this.#sent.rate
    const wants = SLOTS.reduce((n, slot) => n + ((this.#o.tracks[slot] && this.#wants.get(slot)) || 0), 0)
    return { fits: pair?.availableOutgoingBitrate, wants, sends }
  }

  /** Mira cómo sale mi pantalla, para decidir con cuál y cómo se manda. */
  #watch(mine: any) {
    const now = { at: performance.now(), frames: mine?.framesSent ?? 0, bytes: mine?.bytesSent ?? 0 }
    const was = this.#shown
    this.#shown = now
    const seconds = (now.at - was.at) / 1000
    if (!this.#o.tracks.screen) this.#lively = false
    if (!this.#o.tracks.screen || !was.frames || now.frames < was.frames || seconds > 5) return
    const [fps, rate] = [(now.frames - was.frames) / seconds, ((now.bytes - was.bytes) * 8) / seconds]
    // Este ordenador no da abasto: que lo haga la tarjeta gráfica o, si no puede ser, más pequeña.
    const effort = mine.totalEncodeTime && WEBKIT ? (mine.totalEncodeTime / mine.framesEncoded) * (mine.framesPerSecond ?? 0) : 0
    if (this.#tired < 2) this.#tired = mine.qualityLimitationReason === 'cpu' || effort > 0.8 ? this.#tired + 1 : 0
    // Pocas imágenes y muchos datos: no cabe. Pocas y casi sin datos: está quieta.
    const fits = this.#fits ?? 0
    const turn = this.#lively ? rate < 0.1 * fits : fps < 10 && rate > 0.3 * fits && fits > 0
    this.#flips = turn ? this.#flips + 1 : 0
    if (this.#flips < (this.#lively ? 3 : 2)) return
    this.#flips = 0
    this.#lively = !this.#lively
  }

  async numbers(): Promise<Numbers | null> {
    const pc = this.#pc
    if (!pc || this.state !== 'live') return null
    const { stats, byId, pair, total } = await statsOf(pc)
    this.#unstick(stats)
    this.#fits = pair?.availableOutgoingBitrate
    const mine = stats.find(s => s.type === 'outbound-rtp' && s.mid && s.mid === this.#lanes[SLOTS.indexOf('screen')]?.mid)
    this.#watch(mine)
    const picture = (slot: Slot): Picture | null => {
      const lane = this.#lanes[SLOTS.indexOf(slot)]
      const s = stats.find(s => s.type === 'inbound-rtp' && s.kind === 'video' && (s.mid ?? null) === lane?.mid)
      return s?.frameWidth ? { w: s.frameWidth, h: s.frameHeight, fps: Math.round(s.framesPerSecond ?? 0) } : null
    }
    const now = {
      at: performance.now(),
      down: total('inbound-rtp', 'bytesReceived'),
      up: total('outbound-rtp', 'bytesSent'),
      lost: total('inbound-rtp', 'packetsLost'),
      got: total('inbound-rtp', 'packetsReceived'),
    }
    const was = this.#before
    this.#before = now
    const seconds = (now.at - was.at) / 1000
    const rate = (a: number, b: number) => (was.at && a >= b ? ((a - b) * 8) / 1e6 / seconds : 0)
    const [lost, got] = [Math.max(0, now.lost - was.lost), Math.max(0, now.got - was.got)]
    return {
      cam: picture('cam'),
      screen: picture('screen'),
      sent: this.#o.tracks.screen && mine?.frameHeight ? { w: mine.frameWidth, h: mine.frameHeight, fps: Math.round(mine.framesPerSecond ?? 0) } : null,
      down: rate(now.down, was.down),
      up: rate(now.up, was.up),
      ms: Math.round((pair?.currentRoundTripTime ?? 0) * 1000),
      loss: was.at && lost + got ? lost / (lost + got) : 0,
      relayed: [pair?.localCandidateId, pair?.remoteCandidateId].some(id => byId.get(id)?.candidateType === 'relay'),
    }
  }
}

/** Los datos de una conexión, y el camino que está usando. */
async function statsOf(pc: RTCPeerConnection) {
  const stats = [...((await pc.getStats()) as unknown as Map<string, any>).values()]
  const byId = new Map(stats.map(s => [s.id, s]))
  const transport = stats.find(s => s.type === 'transport')
  const pair = byId.get(transport?.selectedCandidatePairId) ?? stats.find(s => s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded')
  const total = (type: string, field: string) => stats.reduce((n, s) => (s.type === type ? n + (s[field] ?? 0) : n), 0)
  return { stats, byId, pair, total }
}

/**
 * WebKit (la app de Mac, Safari y todo en el iPhone) se congela para siempre si se le cambia la calidad justo cuando crea
 * su primer codificador: él espera al hilo principal y el hilo principal, a él. Si antes se ha creado otro, aunque no se
 * use, ya no necesita a nadie. Se hace en cada conexión: con poca memoria, WebKit vuelve a empezar de cero.
 */
async function primed() {
  if (!WEBKIT || !('VideoEncoder' in window)) return
  const encoder = new VideoEncoder({ output() {}, error() {} })
  try {
    encoder.configure({ codec: 'avc1.42001f', width: 640, height: 360 })
    await Promise.race([encoder.flush(), new Promise(r => setTimeout(r, 1500))])
    encoder.close()
  } catch {
    // Este no sabe. Seguirá como siempre.
  }
}

/** El que mejor comprime una pantalla: reconoce letras y zonas que se repiten o se desplazan. */
const DENSE = 'video/VP9'
const WEBKIT = navigator.vendor.startsWith('Apple')

/** El códec que todos los navegadores saben codificar sin ayuda del hardware. */
const PLAIN: RTCRtpCodec = { mimeType: 'video/VP8', clockRate: 90_000 }

function kindOf(slot: Slot) {
  return slot === 'mic' || slot === 'sound' ? 'audio' : 'video'
}

/** Voz y cara van sincronizadas; pantalla y su sonido, también. */
function groups(): Record<Slot, MediaStream> {
  const face = new MediaStream()
  const show = new MediaStream()
  return { mic: face, cam: face, screen: show, sound: show }
}

/**
 * H.264 delante: es el que codifica por hardware casi cualquier equipo. Para la pantalla, VP9: WebKit manda siempre con el
 * primero de la lista, sin que se pueda cambiar después.
 */
function videoCodecs(screen: boolean) {
  const all = RTCRtpReceiver.getCapabilities?.('video')?.codecs ?? []
  const order = screen ? [DENSE, 'video/H264'] : ['video/H264']
  const first = order.flatMap(mime => all.filter(c => c.mimeType === mime))
  return first.length ? [...first, ...all.filter(c => !order.includes(c.mimeType))] : []
}

async function describe(pc: RTCPeerConnection, d: RTCSessionDescriptionInit) {
  try {
    await pc.setLocalDescription({ type: d.type, sdp: stereo(d.sdp!) })
  } catch {
    await pc.setLocalDescription(d)
  }
}

/** Sonido de la pantalla en estéreo. Va en los dos carriles de audio: comparten códec y han de ser iguales. */
function stereo(sdp: string) {
  const opus = sdp.match(/^a=rtpmap:(\d+) opus\/48000\/2/m)?.[1]
  return opus ? sdp.replace(new RegExp(`^a=fmtp:${opus} .*$`, 'gm'), l => (l.includes('stereo=1') ? l : `${l};stereo=1;sprop-stereo=1`)) : sdp
}

const addressOf = (candidate: string) => candidate.split(' ')[4] ?? ''

/** Los navegadores empiezan a 300 kb/s y tardan medio minuto en subir a 1080p. Con esto, dos segundos. */
function eager(sdp: string) {
  // El mínimo es la voz y una cara pequeña. Sin él, un atasco de un instante, como el de un archivo que arranca, le hace creer
  // que no cabe nada, y la cara se queda parada hasta diez segundos.
  const start = 'x-google-start-bitrate=4000;x-google-min-bitrate=350'
  return sdp
    .split(/(?=^m=)/m)
    .map(part => {
      if (!part.startsWith('m=video')) return part
      for (const [, id] of part.matchAll(/^a=rtpmap:(\d+) (?:H264|H265|VP8|VP9|AV1)\/90000/gm)) {
        const params = new RegExp(`^a=fmtp:${id} .*$`, 'm')
        part = params.test(part)
          ? part.replace(params, l => `${l};${start}`)
          : part.replace(new RegExp(`^a=rtpmap:${id} .*$`, 'm'), l => `${l}\r\na=fmtp:${id} ${start}`)
      }
      return part
    })
    .join('')
}
