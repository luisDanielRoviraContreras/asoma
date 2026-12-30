/** Los compañeros, tal como los cuenta la app. Lo usan la ventana y las burbujas, que son dos páginas distintas. */
import { invoke } from '@tauri-apps/api/core'
import type { LetterNews } from './letters'
import { listed } from './text'

export type Mood = 'off' | 'active' | 'idle' | 'away' | 'busy'

export interface Mate {
  id: string
  name: string
  /** Como `data:`. Vacía: sus iniciales. */
  photo: string
  mood: Mood
  /** Segundos que llevaba sin tocar nada cuando se supo. */
  quiet: number
  /** La llamada se abre en su ordenador. */
  theirs: boolean
  /** Aún no se ha llegado a hablar con su app. */
  pending: boolean
  /** Mensajes suyos que no se han visto. */
  unread: number
  /** Quién está en su sala, si la tiene abierta y puedo entrar. */
  room: string[] | null
}

export interface View {
  card: { name: string; photo: string }
  mood: Mood
  busy: boolean
  auto: boolean
  bubbles: boolean
  friends: Mate[]
}

export interface Way {
  link: string
  pass: string
}

export type No = 'declined' | 'busy' | 'talking'

export type News =
  | { t: 'view'; view: View }
  | { t: 'ring'; id: string; way: Way | null }
  | { t: 'cancel' | 'missed' | 'enter'; id: string }
  | { t: 'come'; id: string; way: Way | null }
  | { t: 'answer'; id: string; no: No | null; way: Way | null }
  | { t: 'dropped'; name: string }
  | LetterNews

export const getView = () => invoke<View>('team')

/** Cómo está, en palabras. `since`: cuándo se supo. */
export function moodText(m: Mate, since: number) {
  if (m.room) return m.room.length > 1 ? `En su sala, con ${listed(m.room.filter(n => n !== m.name))}` : 'En su sala'
  if (m.pending && m.mood === 'off') return 'Conectando por primera vez…'
  const min = Math.floor((m.quiet + (Date.now() - since) / 1000) / 60)
  const ago = min < 1 ? '' : min < 60 ? ` desde hace ${min} min` : min < 1440 ? ` desde hace ${Math.floor(min / 60)} h` : ' desde hace días'
  return { off: 'Desconectado', active: 'Activo', idle: `Ausente${ago}`, away: `Inactivo${ago}`, busy: 'No molestar' }[m.mood]
}
