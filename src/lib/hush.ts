import model from '../assets/rnnoise.wasm?url'
import worklet from './hush.worklet.ts?worker&url'

/** Una voz sin teclado, perro ni calle. */
export interface Hushed {
  track: MediaStreamTrack
  /** Para medir su volumen. */
  node: AudioNode
  close(): void
}

let engine: Promise<{ ctx: AudioContext; bytes: ArrayBuffer }> | undefined

/** El motor va a 48 kHz, que es lo que entiende RNNoise, y con algo de margen para que la voz no se corte si el equipo se atasca. */
function start() {
  return (engine ??= (async () => {
    // Sin prisa: el vídeo de la llamada va antes, y mientras tanto quita ruido el navegador.
    const bytes = await (await fetch(model, { priority: 'low' })).arrayBuffer()
    const ctx = new AudioContext({ sampleRate: 48_000, latencyHint: 0.02 })
    await ctx.audioWorklet.addModule(worklet)
    return { ctx, bytes }
  })().catch(e => {
    engine = undefined
    throw e
  }))
}

/**
 * Limpia un micrófono con RNNoise, una red neuronal pequeña que corre en este equipo. Contesta cuando ya sale voz limpia.
 * `onStop`: ha dejado de salir, porque el sistema ha parado el sonido o porque el equipo no da abasto.
 */
export async function hush(mic: MediaStreamTrack, onStop: () => void): Promise<Hushed> {
  const { ctx, bytes } = await start()
  void ctx.resume()
  const source = ctx.createMediaStreamSource(new MediaStream([mic]))
  const node = new AudioWorkletNode(ctx, 'hush', {
    channelCount: 1,
    channelCountMode: 'explicit',
    outputChannelCount: [1],
    // El navegador pide el sonido cada tanto, y hay que darlo antes de que pida el siguiente.
    processorOptions: { model: bytes, limit: 0.7 * Math.min(10, ctx.baseLatency * 1000) },
  })
  const out = ctx.createMediaStreamDestination()
  out.channelCount = 1
  source.connect(node).connect(out)

  const close = () => {
    source.disconnect()
    node.disconnect()
    node.port.onmessage = node.onprocessorerror = ctx.onstatechange = null
    void ctx.suspend()
  }
  const track = out.stream.getAudioTracks()[0]!
  return new Promise((done, failed) => {
    let works = false
    const stop = (why: string) => {
      close()
      if (works) onStop()
      else failed(new Error(why))
    }
    node.onprocessorerror = () => stop('RNNoise no arranca')
    node.port.onmessage = ({ data }: MessageEvent<'works' | 'tired'>) => {
      if (data === 'tired') return stop('el equipo no da abasto')
      if (works) return
      works = true
      ctx.onstatechange = () => ctx.state !== 'running' && stop('sonido parado')
      done({ track, node, close })
    }
  })
}
