import { shallowReactive } from 'vue'
import { media, micLevel, settle, wake } from './media'
import { prefs } from './prefs'

/** Probar el micro y la conexión antes de entrar: se graba un momento, se vuelve a oír y se mide lo que sube. */

const LISTENS = 4000
const SPEED = 'https://speed.cloudflare.com'

type Verdict = 'good' | 'poor' | 'bad'
export const check = shallowReactive({
  open: false,
  step: '' as '' | 'listening' | 'measuring',
  mic: null as { how: Verdict; text: string } | null,
  net: null as { how: Verdict; text: string } | null,
  /** Lo grabado, para oírse. No sale de aquí y se borra al cerrar. */
  voice: '',
  playing: false,
})

let turn = 0
let stop = new AbortController()
const player = new Audio()
player.onended = player.onpause = () => (check.playing = false)

export function openCheck() {
  Object.assign(check, { open: true, mic: null, net: null })
  void wake()
}

export function closeCheck() {
  turn++
  stop.abort()
  player.pause()
  if (check.voice) URL.revokeObjectURL(check.voice)
  Object.assign(check, { open: false, step: '', voice: '' })
}

/** `net`: también la conexión. En plena llamada no: le quitaría sitio. */
export async function runCheck(net: boolean) {
  const mine = ++turn
  stop.abort()
  stop = new AbortController()
  player.pause()
  Object.assign(check, { step: 'listening', mic: null, net: null })
  media.micOn = true
  await wake()
  await settle()
  const mic = await listen()
  if (mine !== turn) return
  check.mic = mic
  if (check.voice) void hearMe()
  if (net) {
    check.step = 'measuring'
    const result = await measure(stop.signal)
    if (mine !== turn) return
    check.net = result
  }
  check.step = ''
}

async function listen(): Promise<{ how: Verdict; text: string }> {
  if (check.voice) URL.revokeObjectURL(check.voice)
  check.voice = ''
  const track = media.voice ?? media.mic
  if (!track) return { how: 'bad', text: media.micTrouble === 'denied' ? 'No hay permiso para usar el micro.' : 'No se encuentra ningún micro.' }
  const parts: Blob[] = []
  let recorder: MediaRecorder | null = null
  const copy = track.clone()
  try {
    recorder = new MediaRecorder(new MediaStream([copy]))
    recorder.ondataavailable = e => parts.push(e.data)
    recorder.start()
  } catch {
    // Sin grabar se mide igual.
  }
  const mine = turn
  let [top, loud] = [0, 0]
  for (const until = performance.now() + LISTENS; performance.now() < until && mine === turn; ) {
    const level = micLevel()
    top = Math.max(top, level)
    if (level > 0.42) loud++
    await new Promise(r => setTimeout(r, 50))
  }
  if (recorder) {
    const done = new Promise(r => (recorder.onstop = r))
    recorder.stop()
    await Promise.race([done, new Promise(r => setTimeout(r, 1000))])
  }
  copy.stop()
  if (mine === turn && parts.length && top > 0.15) check.voice = URL.createObjectURL(new Blob(parts, { type: recorder!.mimeType }))
  if (loud > 3) return { how: 'good', text: 'Se te oye bien.' }
  if (top > 0.22) return { how: 'poor', text: 'Se te oye bajo. Habla más cerca del micro.' }
  return { how: 'bad', text: 'No se oye nada. Prueba con otro micro.' }
}

export async function hearMe() {
  if (check.playing) return player.pause()
  player.src = check.voice
  await (player as HTMLAudioElement & { setSinkId?(id: string): Promise<void> }).setSinkId?.(prefs.speaker).catch(() => {})
  await player.play().then(
    () => (check.playing = true),
    () => {},
  )
}

/** Manda datos inventados unos segundos y mira cuántos salen. */
async function measure(signal: AbortSignal): Promise<{ how: Verdict; text: string }> {
  const ask = (path: string, body?: Uint8Array<ArrayBuffer>) => fetch(`${SPEED}/${path}`, { method: body ? 'POST' : 'GET', body, signal, cache: 'no-store' }).then(r => (r.ok ? r.arrayBuffer() : Promise.reject(r.status)))
  try {
    let ms = Infinity
    for (let i = 0; i < 5; i++) {
      const at = performance.now()
      await ask('__down?bytes=0')
      ms = Math.min(ms, performance.now() - at)
    }
    const piece = new Uint8Array(500_000)
    for (let at = 0; at < piece.length; at += 65_536) crypto.getRandomValues(piece.subarray(at, at + 65_536))
    // La primera solo coge carrerilla.
    await ask('__up', piece.slice(0, 100_000))
    const began = performance.now()
    let [bytes, last] = [0, began]
    const lane = async () => {
      while (performance.now() - began < 3500) {
        await ask('__up', piece)
        bytes += piece.length
        last = performance.now()
      }
    }
    await Promise.all([lane(), lane(), lane()])
    return judge((bytes * 8) / 1000 / (last - began), ms)
  } catch {
    return { how: 'bad', text: 'No se ha podido medir. Mira si tienes internet.' }
  }
}

/** `up`: megabits por segundo que suben. Cada persona se lleva unos 6 a 1080p. */
export function judge(up: number, ms: number): { how: Verdict; text: string } {
  const speed = `Subes ${up < 10 ? up.toFixed(1).replace('.', ',') : Math.round(up)} Mb/s`
  if (ms > 250) return { how: 'poor', text: `${speed}, pero todo llega con retraso. Acércate al wifi.` }
  if (up >= 18) return { how: 'good', text: `${speed}: 1080p aunque seáis cuatro.` }
  if (up >= 6) return { how: 'good', text: `${speed}: 1080p con una persona. Con más, baja un poco.` }
  if (up >= 2) return { how: 'poor', text: `${speed}: va justo. Te verán en HD, no en 1080p.` }
  return { how: 'bad', text: `${speed}: muy poco. Acércate al wifi o usa cable.` }
}
