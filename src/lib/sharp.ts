/**
 * Con qué tamaño, fluidez y códec se manda una pantalla según lo que cabe por la conexión.
 *
 * Si se le deja al navegador, encoge la imagen a la mitad una y otra vez hasta que no se lee nada: a 2,5 Mb/s acababa en
 * 270p. Aquí nunca baja de HD. Si aprieta, primero pierde fluidez, que en una pantalla apenas se nota.
 */
export interface Sheet {
  width: number
  height: number
  fps: number
  /** Texto: lo que cuenta es que se lea. Si no, que se mueva bien. */
  text: boolean
  /** Lo más alto que quiere mandar la persona, y lo más alto que puede enseñar quien mira. */
  most: number
}
export interface Step {
  tall: number
  fps: number
}

const TALL = [2160, 1440, 1080, 720]

/** De mejor a peor. El último es el suelo: de ahí no baja. */
export function steps({ width, height, fps, text, most }: Sheet): Step[] {
  const real = Math.min(width, height, most)
  const least = Math.min(real, text ? 1080 : 720)
  const talls = [real, ...TALL.filter(t => t < real && t >= least)]
  if (text) return talls.map(tall => ({ tall, fps: Math.min(30, fps) }))
  return talls.flatMap(tall => (fps > 30 && tall > 720 ? [{ tall, fps: Math.min(60, fps) }, { tall, fps: 30 }] : [{ tall, fps: Math.min(30, fps) }]))
}

/** Bits por segundo con los que se ve bien. El texto está quieto casi siempre: gasta mucho menos. */
export function needs({ width, height, text }: Sheet, { tall, fps }: Step) {
  const scale = tall / Math.min(width, height)
  return width * height * scale * scale * (text ? 0.7 : fps * 0.05)
}

/** Elige escalón. Baja en cuanto no cabe y sube con calma: cada cambio de tamaño obliga a mandar la imagen entera otra vez. */
export class Ladder {
  #now: Step | null = null
  #good = 0

  pick(sheet: Sheet, fits: number | undefined): Step {
    const all = steps(sheet)
    // Sin saber cuánto cabe, lo mejor.
    if (!fits) return (this.#now = all[0]!)
    const best = (spare: number) => all.find(s => needs(sheet, s) * spare <= fits) ?? all.at(-1)!
    const at = all.findIndex(s => s.tall === this.#now?.tall && s.fps === this.#now.fps)
    if (at < 0) return (this.#now = best(1))
    if (needs(sheet, all[at]!) * 0.8 > fits) {
      this.#good = 0
      return (this.#now = best(1))
    }
    const up = best(1.25)
    this.#good = all.indexOf(up) < at ? this.#good + 1 : 0
    if (this.#good < 4) return all[at]!
    this.#good = 0
    return (this.#now = up)
  }
}
