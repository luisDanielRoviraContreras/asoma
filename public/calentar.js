// Pone en marcha el codificador de vídeo de la tarjeta gráfica y avisa a la página. El porqué, en `src/lib/media.ts`.
;(async () => {
  const [width, height] = [1280, 720]
  await new Promise((done, failed) => {
    const encoder = new VideoEncoder({ output: done, error: failed })
    encoder.configure({ codec: 'avc1.42e01f', width, height, bitrate: 2e6, framerate: 30, hardwareAcceleration: 'prefer-hardware', latencyMode: 'realtime' })
    const canvas = new OffscreenCanvas(width, height)
    canvas.getContext('2d').fillRect(0, 0, width, height)
    const frame = new VideoFrame(canvas, { timestamp: 0 })
    encoder.encode(frame, { keyFrame: true })
    frame.close()
    encoder.flush().catch(() => {})
  })
  parent.postMessage('listo', '*')
})()
