import { convertFileSrc, invoke, isTauri } from '@tauri-apps/api/core'
import { computed, ref, shallowRef } from 'vue'

/** Lo que solo hace la app de escritorio. Los invitados entran desde el navegador y no pasan por aquí. */
export const desktop = isTauri()
export const mac = /Mac/.test(navigator.userAgent)

export type Link = { state: 'off' | 'opening' } | { state: 'ready'; url: string } | { state: 'failed'; why: string }

/** El link público que lleva a este ordenador. */
export const link = shallowRef<Link>({ state: 'off' })

interface Started {
  room: string
  hostKey: string
  server: string
}

export async function listenToLink() {
  if (!desktop) return
  const { listen } = await import('@tauri-apps/api/event')
  await listen<Link>('link', e => (link.value = e.payload))
  await listen<number>('waiting', e => (waiting.value = e.payload))
  if (mac) canHear.value = await invoke<boolean>('sound_able')
  own.value = await invoke<Own | null>('own_link')
  link.value = await invoke<Link>('link_state')
}

/**
 * En el Mac, un marco verde sobre la ventana o la pantalla que se comparte de verdad, con su botón para parar.
 * El tamaño va en píxeles: es como la app sabe cuál es.
 */
export function frame(what: { screen: boolean; width: number; height: number } | null) {
  if (!desktop || !mac) return
  void invoke(what ? 'frame' : 'unframe', what ? { what } : {}).catch(() => {})
}
/** Lo que alguien señala o dibuja en mi pantalla, para pintarlo también sobre la de verdad. */
export interface InkOver {
  who: string
  name: string
  color: string
  at: [number, number] | null
  line: number | null
  add: number[]
}
export function inkOver(ink: InkOver) {
  if (desktop && mac) void invoke('ink', { ink }).catch(() => {})
}

/**
 * Las direcciones de este Mac que no son la principal: VPN, máquinas virtuales… Quien abra el link en este mismo Mac las dará
 * también como suyas, y WebKit se lía con desde cuál contestar: la primera imagen llega y se queda congelada unos segundos.
 */
export const spareIps = async () => (desktop && mac ? invoke<string[]>('spare_ips').catch(() => []) : [])

/* El sonido del ordenador en el Mac, para que vaya con la pantalla */

/** Este macOS deja escucharlo. */
export const canHear = ref(false)
/** Empieza, y dice a cuántas muestras por segundo va. La primera vez espera a que se dé permiso. */
export const hearSystem = () => invoke<number>('sound_start')
/** El trozo siguiente. Espera a que lo haya. */
export const readSystem = () => invoke<ArrayBuffer>('sound_read')
export const stopSystem = () => void invoke('sound_stop')

/** Los dos botones del marco que va sobre lo que se comparte. */
export async function onFrame(stop: () => void, swap: () => void) {
  if (!desktop) return
  const { listen } = await import('@tauri-apps/api/event')
  await listen('unshare', stop)
  await listen('reshare', swap)
}

export const startCall = (name: string, help: boolean, ask: boolean) => invoke<Started>('start_call', { name, help, ask })
export const endCall = () => invoke('end_call')

/* El link fijo: una dirección de mi dominio que siempre trae a este ordenador */

export interface Own {
  host: string
  room: string
  on: boolean
}
export const own = shallowRef<Own | null>(null)
export const ownLink = computed(() => (own.value ? `https://${own.value.host}/r/${own.value.room}` : ''))
/** El link que se reparte ahora es el fijo: está encendido y responde. */
export const fixed = computed(() => !!own.value?.on && link.value.state === 'ready' && link.value.url === `https://${own.value.host}`)
/** Personas que esperan en su puerta sin que haya llamada. */
export const waiting = ref(0)

/**
 * Conecta un nombre de mi dominio. Si ya lleva a otro sitio no lo toca, y devuelve la dirección entera.
 * `onPage` recibe la web donde hay que dar permiso y, cuando ya está dado, nada.
 */
export async function connectOwn(label: string, name: string, replace: boolean, onPage: (url: string) => void) {
  const { listen } = await import('@tauri-apps/api/event')
  const stop = await listen<string>('own-page', e => onPage(e.payload))
  try {
    const got = await invoke<{ state: 'done'; own: Own } | { state: 'taken'; host: string }>('connect_own', { label, name, replace })
    if (got.state === 'taken') return got.host
    own.value = got.own
    return ''
  } finally {
    stop()
  }
}
export const cancelOwn = () => invoke('cancel_own')

export async function switchOwn(on: boolean) {
  own.value = await invoke<Own | null>('switch_own', { on })
}
/** Un código nuevo: con el link de antes ya no se entra. */
export async function renewOwn() {
  own.value = await invoke<Own | null>('renew_own')
}
export async function forgetOwn() {
  await invoke('forget_own')
  own.value = null
}

export async function copy(text: string) {
  if (desktop) await invoke('plugin:clipboard-manager|write_text', { text })
  else await navigator.clipboard.writeText(text)
}

export function open(url: string) {
  if (desktop) void invoke('plugin:opener|open_url', { url })
  else window.open(url, '_blank', 'noopener')
}

/** Los ajustes del sistema donde se da permiso de cámara, de micrófono o, en el Mac, para el sonido del ordenador. */
export function openPermissions(kind: 'mic' | 'cam' | 'sound') {
  if (mac) open(`x-apple.systempreferences:com.apple.preference.security?Privacy_${{ mic: 'Microphone', cam: 'Camera', sound: 'ScreenCapture' }[kind]}`)
  else open(kind === 'mic' ? 'ms-settings:privacy-microphone' : 'ms-settings:privacy-webcam')
}

const appWindow = async () => (await import('@tauri-apps/api/window')).getCurrentWindow()

/** Bota el icono o parpadea en la barra de tareas si la ventana no está delante. */
export async function nudgeOwner() {
  if (!desktop || document.hasFocus()) return
  const { UserAttentionType } = await import('@tauri-apps/api/window')
  await (await appWindow()).requestUserAttention(UserAttentionType.Informational)
}

/* Guardar en Descargas, trozo a trozo */

export interface Saving {
  write(bytes: Uint8Array): Promise<unknown>
  /** Dice dónde ha quedado. */
  end(): Promise<string>
  stop(): void
}
/** `keep`: si la app se cierra a medias, lo que haya se queda. */
export async function save(name: string, keep = false): Promise<Saving> {
  const id = await invoke<number>('save_begin', { name, keep })
  return {
    write: bytes => invoke('save_write', bytes, { headers: { file: String(id) } }),
    end: () => invoke<string>('save_end', { id }),
    stop: () => void invoke('save_drop', { id }),
  }
}
/** Enseña en su carpeta algo que se ha guardado. */
export const reveal = (path: string) => invoke('reveal', { path })

/** La dirección de un vídeo guardado desde aquí, para verlo dentro de la app. */
export async function playSaved(path: string) {
  await invoke('play_saved', { path })
  return convertFileSrc(path)
}

/* Las notas de una llamada: las voces se guardan aquí y las resume este Mac */

export interface Recapped {
  title: string
  points: string[]
  tasks: string[]
  lines: { who: string; at: number; text: string }[]
  /** Por qué no hay resumen, si solo ha salido lo dicho. */
  why: string
}
export const recapAble = () => invoke<boolean>('recap_able').catch(() => false)
export const recapBegin = () => invoke('recap_begin')
/** Un trozo de la voz `n`, desde esa muestra. */
export const recapWrite = (n: number, at: number, pcm: Int16Array<ArrayBuffer>) =>
  invoke('recap_write', new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength), { headers: { voice: String(n), at: String(at) } })
export const recapEnd = (call: string, voices: { n: number; name: string }[]) => invoke('recap_end', { call, voices })
export const recapNext = () => invoke<{ call: string; out: Recapped } | null>('recap_next')

/* Silenciarse desde cualquier app */

export const MUTE_KEY = mac ? '⇧⌘M' : 'Ctrl + Mayús + M'
/** Otra app ya usa ese atajo. */
export const muteKeyTaken = ref(false)
export async function setMuteKey(on: boolean) {
  const done = await invoke<boolean>('mute_key', { on })
  muteKeyTaken.value = on && !done
}
export async function onMuteKey(press: () => void) {
  const { listen } = await import('@tauri-apps/api/event')
  await listen('mute', press)
}

/* La ventanita con las caras, y volver de ella */

export const showMini = (on: boolean) => invoke('show_mini', { on })
/** Con el botón del ratón pulsado: la ventanita lo sigue hasta que se suelte. */
export const dragMini = () => invoke('drag_mini')
export const comeBack = () => invoke('come_back')
/** Quita de en medio la ventana de la llamada, sin colgar. */
export const shrink = async () => (await appWindow()).minimize()

/** Safari en el iPhone no deja. */
export const canFull = desktop || document.fullscreenEnabled

export async function toggleFull() {
  if (desktop) {
    const w = await appWindow()
    await w.setFullscreen(!(await w.isFullscreen()))
  } else if (document.fullscreenElement) await document.exitFullscreen()
  else await document.documentElement.requestFullscreen()
}

export async function isFull() {
  return desktop ? (await appWindow()).isFullscreen() : !!document.fullscreenElement
}

/** Antes de cerrar la ventana se puede preguntar. `ask` devuelve si hay que pararse. */
export async function beforeClosing(ask: () => boolean) {
  if (!desktop) return
  await (await appWindow()).onCloseRequested(e => {
    if (ask()) e.preventDefault()
  })
}

export async function closeWindow() {
  await (await appWindow()).destroy()
}
