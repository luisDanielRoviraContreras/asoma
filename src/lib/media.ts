import { shallowReactive, watch } from 'vue'
import { canHear, frame, openPermissions } from './desk'
import { hush, type Hushed } from './hush'
import { notify } from './notice'
import { prefs } from './prefs'
import { audio } from './sounds'
import { systemSound, type System } from './system'

export type Trouble = '' | 'denied' | 'missing' | 'busy' | 'unsupported'
export type Kind = 'mic' | 'cam'

export const media = shallowReactive({
  /** Lo que quiere la persona… */
  micOn: true,
  camOn: true,
  /** …y lo que hay de verdad. */
  mic: null as MediaStreamTrack | null,
  /** El micro ya sin ruido. Vacío mientras se prepara, o si este equipo no puede: va el de arriba. */
  voice: null as MediaStreamTrack | null,
  cam: null as MediaStreamTrack | null,
  screen: null as MediaStreamTrack | null,
  sound: null as MediaStreamTrack | null,
  /** Estoy grabando la llamada. Los demás lo ven. */
  rec: false,
  notes: false,
  /** Lo que se comparte, dicho en palabras. */
  what: '',
  /** Lo que se comparte viene de un móvil, no de este ordenador. */
  mobile: false,
  micTrouble: '' as Trouble,
  camTrouble: '' as Trouble,
  /** Con permiso para usar los dispositivos. Antes de entrar y después de colgar, dormido. */
  awake: false,
  /** Esperando a que se acepte el permiso. */
  asking: false,
  /** Abriendo la cámara, que puede tardar unos segundos. */
  opening: false,
  mics: [] as MediaDeviceInfo[],
  cams: [] as MediaDeviceInfo[],
  speakers: [] as MediaDeviceInfo[],
  /** Usando la cámara trasera del teléfono. */
  rear: false,
  /** El codificador de la tarjeta gráfica aún no está listo: se manda con otro. */
  plain: false,
})

const devices: MediaDevices | undefined = navigator.mediaDevices
export const canShare = !!devices?.getDisplayMedia && !/Android|iPhone|iPad/.test(navigator.userAgent)
export const canPickSpeaker = 'setSinkId' in HTMLMediaElement.prototype
/** En el iPhone el volumen es siempre el de sus botones. */
export const canTurnDown = (() => {
  const a = new Audio()
  a.volume = 0.5
  return a.volume === 0.5
})()
export const phone = matchMedia('(pointer: coarse) and (hover: none)').matches

const SIZES = { '720': [1280, 720], '1080': [1920, 1080], max: [3840, 2160] } as const

function micRules(): MediaTrackConstraints {
  return {
    ...(prefs.mic && { deviceId: { exact: prefs.mic } }),
    echoCancellation: true,
    autoGainControl: true,
    noiseSuppression: prefs.clean,
    channelCount: { ideal: 1 },
  }
}

function camRules(): MediaTrackConstraints {
  const [width, height] = SIZES[prefs.quality]
  const which = media.rear
    ? { facingMode: { ideal: 'environment' } }
    : prefs.cam
      ? { deviceId: { exact: prefs.cam } }
      : { facingMode: { ideal: 'user' } }
  return { ...which, width: { ideal: width }, height: { ideal: height }, frameRate: { ideal: 30 } }
}

async function capture(mic: boolean, cam: boolean): Promise<void> {
  const ask = () => devices!.getUserMedia({ audio: mic && micRules(), video: cam && camRules() })
  const stream = await ask().catch(e => {
    // El dispositivo que se eligió otro día ya no está: el que haya.
    const missing = ['OverconstrainedError', 'NotFoundError'].includes(e?.name)
    if (!missing || !((mic && prefs.mic) || (cam && prefs.cam))) throw e
    if (mic) prefs.mic = ''
    if (cam) prefs.cam = ''
    return ask()
  })
  await Promise.all(stream.getVideoTracks().map(smooth))
  for (const track of stream.getTracks()) keep(track.kind === 'audio' ? 'mic' : 'cam', track)
}

/** Hay cámaras que dan más resolución a costa de ir a tirones: mejor fluida. */
async function smooth(track: MediaStreamTrack) {
  const { frameRate = 30, height = 0 } = track.getSettings()
  if (frameRate >= 20 || height <= 720) return
  await track.applyConstraints({ width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } }).catch(() => {})
}

function keep(kind: Kind, track: MediaStreamTrack | null) {
  const old = media[kind]
  if (old) {
    old.onended = null
    old.stop()
  }
  media[kind] = track
  if (kind === 'mic') measure(track)
  if (!track) return
  media[kind === 'mic' ? 'micTrouble' : 'camTrouble'] = ''
  if (kind === 'cam') track.contentHint = 'motion'
  // Se ha desenchufado o el sistema ha quitado el permiso: se prueba con lo que quede.
  track.onended = () => {
    if (media[kind] !== track) return
    keep(kind, null)
    void settle()
  }
}

/* La primera vez que Chrome para Mac usa el codificador de la tarjeta gráfica, macOS comprueba la firma de todo Chrome.
   Son unos cinco segundos, y a la página que lo pide se le congela el vídeo. Lo pide entonces otra: un marco escondido
   que, por ir aislado, tiene su propio proceso. Mientras tanto se manda con otro códec. */

export function warmUp() {
  if (!/Macintosh.*Chrome\//.test(navigator.userAgent)) return
  media.plain = true
  const hidden = document.createElement('iframe')
  hidden.setAttribute('sandbox', 'allow-scripts')
  hidden.hidden = true
  hidden.src = '/calentar.html'
  addEventListener('message', function ready(e) {
    if (e.source !== hidden.contentWindow) return
    removeEventListener('message', ready)
    hidden.remove()
    media.plain = false
  })
  document.body.append(hidden)
}

function fail(kind: Kind, e: unknown) {
  // En Safari, el error de «no hay ninguno así» no es un DOMException.
  const name = (e as Error | null)?.name ?? ''
  const why: Trouble =
    name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : name === 'NotFoundError' || name === 'OverconstrainedError' ? 'missing' : 'busy'
  if (kind === 'mic') [media.micOn, media.micTrouble] = [false, why]
  else [media.camOn, media.camTrouble] = [false, why]
}

let job = Promise.resolve()

/** Pone los dispositivos como quiere la persona. De uno en uno, aunque se pulse muy rápido. */
export function settle(): Promise<void> {
  return (job = job.then(align).catch(e => console.warn('dispositivos', e)))
}

async function align() {
  if (!media.awake || !media.camOn) keep('cam', null)
  if (!media.awake) keep('mic', null)
  hold()
  if (!media.awake) return
  if (!devices?.getUserMedia) {
    for (const kind of ['mic', 'cam'] as const) fail(kind, null)
    media.micTrouble = media.camTrouble = 'unsupported'
    return
  }
  const mic = media.micOn && !media.mic
  const cam = media.camOn && !media.cam
  if (!mic && !cam) return

  media.opening = cam
  try {
    media.asking = (await permission(cam ? 'cam' : 'mic')) !== 'granted'
    await open(mic, cam)
  } finally {
    media.asking = media.opening = false
  }
  if (media.mic || media.cam) prefs.known = true
  await listDevices()
  // Mientras se preguntaba puede haber cambiado de idea.
  if (!media.awake) await align()
  else if (!media.camOn) keep('cam', null)
  hold()
}

/** En silencio sale silencio, no se cierra el micro: así vuelve al momento. */
function hold() {
  for (const track of [media.mic, media.voice]) if (track) track.enabled = media.micOn
}

async function open(mic: boolean, cam: boolean) {
  try {
    await capture(mic, cam)
  } catch (e) {
    if (mic && cam) await separately(e)
    else fail(mic ? 'mic' : 'cam', e)
  }
}

/** Han fallado juntos: quizá uno de los dos sí funciona. */
async function separately(first: unknown) {
  const dismissed = first instanceof DOMException && /dismiss/i.test(first.message)
  for (const kind of ['mic', 'cam'] as const) {
    if (dismissed || (await permission(kind)) === 'denied') fail(kind, first)
    else await capture(kind === 'mic', kind === 'cam').catch(e => fail(kind, e))
  }
}

async function permission(kind: Kind): Promise<PermissionState | undefined> {
  try {
    const name = (kind === 'mic' ? 'microphone' : 'camera') as PermissionName
    return (await navigator.permissions.query({ name })).state
  } catch {
    return undefined
  }
}

export function wake() {
  media.awake = true
  return settle()
}

/** Todo apagado: ni luz de la cámara ni micrófono abierto. */
export function sleep() {
  media.awake = false
  unshare()
  return settle()
}

/** Para entrar en la llamada no hace falta esperar a una cámara lenta: ya llegará. A quien aún tiene que dar permiso, sí. */
export async function wakeSoon() {
  let done = false
  void wake().then(() => (done = true))
  for (let quiet = 0; !done && quiet < 12; quiet = media.asking ? 0 : quiet + 1) await new Promise(r => setTimeout(r, 100))
}

export function toggleMic(on = !media.micOn) {
  media.micOn = on
  hold()
  return settle()
}

export function toggleCam(on = !media.camOn) {
  media.camOn = on
  return settle()
}

export async function pickMic(id: string) {
  prefs.mic = id === 'default' ? '' : id
  await reopen('mic')
}

export async function pickCam(id: string) {
  prefs.cam = id
  media.rear = false
  await reopen('cam')
}

/** Cámara delantera o trasera del teléfono. */
export async function flip() {
  media.rear = !media.rear
  await reopen('cam')
}

export function reopen(kind: Kind) {
  if (!media.awake) return Promise.resolve()
  job = job.then(() => keep(kind, null)).catch(() => {})
  if (kind === 'cam') media.camOn = true
  return settle()
}

async function listDevices() {
  const all = (await devices?.enumerateDevices().catch(() => [])) ?? []
  const of = (kind: MediaDeviceKind) => all.filter(d => d.kind === kind && d.deviceId && d.deviceId !== 'communications')
  media.mics = of('audioinput')
  media.cams = of('videoinput')
  media.speakers = canPickSpeaker ? of('audiooutput') : []
  if (prefs.speaker && !media.speakers.some(d => d.deviceId === prefs.speaker)) prefs.speaker = ''
}
devices?.addEventListener?.('devicechange', () => void listDevices())

/** El que está en uso, aunque no se haya elegido a mano. */
export function inUse(kind: Kind) {
  return media[kind]?.getSettings().deviceId ?? prefs[kind]
}

/* Pantalla */

/** Alto con el que se manda, como mucho. */
export const TALL = { '720': 720, '1080': 1080, max: 2160 } as const

/** Lo que se le pide al sistema. En 720p y 1080p encoge el envío: así, al pedir más, no hay que volver a elegir ventana. */
function screenRules() {
  const sharp = prefs.screen === 'text'
  return {
    width: { max: sharp ? 3840 : 2560 },
    height: { max: sharp ? 2160 : 1440 },
    frameRate: { ideal: sharp ? 30 : 60, max: sharp ? 30 : 60 },
  }
}

/** Elige qué compartir. Si ya se comparte algo, lo cambia: hasta elegir se sigue viendo lo de antes, y al cancelar también. */
export async function share() {
  if (!canShare) return
  const sharp = prefs.screen === 'text'
  const options = {
    video: screenRules(),
    // El sonido de una película, tal cual. Sin las voces de la llamada, o se oirían a sí mismos.
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, restrictOwnAudio: true },
    selfBrowserSurface: 'exclude',
    surfaceSwitching: 'include',
    systemAudio: 'include',
    // En Chrome de Mac, que también lo ofrezca al elegir una sola ventana.
    windowAudio: 'system',
  }
  try {
    const stream = await devices!.getDisplayMedia(options as DisplayMediaStreamOptions)
    unshare()
    const [track] = stream.getVideoTracks()
    if (!track) return
    track.contentHint = sharp ? 'detail' : 'motion'
    track.onended = () => media.screen === track && unshare()
    const kind = track.getSettings().displaySurface
    media.what = kind === 'window' ? 'una ventana' : kind === 'browser' ? 'una pestaña' : 'tu pantalla'
    media.sound = stream.getAudioTracks()[0] ?? null
    media.screen = track
    outline()
    void tuneSound()
  } catch (e) {
    if (!(e instanceof DOMException)) throw e
    // La página tiene que haber sido pulsada hace nada.
    if (e.name === 'InvalidStateError' || e.name === 'InvalidAccessError') return void notify('Pulsa «Cambiar» aquí para elegir otra ventana.', 5000)
    // Cancelar no es un error. Que el sistema no deje, sí.
    if (e.name !== 'NotAllowedError' || /system/i.test(e.message)) {
      notify('El sistema no deja compartir la pantalla. Dale permiso de «Grabación de pantalla» en Ajustes.', 6000)
    }
  }
}

/** Comparte la imagen de otro aparato. `over`: se ha dejado de compartir. */
export function showDevice(track: MediaStreamTrack, sound: MediaStreamTrack | null, what: string, over: () => void) {
  unshare()
  track.contentHint = prefs.screen === 'text' ? 'detail' : 'motion'
  Object.assign(media, { mobile: true, what, sound, screen: track })
  letGo = over
}
let letGo: (() => void) | null = null

export function unshare() {
  for (const track of [media.screen, media.sound]) {
    if (!track || track === system?.track) continue
    track.onended = null
    track.stop()
  }
  media.screen = null
  media.sound = null
  media.mobile = false
  outline()
  void tuneSound()
  const over = letGo
  letGo = null
  over?.()
}

/* El sonido del ordenador. Los navegadores lo dan con la pantalla, si se marca al elegirla. En la app de Mac va aparte */

let system: System | null = null
let tuning = Promise.resolve()

/** Lo pone o lo quita, según lo que se comparta y lo que se haya elegido. */
function tuneSound() {
  return (tuning = tuning.then(fitSound))
}
watch(() => prefs.screenSound, tuneSound)

async function fitSound() {
  const wanted = () => canHear.value && prefs.screenSound && !!media.screen && !media.mobile
  if (!wanted()) {
    if (system && media.sound === system.track) media.sound = null
    system?.close()
    system = null
  } else if (system) media.sound = system.track
  else {
    try {
      const began = Date.now()
      const now = await systemSound(() => {
        system = media.sound = null
        // Si se corta nada más empezar, insistir no arregla nada.
        if (Date.now() - began > 5000) void tuneSound()
        else notify('El sonido del ordenador se ha cortado.')
      })
      // Mientras se contestaba al permiso se puede haber dejado de compartir.
      if (!wanted()) return now.close()
      system = now
      media.sound = now.track
    } catch (e) {
      // No se apaga el ajuste: la próxima vez que comparta se vuelve a intentar.
      if (e === 'denied') notify({ text: 'El Mac no deja mandar el sonido', action: { label: 'Darle permiso', run: () => openPermissions('sound') } }, 9000)
      else if (e === 'late') notify('El Mac se ha cansado de esperar el permiso. Cierra la app, ábrela y prueba otra vez.', 9000)
      else notify(`No se puede mandar el sonido del ordenador. ${e}`, 6000)
    }
  }
}

/** Marca en el Mac lo que se comparte. Se repite cada poco: desde el menú del sistema se puede cambiar de ventana. */
export function outline() {
  const track = media.screen
  if (!track || media.mobile) return frame(null)
  const now = track.getSettings()
  const most = track.getCapabilities?.()
  // Lo que se manda puede ir reducido. El tope es el tamaño de verdad.
  const [width, height] = [most?.width?.max ?? now.width, most?.height?.max ?? now.height]
  if (width && height) frame({ screen: now.displaySurface === 'monitor', width, height })
}

/** Cambia entre texto nítido y movimiento fluido sin dejar de compartir. */
export async function retuneScreen() {
  const track = media.screen
  if (!track) return
  const sharp = prefs.screen === 'text'
  track.contentHint = sharp ? 'detail' : 'motion'
  await track.applyConstraints(screenRules()).catch(() => {})
}

/* Volumen del micrófono */

interface Ear {
  track: MediaStreamTrack
  source: MediaStreamAudioSourceNode
  analyser: AnalyserNode
  /** La misma voz sin ruido, y su medidor. */
  hushed?: Hushed
  meter?: AnalyserNode
}
let ear: Ear | null = null
const wave = new Float32Array(1024)

/** Escucha una copia, así se nota cuando alguien habla sin darse cuenta de que está en silencio. */
function measure(track: MediaStreamTrack | null) {
  ear?.source.disconnect()
  ear?.hushed?.close()
  ear?.track.stop()
  ear = null
  media.voice = null
  if (!track) return
  const copy = track.clone()
  copy.enabled = true
  const source = audio().createMediaStreamSource(new MediaStream([copy]))
  ear = { track: copy, source, analyser: meter(source) }
}

function meter(source: AudioNode) {
  const analyser = source.context.createAnalyser()
  analyser.fftSize = wave.length
  source.connect(analyser)
  return analyser
}

/* Quitar el ruido. El navegador ya quita algo; esto quita el resto */

let hushing = false
let restUntil = 0

/**
 * Se llama cada poco durante la llamada: pone el filtro si falta. El teléfono ya limpia la voz él solo, y bastante tiene
 * con el vídeo.
 */
export async function clean() {
  const from = ear
  if (phone || !prefs.clean || !from || from.hushed || hushing || Date.now() < restUntil) return
  hushing = true
  try {
    const hushed = await hush(from.track, () => {
      restUntil = Date.now() + 60_000
      if (ear !== from) return
      from.hushed = from.meter = undefined
      media.voice = null
    })
    // Mientras se preparaba se puede haber cambiado de micro.
    if (ear !== from) return hushed.close()
    Object.assign(from, { hushed, meter: meter(hushed.node) })
    hushed.track.enabled = media.micOn
    media.voice = hushed.track
  } catch (e) {
    restUntil = Date.now() + 60_000
    console.info('Sin filtro propio de ruido, queda el del navegador:', e)
  } finally {
    hushing = false
  }
}

/** De 0 a 1. Suena también en silencio: quien llama decide qué hacer con ello. */
export function micLevel() {
  if (!ear) return 0
  const analyser = ear.meter ?? ear.analyser
  analyser.getFloatTimeDomainData(wave)
  let sum = 0
  for (const v of wave) sum += v * v
  const db = 20 * Math.log10(Math.sqrt(sum / wave.length) + 1e-6)
  return Math.max(0, Math.min(1, (db + 58) / 44))
}

/* Al volver con el permiso ya dado, todo listo sin pulsar nada. */
export async function wakeIfKnown() {
  if (!devices?.getUserMedia) return wake()
  if (prefs.known || ((await permission('cam')) === 'granted' && (await permission('mic')) === 'granted')) await wake()
}
