import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import { call } from './call'
import { comeBack, desktop, showMini, shrink } from './desk'
import { prefs } from './prefs'

/**
 * La ventanita con las caras, para cuando la llamada no se ve. Es otra ventana de esta misma página: lo que hay dentro
 * lo pinta `Mini.vue` desde aquí. En la app la pone el sistema encima de todo; en Chrome y Edge, el navegador. Safari y
 * Firefox solo saben sacar un vídeo suelto, así que ahí no hay.
 */
const SIZE = { width: 304, height: 236 }
const pip = window.documentPictureInPicture
export const canMini = desktop || !!pip

/** Dónde pintarla, mientras se ve. */
export const mini = shallowRef<Window | null>(null)

/** Con los mismos estilos que la página. */
async function dress(win: Window) {
  const sheets = [...document.querySelectorAll('link[rel="stylesheet"], style')].map(sheet => win.document.importNode(sheet, true))
  const loaded = sheets.map(sheet => sheet.tagName === 'LINK' && new Promise(done => (sheet.addEventListener('load', done), sheet.addEventListener('error', done))))
  win.document.documentElement.lang = 'es'
  win.document.title = 'Asoma'
  win.document.head.append(...sheets)
  // Los atajos valen igual desde ella.
  win.addEventListener('keydown', e => void dispatchEvent(new KeyboardEvent('keydown', e)))
  await Promise.all(loaded)
}

/** La página lleva un momento sin verse: tapada, minimizada, en otra pestaña o en otro escritorio. */
export const hidden = ref(false)
/** Se ha pedido con su botón, aunque no esté puesto que salga sola. */
const asked = ref(false)
/** Se ha quitado. Vuelve la próxima vez. */
const closed = ref(false)
let wait = 0
document.addEventListener('visibilitychange', () => {
  clearTimeout(wait)
  if (document.visibilityState !== 'visible') return void (wait = window.setTimeout(() => (hidden.value = true), 300))
  hidden.value = asked.value = closed.value = false
  if (desktop) prepare()
  else mini.value?.close()
})

/* En la app. Está creada, y escondida, desde que empieza la llamada: con la ventana principal minimizada ya no se puede abrir. */

let own: Window | null = null
function prepare() {
  if (own || call.phase !== 'in' || document.visibilityState !== 'visible') return
  own = window.open('about:blank', 'mini', `popup,width=${SIZE.width},height=${SIZE.height}`)
  if (own) void dress(own)
}

if (desktop) {
  watch(() => call.phase, prepare)
  const wanted = computed(() => hidden.value && call.phase === 'in' && call.others.length > 0 && (prefs.mini || asked.value) && !closed.value)
  watch(wanted, async on => {
    mini.value = on ? own : null
    // Se pinta antes de enseñarla, para que no salga vacía.
    await nextTick()
    await showMini(!!mini.value)
  })
}

/* En el navegador */

async function float() {
  const win = await pip?.requestWindow(SIZE)
  if (!win) return
  win.addEventListener('pagehide', () => (mini.value = null))
  await dress(win)
  if (!win.closed) mini.value = win
}

if (!desktop && pip) {
  // Chrome y Edge la sacan solos al cambiar de pestaña. La primera vez preguntan si se les deja.
  watch(
    () => call.phase === 'in' && prefs.mini,
    on => {
      try {
        navigator.mediaSession.setActionHandler('enterpictureinpicture' as MediaSessionAction, on ? () => void (call.others.length && float()) : null)
      } catch {
        // Este no lo hace solo. Queda el botón.
      }
    },
  )
  watch(() => call.phase, phase => phase !== 'in' && mini.value?.close())
}

/** Su botón. En la app, además, quita de en medio la ventana de la llamada. */
export async function toggleMini() {
  if (desktop) {
    asked.value = true
    await shrink()
  } else if (mini.value) mini.value.close()
  else await float()
}

export function closeMini() {
  if (desktop) closed.value = true
  else mini.value?.close()
}

/** Volver a la llamada. */
export function goBack() {
  if (desktop) return void comeBack()
  window.focus()
  mini.value?.close()
}
