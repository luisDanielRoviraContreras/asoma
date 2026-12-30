import { ref, shallowRef, watch } from 'vue'
import { attend, call, tell } from './call'
import { inkOver } from './desk'

/**
 * Señalar y dibujar sobre una pantalla compartida. Lo ven todos, también quien la comparte, y se borra solo.
 * Las medidas van de 0 a 1 sobre la imagen: así a cada quien le cae en el mismo sitio, la vea al tamaño que la vea.
 */
export type Point = [x: number, y: number]

/** Lo que se cuentan. */
interface Move {
  /** De quién es la pantalla. */
  on: string
  /** Por dónde va la punta. Nada: ha dejado de señalar. */
  at: Point | null
  /** Si está dibujando: en qué trazo, y sus puntos nuevos. */
  line?: number
  add?: number[]
}

/** La mano de alguien sobre una pantalla. */
export interface Hand {
  id: string
  name: string
  color: string
  on: string
  at: Point | null
  /** Cada trazo, con sus puntos seguidos: x, y, x, y… */
  lines: number[][]
  line: number | undefined
  /** Cuándo se habrá borrado lo que ha dibujado. */
  until: number
}

/** Tengo el lápiz en la mano. */
export const pen = ref(false)
/** Cambia cada vez que hay algo nuevo que pintar. */
export const beat = shallowRef(0)
const hands = new Map<string, Hand>()
export const handsOn = (screen: string) => [...hands.values()].filter(h => h.on === screen && (h.at || h.lines.length))

/** Ni verde ni rojo, que aquí ya significan algo. */
const COLORS = ['#ffd60a', '#ff7ab8', '#5cb8ff', '#ff9f43', '#b99bff']
/** El mismo para todos: va por orden de llegada. */
export const colorOf = (id: string) => COLORS[([call.me, ...call.others].find(p => p?.id === id)?.order ?? 0) % COLORS.length]!

/** Lo dibujado aguanta esto desde el último trazo, y luego se va. Así da tiempo a escribir una palabra entera. */
const STAYS = 4500
const FADES = 600
/** De sobra para dibujar, y poco para que alguien ahogue a los demás. */
const [LINES, POINTS] = [120, 8000]

function apply(id: string, m: Move) {
  const who = id === call.me?.id ? call.me : call.others.find(o => o.id === id)
  if (!who) return
  let hand = hands.get(id)
  if (hand?.on !== m.on) hands.set(id, (hand = { id, name: who.name, color: colorOf(id), on: m.on, at: null, lines: [], line: undefined, until: 0 }))
  hand.at = m.at
  if (m.line !== undefined && m.add?.length) {
    if (hand.until < performance.now()) hand.lines = []
    if (m.line !== hand.line || !hand.lines.length) hand.lines = [...hand.lines, []].slice(-LINES)
    const line = hand.lines.at(-1)!
    if (line.length < POINTS) line.push(...m.add)
    hand.until = performance.now() + STAYS
  }
  hand.line = m.line
  // Lo que se comparte de verdad es otra ventana: ahí lo pinta la app.
  if (m.on === call.me?.id) inkOver({ who: id, name: hand.name, color: hand.color, at: m.at, line: m.line ?? null, add: m.add ?? [] })
  beat.value++
}

/** Se borra lo que ya ha cumplido. Dice cuánto falta para que haya que volver a pintar, si queda algo. */
export function tidy(screen: string, now: number) {
  let next = Infinity
  for (const hand of hands.values()) {
    if (hand.on !== screen || !hand.lines.length) continue
    if (hand.until <= now) hand.lines = []
    else next = Math.min(next, Math.max(0, hand.until - FADES - now))
  }
  return next
}

/* Pintarlo en un lienzo: el de la página y el de la grabación */

interface Box {
  x: number
  y: number
  w: number
  h: number
}

/** Lo dibujado sobre esa pantalla. `dense`: píxeles por punto. */
export function paintInk(c: CanvasRenderingContext2D, screen: string, box: Box, dense: number) {
  const now = performance.now()
  c.save()
  c.lineCap = c.lineJoin = 'round'
  const thick = Math.max(2.5 * dense, box.w * 0.0036)
  for (const hand of handsOn(screen)) {
    c.globalAlpha = Math.max(0, Math.min((hand.until - now) / FADES, 1))
    // El borde oscuro va primero en todos: así un trazo no le hace sombra a otro.
    for (const [color, width] of [['rgb(0 0 0 / 0.3)', thick + 2.4 * dense], [hand.color, thick]] as const) {
      c.strokeStyle = color
      c.lineWidth = width
      for (const line of hand.lines) c.stroke(path(line, box))
    }
  }
  c.restore()
}
/** Por la mitad entre cada dos puntos: la curva sale redonda aunque lleguen pocos. */
function path(line: number[], box: Box) {
  const out = new Path2D()
  const [x, y] = [(i: number) => box.x + line[i * 2]! * box.w, (i: number) => box.y + line[i * 2 + 1]! * box.h]
  const last = line.length / 2 - 1
  out.moveTo(x(0), y(0))
  for (let i = 1; i < last; i++) out.quadraticCurveTo(x(i), y(i), (x(i) + x(i + 1)) / 2, (y(i) + y(i + 1)) / 2)
  out.lineTo(x(last), y(last))
  return out
}

/** El cursor de cada quien, con la punta en su sitio. En la página son elementos aparte; aquí se pintan. */
export const ARROW = 'M3 2.6 17 8.4a.9.9 0 0 1-.1 1.7l-5.6 1.6-2.5 5.4a.9.9 0 0 1-1.7-.2L1.9 3.7A.9.9 0 0 1 3 2.6Z'
export function paintHands(c: CanvasRenderingContext2D, screen: string, box: Box) {
  for (const { at, color, name } of handsOn(screen)) {
    if (!at) continue
    c.save()
    c.translate(box.x + at[0] * box.w - 2, box.y + at[1] * box.h - 2)
    c.fillStyle = color
    c.strokeStyle = '#fff'
    c.lineWidth = 1.5
    const arrow = new Path2D(ARROW)
    c.fill(arrow)
    c.stroke(arrow)
    c.font = "640 12px 'Geist Variable', system-ui, sans-serif"
    const wide = c.measureText(name).width + 16
    c.translate(at[0] > 0.8 ? -wide - 2 : 15, at[1] > 0.9 ? -24 : 17)
    c.beginPath()
    c.roundRect(0, 0, wide, 21, 10.5)
    c.fill()
    c.fillStyle = '#111'
    c.textBaseline = 'middle'
    c.fillText(name, 8, 11)
    c.restore()
  }
}

/* Lo mío: se ve al momento y a los demás les llega unas treinta veces por segundo */

const PACE = 33
let packed: Move | null = null
let timer = 0
let lines = 0

function flush() {
  clearTimeout(timer)
  timer = 0
  if (!packed) return
  const data = JSON.stringify(packed)
  packed = null
  for (const o of call.others) tell(o.id, 'ink', data)
}

/** Mueve la punta. Con `down`, dibuja; con `fresh`, empieza un trazo. */
export function move(on: string, at: Point | null, down = false, fresh = false) {
  if (!call.me) return
  if (fresh) lines++
  const m: Move = { on, at, ...(down && at && { line: lines, add: at.map(n => Math.round(n * 1e4) / 1e4) }) }
  apply(call.me.id, m)
  if (packed && packed.line === m.line && packed.on === on && at) {
    packed.at = at
    packed.add?.push(...(m.add ?? []))
  } else {
    flush()
    packed = { ...m, add: m.add && [...m.add] }
  }
  if (!at) flush()
  else timer ||= window.setTimeout(flush, PACE)
}

/* Lo de los demás */

const unit = (n: unknown) => Math.max(0, Math.min(Number(n) || 0, 1))

attend('ink', {
  data(from, data) {
    if (typeof data !== 'string') return
    const m = JSON.parse(data) as Move
    apply(from, {
      on: String(m.on),
      at: Array.isArray(m.at) ? [unit(m.at[0]), unit(m.at[1])] : null,
      ...(typeof m.line === 'number' && Array.isArray(m.add) && { line: m.line, add: m.add.slice(0, 400).map(unit) }),
    })
  },
  open: lift,
  gone: lift,
})
/** Se fue sin decir que dejaba de señalar. */
function lift(id: string) {
  const hand = hands.get(id)
  if (hand?.at) apply(id, { on: hand.on, at: null })
  if (!call.others.some(o => o.id === id)) hands.delete(id)
  beat.value++
}

watch(
  () => call.phase,
  phase => {
    if (phase === 'in') return
    hands.clear()
    pen.value = false
    beat.value++
  },
)
