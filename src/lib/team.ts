import { invoke } from '@tauri-apps/api/core'
import { emit } from '@tauri-apps/api/event'
import { computed, ref, shallowReactive, watch } from 'vue'
import { call, create, enterWith, freeSeats, leave, parseLink } from './call'
import { desktop } from './desk'
import { hearLetter, openTalk, startLetters } from './letters'
import { trips } from './files'
import { getView, type Mate, type News, type No, type View, type Way } from './mates'
import { media, sleep, toggleCam, wakeIfKnown } from './media'
import { SEATS } from './protocol'
import { notify } from './notice'
import { mine } from './photo'
import { hasName, prefs } from './prefs'
import { answer, repeat } from './sounds'

/** Los compañeros: quién está, a quién llamo y quién me llama. Solo en la app. */

/** Lo que suena antes de rendirse. */
const PATIENCE = 40_000

export const team = shallowReactive({
  ready: false,
  mood: 'active' as Mate['mood'],
  busy: false,
  auto: false,
  bubbles: true,
  friends: [] as Mate[],
  /** Cuándo se supo cómo están. */
  since: Date.now(),
  /** Me llaman. `hidden`: la ventana estaba escondida y ha salido por esto. */
  incoming: null as { id: string; way: Way | null; hidden: boolean } | null,
  /** Llamo yo. `made`: he abierto una llamada para esto, y si no contestan sobra. */
  outgoing: null as { id: string; made: boolean } | null,
  /** Mi sala: mis compañeros ven quién está y entran sin llamar. */
  room: false,
  /** En qué sala estoy entrando. */
  entering: '',
  /** Se abre sola al encender el ordenador. */
  login: false,
})

export const mate = (id?: string) => team.friends.find(f => f.id === id)
export const incoming = computed(() => mate(team.incoming?.id))
export const outgoing = computed(() => mate(team.outgoing?.id))

function take(view: View) {
  for (const f of view.friends) if (f.room && !mate(f.id)?.room) announce(f)
  Object.assign(team, { mood: view.mood, busy: view.busy, auto: view.auto, bubbles: view.bubbles, friends: view.friends, since: Date.now() })
  mine.photo = view.card.photo
}

/* Que suene, mientras suene */

let quiet = () => {}
let limit = 0
watch(
  () => (team.incoming ? 'ring' : team.outgoing ? 'dial' : null),
  (tune, was) => {
    if (was === 'ring') void emit('ring-over')
    quiet()
    quiet = () => {}
    clearTimeout(limit)
    if (!tune) return
    quiet = repeat(tune)
    // Quien llama se cansa antes: así quien recibe se entera de que ha colgado.
    limit = window.setTimeout(() => (tune === 'dial' ? hangUp('No contesta') : silence()), tune === 'dial' ? PATIENCE : PATIENCE + 8000)
  },
)

/* Llamar */

export async function callMate(id: string) {
  const who = mate(id)
  if (!who || team.outgoing) return
  if (who.room) return enterMate(id)
  if (team.incoming?.id === id) return accept()
  if (!hasName()) return notify('Escribe tu nombre antes de llamar.')
  if (who.mood === 'off') return notify({ who: who.name, text: 'no está conectado' })
  if (who.mood === 'busy') return notify({ who: who.name, text: 'no quiere que le molesten ahora' })
  const inside = call.phase === 'in'
  if (call.phase === 'entering' || call.phase === 'asking' || (inside && (who.theirs || !call.goal?.hostKey))) return notify(`Cuelga antes para llamar a ${who.name}.`)
  const mine = (team.outgoing = { id, made: !inside && !who.theirs })
  if (mine.made) {
    await create()
    if (team.outgoing !== mine) return void (call.goal?.hostKey && leave())
  }
  try {
    await invoke('team_ring', { id })
  } catch (e) {
    hangUp(String(e))
  }
}

/** Dejo de llamar. `why`: qué ha pasado, si no he sido yo. */
export function hangUp(why = '') {
  const was = team.outgoing
  const who = outgoing.value
  if (!was) return
  team.outgoing = null
  void invoke('team_cancel', { id: was.id })
  if (was.made && !call.others.length) leave()
  if (why) notify(who ? { who: who.name, text: why[0].toLowerCase() + why.slice(1) } : why, 5000)
}

/* La sala. Se abre en mi ordenador y ahí se queda: quien quiera entra y sale, sin que suene a nadie */

/** Quienes pueden entrar en la mía: los que se conectan por mi link fijo. */
export const canOpenRoom = computed(() => team.friends.some(f => !f.theirs && !f.pending))
/** La cámara la he apagado yo al abrirla: a solas no hace falta. */
let dimmed = false
export async function openRoom() {
  if (call.phase !== 'out' || !hasName()) return
  dimmed = media.camOn
  if (dimmed) await toggleCam(false)
  team.room = true
  await create()
}
watch(
  () => call.phase,
  phase => {
    if (phase === 'in' && team.room) call.passing = false
    if (phase !== 'out') return
    team.room = false
    if (dimmed && !media.camOn) media.camOn = true
    dimmed = false
  },
)
watch(
  () => (team.room && call.phase === 'in' && call.goal?.hostKey ? [prefs.name, ...call.others.map(o => o.name)] : null),
  (now, was) => JSON.stringify(now) !== JSON.stringify(was ?? null) && void invoke('team_room', { inside: now }),
)

/** Cuándo se dijo por última vez que alguien abría la suya. */
const told = new Map<string, number>()
function announce(f: Mate) {
  const last = told.get(f.id) ?? 0
  told.set(f.id, Date.now())
  if (Date.now() - last < 600_000 || call.phase !== 'out' || team.busy) return
  notify({ who: f.name, text: 'está en su sala', holds: () => !!mate(f.id)?.room && call.phase === 'out', action: { label: 'Entrar', run: () => void enterMate(f.id) } }, 15_000)
}

let patience = 0
export async function enterMate(id: string) {
  const who = mate(id)
  if (!who?.room || team.entering) return
  if (!hasName()) return notify('Escribe tu nombre antes de entrar.')
  if (call.phase !== 'out') return notify(`Cuelga antes para entrar en la sala de ${who.name}.`)
  if (who.room.length >= SEATS) return notify({ who: who.name, text: 'tiene la sala llena' })
  team.entering = id
  clearTimeout(patience)
  patience = window.setTimeout(() => team.entering === id && ((team.entering = ''), notify({ who: who.name, text: 'no contesta' })), 8000)
  await invoke('team_enter', { id }).catch(e => ((team.entering = ''), notify(String(e))))
}

/* Contestar */

export async function accept() {
  const { id, way } = team.incoming ?? {}
  if (!id) return
  if (team.outgoing) hangUp()
  team.incoming = null
  if (!hasName()) return notify('Escribe tu nombre antes de contestar.')
  void answer()
  if (way) {
    await invoke('team_answer', { id, no: null })
    return follow(way)
  }
  // Se abre en mi ordenador: primero la llamada, y luego se le dice por dónde.
  if (call.phase === 'out') await create()
  await invoke('team_answer', { id, no: null }).catch(e => notify(String(e)))
  call.passing = false
}

export function decline() {
  const was = team.incoming
  if (!was) return
  void invoke('team_answer', { id: was.id, no: 'declined' })
  silence()
}

/** Deja de sonar. Si la ventana solo había salido para esto, se vuelve a esconder. */
function silence() {
  const was = team.incoming
  team.incoming = null
  if (!was || call.phase !== 'out') return
  if (was.hidden) void tuck()
  else void wakeIfKnown()
}

function follow(way: Way) {
  const goal = parseLink(way.link)
  if (goal) void enterWith(goal, way.pass)
}

const reasons: Record<No, string> = { declined: 'ahora no puede', busy: 'no quiere que le molesten ahora', talking: 'está en otra llamada' }

function hear(news: News) {
  switch (news.t) {
    case 'view':
      return take(news.view)
    case 'ring':
      // Los dos a la vez: ya está hablado.
      team.incoming = { id: news.id, way: news.way, hidden: false }
      if (team.outgoing?.id === news.id) {
        const { made } = team.outgoing
        team.outgoing = null
        if (!made && news.way) return void accept()
        // La mía ya le ha llegado, y es donde se entra.
        team.incoming = null
        void answer()
        return void invoke('team_answer', { id: news.id, no: null })
      }
      if (team.auto && call.phase === 'out') void accept()
      return
    case 'cancel':
      if (team.incoming?.id === news.id) {
        const who = incoming.value
        silence()
        if (who) notify({ who: who.name, text: 'te ha llamado', action: { label: 'Llamar', run: () => void callMate(who.id) } }, 60_000)
      }
      if (team.outgoing?.id === news.id) hangUp('Se ha desconectado')
      return
    case 'missed': {
      const who = mate(news.id)
      if (who) notify({ who: who.name, text: 'te ha llamado', action: { label: 'Llamar', run: () => void callMate(who.id) } }, 60_000)
      return
    }
    case 'answer':
      if (team.outgoing?.id !== news.id) return
      if (news.no) return hangUp(reasons[news.no])
      team.outgoing = null
      call.passing = false
      void answer()
      if (news.way) follow(news.way)
      return
    case 'enter':
      return void invoke('team_let_in', { id: news.id, ok: team.room && call.phase === 'in' && freeSeats() > 0 })
    case 'come': {
      if (team.entering !== news.id) return
      team.entering = ''
      if (news.way && call.phase === 'out') return follow(news.way)
      const who = mate(news.id)
      if (who && !news.way) notify({ who: who.name, text: 'ya no tiene sitio en su sala' })
      return
    }
    case 'note':
    case 'fetch':
    case 'road':
      return hearLetter(news)
    case 'dropped':
      return notify({ who: news.name, text: 'y tú ya no estáis conectados. Hace falta otra invitación.' }, 8000)
  }
}

// Ha entrado: ya no hace falta que suene.
watch(
  () => call.others.length,
  (now, was) => {
    if (now > was) team.outgoing = null
  },
)

/* La ventana. Con compañeros, cerrarla la esconde: ellos siguen viendo cómo estoy */

let tucked = false
export async function tuck() {
  tucked = true
  await sleep()
  await invoke('tuck_away')
}
/** Cerrar la ventana no cierra la app. */
export const stays = () => team.friends.length > 0

/** La cámara, solo si la ventana se ve. En reposo, la app puede pasarse el día abierta. */
let away = 0
function look() {
  clearTimeout(away)
  if (!stays() || call.phase !== 'out') return
  if (document.hidden) away = window.setTimeout(() => call.phase === 'out' && void sleep(), 5000)
  else if (!tucked && !team.incoming) void wakeIfKnown()
}

export async function startTeam(onQuit: () => void) {
  if (!desktop) return
  const { listen } = await import('@tauri-apps/api/event')
  await Promise.all([
    listen<News>('team', e => hear(e.payload)),
    listen<boolean>('ring-shown', e => {
      if (team.incoming) team.incoming = { ...team.incoming, hidden: e.payload }
      tucked = false
    }),
    listen<string>('call-friend', e => void callMate(e.payload)),
    listen<string>('talk-friend', e => void openTalk(e.payload)),
    listen<string>('update', e => ((fresh.value = e.payload), renew())),
    listen('shown', () => ((tucked = false), look())),
    listen('quit', onQuit),
  ])
  tucked = await invoke<boolean>('is_tucked')
  take(await getView())
  team.login = await invoke<boolean>('at_login', { on: null }).catch(() => false)
  team.ready = true
  startLetters(() => team.friends)
  document.addEventListener('visibilitychange', look)
  watch(
    () => prefs.name,
    name => void later(name),
    { immediate: true },
  )
  watch(
    () => [call.phase !== 'out', call.phase !== 'out' && !call.goal?.hostKey],
    ([calling, guest]) => void invoke('team_calling', { calling, guest }),
    { immediate: true },
  )
  return tucked
}

/** Mientras se escribe el nombre no se cuenta letra a letra. */
let typing = 0
function later(name: string) {
  clearTimeout(typing)
  typing = window.setTimeout(() => hasName() && void setCard(name, mine.photo), 700)
}

const setCard = (name: string, photo: string) => invoke('team_card', { name, photo })

/* La versión nueva, que reparte un compañero. Ya está bajada: ponerla es un momento */

export const fresh = ref('')
export async function update() {
  const tucked = document.hidden && stays()
  await invoke('update_install', { tucked }).catch(e => notify(String(e), 8000))
}
/** Sin nadie mirando se pone sola. Si no, se ofrece, y nunca en plena llamada. */
let offered = false
function renew() {
  if (!fresh.value || call.phase !== 'out' || trips.size || team.incoming) return
  if (document.hidden) return void update()
  if (offered) return
  offered = true
  notify({ text: `Hay una versión nueva de Asoma: ${fresh.value}`, action: { label: 'Actualizar', run: () => void update() } }, 60_000)
}
watch(
  () => call.phase,
  () => setTimeout(renew, 1500),
)
document.addEventListener('visibilitychange', () => setTimeout(renew, 5000))

/* Ajustes */

export const setBusy = (busy: boolean) => invoke('team_set', { busy })
export const setAuto = (auto: boolean) => invoke('team_set', { auto })
export const setBubbles = (bubbles: boolean) => invoke('team_set', { bubbles })
export async function setLogin(on: boolean) {
  try {
    team.login = await invoke<boolean>('at_login', { on })
  } catch (e) {
    notify(`No se ha podido cambiar: ${e}`, 5000)
  }
}

/** Mi foto, cuadrada y pequeña: va en cada saludo. Sin archivo, se quita. */
export async function setPhoto(file: File | null) {
  if (!file) return setCard(prefs.name, '')
  const side = 192
  const picture = new Image()
  picture.src = URL.createObjectURL(file)
  await picture.decode().finally(() => URL.revokeObjectURL(picture.src))
  const { naturalWidth: w, naturalHeight: h } = picture
  const short = Math.min(w, h)
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = side
  const paint = canvas.getContext('2d')!
  paint.imageSmoothingQuality = 'high'
  paint.fillStyle = '#000'
  paint.fillRect(0, 0, side, side)
  paint.drawImage(picture, (w - short) / 2, (h - short) / 2, short, short, 0, 0, side, side)
  await setCard(prefs.name, canvas.toDataURL('image/jpeg', 0.85))
}

export const newInvite = () => invoke<string>('team_invite')
export const joinMate = (link: string) => invoke('team_join', { link })
export const forgetMate = (id: string) => invoke('team_forget', { id })
