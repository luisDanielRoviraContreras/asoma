// Un iPhone de mentira: hace lo que `receptor`, con un vídeo que a la mitad se gira y un tono de 880 Hz, muy bajito.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

process.stdin.on('end', () => process.exit()).resume()
process.stdout.on('error', () => process.exit())
const film = readFileSync(fileURLToPath(new URL('girando.h264', import.meta.url)))
// Cada imagen empieza con la marca 9.
const starts = []
for (let i = 0; i + 4 < film.length; i++) if (!film.readUInt16BE(i) && film.readUInt16BE(i + 2) === 1 && (film[i + 4] & 31) === 9) starts.push(i)
const images = starts.map((s, i) => film.subarray(s, starts[i + 1] ?? film.length))
const put = (what, data = Buffer.alloc(0), key = false, at = 0) => {
  const top = Buffer.alloc(16)
  top.write(what)
  top[1] = key
  top.writeUInt32LE(data.length, 4)
  top.writeBigUInt64LE(BigInt(at), 8)
  process.stdout.write(Buffer.concat([top, data]))
}
put('R')
const wait = Number(process.env.TARDA ?? 1500)
setTimeout(() => put('N', Buffer.from('iPhone de Ana')), wait)
setTimeout(() => {
  const began = performance.now()
  let [n, samples] = [0, 0]
  setInterval(() => {
    const now = (performance.now() - began) / 1000
    // Al acabar se queda quieto, como un móvil que nadie toca.
    for (; n < images.length * 2 && n / 30 <= now; n++) {
      const one = images[n % images.length]
      put('V', one, n % (images.length / 2) === 0, Math.round((n * 1e6) / 30))
    }
    for (; samples / 44100 <= now; samples += 480) {
      const bytes = Buffer.alloc(4 + 480 * 4)
      bytes.writeUInt32LE(44100)
      for (let i = 0; i < 960; i++) bytes.writeInt16LE(Math.round(500 * Math.sin((2 * Math.PI * 880 * (samples + (i >> 1))) / 44100)), 4 + i * 2)
      put('A', bytes)
    }
  }, 8)
}, wait + 1200)
