/* Va en el hilo del sonido. Da lo que oye en trozos de medio segundo, a 16 kHz y 16 bits, con la muestra en la que empieza. */

const RATE = 16_000
const CHUNK = RATE / 2

class Tap extends AudioWorkletProcessor {
  #out = new Int16Array(CHUNK)
  #filled = 0
  /** Dónde empieza el trozo. -1: no se estaba oyendo nada. */
  #from = -1
  /** Lo que se lleva sumado para la muestra siguiente. */
  #sum = 0
  #count = 0
  #phase = 0
  #quiet = true

  process([input]: Float32Array[][]) {
    const voice = input?.[0]
    // Sin nadie enchufado no se guarda nada: ese rato queda en silencio.
    if (!voice) {
      if (this.#filled) this.#give()
      this.#from = -1
      return true
    }
    if (this.#from < 0) this.#from = Math.round(currentTime * RATE)
    for (const value of voice) {
      this.#sum += value
      this.#count++
      this.#phase += RATE
      if (this.#phase < sampleRate) continue
      this.#phase -= sampleRate
      const mean = this.#sum / this.#count
      this.#sum = this.#count = 0
      const one = Math.max(-1, Math.min(mean, 1)) * 32767
      if (Math.abs(one) >= 1) this.#quiet = false
      this.#out[this.#filled++] = one
      if (this.#filled === CHUNK) this.#give()
    }
    return true
  }

  #give() {
    if (!this.#quiet) {
      const pcm = this.#out.slice(0, this.#filled)
      this.port.postMessage({ from: this.#from, pcm }, [pcm.buffer])
    }
    this.#from += this.#filled
    this.#filled = 0
    this.#quiet = true
  }
}

registerProcessor('tap', Tap)
