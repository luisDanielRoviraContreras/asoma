import { reactive, watch } from 'vue'
import { call } from './call'
import { desktop, mac, reveal, save, type Saving } from './desk'
import { paintHands, paintInk } from './ink'
import { media } from './media'
import { notify } from './notice'
import { prefs } from './prefs'
import { audio } from './sounds'
import { arrange, visible, type Place } from './stage'
import { listed } from './text'

/**
 * Grabar la llamada. Lo hace la app de quien la crea: pinta en un lienzo de 1080p a todos los que están y lo que se
 * comparta, mezcla las voces, y el vídeo va directo a Descargas según sale. Los demás ven que se está grabando.
 */
export const recording = reactive({ since: 0, starting: false })

const TYPE = ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4', 'video/webm'].find(t => globalThis.MediaRecorder?.isTypeSupported(t))
export const canRecord = desktop && !!TYPE

/** Se reparte como en una ventana de 1280 × 720 y se pinta a 1080p: así los nombres salen a un tamaño que se lee. */
const [WIDTH, HEIGHT, ZOOM, EDGE] = [1920, 1080, 1.5, 10]

interface Source {
  name: string
  track: MediaStreamTrack | null | undefined
  screen?: string
}

/** Todo lo que hay que pintar ahora. */
function sources() {
  const out = new Map<string, Source>()
  for (const o of call.others) {
    out.set(o.id, { name: o.name, track: o.media.cam ? o.cam?.getVideoTracks()[0] : null })
    if (o.media.screen) out.set(`${o.id}/screen`, { name: `Pantalla de ${o.name}`, track: o.screen?.getVideoTracks()[0], screen: o.id })
  }
  if (media.screen) out.set('me/screen', { name: `Pantalla de ${prefs.name}`, track: media.screen, screen: call.me?.id })
  out.set('me', { name: prefs.name, track: media.cam })
  return out
}
/** Lo último que alguien se ha puesto a compartir. */
let shown: string[] = []
function latest(keys: string[]) {
  const screens = keys.filter(k => k.endsWith('/screen'))
  shown = [...shown.filter(k => screens.includes(k)), ...screens.filter(k => !shown.includes(k))]
  return shown.at(-1) ?? null
}

/* La imagen */

/** Cada imagen necesita un vídeo del que copiarla. Los de la página no valen: se quitan y se ponen. */
const videos = new Map<string, HTMLVideoElement>()
function videoOf(key: string, track: MediaStreamTrack | null | undefined) {
  let video = videos.get(key)
  if (!track) {
    if (video) video.srcObject = null
    videos.delete(key)
    return null
  }
  if ((video?.srcObject as MediaStream | undefined)?.getVideoTracks()[0] !== track) {
    if (video) video.srcObject = null
    video = Object.assign(document.createElement('video'), { muted: true, playsInline: true, srcObject: new MediaStream([track]) })
    void video.play().catch(() => {})
    videos.set(key, video)
  }
  return video && video.videoWidth > 2 && video.readyState > 1 ? video : null
}

function paint(c: CanvasRenderingContext2D) {
  const all = sources()
  for (const key of videos.keys()) if (!all.has(key)) videoOf(key, null)
  const pictures = new Map([...all].map(([key, s]) => [key, videoOf(key, s.track)]))
  // Una pantalla sale cuando ya hay algo que enseñar de ella.
  for (const [key, s] of all) if (s.screen !== undefined && !pictures.get(key)) all.delete(key)
  const shapes = Object.fromEntries([...pictures].flatMap(([key, v]) => (v ? [[key, v.videoWidth / v.videoHeight]] : [])))
  const keys = [...all.keys()]
  const places = arrange({
    w: WIDTH / ZOOM - 2 * EDGE,
    h: HEIGHT / ZOOM - 2 * EDGE,
    others: keys.filter(k => k !== 'me'),
    sharing: false,
    focus: latest(keys),
    shapes,
    panel: false,
    panelHeight: 0,
    corner: 'br',
    bare: true,
    even: true,
  })
  c.setTransform(1, 0, 0, 1, 0, 0)
  c.fillStyle = '#0b0b0c'
  c.fillRect(0, 0, WIDTH, HEIGHT)
  c.setTransform(ZOOM, 0, 0, ZOOM, EDGE * ZOOM, EDGE * ZOOM)
  for (const [key, source] of all) if (places[key]) tile(c, places[key], source, pictures.get(key) ?? null)
}

const font = (size: number, weight: number) => `${weight} ${size}px 'Geist Variable', system-ui, sans-serif`

function tile(c: CanvasRenderingContext2D, p: Place, { name, screen }: Source, video: HTMLVideoElement | null) {
  c.save()
  c.beginPath()
  c.roundRect(p.x, p.y, p.w, p.h, screen ? 8 : 16)
  c.clip()
  c.fillStyle = screen ? '#000' : '#17171a'
  c.fillRect(p.x, p.y, p.w, p.h)
  if (video) {
    const [vw, vh] = [video.videoWidth, video.videoHeight]
    // Una pantalla se ve entera; una cara llena su marco, salvo que así se perdiera más de la mitad.
    const whole = screen || visible(vw / vh, p) < 0.5
    const scale = (whole ? Math.min : Math.max)(p.w / vw, p.h / vh)
    const [w, h] = [vw * scale, vh * scale]
    const box = { x: p.x + (p.w - w) / 2, y: p.y + (p.h - h) / 2, w, h }
    c.drawImage(video, box.x, box.y, w, h)
    if (screen) {
      paintInk(c, screen, box, 1)
      paintHands(c, screen, box)
    }
  } else {
    c.fillStyle = '#fff'
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    c.font = font(Math.min(p.w, p.h) * 0.2, 600)
    c.fillText((name.trim()[0] ?? '').toUpperCase(), p.x + p.w / 2, p.y + p.h / 2)
  }
  c.font = font(13, 560)
  c.textAlign = 'left'
  c.textBaseline = 'middle'
  const wide = Math.min(c.measureText(name).width, p.w - 44)
  c.fillStyle = 'rgb(0 0 0 / 0.55)'
  c.beginPath()
  c.roundRect(p.x + 10, p.y + p.h - 36, wide + 20, 26, 13)
  c.fill()
  c.fillStyle = '#fff'
  c.fillText(name, p.x + 20, p.y + p.h - 22.5, wide)
  c.restore()
}

/* El sonido */

/** Junta las voces de todos y lo que suene en lo que se comparta. `wire` se repite: alguien puede entrar o cambiar de micro. */
function mixer() {
  const context = audio()
  const out = context.createMediaStreamDestination()
  const wires = new Map<MediaStreamTrack, MediaStreamAudioSourceNode>()
  function wire() {
    const tracks = [media.voice ?? media.mic, media.sound, ...call.others.flatMap(o => [o.voice?.getAudioTracks()[0], o.sound?.getAudioTracks()[0]])]
    for (const [track, node] of wires) if (!tracks.includes(track)) (node.disconnect(), wires.delete(track))
    for (const track of tracks) {
      if (!track || wires.has(track)) continue
      const node = context.createMediaStreamSource(new MediaStream([track]))
      node.connect(out)
      wires.set(track, node)
    }
  }
  return { track: out.stream.getAudioTracks()[0]!, wire, close: () => wires.forEach(node => node.disconnect()) }
}

/* Empezar y parar */

let going: { stop(): Promise<void>; done: Promise<unknown> } | null = null

export async function record() {
  if (recording.since || recording.starting || call.phase !== 'in' || !TYPE) return
  recording.starting = true
  try {
    const names = call.others.map(o => o.name)
    const when = new Date().toLocaleString('es', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }).replace(':', '.')
    const saving = await save(`Llamada${names.length ? ` con ${listed(names)}` : ''} (${when}).${TYPE.startsWith('video/mp4') ? 'mp4' : 'webm'}`, true)
    try {
      // Mientras se preparaba el archivo se puede haber colgado.
      if (call.phase !== 'in') return saving.stop()
      going = start(saving, TYPE)
    } catch (e) {
      saving.stop()
      throw e
    }
    recording.since = Date.now()
    media.rec = true
    notify('Grabando. Los demás ven que estás grabando.', 4000)
  } catch (e) {
    notify(`No se ha podido grabar: ${e}`, 6000)
  } finally {
    recording.starting = false
  }
}

function start(saving: Saving, mimeType: string) {
  const canvas = Object.assign(document.createElement('canvas'), { width: WIDTH, height: HEIGHT })
  const c = canvas.getContext('2d', { alpha: false })!
  const sound = mixer()
  sound.wire()
  paint(c)
  const picture = canvas.captureStream(30).getVideoTracks()[0]!
  const recorder = new MediaRecorder(new MediaStream([picture, sound.track]), { mimeType, videoBitsPerSecond: 5e6, audioBitsPerSecond: 160_000 })

  // Cada dos segundos va al disco: si algo se corta, lo anterior ya está guardado. Se pide a mano porque en WebKit, si se
  // para mientras el navegador está entregando un trozo por su cuenta, se pierde lo último.
  let asked = performance.now()
  let given = Promise.resolve()
  let give = () => {}
  function ask() {
    asked = performance.now()
    given = new Promise(done => (give = done))
    recorder.requestData()
  }

  const pulse = new Worker(new URL('./pulse.worker.ts', import.meta.url), { type: 'module' })
  let last = 0
  pulse.onmessage = () => {
    const now = performance.now()
    // Si el ordenador va justo, los avisos se juntan: uno por imagen basta.
    if (now - last < 24) return
    last = now
    sound.wire()
    paint(c)
    if (now - asked > 2000 && recorder.state === 'recording') ask()
  }

  let trouble = ''
  let written = Promise.resolve()
  recorder.ondataavailable = e => {
    give()
    written = written.then(async () => {
      if (!trouble && e.data.size) await saving.write(new Uint8Array(await e.data.arrayBuffer()))
    })
    written = written.catch(why => {
      trouble ||= String(why)
      void stopRecording()
    })
  }
  recorder.onerror = e => {
    trouble ||= (e as ErrorEvent).message || 'el grabador se ha parado'
    void stopRecording()
  }
  const done = new Promise<void>(end => (recorder.onstop = () => end())).then(async () => {
    pulse.terminate()
    sound.close()
    picture.stop()
    for (const key of videos.keys()) videoOf(key, null)
    await written
    const path = await saving.end()
    if (trouble) return notify(`La grabación se ha cortado: ${trouble}`, 8000)
    notify({ text: 'Grabación guardada en Descargas', action: { label: mac ? 'Ver en Finder' : 'Ver', run: () => void reveal(path) } }, 8000)
  })
  recorder.start()
  return {
    async stop() {
      await Promise.race([given, new Promise(r => setTimeout(r, 1500))])
      if (recorder.state !== 'inactive') recorder.stop()
    },
    done: done.catch(e => notify(`No se ha podido guardar la grabación: ${e}`, 8000)),
  }
}

/** Acaba cuando el archivo ya está entero en el disco. */
export async function stopRecording() {
  const now = going
  if (!now) return
  recording.since = 0
  media.rec = false
  await now.stop()
  await now.done
  if (going === now) going = null
}

watch(
  () => call.phase,
  phase => phase !== 'in' && void stopRecording(),
)
