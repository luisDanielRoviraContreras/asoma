import { invoke } from '@tauri-apps/api/core'
import { shallowReactive, watch } from 'vue'
import { call, currentIce, openChat } from './call'
import { save, spareIps, type Saving } from './desk'
import type { Mate } from './mates'
import { clear, notify } from './notice'
import { Receiving, Sending, SILENCE, type RoadSay } from './road'
import { play } from './sounds'

/**
 * El chat con cada compañero: se queda guardado en los dos ordenadores y no hace falta estar en una llamada. Lo que se
 * escribe o se deja con la otra persona desconectada sale cuando se conecte. Lo guarda la app (`notes.rs`); los archivos
 * van directos de una ventana a la otra.
 */
export interface Letter {
  id: string
  at: number
  text: string
  file: { name: string; size: number } | null
  mine: boolean
  /** Mío: ya lo tiene. */
  there: boolean
  /** El archivo ha llegado entero. */
  taken: boolean
  path: string | null
}
export type LetterNews =
  | { t: 'note'; id: string; line: Letter; fresh: boolean }
  | { t: 'fetch'; id: string; note: string; from: number }
  | { t: 'road'; id: string; data: RoadSay }

export const talk = shallowReactive({
  /** Con quién está abierto. */
  id: '',
  lines: [] as Letter[],
})
/** Lo que va o viene ahora, de 0 a 1 y a cuántos bytes por segundo. Por número de mensaje. */
export const moving = shallowReactive(new Map<string, { part: number; speed: number }>())
/** Copiándose para dejarlo: aún no es un mensaje. */
export const packing = shallowReactive(new Map<string, { to: string; name: string; part: number }>())

let mates: () => Mate[] = () => []
const online = (id: string) => mates().some(m => m.id === id && m.mood !== 'off')

export async function openTalk(id: string) {
  if (call.chatOpen) openChat(false)
  talk.id = id
  const lines = await invoke<Letter[]>('notes', { id })
  if (talk.id !== id) return
  talk.lines = lines
  look()
}
export const closeTalk = () => ((talk.id = ''), (talk.lines = []))
/** Lo que se ve, está visto. */
function look() {
  if (!talk.id || document.hidden) return
  void invoke('notes_seen', { id: talk.id })
  clear(n => !!n.said)
}

const number = () => crypto.randomUUID().replaceAll('-', '')
export const writeTo = (id: string, text: string) => post(id, { id: number(), at: Date.now(), text, file: null })
async function post(id: string, note: Pick<Letter, 'id' | 'at' | 'text' | 'file'>) {
  const line = await invoke<Letter>('note_write', { id, note })
  if (talk.id === id) talk.lines = [...talk.lines, line]
}

/* Dejar archivos */

const PART = 4 * 2 ** 20
/** Lo copia antes: así llega aunque se cierre la app, se mueva el original o tarde días en conectarse. */
export async function leave(id: string, files: Iterable<File>) {
  for (const file of [...files].slice(0, 30)) {
    const note = number()
    packing.set(note, { to: id, name: file.name, part: 0 })
    try {
      for (let at = 0; at === 0 || at < file.size; at += PART) {
        const bytes = new Uint8Array(await file.slice(at, at + PART).arrayBuffer())
        if (!packing.has(note)) throw null
        await invoke('parcel_write', bytes, { headers: { note, first: at ? '0' : '1' } })
        packing.set(note, { to: id, name: file.name, part: Math.min(1, (at + PART) / file.size) })
      }
      await post(id, { id: note, at: Date.now(), text: '', file: { name: file.name, size: file.size } })
    } catch (e) {
      void invoke('parcel_drop', { note })
      if (e !== null) notify(typeof e === 'string' ? e : `«${file.name}» no se puede leer.`, 5000)
    }
    packing.delete(note)
  }
}
export const giveUp = (note: string) => packing.delete(note)

/* Que lleguen. Quien recibe pide, y si se corta vuelve a pedir desde donde iba */

/** En la conexión, los archivos van por número, y los dos lo sacan del mismo sitio. */
const short = (note: string) => parseInt(note.slice(0, 8), 16)
const outs = new Map<string, { road: Sending; carries: Set<number> }>()
const ins = new Map<string, Receiving>()
/** Para saber cada uno por dónde le ven los demás. Con la llamada en marcha, lo mismo que ella. */
const STUN = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }]
const links = (id: string) => ({
  ice: currentIce().length ? currentIce() : STUN,
  avoid: spareIps,
  say: (data: RoadSay) => void invoke('team_road', { id, data }),
})

interface Coming {
  from: string
  note: string
  size: number
  upTo: number
  sink: Saving
  work: Promise<unknown>
  asked: number
  seen: { at: number; got: number }
}
const comings = new Map<number, Coming>()
const starting = new Set<string>()

async function want(from: string, line: Letter) {
  const n = short(line.id)
  if (line.mine || !line.file || line.taken || comings.has(n) || starting.has(line.id) || !online(from)) return
  starting.add(line.id)
  try {
    const sink = await save(line.file.name)
    const job: Coming = { from, note: line.id, size: line.file.size, upTo: 0, sink, work: Promise.resolve(), asked: performance.now(), seen: { at: performance.now(), got: 0 } }
    comings.set(n, job)
    if (!line.file.size) return await finish(n, job)
    moving.set(line.id, { part: 0, speed: 0 })
    ask(job)
  } catch (e) {
    notify(String(e), 5000)
  } finally {
    starting.delete(line.id)
  }
}
function ask(job: Coming) {
  job.asked = performance.now()
  void invoke('note_fetch', { id: job.from, note: job.note, from: job.upTo })
}
async function finish(n: number, job: Coming) {
  comings.delete(n)
  moving.delete(job.note)
  const path = await job.sink.end()
  await invoke('note_taken', { id: job.from, note: job.note, path })
}
function fail(n: number, job: Coming, why: unknown) {
  comings.delete(n)
  moving.delete(job.note)
  job.sink.stop()
  notify(String(why), 5000)
}

function take(from: string, tag: string) {
  const old = ins.get(from)
  if (old?.tag === tag) return old
  old?.close()
  const road = new Receiving(tag, links(from), n => {
    const job = comings.get(n)
    if (job?.from !== from) return null
    return {
      size: job.size,
      from: job.upTo,
      add(bytes) {
        job.upTo += bytes.length
        const upTo = job.upTo
        return (job.work = job.work
          .then(async () => {
            if (comings.get(n) !== job) return
            await job.sink.write(bytes)
            const now = performance.now()
            if (now - job.seen.at > 500) {
              moving.set(job.note, { part: upTo / job.size, speed: ((upTo - job.seen.got) * 1000) / (now - job.seen.at) })
              job.seen = { at: now, got: upTo }
            }
            if (upTo === job.size) await finish(n, job)
          })
          .catch(e => fail(n, job, e)))
      },
    }
  })
  ins.set(from, road)
  return road
}

/** Una conexión que se ha quedado callada se da por rota, y se vuelve a pedir si está. */
setInterval(() => {
  const now = performance.now()
  for (const job of comings.values()) {
    if (now - Math.max(job.asked, ins.get(job.from)?.heard ?? 0) < SILENCE || !online(job.from)) continue
    ins.get(job.from)?.close()
    ins.delete(job.from)
    moving.set(job.note, { part: job.upTo / job.size, speed: 0 })
    ask(job)
  }
}, 2000)

function give(to: string, note: string, from: number) {
  const n = short(note)
  let out = outs.get(to)
  // Lo pide otra vez: por la de antes no le llegaba.
  if (out?.carries.has(n)) {
    outs.delete(to)
    out.road.close()
    out = undefined
  }
  if (!out) {
    const made = {
      carries: new Set<number>(),
      road: new Sending(number().slice(0, 12), links(to), 250e3, () => {
        setTimeout(() => {
          if (outs.get(to) !== made || made.road.active) return
          outs.delete(to)
          made.road.close()
        }, 20_000)
      }),
    }
    outs.set(to, (out = made))
  }
  const here = out
  here.carries.add(n)
  void invoke<Letter[]>('notes', { id: to }).then(lines => {
    const size = lines.find(l => l.id === note)?.file?.size
    if (!size) return
    here.road.add({
      n,
      from,
      blob: { size, slice: (a, b) => ({ arrayBuffer: () => invoke<ArrayBuffer>('parcel_read', { note, at: a, long: Math.min(b, size) - a }) }) },
      progress: upTo => moving.set(note, { part: upTo / size, speed: here.road.rate }),
      over(how) {
        here.carries.delete(n)
        moving.delete(note)
        if (how === 'broken' && outs.get(to) === here) outs.delete(to)
      },
    })
  })
}

export function hearLetter(news: LetterNews) {
  if (news.t === 'fetch') return give(news.id, news.note, news.from)
  if (news.t === 'road') {
    const m = news.data
    const mine = outs.get(news.id)?.road
    if (mine?.tag === m.tag) return void mine.hear(m)
    if ('answer' in m || ('ice' in m && !m.mine)) return
    return void take(news.id, m.tag).hear(m)
  }
  const { id, line, fresh } = news
  if (talk.id === id) {
    const at = talk.lines.findIndex(l => l.id === line.id && l.mine === line.mine)
    talk.lines = at < 0 ? [...talk.lines, line] : talk.lines.with(at, line)
    look()
  }
  if (!fresh) return
  void want(id, line)
  if (talk.id === id && !document.hidden) return
  void play('message')
  const who = mates().find(m => m.id === id)?.name ?? ''
  notify({ who, text: line.file ? `Te deja «${line.file.name}»` : line.text, said: true, action: { label: 'Responder', run: () => void openTalk(id) } }, 8000)
}

/** `friends`: quiénes son y si están. Al conectarse alguien, se le pide lo que dejó. */
export function startLetters(friends: () => Mate[]) {
  mates = friends
  document.addEventListener('visibilitychange', look)
  watch(
    () => call.chatOpen,
    on => on && closeTalk(),
  )
  watch(
    () =>
      friends()
        .filter(m => m.mood !== 'off')
        .map(m => m.id)
        .join(),
    async (now, was = '') => {
      for (const id of now.split(',').filter(id => id && !was.split(',').includes(id))) for (const line of await invoke<Letter[]>('notes', { id })) void want(id, line)
    },
    { immediate: true },
  )
  watch(
    () => friends().some(m => m.id === talk.id),
    here => !here && talk.id && closeTalk(),
  )
}
