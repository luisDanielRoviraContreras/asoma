/* Va en el hilo del sonido, no en la página. Toca el sonido del ordenador, que llega a trozos y no siempre a su hora. */

/** Lo que se guarda por delante, en segundos: al empezar y, si no para de llegar tarde, como mucho. */
const [LEAST, MOST] = [0.06, 0.24]
/** Lo que puede sobrar antes de saltárselo, para que el sonido no se quede atrás de la imagen. */
const SPARE = 0.12

class System extends AudioWorkletProcessor {
  /** Dos segundos de izquierda y derecha, seguidas. Al llegar al final se vuelve a escribir desde el principio. */
  #ring = new Float32Array(sampleRate * 2 * 2)
  #written = 0
  #played = 0
  #ahead = LEAST
  #playing = false

  constructor() {
    super()
    // Los cuatro primeros bytes dicen a qué velocidad va: eso ya lo ha mirado la página.
    this.port.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => {
      for (const sample of new Int16Array(data, 4)) this.#ring[this.#written++ % this.#ring.length] = sample / 32768
    }
  }

  process(_: Float32Array[][], [[left, right]]: [[Float32Array, Float32Array]]) {
    const size = left.length
    const [rise, fall] = [(i: number) => i / size, (i: number) => 1 - i / size]
    const ready = (this.#written - this.#played) / 2
    const wanted = this.#ahead * sampleRate
    if (!this.#playing) {
      if (ready < wanted) return true
      this.#playing = true
      this.#play(left, right, rise)
    } else if (ready < 2 * size) {
      // Se queda sin nada: se calla bajando el volumen, sin chasquido, y espera a tener otra vez de sobra. Un poco más que antes.
      this.#play(left, right, fall)
      this.#playing = false
      this.#ahead = Math.min(this.#ahead * 1.5, MOST)
    } else if (ready > wanted + SPARE * sampleRate) {
      // Va con retraso: de lo viejo a lo de ahora, fundiendo.
      this.#play(left, right, fall)
      this.#played += 2 * Math.floor(ready - size - wanted)
      this.#play(left, right, rise)
    } else this.#play(left, right, () => 1)
    return true
  }

  #play(left: Float32Array, right: Float32Array, volume: (i: number) => number) {
    for (let i = 0; i < left.length; i++) {
      left[i]! += this.#ring[this.#played++ % this.#ring.length]! * volume(i)
      right[i]! += this.#ring[this.#played++ % this.#ring.length]! * volume(i)
    }
  }
}

registerProcessor('system', System)
