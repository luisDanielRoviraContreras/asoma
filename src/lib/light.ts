import type { Input } from 'mediabunny'

/**
 * Un vídeo, más ligero antes de mandarlo. Lo hace este ordenador, sin subirlo a ningún sitio.
 * La biblioteca solo se carga cuando hay un vídeo grande.
 */
const load = () => import('mediabunny')
/** Con menos no compensa esperar. */
const WORTH = 40e6
/** Lo que se queda en memoria al hacerlo. */
const TOO_MUCH = 3e9
const SOUND = 192e3

/** En qué se quedaría: 1080p como mucho y la mitad de lo que gasta una llamada. */
interface Plan {
  width: number
  height: number
  rate: number
  size: number
}

const isVideo = (file: File) => file.type.startsWith('video/') || /\.(mov|mp4|m4v|mkv|webm)$/i.test(file.name)

async function open(file: File) {
  const { ALL_FORMATS, BlobSource, Input } = await load()
  return new Input({ source: new BlobSource(file), formats: ALL_FORMATS })
}

/** Nada, si no se puede o apenas se ganaría. */
export async function plan(file: File): Promise<Plan | null> {
  if (file.size < WORTH || !isVideo(file)) return null
  let input: Input | undefined
  try {
    input = await open(file)
    const video = await input.getPrimaryVideoTrack()
    const seconds = (await input.getDurationFromMetadata()) ?? (await input.computeDuration())
    if (!video || !seconds || !(await video.canDecode())) return null
    const [w, h, { averagePacketRate: fps }] = await Promise.all([video.getDisplayWidth(), video.getDisplayHeight(), video.computePacketStats(120)])
    const scale = Math.min(1, 1080 / Math.min(w, h))
    const even = (n: number) => 2 * Math.round((n * scale) / 2)
    const [width, height] = [even(w), even(h)]
    const rate = Math.round(Math.max(1e6, width * height * Math.min(60, Math.max(24, fps)) * 0.085))
    const size = ((rate + SOUND) * seconds) / 8
    const { canEncodeVideo } = await load()
    if (size > 0.7 * file.size || size > TOO_MUCH || !(await canEncodeVideo('avc', { width, height }))) return null
    return { width, height, rate, size }
  } catch (e) {
    console.info('vídeo sin versión ligera', e)
    return null
  } finally {
    input?.dispose()
  }
}

/** Lo que se va escribiendo, casi siempre seguido. Al final se retoca el principio. */
function pages() {
  let whole: { at: number; blob: Blob }[] = []
  let end = 0
  return {
    put(data: Uint8Array<ArrayBuffer>, at: number) {
      if (at === end) {
        whole.push({ at, blob: new Blob([data]) })
        end += data.length
        return
      }
      const all = this.blob()
      const after = all.slice(at + data.length)
      whole = [{ at: 0, blob: new Blob([all.slice(0, at), data, after]) }]
      end = Math.max(end, at + data.length)
    },
    blob: () => new Blob(whole.map(p => p.blob)),
  }
}

export interface Lightening {
  /** Nada si se ha parado. */
  done: Promise<File | null>
  stop(): void
}

export function lighten(file: File, to: Plan, progress: (part: number) => void): Lightening {
  let stopped = false
  let halt = () => {}
  const work = async () => {
    const { Conversion, Mp4OutputFormat, Output, Quality, StreamTarget } = await load()
    const input = await open(file)
    try {
      const made = pages()
      const target = new StreamTarget(new WritableStream({ write: chunk => made.put(chunk.data, chunk.position) }), { chunked: true })
      const turn = await Conversion.init({
        input,
        output: new Output({ format: new Mp4OutputFormat({ fastStart: false }), target }),
        tracks: 'primary',
        video: { width: to.width, height: to.height, fit: 'contain', codec: 'avc', quality: new Quality({ bitrate: to.rate, bitrateMode: 'variable' }), forceTranscode: true },
      })
      // Mejor el original que uno mudo.
      const lost = turn.discardedTracks.find(t => t.track.type !== 'subtitle')
      if (!turn.isValid || lost) throw new Error(`no se puede convertir: ${lost?.reason ?? 'formato'}`)
      halt = () => void turn.cancel()
      if (stopped) return null
      turn.onProgress = progress
      await turn.execute()
      const name = file.name.replace(/\.[^.]+$/, '') + '.mp4'
      return new File([made.blob()], name, { type: 'video/mp4' })
    } finally {
      input.dispose()
    }
  }
  return {
    done: work().catch(e => {
      if (stopped) return null
      throw e
    }),
    stop() {
      stopped = true
      halt()
    },
  }
}
