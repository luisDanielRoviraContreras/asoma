let context: AudioContext | undefined

/** Un solo motor de sonido para los avisos y para medir el micrófono. */
export function audio(): AudioContext {
  if (!context) {
    context = new AudioContext()
    // Los navegadores lo dejan dormido hasta el primer toque.
    const wake = () => void context?.resume()
    for (const e of ['pointerdown', 'keydown', 'touchend']) addEventListener(e, wake, { passive: true })
  }
  return context
}

const TUNES = {
  joined: [523, 784],
  knock: [784, 784, 1046],
  left: [587, 392],
  message: [1046],
  mute: [440],
  unmute: [660],
  test: [523, 659, 784],
}

/** Una nota de marimba: cuándo, en segundos, qué tono, cuánto de fuerte y cuánto dura. */
type Note = [at: number, hz: number, level: number, long: number]
const [E4, B4, E5, FS5, GS5, B5, E6] = [329.63, 493.88, 659.26, 739.99, 830.61, 987.77, 1318.51]

/** Las llamadas entre compañeros. Lo que suena al llamar se queda en el aire, y contestar lo resuelve. */
const MELODIES = {
  /** Me llaman, y se repite. */
  ring: [
    [0, B4, 0.7, 0.9],
    [0.15, E5, 0.8, 0.9],
    [0.3, GS5, 0.9, 1],
    [0.6, B5, 1, 1.3],
    [0.9, FS5, 0.8, 1.6],
  ],
  /** Llamo yo: lo mismo, más bajo y más corto. */
  dial: [
    [0, E4, 0.5, 0.9],
    [0.22, B4, 0.42, 1.2],
  ],
  /** Se ha contestado. Lo oyen los dos. */
  answer: [
    [0, GS5, 0.55, 0.8],
    [0.11, B5, 0.6, 0.9],
    [0.22, E5, 0.4, 1.6],
    [0.22, E6, 0.65, 1.6],
  ],
} satisfies Record<string, Note[]>
type Melody = keyof typeof MELODIES

/** Escribe una melodía en `out`. Cada nota lleva su golpe de madera, que se apaga enseguida, y un eco flojo que da aire. */
export function compose(ctx: BaseAudioContext, out: AudioNode, melody: Melody, from: number) {
  for (const [at, hz, level, long] of MELODIES[melody] as Note[])
    for (const [late, echo] of [[0, 1], [0.19, 0.16]] as const)
      for (const [times, share, lasts] of [[1, 1, long], [2, 0.12, long * 0.5], [3.95, 0.2, 0.09]] as const) {
        const start = from + at + late
        const tone = ctx.createOscillator()
        const gain = ctx.createGain()
        tone.frequency.value = hz * times
        gain.gain.setValueAtTime(0, start)
        gain.gain.linearRampToValueAtTime(0.2 * level * echo * share, start + 0.006)
        gain.gain.exponentialRampToValueAtTime(0.0001, start + lasts)
        tone.connect(gain).connect(out)
        tone.start(start)
        tone.stop(start + lasts + 0.02)
      }
}

async function awake() {
  const ctx = audio()
  if (ctx.state !== 'running') await Promise.race([ctx.resume(), new Promise(r => setTimeout(r, 200))])
  return ctx.state === 'running' ? ctx : null
}

/** Suena una y otra vez, hasta llamar a lo que devuelve: entonces se corta suave, sin dejar notas sobre la voz. */
export function repeat(melody: Melody, every = 3000) {
  let [out, times, over]: [GainNode | null, number, boolean] = [null, 0, false]
  const once = async () => {
    const ctx = await awake()
    if (!ctx || over) return
    if (!out) (out = ctx.createGain()).connect(ctx.destination)
    // Las dos primeras, más bajas: avisa sin asustar.
    out.gain.setValueAtTime([0.45, 0.7][times++] ?? 1, ctx.currentTime)
    compose(ctx, out, melody, ctx.currentTime + 0.02)
  }
  void once()
  const timer = setInterval(once, every)
  return () => {
    over = true
    clearInterval(timer)
    out?.gain.setTargetAtTime(0, out.context.currentTime, 0.025)
    setTimeout(() => out?.disconnect(), 300)
  }
}

let answered = -Infinity
/** Se ha contestado. */
export async function answer() {
  answered = performance.now()
  const ctx = await awake()
  if (ctx) compose(ctx, ctx.destination, 'answer', ctx.currentTime + 0.05)
}

/** Avisos cortos y suaves. Con `speaker`, suena por ese altavoz. */
export async function play(tune: keyof typeof TUNES, speaker?: string) {
  // Quien acaba de contestar entra un momento después: ya ha sonado lo suyo.
  if (tune === 'joined' && performance.now() - answered < 8000) return
  const ctx = await awake()
  if (!ctx) return

  let out: AudioNode = ctx.destination
  if (speaker !== undefined) {
    const stream = ctx.createMediaStreamDestination()
    const el = new Audio()
    el.srcObject = stream.stream
    await el.setSinkId?.(speaker).catch(() => {})
    await el.play().catch(() => {})
    out = stream
    setTimeout(() => (el.srcObject = null), 2000)
  }
  const volume = tune === 'test' ? 0.2 : 0.07
  TUNES[tune].forEach((hz, i) => {
    const at = ctx.currentTime + 0.02 + i * 0.11
    const tone = ctx.createOscillator()
    const gain = ctx.createGain()
    tone.type = 'sine'
    tone.frequency.value = hz
    gain.gain.setValueAtTime(0, at)
    gain.gain.linearRampToValueAtTime(volume, at + 0.012)
    gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.32)
    tone.connect(gain).connect(out)
    tone.start(at)
    tone.stop(at + 0.34)
  })
}
