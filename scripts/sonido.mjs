// Sonidos de mentira para el micrófono de las pruebas.
import { writeFileSync } from 'node:fs'

const RATE = 48_000

/** Alguien tecleando deprisa, sin decir nada. Siempre igual, para poder comparar. */
export function typing(seconds = 10) {
  let seed = 7
  const chance = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32
  const wave = new Float32Array(seconds * RATE)
  for (let at = 0; at < wave.length; at += Math.floor(RATE * (0.09 + 0.12 * chance()))) {
    const [loud, hz] = [0.15 + 0.1 * chance(), 2200 + 1800 * chance()]
    // La tecla baja y, un poco después y más flojo, sube.
    for (const [late, part] of [[0, 1], [0.055, 0.5]]) {
      const from = at + Math.floor(late * RATE)
      for (let i = 0; i < RATE * 0.03 && from + i < wave.length; i++) {
        const tone = (hz, long) => Math.sin((2 * Math.PI * hz * i) / RATE) * Math.exp(-i / long)
        wave[from + i] += part * loud * ((chance() * 2 - 1) * Math.exp(-i / 90) + 0.5 * tone(hz, 160) + 0.4 * tone(190, 500))
      }
    }
  }
  return wave
}

export function writeWav(file, wave) {
  const out = Buffer.alloc(44 + wave.length * 2)
  out.write('RIFF', 0)
  out.writeUInt32LE(36 + wave.length * 2, 4)
  out.write('WAVEfmt ', 8)
  for (const [at, size, n] of [[16, 4, 16], [20, 2, 1], [22, 2, 1], [24, 4, RATE], [28, 4, RATE * 2], [32, 2, 2], [34, 2, 16]]) out.writeUIntLE(n, at, size)
  out.write('data', 36)
  out.writeUInt32LE(wave.length * 2, 40)
  wave.forEach((v, i) => out.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), 44 + i * 2))
  writeFileSync(file, out)
}
