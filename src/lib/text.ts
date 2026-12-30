/** Un mensaje partido en texto y links. */
export function pieces(text: string) {
  return text
    .split(/(https?:\/\/[^\s<>"']*[^\s<>"'.,;:!?)\]])/gi)
    .map((t, i) => ({ t, url: i % 2 === 1 }))
    .filter(p => p.t)
}

/** Si un mensaje es solo un link: a dónde va, su dominio y el resto de la dirección. */
export function onlyLink(text: string) {
  const [one, more] = pieces(text.trim())
  if (!one?.url || more || !URL.canParse(one.t)) return null
  const url = new URL(one.t)
  const rest = `${url.pathname}${url.search}${url.hash}`
  return { href: one.t, site: url.hostname.replace(/^www\./, ''), rest: rest === '/' ? '' : readable(rest) }
}
function readable(path: string) {
  try {
    return decodeURI(path)
  } catch {
    return path
  }
}

const signs = 'Segmenter' in Intl ? new Intl.Segmenter('es', { granularity: 'grapheme' }) : null

/** Hasta tres emojis y nada más. */
export function onlyEmoji(text: string) {
  if (!signs || text.length > 40) return false
  const all = Array.from(signs.segment(text.replace(/\s/g, '')), s => s.segment)
  return all.length > 0 && all.length < 4 && all.every(s => /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(s))
}

/** «PDF», «ZIP»… Nada, si el nombre no lo dice. */
export const extension = (name: string) => name.match(/[^.]\.([a-z0-9]{1,5})$/i)?.[1]?.toUpperCase() ?? ''

/** Un nombre largo, acortado por en medio: el final dice de qué versión es y qué clase de archivo. */
export const middle = (name: string, max: number) => (name.length <= max ? name : `${name.slice(0, max - 8).trimEnd()}…${name.slice(-7)}`)

/** «340 KB», «12,4 MB». De mil en mil, como los cuentan el Finder y los navegadores. */
export function weight(bytes: number) {
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB']
  let step = 0
  while (bytes >= 999.5 && step < units.length - 1) {
    bytes /= 1000
    step++
  }
  return `${bytes.toLocaleString('es', { maximumFractionDigits: step > 1 && bytes < 100 ? 1 : 0 })} ${units[step]}`
}

/** «Ana», «Ana y Eva», «Ana, Eva y Sam». */
export const listed = (names: string[]) => new Intl.ListFormat('es').format(names)

/** Lo que falta para que acabe, a ese ritmo de bytes por segundo. Vacío si aún no se sabe. */
export function left(bytes: number, speed: number, before = '') {
  if (speed < 1000 || bytes <= 0) return ''
  const seconds = bytes / speed
  if (seconds < 60) return `${before}${Math.max(1, Math.round(seconds))} s`
  if (seconds < 3600) return `${before}${Math.round(seconds / 60)} min`
  return `${before}${Math.floor(seconds / 3600)} h ${Math.round((seconds % 3600) / 60)} min`
}
