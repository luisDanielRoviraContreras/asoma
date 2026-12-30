import { reactive, ref, shallowRef, watch } from 'vue'
import { call } from './call'
import { desktop, mac, recapAble, recapBegin, recapEnd, recapNext, recapWrite, save, type Recapped } from './desk'
import { media } from './media'
import { notify } from './notice'
import { prefs } from './prefs'
import { audio } from './sounds'
import worklet from './tap.worklet.ts?worker&url'
import { listed } from './text'

/**
 * Tomar notas. La app de quien crea la llamada guarda la voz de cada persona por separado y, al acabar, este mismo Mac la
 * pasa a texto y la resume: nada sale de él. Los demás ven que se están tomando.
 */
export const noting = reactive({ since: 0, starting: false, making: false })
/** Este Mac puede. */
export const canNote = ref(false)

export interface Notes extends Recapped {
  /** Con quién y cuándo. */
  call: string
  /** Dónde se ha guardado. */
  path: string
}
/** El que se está mirando. */
export const reading = shallowRef<Notes | null>(null)

const RATE = 16_000

interface Voice {
  n: number
  name: string
  node: AudioWorkletNode
  track: MediaStreamTrack | null
  source: MediaStreamAudioSourceNode | null
}
let ready: Promise<void> | undefined
let voices = new Map<string, Voice>()
let start = 0
let timer = 0
let heading = ''
/** Los trozos van uno tras otro, y al parar se espera al último. */
let written: Promise<unknown> = Promise.resolve()
let trouble = ''

export async function startNotes() {
  if (noting.since || noting.starting || call.phase !== 'in') return
  noting.starting = true
  try {
    const context = audio()
    await (ready ??= context.audioWorklet.addModule(worklet))
    await recapBegin()
    if (call.phase !== 'in') return
    voices = new Map()
    written = Promise.resolve()
    trouble = ''
    start = Math.round(context.currentTime * RATE)
    heading = title()
    wire()
    timer = window.setInterval(wire, 500)
    noting.since = Date.now()
    media.notes = true
    notify('Tomando notas. Los demás lo ven.', 4000)
  } catch (e) {
    notify(`No se han podido tomar notas: ${e}`, 6000)
  } finally {
    noting.starting = false
  }
}

function title() {
  const names = call.others.map(o => o.name)
  const when = new Date().toLocaleString('es', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }).replace(':', '.')
  return `Llamada${names.length ? ` con ${listed(names)}` : ''} (${when})`
}

/** Se repite: alguien puede entrar, irse o cambiar de micro. */
function wire() {
  hear('me', prefs.name, media.voice ?? media.mic)
  for (const o of call.others) hear(o.id, o.name, o.voice?.getAudioTracks()[0] ?? null)
  for (const id of voices.keys()) if (id !== 'me' && !call.others.some(o => o.id === id)) hear(id, '', null)
}
function hear(id: string, name: string, track: MediaStreamTrack | null) {
  let voice = voices.get(id)
  if (!voice) {
    if (!track) return
    const n = voices.size
    const node = new AudioWorkletNode(audio(), 'tap', { channelCount: 1, channelCountMode: 'explicit' })
    // No suena nada, pero sin salida el navegador no lo haría andar.
    node.connect(audio().destination)
    node.port.onmessage = ({ data }: MessageEvent<{ from: number; pcm: Int16Array<ArrayBuffer> }>) => {
      const late = Math.max(0, start - data.from)
      if (late >= data.pcm.length) return
      written = written.then(() => recapWrite(n, Math.max(0, data.from - start), data.pcm.subarray(late))).catch(e => {
        trouble ||= String(e)
      })
    }
    voice = { n, name, node, track: null, source: null }
    voices.set(id, voice)
  }
  if (voice.track === track) return
  voice.source?.disconnect()
  voice.track = track
  voice.source = track && audio().createMediaStreamSource(new MediaStream([track]))
  voice.source?.connect(voice.node)
}

/** Acaba cuando las voces ya están guardadas. El resumen viene después, aunque se haya colgado. */
export async function stopNotes() {
  if (!noting.since) return
  noting.since = 0
  media.notes = false
  clearInterval(timer)
  // Sin nadie enchufado, cada voz entrega lo que le quedaba a medias.
  for (const voice of voices.values()) voice.source?.disconnect()
  await new Promise(r => setTimeout(r, 150))
  const all = [...voices.values()]
  await written
  for (const { node } of all) node.disconnect()
  try {
    await recapEnd(heading, all.map(({ n, name }) => ({ n, name })))
    if (trouble) notify(`Las notas se han cortado: ${trouble}`, 6000)
  } catch (e) {
    return notify(`No se han podido guardar las notas: ${e}`, 6000)
  }
  void make()
}

/** Resume lo que esté esperando, también lo que quedó de la última vez que se cerró la app. */
async function make() {
  if (noting.making) return
  noting.making = true
  try {
    for (;;) {
      const made = await recapNext()
      if (!made) break
      if (!made.out.lines.length) {
        notify('No se ha oído hablar a nadie: no hay notas.', 5000)
        continue
      }
      const saving = await save(`${made.call.replace(/^Llamada/, 'Notas')}.md`)
      await saving.write(new TextEncoder().encode(asText(made.call, made.out, true)))
      const notes = { ...made.out, call: made.call, path: await saving.end() }
      notify({ text: made.out.title ? 'Resumen listo, guardado en Descargas' : 'Notas guardadas en Descargas', action: { label: 'Ver', run: () => void (reading.value = notes) } }, 20_000)
    }
  } catch (e) {
    notify(`No se ha podido hacer el resumen: ${e}`, 8000)
  } finally {
    noting.making = false
  }
}

export function clock(s: number) {
  const [h, m, r] = [Math.floor(s / 3600), Math.floor(s / 60) % 60, Math.floor(s) % 60]
  return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(r).padStart(2, '0')}`
}
/** `all`: con todo lo que se ha dicho. */
export function asText(call: string, it: Recapped, all = false) {
  const list = (items: string[]) => items.map(i => `- ${i}`).join('\n')
  const parts = [`${all ? '# ' : ''}${it.title || call}`]
  if (all && it.title) parts.push(call)
  if (it.why) parts.push(it.why)
  if (it.points.length) parts.push(list(it.points))
  if (it.tasks.length) parts.push(`${all ? '## ' : ''}Pendiente`, list(it.tasks))
  if (all) parts.push('## Lo que se ha dicho', it.lines.map(l => `**${l.who}** (${clock(l.at)}): ${l.text}`).join('\n\n'))
  return `${parts.join('\n\n')}\n`
}

watch(
  () => call.phase,
  phase => phase !== 'in' && void stopNotes(),
)
if (desktop && mac)
  void recapAble().then(able => {
    canNote.value = able
    if (able) void make()
  })
