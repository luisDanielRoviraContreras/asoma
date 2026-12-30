import { invoke } from '@tauri-apps/api/core'
import { shallowReactive, watch } from 'vue'
import { call } from './call'
import { desktop, mac } from './desk'
import { media, showDevice } from './media'
import { notify } from './notice'
import { soundTrack, type Fed } from './system'

/**
 * Enseñar el móvil en la llamada. Llega a este ordenador por el wifi (`phone.rs`) ya comprimido: aquí se abre, se pinta en
 * un lienzo que nadie ve y de ese lienzo sale la pantalla que se comparte.
 */
export type Mobile = 'iphone' | 'android'

export const canPhone = desktop && mac && 'VideoDecoder' in window

export const showing = shallowReactive({
  /** `pick`: elegir cuál. `wait`: se espera a que se conecte. `near`: se ha conectado y aún no se ve. */
  step: '' as '' | 'pick' | 'wait' | 'near' | 'live',
  kind: 'iphone' as Mobile,
  /** El QR: cuántos cuadros tiene de lado, y cuáles son negros. */
  qr: null as { side: number; dots: Uint8Array } | null,
  name: '',
})

/** Cada intento lleva su número: lo que llegue tarde de uno anterior no cuenta. */
let turn = 0
let close = () => {}

export function pickPhone() {
  stopPhone()
  showing.step = 'pick'
}

/** Se deja de esperar o de enseñar. */
export function stopPhone() {
  turn++
  if (showing.step && showing.step !== 'pick') void invoke('phone_stop')
  Object.assign(showing, { step: '', qr: null, name: '' })
  close()
  close = () => {}
}

export async function showPhone(kind: Mobile) {
  stopPhone()
  const mine = ++turn
  Object.assign(showing, { step: 'wait', kind })
  const screen = canvasScreen(() => {
    if (mine !== turn || showing.step === 'live') return
    showing.step = 'live'
    // Al dejar de compartir, desde donde sea, el móvil se suelta.
    showDevice(screen.track, sound?.track ?? null, `tu ${kind === 'iphone' ? 'iPhone' : 'Android'}`, () => mine === turn && stopPhone())
  })
  let sound: Fed | null = null
  let asked = false
  close = () => {
    screen.close()
    sound?.close()
  }
  async function hear(rate: number, bytes: ArrayBuffer) {
    if (!sound) {
      if (asked) return
      asked = true
      const made = await soundTrack(rate, true).catch(() => null)
      if (mine !== turn) return made?.close()
      sound = made
      if (made && showing.step === 'live') media.sound = made.track
    }
    sound?.feed(bytes)
  }
  try {
    await invoke('phone_start', { kind })
    while (mine === turn) {
      const all = await invoke<ArrayBuffer>('phone_read')
      if (mine !== turn) return
      const view = new DataView(all)
      for (let at = 0; at + 16 <= all.byteLength; ) {
        const [what, key, size, when] = [String.fromCharCode(view.getUint8(at)), !!view.getUint8(at + 1), view.getUint32(at + 4, true), Number(view.getBigUint64(at + 8, true))]
        const from = at + 16
        at = from + size
        if (what === 'V') screen.feed(new Uint8Array(all, from, size), key, when)
        else if (what === 'A') void hear(view.getUint32(from, true), all.slice(from, at))
        else if (what === 'Q') showing.qr = { side: view.getUint8(from), dots: new Uint8Array(all.slice(from + 1, at)) }
        else if (what === 'N') {
          showing.name = new TextDecoder().decode(new Uint8Array(all, from, size))
          if (showing.step === 'wait') showing.step = 'near'
        } else if (what === 'E' || what === 'X') {
          const why = new TextDecoder().decode(new Uint8Array(all, from, size))
          const was = showing.step
          stopPhone()
          if (what === 'X') notify(why, 7000)
          else notify(was === 'live' ? 'El móvil ha dejado de compartir.' : 'El móvil se ha desconectado antes de verse.', 5000)
          return
        }
      }
    }
  } catch (e) {
    if (mine !== turn) return
    stopPhone()
    notify(`No se puede enseñar el móvil. ${typeof e === 'string' ? e : ''}`, 6000)
  }
}

/** Abre las imágenes y las pinta. `onFirst`: ya se ve algo. */
function canvasScreen(onFirst: () => void) {
  const canvas = document.createElement('canvas')
  const pen = canvas.getContext('2d', { alpha: false })!
  const track = canvas.captureStream().getVideoTracks()[0]!
  let decoder: VideoDecoder | null = null
  let codec = ''
  let last: VideoFrame | null = null
  let drawn = 0
  function draw() {
    if (!last) return
    // Al girar el móvil cambia de forma.
    if (canvas.width !== last.displayWidth || canvas.height !== last.displayHeight) Object.assign(canvas, { width: last.displayWidth, height: last.displayHeight })
    pen.drawImage(last, 0, 0)
    drawn = performance.now()
  }
  // Un móvil quieto no manda nada. Quien entre entonces tiene que verlo igual.
  const again = setInterval(() => performance.now() - drawn > 400 && draw(), 250)
  function open() {
    decoder = new VideoDecoder({
      output(frame) {
        const first = !last
        last?.close()
        last = frame
        draw()
        if (first) onFirst()
      },
      // Se sigue con la próxima imagen entera.
      error: () => (decoder = null),
    })
    decoder.configure({ codec, optimizeForLatency: true })
  }
  return {
    track,
    feed(bytes: Uint8Array, key: boolean, timestamp: number) {
      if (key) {
        const now = codecOf(bytes)
        if (now && now !== codec) {
          codec = now
          if (decoder?.state === 'configured') decoder.close()
          decoder = null
        }
        if (codec && decoder?.state !== 'configured') open()
      }
      if (decoder?.state === 'configured') decoder.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp, data: bytes }))
    },
    close() {
      clearInterval(again)
      if (decoder?.state === 'configured') decoder.close()
      decoder = null
      last?.close()
      last = null
      track.stop()
    },
  }
}

/** Cómo va comprimido: lo dicen los tres bytes que siguen a la marca 7. */
export function codecOf(bytes: Uint8Array) {
  for (let i = 0; i + 6 < bytes.length && i < 4096; i++)
    if (!bytes[i] && !bytes[i + 1] && bytes[i + 2] === 1 && (bytes[i + 3]! & 31) === 7)
      return `avc1.${[...bytes.subarray(i + 4, i + 7)].map(b => b.toString(16).padStart(2, '0')).join('')}`
  return ''
}

watch(
  () => call.phase,
  phase => phase !== 'in' && showing.step && stopPhone(),
)
