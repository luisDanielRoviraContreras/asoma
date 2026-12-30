import { reactive, watch } from 'vue'

/** Lo que se recuerda en este equipo de una llamada a otra. */
const DEFAULTS = {
  name: '',
  /** Vacío: el que tenga elegido el sistema. */
  mic: '',
  cam: '',
  speaker: '',
  quality: '1080' as '720' | '1080' | 'max',
  screen: 'text' as 'text' | 'motion',
  /** Lo más que se manda al compartir pantalla. */
  screenQuality: 'max' as '720' | '1080' | 'max',
  /**
   * Mandar con la pantalla el sonido del ordenador. En la app de Mac; en un navegador se marca al elegir qué compartir.
   * Antes se llamaba `sound` y venía apagado: con otro nombre, a quien lo tenga guardado así también se le enciende.
   */
  screenSound: true,
  /** Quitar ruido de fondo. */
  clean: true,
  mirror: true,
  /** Abrir un puerto del router durante la llamada, para quien no pueda conectar directo. */
  help: true,
  /** Nadie entra en mis llamadas hasta que diga que sí. */
  ask: true,
  /** Silenciarse con el teclado desde cualquier app. */
  muteKey: true,
  /** Al irse a otra app o a otra pestaña salen las caras en una ventana pequeña. */
  mini: true,
  corner: 'br' as 'tl' | 'tr' | 'bl' | 'br',
  /** Ya se dio permiso una vez: la cámara se enciende sin preguntar. */
  known: false,
}

const PLACE = 'videollamadas'

function load() {
  const out = { ...DEFAULTS }
  try {
    const saved = JSON.parse(localStorage.getItem(PLACE) ?? '{}')
    for (const k of Object.keys(DEFAULTS) as (keyof typeof DEFAULTS)[]) {
      if (typeof saved[k] === typeof DEFAULTS[k]) Object.assign(out, { [k]: saved[k] })
    }
  } catch {
    // Navegación privada o datos rotos: se empieza de cero.
  }
  return out
}

export const prefs = reactive(load())

/** Hay un nombre por el que llamar a la persona: al menos una letra, un número o un emoji. */
export const hasName = () => /[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(prefs.name)

watch(prefs, now => {
  try {
    localStorage.setItem(PLACE, JSON.stringify(now))
  } catch {
    // Sin sitio donde guardar, la llamada funciona igual.
  }
})
