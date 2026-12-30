import { headrooms } from './call'

/**
 * A qué ritmo sale un archivo sin estropear la llamada.
 *
 * La voz y la imagen se apartan en cuanto notan cola en la conexión. Un archivo que solo mire la cola se lo acaba quedando
 * todo: con 10 Mb/s de subida, la imagen se paraba. Por eso mira cómo le va a la llamada. Mientras tenga lo que necesita, el
 * archivo va a más y usa lo que sobra. En cuanto le falta, afloja y la deja recuperarse. Y si no hay para los dos, un tercio
 * es del archivo.
 */
export class Pace {
  /** Bytes por segundo que puede mandar. */
  rate = LEAST
  /** Los que han llegado de verdad en el último repaso. */
  #real = 0
  #landed = 0
  /** Por el camino, sin saber aún si han llegado. */
  #flying = 0
  #next = 0
  /** Lo que tarda un trozo cuando no hay cola, lo que han tardado los últimos y cuándo se notó cola. */
  #base = Infinity
  #lately: { at: number; took: number }[] = []
  #fresh = 0
  #queued = 0
  /** El ritmo que se sabe que fue demasiado, y los segundos que lleva subiendo desde entonces. */
  #top = Infinity
  #climbed = 0
  /** La última vez que hubo que aflojar, y a qué ritmo. */
  #eased = 0
  #doubt = 0

  /**
   * Trozos pequeños si va despacio: uno grande taparía el paso a la voz, y con más trozos se nota antes la cola. Como mucho,
   * lo que admite cualquier navegador: 64 KB con sus señas.
   */
  get size() {
    return Math.round(Math.min(65_000, Math.max(1024, this.rate / 100)))
  }

  /** Milisegundos que faltan para que toque mandar otro. Infinity: cuando llegue alguno de los que van por el camino. */
  wait() {
    // Por el camino, solo un poco más de lo que está llegando. Si se suelta mucho de golpe y el router lo tira, la tubería tarda
    // medio minuto en levantar cabeza.
    const base = this.#base < 2000 ? this.#base : 150
    const most = this.#real ? this.#real * Math.max(1.6 * base, base + CALM) : this.rate * (base + 6 * CALM)
    if (this.#flying && this.#flying + this.size > Math.max(most / 1000, 4 * this.size)) return Infinity
    return Math.max(0, this.#next - performance.now())
  }

  sent(bytes: number) {
    this.#flying += bytes
    // Si el ordenador se ha entretenido, se recupera un poco, sin soltarlo todo de golpe.
    this.#next = Math.max(this.#next, performance.now() - 50) + (bytes / this.rate) * 1000
  }

  /** Ha llegado un trozo. `clean`: salió sin esperar a nadie, así que lo que ha tardado es lo que tarda la red. */
  arrived(bytes: number, took: number, clean: boolean) {
    this.#flying -= bytes
    this.#landed += bytes
    if (!clean) return
    this.#fresh++
    const now = performance.now()
    this.#base = Math.min(this.#base, took)
    this.#lately = [...this.#lately, { at: now, took }].filter((l, i, all) => now - l.at < 60 || i > all.length - 5)
    if (this.#queue() > CALM / 2) this.#queued = now
    if (this.#queue() > CALM && now - this.#eased > Math.max(300, took * 1.5)) this.#ease()
  }

  begin(rate: number) {
    this.rate = within(Math.max(rate, this.#top < Infinity ? this.#top / 2 : 0))
    this.#lately = []
    this.#landed = this.#real = this.#climbed = this.#doubt = 0
  }

  look(call: Health, seconds: number, share: number) {
    const came = this.#landed / seconds
    this.#landed = 0
    this.#real = Math.max(came, (this.#real + came) / 2)
    // Por si ha cambiado de red: lo normal puede ser ahora otra cosa.
    this.#base += seconds
    const least = Math.max(LEAST, share)
    const [calm, queued] = [performance.now() - this.#eased, performance.now() - this.#queued]
    // La llamada también se aprieta por cosas que no tienen que ver con el archivo. Si no hay cola, no es él.
    if (call.falls && queued < 800 && this.rate > least / 2) this.#ease(true)
    else if (this.rate < least ? calm > 5000 || !call.short : !call.short && (!call.quiet || calm > 10_000)) this.#climb(seconds)
  }

  /** Milisegundos de cola. Cuenta el trozo que menos la ha notado: los demás pueden venir de que la página iba apurada. */
  #queue() {
    return this.#lately.length ? Math.min(...this.#lately.map(l => l.took)) - this.#base : 0
  }

  #climb(seconds: number) {
    // Si no gasta ni lo que ya puede, no le hace falta más. Y a ciegas no se sube.
    if (this.#real < this.rate * 0.4 || this.#fresh < 4 || this.#queue() > CALM / 2) return
    this.#fresh = 0
    if (this.#top === Infinity) return void (this.rate = within(this.rate * 1.35))
    // Con tiento cerca del ritmo que fue demasiado, y deprisa otra vez si resulta que ya cabe más. Cada vez que se pasa, la
    // imagen tarda veinte segundos en recuperarse: más vale que sean pocas.
    this.#climbed += seconds
    this.rate = within(this.#top * (1 + ((this.#climbed - 10) / 15.9) ** 3))
  }

  /**
   * Afloja. Si a la llamada le falta sitio (`sure`), o si ya había pasado a un ritmo parecido, es que no cabe más. Si no,
   * puede haber sido que el ordenador iba apurado: se sigue subiendo como si nada.
   */
  #ease(sure = false) {
    const now = performance.now()
    // Si se acaba de aflojar por la cola, lo que fue demasiado es lo de antes.
    const much = sure && now - this.#eased < 800 && this.#doubt ? this.#doubt : this.#real ? Math.min(this.rate, this.#real * 1.1) : this.rate
    if (sure || Math.abs(much / this.#doubt - 1) < 0.3) {
      this.#top = much
      this.#climbed = 0
      this.rate = within(Math.min(this.rate, much * 0.75))
    } else this.rate = within(much * 0.85)
    this.#doubt = much
    this.#eased = now
  }
}

/** Bytes por segundo: con menos no llegaría nunca, y más no da ninguna red de casa. */
const [LEAST, MOST] = [20_000, 125_000_000]
const within = (rate: number) => Math.min(MOST, Math.max(LEAST, rate))
/** Milisegundos de cola que puede hacer un archivo. Con más, la imagen se aparta y la voz llega tarde. */
const CALM = 25
/** Cada cuánto se mira cómo le va a la llamada. */
const LOOK = 250

interface Health {
  /** Le falta sitio. */
  short: boolean
  /** Acaba de tener que apretarse. */
  falls: boolean
  /** Le cabe poco, pero manda aún menos: o la pantalla está quieta, o le falta tanto que se ha parado. */
  quiet: boolean
  /** Bits por segundo que manda, y con cuántos se puede empezar: la mitad de los que se sabe que quedan libres. */
  sends: number
  free: number
}

/** Lo mejor que ha ido la conexión con cada quien desde que empezó a salir un archivo, y cómo iba hace un momento. */
const known = new Map<string, { best: number; last: number }>()

export async function health(): Promise<Health> {
  const all = await headrooms()
  let [short, falls, quiet] = [false, false, false]
  for (const { id, fits, wants, sends } of all) {
    const { best, last } = known.get(id) ?? { best: 0, last: sends }
    // Sin saber cuánto cabe, vale lo que manda. Como sube y baja con lo que se ve, se mira la media y solo cuenta una buena caída.
    const room = fits ?? last * 0.8 + sends * 0.2
    known.set(id, { best: Math.max(best, room), last: room })
    // Hace falta algo más de lo que se quiere mandar: cada paquete lleva sus señas.
    if (room > (fits ? 0.9 : 0.6) * Math.min(1.2 * wants, best)) continue
    if (sends < 0.6 * room) quiet = true
    else short = true
    if (room < 0.97 * last) falls = true
  }
  const sum = (of: (h: (typeof all)[number]) => number) => all.reduce((n, h) => n + of(h), 0)
  return { short, falls, quiet, sends: sum(h => h.sends), free: sum(h => (h.fits ? Math.max(h.fits - h.sends, h.fits / 4) : h.sends / 4)) / 2 / (all.length || 1) }
}

const running = new Set<Pace>()
let looking = false
let rested = 0

/** Va a salir algo. Se mira primero cómo está la conexión sin archivos. */
export async function start(pace: Pace) {
  if (running.has(pace)) return
  running.add(pace)
  if (running.size === 1 && performance.now() - rested > 30_000) known.clear()
  const call = await health()
  pace.begin(call.free / 8 / running.size)
  if (!looking) keepLooking(performance.now())
}

export function rest(pace: Pace) {
  if (running.delete(pace) && !running.size) rested = performance.now()
}

function keepLooking(since: number) {
  looking = true
  setTimeout(async () => {
    if (!running.size) return void (looking = false)
    const call = await health()
    const now = performance.now()
    for (const pace of running) pace.look(call, (now - since) / 1000, call.sends / 8 / 2 / running.size)
    keepLooking(now)
  }, LOOK)
}
