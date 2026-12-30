/** Lo que se dicen la página y el servidor. El otro lado está en `src-tauri/src/call.rs`. */

/** Personas a la vez, contándome a mí. */
export const SEATS = 4

export interface Media {
  mic: boolean
  cam: boolean
  screen: boolean
  /** Está guardando lo que se oye: graba o toma notas. */
  rec: boolean
  /** Solo toma notas. Quien tenga una versión anterior entiende que graba, que también es verdad. */
  notes: boolean
}

export interface Person {
  id: string
  name: string
  host: boolean
  /** Orden de llegada. Entre dos, quien llegó después monta la conexión de vídeo. */
  order: number
  /** Cambia al recargar la página: su vídeo hay que montarlo de nuevo. */
  session: string
  media: Media
  away: boolean
}

export interface Line {
  id: number
  from: string
  name: string
  text: string
  file?: Attached
  at: number
}

/** La ficha de un archivo que alguien ofrece en el chat. Lo que lleva dentro va directo, de persona a persona. */
export interface Attached {
  id: string
  name: string
  size: number
  type: string
  /** Lo que mide, si es una imagen. */
  w?: number
  h?: number
}

export interface Ice {
  urls: string[]
  username?: string
  credential?: string
}

/** Lo que se mandan dos personas para montar su conexión. El servidor lo pasa sin mirarlo. */
export type Signal =
  | { k: 'offer' | 'answer'; tag: string; sdp: string }
  | { k: 'candidate'; tag: string; candidate: RTCIceCandidateInit }
  | { k: 'again'; fresh: boolean }
  /** Alto al que se te ve, en píxeles. 0: todo lo que dé la cámara. `show`: el de mi pantalla, para la que compartas. */
  | { k: 'size'; tall: number; show?: number }
  | { k: 'typing' }
  /** Mi foto, como `data:`. Vacía: ya no tengo. */
  | { k: 'photo'; photo: string }

export type ToServer =
  | { t: 'look'; room: string; here: boolean }
  | { t: 'join'; room: string; name: string; session: string; media: Media; key?: string; hostKey?: string; call?: string }
  | { t: 'state'; media: Media }
  | { t: 'signal'; to: string; data: Signal }
  | { t: 'chat'; text: string; file?: Attached }
  | { t: 'sees' | 'expel'; id: string }
  | { t: 'admit'; id: string; ok: boolean }
  | { t: 'ping' | 'leave' | 'end' }

export type FromServer =
  | { t: 'room'; state: 'open' | 'full' | 'waiting'; host: string; people: string[] }
  | { t: 'welcome'; id: string; key: string; call: string; people: Person[]; chat: Line[]; ice: Ice[]; lasted: number | null }
  | { t: 'joined'; person: Person; lasted: number | null }
  | { t: 'back'; person: Person }
  | { t: 'away' | 'left'; id: string }
  | { t: 'state'; id: string; media: Media }
  | { t: 'signal'; from: string; data: Signal }
  | { t: 'chat'; line: Line }
  | { t: 'ice'; ice: Ice[] }
  /** Quiero entrar y le han preguntado a quien invita. */
  | { t: 'asking' }
  /** Invito yo: alguien quiere entrar, o ya no. */
  | { t: 'knock'; id: string; name: string }
  | { t: 'unknock'; id: string }
  | { t: 'denied'; why: 'full' | 'gone' | 'no' | 'out' }
  | { t: 'ended'; again: boolean }
  | { t: 'pong' }
