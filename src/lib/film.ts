import { reactive, shallowReactive, watch } from 'vue'
import { attend, call, tell } from './call'
import { bring, playable, stuff } from './files'
import { notify } from './notice'
import type { Attached } from './protocol'

/**
 * Ver un vídeo del chat a la vez. Cada quien reproduce el suyo, entero y a su calidad: por la llamada solo va si está en
 * marcha y por dónde. Cualquiera puede pararlo, seguir o saltar, y manda lo último que se haya tocado.
 */
interface State {
  /** El archivo, que ya está en el chat. */
  id: string
  playing: boolean
  at: number
  /** Cuántas veces se ha tocado: lo más nuevo gana. */
  n: number
  /** Quién lo tocó. Va repitiendo por dónde va, para que nadie se quede atrás. */
  by: string
}
type Say =
  | ({ t: 'film' } & Omit<State, 'by'>)
  /** Lo cierra para todos. */
  | { t: 'close'; n: number }
  /** Cuánto tengo del archivo. */
  | { t: 'part'; id: string; part: number }

export const film = shallowReactive<State & { since: number; url: string }>({ id: '', playing: false, at: 0, n: 0, by: '', since: 0, url: '' })
/** Lo que lleva bajado cada persona, de 0 a 1. */
export const parts = reactive(new Map<string, number>())

export const isFilm = (f: Attached) => /^video\//.test(f.type) || /\.(mp4|mov|m4v|webm)$/i.test(f.name)
export const lineOf = (id: string) => call.chat.find(l => l.file?.id === id)

/** Lo que tarda en llegar un aviso, más o menos. */
const TRAVEL = 0.04
const EVERY = 2000

/** Por dónde tendría que ir ahora. */
export const position = () => film.at + (film.playing ? (performance.now() - film.since) / 1000 : 0)

const all = (m: Say) => call.others.forEach(o => tell(o.id, 'film', JSON.stringify(m)))
const now = (): Say => ({ t: 'film', id: film.id, playing: film.playing, at: position(), n: film.n })

function put(s: State) {
  const other = s.id !== film.id
  if (other && film.url) URL.revokeObjectURL(film.url)
  Object.assign(film, s, { since: performance.now(), ...(other && { url: '' }) })
  if (other) {
    parts.clear()
    void load()
  }
}

/** Lo toco yo. */
export function steer(playing: boolean, at = position()) {
  if (!film.id || !call.me) return
  put({ id: film.id, playing, at: Math.max(0, at), n: film.n + 1, by: call.me.id })
  all(now())
}
export function openFilm(file: Attached) {
  if (!call.me) return
  put({ id: file.id, playing: false, at: 0, n: film.n + 1, by: call.me.id })
  all(now())
}
export function closeFilm(tell = true) {
  if (!film.id) return
  put({ id: '', playing: false, at: 0, n: film.n + (tell ? 1 : 0), by: '' })
  if (tell) all({ t: 'close', n: film.n })
}

/** Bajarlo para poder verlo. No se hace solo: puede pesar mucho. */
export function fetchFilm() {
  const line = lineOf(film.id)
  if (line) void bring(line)
}
async function load() {
  const { id } = film
  const file = lineOf(id)?.file
  if (!file || stuff(file).state !== 'here' || film.url) return
  const url = await playable(file).catch(() => '')
  if (film.id === id && !film.url) film.url = url
  else if (url) URL.revokeObjectURL(url)
}

/* Contar cuánto tengo. Como mucho, un par de veces por segundo */

let told = -1
let timer = 0
function share() {
  timer = 0
  const file = lineOf(film.id)?.file
  if (!file) return
  const one = stuff(file)
  const part = one.state === 'here' ? 1 : one.state === 'coming' && file.size ? Math.min(0.99, one.got / file.size) : 0
  if (part === told) return
  told = part
  all({ t: 'part', id: film.id, part })
}
watch(
  () => {
    const file = lineOf(film.id)?.file
    return file ? `${film.id} ${stuff(file).state} ${stuff(file).got}` : ''
  },
  (is, was = '') => {
    if (!is) return
    if (is.split(' ')[0] !== was.split(' ')[0]) told = -1
    void load()
    timer ||= window.setTimeout(share, 400)
  },
)

setInterval(() => {
  if (!film.id || !call.me) return
  // Quien lo tocó se ha ido: sigue contando el primero que quede.
  if (film.by !== call.me.id && !call.others.some(o => o.id === film.by)) {
    const next = [call.me.id, ...call.others.map(o => o.id)].sort()[0]!
    if (next !== call.me.id) return
    film.by = next
  }
  if (film.by === call.me.id) all(now())
}, EVERY)

attend('film', {
  open(id) {
    if (!film.id) return
    if (film.by === call.me?.id) tell(id, 'film', JSON.stringify(now()))
    if (told >= 0) tell(id, 'film', JSON.stringify({ t: 'part', id: film.id, part: told }))
  },
  gone: id => void parts.delete(id),
  data(from, data) {
    if (typeof data !== 'string') return
    const m = JSON.parse(data) as Say
    if (m.t === 'part') return void (m.id === film.id && parts.set(from, Math.max(0, Math.min(Number(m.part) || 0, 1))))
    const n = Number(m.n)
    // Dos a la vez: gana el mismo para todos.
    const wins = n > film.n || (n === film.n && (from === film.by || !film.by || from < film.by))
    if (!Number.isSafeInteger(n) || !wins) return
    const who = call.others.find(o => o.id === from)?.name ?? ''
    if (m.t === 'close') {
      if (!film.id) return
      closeFilm(false)
      film.n = n
      return void notify(`${who} ha cerrado el vídeo.`)
    }
    const file = lineOf(m.id)?.file
    const at = Number(m.at)
    // Solo lo que está en el chat.
    if (!file || !isFilm(file) || !Number.isFinite(at) || (n === film.n && !film.id)) return
    if (film.id !== m.id) notify(`${who} pone un vídeo para verlo a la vez.`, 4000)
    else if (n > film.n && m.playing !== film.playing) notify(m.playing ? `${who} le da a seguir.` : `${who} lo para.`, 1600)
    put({ id: m.id, playing: !!m.playing, at: Math.max(0, at) + (m.playing ? TRAVEL : 0), n, by: from })
  },
})

watch(
  () => call.phase,
  phase => {
    if (phase === 'in') return
    closeFilm(false)
    film.n = 0
  },
)
