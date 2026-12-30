import { shallowReactive, watch } from 'vue'
import { desktop, endCall, link, nudgeOwner, spareIps, startCall, waiting } from './desk'
import { clean, media, micLevel, outline, reopen, settle, sleep, wakeSoon, TALL } from './media'
import { clear, notify } from './notice'
import { Peer, type LinkState, type Numbers, type Pipe, type Tracks } from './peer'
import { isPhoto, mine } from './photo'
import { hasName, prefs } from './prefs'
import { SEATS, type Attached, type FromServer, type Ice, type Line, type Media, type Person } from './protocol'
import { play } from './sounds'
import { openWire, type Wire } from './wire'

/** A dónde se entra. */
export interface Goal {
  server: string
  room: string
  /** Lo que se le pasa a la gente. Quien crea la llamada lo recibe unos segundos después. */
  link?: string
  hostKey?: string
}

/** Dónde se estaba al recargar la página. */
interface Place extends Goal {
  /** La llamada: con link fijo, el mismo código sirve para la siguiente. */
  call: string
  /** Con ella se vuelve sin pedir permiso otra vez. */
  key: string
  mine: string[]
}

export interface Other extends Person {
  link: LinkState
  voice: MediaStream | null
  cam: MediaStream | null
  screen: MediaStream | null
  sound: MediaStream | null
  talking: boolean
  /** Está escribiendo en el chat. */
  typing: boolean
  /** Su foto, si la ha mandado. */
  photo: string
  numbers: Numbers | null
  /** Cuándo empezó a compartir pantalla: se ve la última. */
  shared: number
  /** A qué volumen oigo yo su voz y lo que suena en su pantalla, de 0 a 1. */
  voiceVolume: number
  soundVolume: number
}

export interface Ended {
  why: 'left' | 'ended' | 'lost' | 'out'
  lasted: number
  /** El link sirve también para la próxima: la puerta sigue atenta. */
  again: boolean
}

export const call = shallowReactive({
  /** `asking`: se ha pedido permiso para entrar y falta que contesten. */
  phase: 'out' as 'out' | 'entering' | 'asking' | 'in',
  goal: null as Goal | null,
  /** Lo que se ve desde la puerta, antes de entrar. */
  door: null as { state: 'open' | 'full' | 'waiting' | 'gone' | 'no'; host: string; people: string[] } | null,
  /** Quiénes me piden permiso para entrar. Solo a quien invita. */
  knocks: [] as { id: string; name: string }[],
  online: false,
  me: null as Person | null,
  /** Mis identificadores en esta llamada. Al recargar la página se entra con uno nuevo. */
  mine: [] as string[],
  others: [] as Other[],
  chat: [] as Line[],
  chatOpen: false,
  unread: 0,
  /** El aviso con el link está a la vista. */
  passing: false,
  /** Hora de este equipo a la que empezó la conversación. 0 si aún no hay nadie más. */
  began: 0,
  talking: false,
  ended: null as Ended | null,
  /** El navegador no deja sonar hasta que se toque la página. */
  muted: false,
})

const session = crypto.randomUUID()
const PLACE = 'dentro'
const peers = new Map<string, Peer>()
let wire: Wire | null = null
let ice: Ice[] = []
let key: string | undefined
let current: string | undefined
let downSince = 0

/* Entrar */

/** Mira quién hay, sin entrar todavía. */
export function visit(goal: Goal) {
  if (goal.server !== call.goal?.server || goal.room !== call.goal.room) key = undefined
  Object.assign(call, { goal, door: null, ended: null })
  connect(goal)
}

function connect(goal: Goal) {
  wire?.close()
  call.online = false
  downSince = Date.now()
  current = undefined
  wire = openWire(goal.server, {
    up() {
      call.online = true
      if (call.phase === 'out') look()
      else join()
    },
    down() {
      if (call.online) downSince = Date.now()
      call.online = false
    },
    message: hear,
  })
}

/** Quien invita ve si hay alguien esperando: una pestaña de fondo, o de la llamada anterior, no cuenta. */
function look() {
  if (call.goal && call.phase === 'out') wire?.send({ t: 'look', room: call.goal.room, here: !call.ended && document.visibilityState === 'visible' })
}
document.addEventListener('visibilitychange', look)

/** Crea una llamada en este ordenador y entra. Sin nombre, nada: los demás no sabrían quién es. */
export async function create() {
  if (call.phase !== 'out' || !hasName()) return
  call.phase = 'entering'
  try {
    // El permiso de cámara puede tardar lo que tarde la persona; el link se va preparando mientras.
    const [started] = await Promise.all([startCall(prefs.name, prefs.help, prefs.ask), wakeSoon()])
    visit({ server: started.server, room: started.room, hostKey: started.hostKey })
  } catch (e) {
    call.phase = 'out'
    notify(`No se ha podido crear la llamada: ${e}`, 6000)
  }
}

/** `back`: donde se estaba antes de recargar. Si la llamada ya es otra, se queda en la puerta. */
export async function enter(back?: Place) {
  if (call.phase !== 'out' || !call.goal) return
  // Desde la puerta se puede poner.
  if (!hasName()) return call.ended ? visit(call.goal) : undefined
  call.phase = 'entering'
  call.ended = null
  current = back?.call
  key = back?.key ?? key
  await wakeSoon()
  if (call.phase !== 'entering') return
  if (!wire) visit(call.goal)
  else join()
}

/** Entra donde le ha llamado un compañero. Con `pass` no se le pregunta a nadie. */
export async function enterWith(goal: Goal, pass: string) {
  if (call.phase !== 'out') return
  visit(goal)
  key = pass
  await enter()
}

/** Se cansa de esperar a que le dejen entrar. */
export function giveUp() {
  if (call.phase !== 'asking') return
  call.phase = 'out'
  wire?.send({ t: 'leave' })
  look()
}

function join() {
  const goal = call.goal
  if (goal) wire?.send({ t: 'join', room: goal.room, name: prefs.name, session, media: shown(), key, hostKey: goal.hostKey, call: current })
}

/** Al recargar la página en mitad de una llamada, se vuelve dentro sin preguntar. */
export function wasInside(room?: string) {
  try {
    const place = JSON.parse(sessionStorage.getItem(PLACE) ?? 'null') as Place | null
    return place && (!room || place.room === room) ? place : null
  } catch {
    return null
  }
}

/* Quién entra. Lo decide quien invita */

export function admit(id: string, ok: boolean) {
  if (wire?.send({ t: 'admit', id, ok })) unknock(id)
}

export function expel(id: string) {
  wire?.send({ t: 'expel', id })
}

function unknock(id: string) {
  call.knocks = call.knocks.filter(k => k.id !== id)
}

/* Salir */

export function leave() {
  if (call.goal?.hostKey) {
    wire?.send({ t: 'end' })
    if (desktop) void endCall()
  } else wire?.send({ t: 'leave' })
  finish('left')
}

function finish(why: Ended['why'], again = false) {
  const mine = !!call.goal?.hostKey
  for (const peer of peers.values()) peer.close()
  peers.clear()
  hangUp()
  sessionStorage.removeItem(PLACE)
  const lasted = call.began ? Date.now() - call.began : 0
  Object.assign(call, {
    phase: 'out',
    // Quien la creó vuelve al principio; quien estaba invitado puede volver a entrar.
    goal: mine ? null : call.goal,
    ended: mine ? null : { why, lasted, again },
    door: null,
    online: false,
    me: null,
    others: [],
    knocks: [],
    chat: [],
    chatOpen: false,
    unread: 0,
    passing: false,
    began: 0,
    talking: false,
    muted: false,
  })
  clear()
  void sleep()
}

export function forget() {
  hangUp()
  Object.assign(call, { goal: null, door: null, ended: null })
}

/* Lo que llega del servidor */

function hear(m: FromServer) {
  switch (m.t) {
    case 'room':
      // Al volver de un corte, la llamada en la que se estaba ya había terminado.
      if (call.phase === 'in') return gone(true)
      // Quien esperaba puede estar mirando otra cosa.
      if (m.state === 'open' && (call.ended || call.door?.state === 'waiting')) void play('joined')
      call.door = m
      // Aún no se puede: lo que se quería era volver a una llamada que ya es otra, o se ha llenado mientras se pedía permiso.
      if (call.phase === 'entering' && (current || m.state === 'waiting')) call.phase = 'out'
      if (call.phase === 'asking' && m.state !== 'open') call.phase = 'out'
      if (m.state === 'open') call.ended = null
      break
    case 'asking':
      call.phase = 'asking'
      break
    case 'knock':
      call.knocks = [...call.knocks.filter(k => k.id !== m.id), { id: m.id, name: m.name }]
      void play('knock')
      void nudgeOwner()
      break
    case 'unknock':
      unknock(m.id)
      break
    case 'welcome':
      // Le han dejado entrar, y puede estar mirando otra cosa.
      if (call.phase === 'asking') void play('joined')
      settleIn(m)
      break
    case 'joined':
      add(m.person)
      if (m.lasted !== null) call.began ||= Date.now() - m.lasted
      void play('joined')
      void nudgeOwner()
      notify({ who: m.person.name, text: 'ha entrado' })
      break
    case 'back':
      add(m.person)
      break
    case 'away':
      update(m.id, { away: true })
      break
    case 'left': {
      const who = call.others.find(o => o.id === m.id)
      if (!who) break
      remove(m.id)
      void play('left')
      notify({ who: who.name, text: 'ha salido' })
      break
    }
    case 'state': {
      const who = call.others.find(o => o.id === m.id)
      if (m.media.screen && !who?.media.screen) {
        update(m.id, { shared: Date.now() })
        if (who) notify({ who: who.name, text: 'comparte su pantalla' })
      }
      if (who && who.media.rec !== m.media.rec) notify({ who: who.name, text: m.media.rec ? records(m.media) : who.media.notes ? 'ha dejado de tomar notas' : 'ha dejado de grabar' }, 5000)
      update(m.id, { media: m.media })
      break
    }
    case 'signal':
      if (m.data.k === 'typing') writes(m.from, true)
      else if (m.data.k === 'photo') update(m.from, { photo: isPhoto(m.data.photo) ? m.data.photo : '' })
      else peers.get(m.from)?.receive(m.data)
      break
    case 'chat':
      call.chat = [...call.chat, m.line]
      writes(m.line.from, false)
      if (m.line.from === call.me?.id || (call.chatOpen && document.hasFocus())) break
      void play('message')
      if (call.chatOpen) break
      call.unread++
      notify({ who: m.line.name, text: m.line.file ? `Te manda ${m.line.file.w ? 'una foto' : `«${m.line.file.name}»`}` : m.line.text, said: true, action: { label: 'Responder', run: () => openChat(true) } }, 5000)
      break
    case 'ice':
      ice = m.ice
      for (const peer of peers.values()) peer.setIce(ice)
      break
    case 'denied':
      if (m.why === 'out') finish('out')
      else if (m.why === 'gone') gone()
      else {
        call.phase = 'out'
        if (call.door) call.door = { ...call.door, state: m.why }
        if (m.why === 'no') hangUp()
      }
      break
    case 'ended':
      gone(m.again)
  }
}

/** Esa llamada ya no existe. `again`: puede haber otra en el mismo link, y hay que enterarse. */
function gone(again = false) {
  if (call.me) {
    finish('ended', again)
    if (again && call.goal) connect(call.goal)
    return
  }
  hangUp()
  Object.assign(call, { phase: 'out', ended: null, door: { state: 'gone', host: '', people: [] } })
}

function hangUp() {
  wire?.close()
  wire = null
}

/** Dentro. También llega al volver de un corte: entonces solo se arregla lo que haya cambiado. */
function settleIn(m: Extract<FromServer, { t: 'welcome' }>) {
  key = m.key
  current = m.call
  ice = m.ice
  call.me = m.people.find(p => p.id === m.id) ?? null
  call.chat = m.chat
  if (m.lasted !== null) call.began ||= Date.now() - m.lasted
  const here = m.people.filter(p => p.id !== m.id)
  if (call.phase !== 'in') {
    call.passing = !here.length
    const recorder = here.find(p => p.media.rec)
    if (recorder) notify({ who: recorder.name, text: records(recorder.media) }, 6000)
  }
  call.phase = 'in'
  // Los que siguen pidiendo permiso llegan otra vez detrás de esto.
  call.knocks = []
  const before = wasInside(call.goal?.room)
  call.mine = [...((before?.call === m.call && before.mine) || []).filter(id => id !== m.id), m.id]
  if (call.goal) sessionStorage.setItem(PLACE, JSON.stringify({ ...call.goal, call: m.call, key: m.key, mine: call.mine } satisfies Place))
  for (const o of call.others) if (!here.some(p => p.id === o.id)) remove(o.id)
  for (const p of here) add(p)
}

/* Las demás personas */

const showMe = (to: string) => void wire?.send({ t: 'signal', to, data: { k: 'photo', photo: mine.photo } })
watch(
  () => mine.photo,
  () => call.others.forEach(o => showMe(o.id)),
)

function add(person: Person) {
  if (mine.photo) showMe(person.id)
  const known = call.others.find(o => o.id === person.id)
  if (known && known.session === person.session) {
    update(person.id, { ...person, shared: person.media.screen ? known.shared || Date.now() : 0 })
    peers.get(person.id)?.setIce(ice)
    peers.get(person.id)?.nudge()
    return
  }
  peers.get(person.id)?.close()
  const other: Other = shallowReactive({
    ...person,
    link: 'connecting' as LinkState,
    voice: null,
    cam: null,
    screen: null,
    sound: null,
    talking: false,
    typing: false,
    photo: '',
    numbers: null,
    shared: person.media.screen ? Date.now() : 0,
    voiceVolume: volumes.get(person.name)?.voiceVolume ?? 1,
    soundVolume: volumes.get(person.name)?.soundVolume ?? 1,
  })
  call.others = [...call.others.filter(o => o.id !== person.id), other].sort((a, b) => a.order - b.order)
  peers.set(
    person.id,
    new Peer({
      leads: (call.me?.order ?? 0) > person.order,
      ice,
      tracks: outgoing(),
      send: data => void wire?.send({ t: 'signal', to: person.id, data }),
      reachable: () => call.online && !other.away,
      plain: () => media.plain,
      most: () => TALL[prefs.screenQuality],
      avoid: spareIps,
      onState(state) {
        other.link = state
        if (state === 'live') tellSize(person.id)
      },
      onTracks(t) {
        const stream = (track: MediaStreamTrack) => new MediaStream([track])
        Object.assign(other, { voice: stream(t.mic), cam: stream(t.cam), screen: stream(t.screen), sound: stream(t.sound) })
      },
      onPipe: pipe => ears.get(pipe)?.open(person.id),
      onData: (pipe, data) => ears.get(pipe)?.data(person.id, data),
      onStuck: unstick,
    }),
  )
}

function update(id: string, change: Partial<Other>) {
  const other = call.others.find(o => o.id === id)
  if (other) Object.assign(other, change)
}

function remove(id: string) {
  peers.get(id)?.close()
  peers.delete(id)
  seen.delete(id)
  call.others = call.others.filter(o => o.id !== id)
  for (const ear of ears.values()) ear.gone(id)
}

/* Lo que va directo y no es imagen ni sonido */

interface PipeEar {
  data(from: string, data: string | ArrayBuffer): void
  /** Conexión nueva con esa persona. */
  open(from: string): void
  /** Ya no está. */
  gone(from: string): void
}
const ears = new Map<Pipe, PipeEar>()
/** Quien lleva los archivos y quien lleva lo que se dibuja dicen aquí qué hacer con lo que llegue. */
export const attend = (pipe: Pipe, ear: PipeEar) => void ears.set(pipe, ear)
export const tell = (to: string, pipe: Pipe, data: string | ArrayBuffer) => peers.get(to)?.tell(pipe, data) ?? false
export const backlog = (to: string, pipe: Pipe) => peers.get(to)?.backlog(pipe) ?? 0

/** Con qué buscar el camino hasta los demás. */
export const currentIce = () => ice
/** Va a salir algo grande hacia esa persona: la cámara le deja sitio. */
export const makeRoom = (to: string, on: boolean) => peers.get(to)?.makeRoom(on)

/** Cómo le va a la llamada con cada persona. */
export async function headrooms() {
  const all = await Promise.all([...peers].map(async ([id, peer]) => ({ id, room: await peer.headroom().catch(() => null) })))
  return all.flatMap(({ id, room }) => (room ? [{ id, ...room }] : []))
}

/** Se recuerda por el nombre: quien recarga la página vuelve con otro identificador. */
const volumes = new Map<string, Partial<Pick<Other, 'voiceVolume' | 'soundVolume'>>>()
export function setVolume(who: Other, of: 'voiceVolume' | 'soundVolume', level: number) {
  who[of] = level
  volumes.set(who.name, { ...volumes.get(who.name), [of]: level })
}

export function retry(id: string) {
  peers.get(id)?.retry()
}

let reopened = 0

const words = { connecting: 'Conectando…', reconnecting: 'Reconectando…', failed: 'No se ha podido conectar', live: '' }
/** Lo que se dice encima de su imagen. Nada, si todo va bien. */
export const status = (o: Other) => (o.link === 'live' ? '' : o.away ? 'Se ha quedado sin conexión' : words[o.link])

/** Más imagen de la que se ve es gastar conexión: quien sale en miniatura, o en un cuarto de la ventana, manda menos. */
const seen = new Map<string, number>()
export function seenAt(id: string, pixels: number) {
  const tall = pixels < 400 ? 360 : pixels < 800 && call.others.length > 2 ? 720 : 0
  if ((seen.get(id) ?? 0) === tall) return
  seen.set(id, tall)
  tellSize(id)
}
function tellSize(id: string) {
  wire?.send({ t: 'signal', to: id, data: { k: 'size', tall: seen.get(id) ?? 0, show: Math.round(Math.min(screen.width, screen.height) * devicePixelRatio) } })
}

/* Lo que sale de aquí */

function outgoing(): Tracks {
  return { mic: media.voice ?? media.mic, cam: media.cam, screen: media.screen, sound: media.sound }
}

const records = (m: Media) => (m.notes ? 'está tomando notas de la llamada' : 'está grabando la llamada')

export function shown(): Media {
  return { mic: media.micOn && !!media.mic, cam: !!media.cam, screen: !!media.screen, rec: media.rec || media.notes, notes: media.notes && !media.rec }
}

watch(outgoing, now => {
  for (const peer of peers.values()) for (const slot of ['mic', 'cam', 'screen', 'sound'] as const) peer.setTrack(slot, now[slot])
})

watch(
  () => prefs.screenQuality,
  () => peers.forEach(peer => peer.retune()),
)

watch(
  () => media.plain,
  () => {
    for (const peer of peers.values()) peer.retune()
  },
)

watch(shown, (now, was) => {
  if (call.phase !== 'in' || JSON.stringify(now) === JSON.stringify(was)) return
  wire?.send({ t: 'state', media: now })
})

export function say(text: string, file?: Attached) {
  if (!text.trim() && !file) return true
  const sent = wire?.send({ t: 'chat', text, file }) ?? false
  told = 0
  if (!sent) notify('Sin conexión. Inténtalo en un momento.')
  return sent
}

/* Quién está escribiendo. Se avisa cada poco mientras se teclea, y el aviso caduca solo. */

let told = 0
export function typing() {
  if (Date.now() - told < 2000) return
  told = Date.now()
  for (const o of call.others) wire?.send({ t: 'signal', to: o.id, data: { k: 'typing' } })
}

const writing = new Map<string, number>()
function writes(id: string, now: boolean) {
  clearTimeout(writing.get(id))
  update(id, { typing: now })
  if (now) writing.set(id, window.setTimeout(() => update(id, { typing: false }), 4500))
}

export function openChat(open = !call.chatOpen) {
  call.chatOpen = open
  if (!open) return
  call.unread = 0
  clear(n => !!n.said)
}

watch(waiting, (now, was) => {
  if (now <= was || call.phase !== 'out') return
  void play('joined')
  void nudgeOwner()
})

// Ya ha entrado alguien: el aviso con el link sobra.
watch(
  () => call.others.length,
  (now, was) => {
    if (now > was) call.passing = false
  },
)

/** Cuánta gente cabe aún, además de quienes ya estamos. */
export const freeSeats = () => Math.max(0, SEATS - 1 - call.others.length)

/** El link que se reparte. */
export function inviteLink() {
  const goal = call.goal
  if (!goal) return ''
  if (goal.link) return goal.link
  return link.value.state === 'ready' ? `${link.value.url}/r/${goal.room}` : ''
}

export function parseLink(text: string): Goal | null {
  const found = text.match(/https?:\/\/[^\s/]+\/r\/[a-z-]+/i)?.[0]
  if (!found) return null
  const url = new URL(found)
  return { link: found, room: url.pathname.slice(3), server: `${url.protocol === 'https:' ? 'wss' : 'ws'}://${url.host}/ws` }
}

/* Quién habla */

const heard = new Map<string, number>()
let mumbling = 0
let warned = 0

setInterval(() => {
  if (call.phase !== 'in') return
  const now = Date.now()
  const talks = (id: string, loud: boolean) => {
    if (loud) heard.set(id, now)
    return now - (heard.get(id) ?? 0) < 450
  }
  for (const o of call.others) o.talking = o.media.mic && talks(o.id, (peers.get(o.id)?.voice() ?? 0) > 0.012)
  const loud = micLevel() > 0.42
  call.talking = media.micOn && talks('me', loud)
  mumbling = !media.micOn && media.mic && loud ? mumbling + 1 : Math.max(0, mumbling - 0.25)
  if (mumbling > 8 && now - warned > 30_000) {
    warned = now
    mumbling = 0
    notify({ text: 'Estás en silencio', holds: () => !media.micOn, action: { label: 'Activar micro', run: () => void unmute() } }, 5000)
  }
}, 100)

function unmute() {
  media.micOn = true
  return settle()
}

/* Con el ordenador muy apurado, Chrome puede dejar de dar las imágenes de la cámara sin avisar, y no vuelve hasta que se abre
   otra vez. Si se han visto pasar y en cuatro miradas seguidas no llega ninguna, se abre. */

let watched: { cam: MediaStreamTrack | null; frames?: number; still: number; moved: boolean } = { cam: null, still: 0, moved: false }

setInterval(async () => {
  const { cam } = media
  const peer = cam && [...peers.values()].find(p => p.state === 'live')
  const frames = peer ? await peer.framesIn().catch(() => undefined) : undefined
  if (!cam || cam !== media.cam || cam !== watched.cam || frames === undefined || watched.frames === undefined) watched = { cam, frames, still: 0, moved: false }
  else if (frames !== watched.frames || cam.muted) watched = { cam, frames, still: 0, moved: true }
  else if (watched.moved && ++watched.still > 3) unstick()
}, 500)

function unstick() {
  // Con dos personas conectadas lo notan las dos: con una vez basta.
  if (Date.now() - reopened < 4000) return
  reopened = Date.now()
  void reopen('cam')
}

/* Salud */

setInterval(async () => {
  if (call.phase !== 'in') return
  if (media.screen) outline()
  void clean()
  for (const o of call.others) {
    // Sin servidor la llamada sigue mientras las personas estén conectadas entre sí: que le guarden el sitio.
    if (o.away && o.link === 'live') wire?.send({ t: 'sees', id: o.id })
    const peer = peers.get(o.id)
    o.numbers = (await peer?.numbers().catch(() => null)) ?? null
    // La pantalla compartida cambia de tamaño al cambiar de ventana.
    if (media.screen) peer?.retune()
  }
  const alive = call.others.some(o => o.link === 'live')
  if (!call.online && !alive && Date.now() - downSince > 45_000) finish('lost')
}, 2000)

/* Al cerrar la pestaña el sitio queda libre al momento. */
addEventListener('pagehide', () => {
  if (call.phase === 'in' && !desktop) wire?.send({ t: 'leave' })
})
addEventListener('pageshow', e => {
  if (e.persisted) location.reload()
})
