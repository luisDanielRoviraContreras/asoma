/* Va en el hilo del sonido, no en la página. Quita el ruido con RNNoise en trozos de 10 ms. */

/** Lo que usamos de `assets/rnnoise.wasm`. */
interface Rnnoise {
  memory: WebAssembly.Memory
  emscripten_stack_init(): void
  __wasm_call_ctors(): void
  malloc(bytes: number): number
  rnnoise_create(model: number): number
  rnnoise_process_frame(state: number, out: number, input: number): number
}

/** Lo que traga RNNoise de una vez: 10 ms a 48 kHz. El navegador da el sonido en trozos de otro tamaño. */
const FRAME = 480
/** Trozos en los que se mira si el equipo da abasto: un segundo. */
const LOOK = 100

class Hush extends AudioWorkletProcessor {
  #net: Rnnoise
  #state: number
  #at: number
  /** El trozo que se está llenando, en la memoria de RNNoise: ahí mismo deja el resultado. */
  #frame: Float32Array
  #filled = 0
  /** El trozo ya limpio, que suena mientras se llena el siguiente. */
  #clean = new Float32Array(FRAME)
  #done = 0
  #spent = 0
  #tired = 0
  /** Lo que puede tardar un trozo, en milisegundos, sin que la voz se corte. */
  #limit: number

  constructor({ processorOptions }: { processorOptions: { model: ArrayBuffer; limit: number } }) {
    super()
    this.#limit = processorOptions.limit
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(processorOptions.model), {
      env: {
        // Con la memoria que trae le sobra: que no crezca, o habría que volver a buscar el trozo.
        emscripten_resize_heap: () => 0,
        __assert_fail() {
          throw new Error('RNNoise')
        },
      },
      wasi_snapshot_preview1: { fd_write: () => 0 },
    })
    this.#net = exports as unknown as Rnnoise
    this.#net.emscripten_stack_init()
    this.#net.__wasm_call_ctors()
    this.#state = this.#net.rnnoise_create(0)
    this.#at = this.#net.malloc(FRAME * 4)
    this.#frame = new Float32Array(this.#net.memory.buffer, this.#at, FRAME)
  }

  process([input]: Float32Array[][], [output]: Float32Array[][]) {
    const [voice, out] = [input?.[0], output?.[0]]
    if (!out) return true
    for (let i = 0; i < out.length; i++) {
      out[i] = this.#clean[this.#filled]!
      // RNNoise cuenta en enteros de 16 bits.
      this.#frame[this.#filled++] = (voice?.[i] ?? 0) * 32768
      if (this.#filled === FRAME) this.#next()
    }
    return true
  }

  #next() {
    const began = Date.now()
    this.#net.rnnoise_process_frame(this.#state, this.#at, this.#at)
    for (let i = 0; i < FRAME; i++) this.#clean[i] = this.#frame[i]! / 32768
    this.#filled = 0
    this.#spent += Date.now() - began
    if (++this.#done % LOOK) return
    this.#tired = this.#spent > LOOK * this.#limit ? this.#tired + 1 : 0
    this.#spent = 0
    this.port.postMessage(this.#tired < 3 ? 'works' : 'tired')
  }
}

registerProcessor('hush', Hush)
