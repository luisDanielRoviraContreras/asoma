import { hearSystem, readSystem, stopSystem } from './desk'
import worklet from './system.worklet.ts?worker&url'

/** El sonido del ordenador, hecho pista. */
export interface System {
  track: MediaStreamTrack
  close(): void
}

/**
 * Al compartir pantalla, la app de Mac no recibe el sonido del ordenador: WebKit no lo da. Lo escucha la propia app
 * (`sound.rs`) y aquí se convierte en una pista como las demás. `onEnd`: ha dejado de llegar sin haberlo pedido, por
 * ejemplo porque se han enchufado unos auriculares que van a otra velocidad.
 */
export async function systemSound(onEnd: () => void): Promise<System> {
  const rate = await hearSystem()
  let on = true
  let made: Fed | null = null
  function close() {
    if (!on) return
    on = false
    stopSystem()
    made?.close()
  }
  async function pump(to: Fed) {
    while (on) {
      const bytes = await readSystem()
      if (new DataView(bytes).getUint32(0, true) !== rate) return
      to.feed(bytes)
    }
  }
  try {
    made = await soundTrack(rate)
    void pump(made)
      .catch(() => {})
      .then(() => {
        if (!on) return
        close()
        onEnd()
      })
    return { track: made.track, close }
  } catch (e) {
    close()
    throw e
  }
}

/** Una pista a la que se le va dando el sonido a trozos: la velocidad (32 bits) y las muestras (16 bits, izquierda y derecha). */
export interface Fed extends System {
  feed(bytes: ArrayBuffer): void
}
/** `aloud`: que además suene aquí. */
export async function soundTrack(rate: number, aloud = false): Promise<Fed> {
  const ctx = new AudioContext({ sampleRate: rate })
  try {
    await ctx.audioWorklet.addModule(worklet)
    void ctx.resume()
    const node = new AudioWorkletNode(ctx, 'system', { numberOfInputs: 0, outputChannelCount: [2] })
    const out = ctx.createMediaStreamDestination()
    node.connect(out)
    if (aloud) node.connect(ctx.destination)
    const track = out.stream.getAudioTracks()[0]!
    track.contentHint = 'music'
    return { track, feed: bytes => node.port.postMessage(bytes, [bytes]), close: () => void ctx.close() }
  } catch (e) {
    void ctx.close()
    throw e
  }
}
