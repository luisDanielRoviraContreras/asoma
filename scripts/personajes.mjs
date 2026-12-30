// Para las capturas de la web: en vez de la cámara de cada quien, su personaje; y, al compartir, un cartel a medio hacer.
// Va dentro de la página, así que no puede usar nada de fuera.
export function cast(who) {
  if (window !== top) return
  const looks = {
    nico: { wall: '#2a2a30', body: '#ffffff', eye: '#0b0b0c', hat: 'cascos', extra: '#3fe08a' },
    ana: { wall: '#3fe08a', body: '#0b0b0c', eye: '#ffffff', hat: 'antena', extra: '#ffffff' },
    eva: { wall: '#f1f1ee', body: '#3fe08a', eye: '#0b0b0c', hat: 'gafas', extra: '#0b0b0c' },
    sam: { wall: '#0f5a34', body: '#f1f1ee', eye: '#0b0b0c', hat: 'gorra', extra: '#0b0b0c' },
  }
  const look = looks[who] ?? looks.nico
  const paint = (c, w, h, t) => {
    const u = h / 9
    const x = w / 2 + Math.sin(t / 1.7) * u * 0.12
    const top = h * 0.24 + Math.sin(t * 1.3) * u * 0.08
    const r = u * 2.35
    c.fillStyle = look.wall
    c.fillRect(0, 0, w, h)
    if (look.hat === 'antena') {
      c.strokeStyle = look.body
      c.lineWidth = u * 0.22
      c.beginPath()
      c.moveTo(x, top + u * 0.2)
      c.lineTo(x + u * 0.25, top - u * 0.75)
      c.stroke()
      c.fillStyle = look.extra
      c.beginPath()
      c.arc(x + u * 0.25, top - u * 0.95, u * 0.36, 0, 7)
      c.fill()
    }
    c.fillStyle = look.body
    c.beginPath()
    c.arc(x, top + r, r, Math.PI, 0)
    c.lineTo(x + r, h)
    c.lineTo(x - r, h)
    c.fill()
    const [ex, ey] = [u * 0.95, top + r * 1.02]
    const shut = t % 3.4 > 3.28
    c.fillStyle = look.eye
    for (const s of [-1, 1]) {
      c.beginPath()
      if (shut) c.roundRect(x + s * ex - u * 0.32, ey, u * 0.64, u * 0.14, u * 0.07)
      else c.roundRect(x + s * ex - u * 0.31, ey - u * 0.55, u * 0.62, u * 1.1, u * 0.31)
      c.fill()
    }
    c.strokeStyle = c.fillStyle = look.extra
    if (look.hat === 'gafas') {
      c.lineWidth = u * 0.17
      for (const s of [-1, 1]) (c.beginPath(), c.arc(x + s * ex, ey, u * 0.82, 0, 7), c.stroke())
    }
    if (look.hat === 'cascos') {
      c.lineWidth = u * 0.34
      c.beginPath()
      c.arc(x, top + r, r + u * 0.12, Math.PI * 1.02, -Math.PI * 0.02)
      c.stroke()
      for (const s of [-1, 1]) (c.beginPath(), c.roundRect(x + s * r - u * 0.42, ey - u * 0.75, u * 0.84, u * 1.6, u * 0.42), c.fill())
    }
    if (look.hat === 'gorra') {
      c.beginPath()
      c.arc(x, top + r, r + u * 0.05, Math.PI * 1.16, -Math.PI * 0.16)
      c.fill()
      c.beginPath()
      c.roundRect(x + r * 0.2, top + r * 0.42, r * 1.35, u * 0.34, u * 0.17)
      c.fill()
    }
  }
  const film = (w, h, draw) => {
    const view = Object.assign(document.createElement('canvas'), { width: w, height: h })
    const c = view.getContext('2d')
    const began = performance.now()
    const one = () => draw(c, w, h, (performance.now() - began) / 1000)
    one()
    const clock = setInterval(one, 33)
    const stream = view.captureStream(30)
    const [track] = stream.getVideoTracks()
    const stop = track.stop.bind(track)
    track.stop = () => (clearInterval(clock), stop())
    const real = track.getSettings.bind(track)
    track.getSettings = () => ({ ...real(), width: w, height: h, frameRate: 30 })
    track.applyConstraints = async () => {}
    return stream
  }
  const ask = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
  navigator.mediaDevices.getUserMedia = async wanted => {
    const real = await ask(wanted)
    const [cam] = real.getVideoTracks()
    if (!cam) return real
    const id = cam.getSettings().deviceId
    cam.stop()
    const [track] = film(1920, 1080, paint).getVideoTracks()
    const had = track.getSettings
    track.getSettings = () => ({ ...had(), deviceId: id })
    track.getCapabilities = () => ({ deviceId: id })
    return new MediaStream([track, ...real.getAudioTracks()])
  }
  // Lo que se comparte: un cartel en un programa de dibujo.
  navigator.mediaDevices.getDisplayMedia = async () => {
    const stream = film(2560, 1440, (c, w, h, t) => {
      const font = (size, weight = 600) => (c.font = `${weight} ${size}px 'Geist Variable', sans-serif`)
      const box = (color, x, y, a, b, r = 0) => ((c.fillStyle = color), c.beginPath(), c.roundRect(x, y, a, b, r), c.fill())
      const text = (say, x, y, color) => ((c.fillStyle = color), c.fillText(say, x, y))
      c.letterSpacing = '0px'
      box('#ececea', 0, 0, w, h)
      box('#ffffff', 0, 0, w, 88)
      font(32)
      text('Cartel del festival', 56, 55, '#0b0b0c')
      font(28, 500)
      text('Guardado', 2350, 54, '#77777d')
      box('#ffffff', 0, 90, 400, h)
      for (const [i, name] of ['Fondo', 'Luna', 'Personaje', 'Suelo', 'Título', 'Fecha'].entries()) {
        const y = 150 + i * 84
        if (i === 4) box('#e3f9ec', 28, y - 18, 344, 72, 16)
        box(['#0b0b0c', '#f1f1ee', '#ffffff', '#3fe08a', '#0b0b0c', '#0b0b0c'][i], 52, y, 36, 36, 9)
        c.strokeStyle = '#d0d0d4'
        c.lineWidth = 2
        c.stroke()
        font(28, i === 4 ? 600 : 500)
        text(name, 112, y + 28, '#0b0b0c')
      }
      const [x, y, a, b] = [930, 170, 900, 1180]
      c.save()
      c.beginPath()
      c.rect(x, y, a, b)
      c.clip()
      box('#0b0b0c', x, y, a, b)
      c.fillStyle = '#f1f1ee'
      c.beginPath()
      c.arc(x + 690, y + 290, 120, 0, 7)
      c.fill()
      const up = Math.sin(t) * 6
      c.fillStyle = '#fff'
      c.beginPath()
      c.arc(x + 330, y + 720 + up, 210, Math.PI, 0)
      c.lineTo(x + 540, y + b)
      c.lineTo(x + 120, y + b)
      c.fill()
      box('#0b0b0c', x + 228, y + 670 + up, 54, 100, 27)
      box('#0b0b0c', x + 378, y + 670 + up, 54, 100, 27)
      box('#3fe08a', x, y + 850, a, 400)
      font(150, 700)
      c.letterSpacing = '-7px'
      text('Noche', x + 60, y + 200, '#fff')
      text('abierta', x + 60, y + 335, '#fff')
      c.letterSpacing = '0px'
      font(46, 600)
      text('Sábado, 21:00', x + 60, y + 1110, '#0b0b0c')
      c.restore()
    })
    const [track] = stream.getVideoTracks()
    const had = track.getSettings
    track.getSettings = () => ({ ...had(), displaySurface: 'window' })
    return stream
  }
}
