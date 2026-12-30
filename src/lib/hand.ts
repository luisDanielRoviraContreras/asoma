import { invoke } from '@tauri-apps/api/core'
import { ref, shallowRef, watch } from 'vue'
import { attend, call, tell } from './call'
import { desktop, mac, nudgeOwner, open } from './desk'
import { pen } from './ink'
import { media, phone } from './media'
import { notify } from './notice'
import { play } from './sounds'

/**
 * El mando a distancia: mover el ratón y teclear en la pantalla que comparte otra persona. Hay que pedirlo y que lo deje.
 * Solo se puede dejar desde la app de escritorio, que es la que toca el ordenador (`remote.rs`); pedirlo, desde cualquiera.
 */
export interface Held {
  main?: boolean
  ctrl?: boolean
  alt?: boolean
  shift?: boolean
}
export type Act =
  | { t: 'move'; x: number; y: number }
  | { t: 'down' | 'up'; x: number; y: number; button: number; count: number; with: Held }
  | { t: 'wheel'; dx: number; dy: number }
  | { t: 'key'; code: string; with: Held }
  | { t: 'text'; text: string }

type Say =
  /** Lo que comparto se puede manejar desde fuera. */
  | { t: 'able'; on: boolean }
  | { t: 'ask' }
  /** Ya no lo quiero. */
  | { t: 'leave' }
  | { t: 'answer'; on: boolean }
  | { t: 'do'; acts: Act[] }

const send = (to: string, m: Say) => tell(to, 'hand', JSON.stringify(m))
const nameOf = (id: string) => call.others.find(o => o.id === id)?.name ?? ''

/* Quien comparte */

/** Quién lo pide, y quién lo tiene. */
export const asking = shallowRef<{ id: string; name: string } | null>(null)
export const guest = shallowRef<{ id: string; name: string } | null>(null)
const able = () => desktop && (mac || /Windows/.test(navigator.userAgent)) && !!media.screen && !media.mobile

export async function allow(yes: boolean) {
  const who = asking.value
  asking.value = null
  if (!who) return
  const track = media.screen
  if (yes && track) {
    try {
      await invoke('control_start', { source: { source: track.label } })
      // Mientras el sistema preguntaba se puede haber dejado de compartir, o haberse ido.
      if (media.screen === track && call.others.some(o => o.id === who.id)) {
        if (guest.value && guest.value.id !== who.id) send(guest.value.id, { t: 'answer', on: false })
        guest.value = who
        return void send(who.id, { t: 'answer', on: true })
      }
      void invoke('control_stop')
    } catch (e) {
      if (e === 'permission')
        notify(
          mac
            ? { text: 'Dale a Asoma permiso de «Accesibilidad» y que te lo pida otra vez', action: { label: 'Abrir Ajustes', run: () => open('x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility') } }
            : 'El sistema no deja controlar la pantalla.',
          12_000,
        )
      else notify('No se puede dejar el control de esto. Prueba a compartir la pantalla entera.', 6000)
    }
  }
  send(who.id, { t: 'answer', on: false })
}

/** Se acaba. `quiet`: ya se sabe por qué. */
export function takeBack(quiet = true) {
  const who = guest.value
  if (!who) return
  guest.value = null
  void invoke('control_stop')
  send(who.id, { t: 'answer', on: false })
  if (!quiet) notify(`${who.name} ya no controla tu pantalla: has cambiado lo que compartes.`, 5000)
}

function run(acts: Act[]) {
  invoke('control_act', { acts }).catch(e => e === 'lost' && takeBack(false))
}

/* Quien lo pide */

/** Qué pantallas se dejan, por persona. */
export const lends = shallowRef(new Set<string>())
/** De quién es la pantalla que controlo, o la que he pedido. */
export const holding = ref('')
export const waiting = ref('')
let limit = 0

export const canHold = (id: string) => !phone && lends.value.has(id)
export function hold(id: string) {
  if (holding.value === id || waiting.value === id) return drop()
  drop()
  pen.value = false
  if (!send(id, { t: 'ask' })) return
  waiting.value = id
  notify(`Se lo has pedido a ${nameOf(id)}.`)
  limit = window.setTimeout(() => waiting.value === id && (drop(), notify(`${nameOf(id)} no ha contestado.`)), 45_000)
}
export function drop() {
  clearTimeout(limit)
  const id = holding.value || waiting.value
  holding.value = waiting.value = ''
  packed = []
  if (id) send(id, { t: 'leave' })
}

/* Lo que hago sale unas sesenta veces por segundo. De los movimientos, solo el último */

let packed: Act[] = []
let timer = 0
export function act(one: Act) {
  if (!holding.value) return
  const last = packed.at(-1)
  if (one.t === 'move' && last?.t === 'move') packed[packed.length - 1] = one
  else if (one.t === 'wheel' && last?.t === 'wheel') packed[packed.length - 1] = { t: 'wheel', dx: last.dx + one.dx, dy: last.dy + one.dy }
  else packed.push(one)
  timer ||= window.setTimeout(() => {
    timer = 0
    if (holding.value && packed.length) send(holding.value, { t: 'do', acts: packed })
    packed = []
  }, 16)
}

/* Lo que llega */

attend('hand', {
  open: id => able() && send(id, { t: 'able', on: true }),
  gone: forget,
  data(from, data) {
    if (typeof data !== 'string') return
    const m = JSON.parse(data) as Say
    if (m.t === 'do') return void (guest.value?.id === from && Array.isArray(m.acts) && run(m.acts.slice(0, 200)))
    if (m.t === 'ask') {
      if (!able()) return void send(from, { t: 'answer', on: false })
      // Uno cada vez: el segundo espera a que se conteste al primero.
      if (asking.value && asking.value.id !== from) return void send(from, { t: 'answer', on: false })
      asking.value = { id: from, name: nameOf(from) }
      void play('knock')
      void nudgeOwner()
    } else if (m.t === 'leave') {
      if (asking.value?.id === from) asking.value = null
      if (guest.value?.id === from) takeBack()
    } else if (m.t === 'able') {
      const now = new Set(lends.value)
      if (m.on) now.add(from)
      else now.delete(from)
      lends.value = now
      if (!m.on && [holding.value, waiting.value].includes(from)) drop()
    } else if (m.t === 'answer') {
      if (m.on && waiting.value === from) {
        clearTimeout(limit)
        waiting.value = ''
        holding.value = from
        notify(`Controlas la pantalla de ${nameOf(from)}. Si mueve su ratón, el suyo manda.`, 4500)
      } else if (!m.on && [holding.value, waiting.value].includes(from)) {
        const had = holding.value === from
        clearTimeout(limit)
        holding.value = waiting.value = ''
        notify(had ? `Ya no controlas la pantalla de ${nameOf(from)}.` : `${nameOf(from)} ha dicho que no.`)
      }
    }
  },
})

/** La conexión se ha caído o se ha ido: quien vuelva, que lo pida otra vez. */
function forget(id: string) {
  if (asking.value?.id === id) asking.value = null
  if (guest.value?.id === id) takeBack()
  if (holding.value === id || waiting.value === id) drop()
  if (lends.value.has(id)) lends.value = new Set([...lends.value].filter(o => o !== id))
}

watch(
  () => media.screen,
  () => {
    // El permiso era para lo que se compartía entonces.
    asking.value = null
    takeBack()
    for (const o of call.others) send(o.id, { t: 'able', on: able() })
  },
)
watch(pen, on => on && drop())
watch(
  () => call.phase,
  phase => {
    if (phase === 'in') return
    asking.value = null
    takeBack()
    drop()
    lends.value = new Set()
  },
)
