/** Dónde va cada cosa. Solo cuentas: ni Vue ni DOM. */

interface Box {
  x: number
  y: number
  w: number
  h: number
}
export interface Place extends Box {
  role: 'big' | 'strip' | 'mini' | 'panel' | 'below'
  /** Lo que ocupan de este marco su cabecera y su pie. Solo en las pantallas compartidas. */
  head?: number
  foot?: number
}
export type Corner = 'tl' | 'tr' | 'bl' | 'br'

export interface Scene {
  w: number
  h: number
  /** Cámaras y pantallas (`…/screen`) de los demás, en orden. Yo voy aparte, como `me`. */
  others: string[]
  /** Comparto algo: se ve también aquí, como `me/screen`, para tenerlo presente. */
  sharing: boolean
  /** Lo que se ve en grande, si hay algo elegido o alguien comparte pantalla. */
  focus: string | null
  /** Ancho entre alto de cada imagen que ya se ha visto. */
  shapes: Record<string, number>
  /** Fuera de la llamada, a mi lado hay un panel para entrar. */
  panel: boolean
  /** Alto que pide el panel cuando va debajo. */
  panelHeight: number
  corner: Corner
  /** A pantalla completa, lo que alguien comparte lo llena todo, sin marco. */
  bare: boolean
  /** Yo, igual de grande que los demás. En la grabación. */
  even?: boolean
}

const GAP = 10
/** De una cámara se ve siempre al menos esta parte: lo justo para pasar de 16:9 a 4:3. De una pantalla, toda. */
const KEEP = 0.75
/** El marco de una pantalla compartida. Va por fuera de la imagen, para no tapar nada de ella. */
const HEAD = 38
const FOOT = 32
const RIM = 2.5

const clamp = (min: number, n: number, max: number) => Math.max(min, Math.min(n, max))
const sum = (all: number[]) => all.reduce((a, b) => a + b, 0)
const area = (all: Box[]) => sum(all.map(b => b.w * b.h))
const isScreen = (k: string) => k.endsWith('/screen')

/** La proporción más parecida a la que se pide sin recortar la imagen de más. */
const near = (ratio: number, shape: number, keep: number) => clamp(shape * keep, ratio, shape / keep)

/** El marco más grande que cabe en un hueco, centrado y sin franjas vacías dentro. */
function fit(cell: Box, shape: number, keep: number, frame = false): Box {
  const [across, down] = frame ? [2 * RIM, HEAD + RIM] : [0, 0]
  const [room, tall] = [cell.w - across, cell.h - down]
  const ratio = near(room / tall, shape, keep)
  const w = Math.min(room, tall * ratio)
  const h = w / ratio
  return { x: cell.x + (room - w) / 2, y: cell.y + (tall - h) / 2, w: w + across, h: h + down }
}

/** Imágenes en fila, todas igual de altas y juntas en el centro. */
function row(shapes: number[], w: number, h: number): Box[] {
  const room = w - GAP * (shapes.length - 1)
  const crop = near(room / h / sum(shapes), 1, KEEP)
  const tall = Math.min(h, room / (sum(shapes) * crop))
  let x = (room - tall * sum(shapes) * crop) / 2
  return shapes.map(shape => {
    const box = { x, y: (h - tall) / 2, w: tall * shape * crop, h: tall }
    x += box.w + GAP
    return box
  })
}

/** En dos filas, una pegada a la otra. */
function pairs(shapes: number[], w: number, h: number): Box[] {
  const half = Math.ceil(shapes.length / 2)
  const [top, bottom] = [shapes.slice(0, half), shapes.slice(half)].map(some => row(some, w, (h - GAP) / 2)) as [Box[], Box[]]
  const [a, b] = [top[0]!.h, bottom[0]!.h]
  const y = (h - a - GAP - b) / 2
  return [...top.map(one => ({ ...one, y })), ...bottom.map(one => ({ ...one, y: y + a + GAP }))]
}

/** Lo mismo en columna: una fila tumbada. */
const column = (shapes: number[], w: number, h: number) =>
  row(shapes.map(s => 1 / s), h, w).map(b => ({ x: b.y, y: b.x, w: b.h, h: b.w }))

/** El rectángulo que las encierra a todas. */
const around = (all: Box[]) => ({
  l: Math.min(...all.map(b => b.x)),
  t: Math.min(...all.map(b => b.y)),
  r: Math.max(...all.map(b => b.x + b.w)),
  b: Math.max(...all.map(b => b.y + b.h)),
})

export function arrange(s: Scene): Record<string, Place> {
  const out = place(s)
  // En píxeles enteros el texto de una pantalla compartida se lee mejor.
  for (const p of Object.values(out)) {
    const [right, bottom] = [Math.round(p.x + p.w), Math.round(p.y + p.h)]
    p.x = Math.round(p.x)
    p.y = Math.round(p.y)
    p.w = right - p.x
    p.h = bottom - p.y
  }
  return out
}

function place(s: Scene): Record<string, Place> {
  const { w, h } = s
  const wide = w >= h
  const out: Record<string, Place> = {}
  const shape = (k: string) => s.shapes[k] ?? 16 / 9
  const keep = (k: string) => (isScreen(k) ? 1 : KEEP)
  if (!w || !h) return out

  if (s.panel) {
    // En un teléfono tumbado no hay alto para ponerlo debajo.
    if (wide && (w >= 720 || h < 340)) {
      const side = Math.min(clamp(340, w * 0.37, 440), w * 0.56)
      out.me = { x: 0, y: 0, w: w - side - GAP, h, role: 'big' }
      out.panel = { x: w - side, y: 0, w: side, h, role: 'panel' }
      return out
    }
    const across = Math.min(w, 560)
    const left = (w - across) / 2
    const below = Math.min(s.panelHeight, h - 150)
    const cell = { x: left, y: 0, w: across, h: h - below - GAP }
    const me = fit(cell, s.shapes.me ?? cell.w / cell.h, 0.55)
    const top = (h - me.h - GAP - below) / 2
    out.me = { ...me, y: top, role: 'big' }
    out.panel = { x: left, y: top + me.h + GAP, w: across, h: below, role: 'below' }
    return out
  }

  const all = [...s.others, ...(s.sharing ? ['me/screen'] : []), 'me']
  // Con dos o tres personas yo voy en pequeño. Con cuatro, todos igual: se reparten mejor.
  const equal = s.even || s.others.length > 2 ? [...s.others, 'me'] : s.others
  const bigs = s.focus && all.includes(s.focus) ? [s.focus] : equal.length ? equal : ['me']
  const rest = all.filter(k => !bigs.includes(k))
  const framed = (k: string) => isScreen(k) && !s.bare

  /** Una, lo más grande que quepa. Varias, en una fila, en una columna o en dos filas: lo que las deje mayores. */
  const group = (w: number, h: number): Box[] => {
    const [only] = bigs
    if (bigs.length === 1 && only) return [fit({ x: 0, y: 0, w, h }, shape(only), keep(only), framed(only))]
    const shapes = bigs.map(shape)
    const ways = [row(shapes, w, h), column(shapes, w, h), ...(bigs.length > 3 ? [pairs(shapes, w, h)] : [])]
    return ways.reduce((best, one) => (area(one) > area(best) ? one : best))
  }
  const show = (boxes: Box[], dx = 0, dy = 0) =>
    bigs.forEach((k, i) => (out[k] = { ...boxes[i]!, x: boxes[i]!.x + dx, y: boxes[i]!.y + dy, role: 'big', ...(framed(k) && { head: HEAD }) }))

  // Solo yo en pequeño: en una esquina, encima. Con algo más, o sobre una pantalla, en una tira aparte que no tape nada.
  if (!rest.length || (rest.length === 1 && rest[0] === 'me' && !isScreen(bigs[0]!))) {
    const big = group(w, h)
    show(big)
    if (rest.length) out.me = { ...mini(s, big, wide, shape('me')), role: 'mini' }
    return out
  }

  const gaps = GAP * (rest.length - 1)
  const foot = (k: string) => (k === 'me/screen' ? FOOT : 0)
  const small = (k: string, box: Box) => (out[k] = { ...box, role: 'strip', ...(foot(k) && { foot: FOOT }) })
  if (wide) {
    // Muy apaisada o muy alta, en pequeño no se vería nada: lleva franjas.
    const tall = rest.map(k => 1 / (isScreen(k) ? clamp(1.25, shape(k), 2.1) : near(16 / 9, shape(k), KEEP)))
    const feet = sum(rest.map(foot))
    const sw = Math.min(clamp(s.sharing ? 172 : 132, w * 0.19, 250), (h - gaps - feet) / sum(tall))
    const big = group(w - sw - GAP, h)
    const edge = around(big)
    const left = (w - (edge.r - edge.l) - GAP - sw) / 2
    show(big, left - edge.l)
    let y = Math.min(edge.t, h - sw * sum(tall) - feet - gaps)
    rest.forEach((k, i) => {
      const sh = sw * tall[i]! + foot(k)
      small(k, { x: left + edge.r - edge.l + GAP, y, w: sw, h: sh })
      y += sh + GAP
    })
  } else {
    const sw = Math.min((w - gaps) / rest.length, 210)
    const sh = Math.min(sw * 1.1, Math.max(h * 0.2, s.sharing ? 104 : 0))
    const big = group(w, h - sh - GAP)
    const edge = around(big)
    const top = (h - (edge.b - edge.t) - GAP - sh) / 2
    const left = (w - sw * rest.length - gaps) / 2
    show(big, 0, top - edge.t)
    rest.forEach((k, i) => small(k, { x: left + i * (sw + GAP), y: top + edge.b - edge.t + GAP, w: sw, h: sh }))
  }
  return out
}

/** Mi miniatura: en una esquina de las imágenes, o al lado si ahí queda sitio libre. */
function mini(s: Scene, big: Box[], wide: boolean, shape: number): Box {
  const [base, ratio] = wide ? [Math.min(clamp(150, s.w * 0.2, 260), s.h * 0.5), 16 / 9] : [clamp(92, s.w * 0.27, 150), 3 / 4]
  const own = near(ratio, shape, KEEP)
  const w = Math.sqrt((base * base * own) / ratio)
  const h = w / own
  const edge = around(big)
  const free = edge.l >= w + GAP || edge.t >= h + GAP
  const inset = free ? 0 : wide ? 14 : 10
  const [l, t, r, b] = free ? [0, 0, s.w, s.h] : [edge.l, edge.t, edge.r, edge.b]
  const x = s.corner.endsWith('l') ? l + inset : r - w - inset
  // Con la imagen a pantalla completa la barra flota abajo. Si no cabe a su lado, la miniatura va arriba.
  const y = s.corner.startsWith('t') || (s.bare && s.w < 640) ? t + inset : b - h - inset
  // Con el chat abierto en el teléfono taparía a alguien: se encoge hasta desaparecer.
  if (!free && big.some(one => w > one.w / 2 || h > one.h / 2)) return { x: x + w / 2, y: y + h / 2, w: 0, h: 0 }
  return { x, y, w, h }
}

/** En la ventanita: una imagen lo llena todo; dos van en dos mitades, y cuatro en cuartos. */
export function split(count: number, w: number, h: number): Box[] {
  if (count < 2) return [{ x: 0, y: 0, w, h }]
  const [edge, gap] = [6, 5]
  const across = count > 2 || w >= h ? 2 : 1
  const down = Math.ceil(count / across)
  const [cw, ch] = [(w - 2 * edge - gap * (across - 1)) / across, (h - edge - gap * (down - 1)) / down]
  return Array.from({ length: count }, (_, i) => ({ x: edge + (i % across) * (cw + gap), y: edge + Math.floor(i / across) * (ch + gap), w: cw, h: ch }))
}

/** Esquina más cercana al centro de la miniatura al soltarla. */
export function nearest(x: number, y: number, w: number, h: number): Corner {
  return `${y < h / 2 ? 't' : 'b'}${x < w / 2 ? 'l' : 'r'}` as Corner
}

/** Parte de la imagen que se ve al llenar un marco con ella. */
export function visible(shape: number, box: Box) {
  const ratio = box.w / box.h
  return Math.min(shape / ratio, ratio / shape)
}
