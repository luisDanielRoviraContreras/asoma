// Una llamada de verdad entre varios Chrome sin ventana, contra el servidor real (sin túnel ni puertos).
//   pnpm prueba             comprueba todo y sale con 1 si algo falla
//   node scripts/prueba.mjs dos|cuatro|espera|permiso|ruido|archivos|dibujo|grabar|apuros   solo una de las partes
//   node scripts/prueba.mjs pantalla   cómo llega una pantalla con poca subida, y cambiar de ventana y de calidad
//   SIN_LINK=1 MB=2.5 node scripts/prueba.mjs estrecho   lo mismo con la app de Mac, por un paso de esos Mb/s. FILM=1, un vídeo
//   node scripts/prueba.mjs mac        la app de Mac de verdad, con cámara de mentira, y un invitado por el link público.
//                                      Antes: cargo build --example app --features tauri/custom-protocol
//                                      Con SIN_LINK=1 no abre el túnel y entran todos por dentro: para repetirla.
//   node scripts/prueba.mjs extras     la app de Mac, sin link: el sonido del ordenador (en las pruebas, un tono), trazos sobre
//                                      la ventana de verdad, guardar, grabar, el atajo para silenciarse y la ventanita.
//   node scripts/prueba.mjs companeros dos apps de Mac que se hacen compañeras: burbujas, estado, y llamarse. Sin internet.
//   node scripts/prueba.mjs fijo       la app de Mac con link fijo, en una cuenta de Cloudflare de mentira: conectar un
//                                      dominio, dos llamadas con el mismo link y, si el fijo falla, el de repuesto.
//   node scripts/prueba.mjs corte      lo mismo, pero el link fijo cae y vuelve en mitad de una llamada. Tarda casi dos minutos.
//                                      Ojo: si se piden muchos túneles al azar seguidos, Cloudflare deja de darlos un rato, hasta
//                                      una hora, a toda la conexión. mac pide uno; fijo, dos; corte, dos.
//   node scripts/prueba.mjs vistas|vistas-fijo   no comprueba: guarda en capturas/ cada menú y cada disposición, para mirarlos
//   node scripts/prueba.mjs web        no comprueba: rehace las capturas de la landing, web/img (pide cwebp)
//   CAPTURAS=1 pnpm prueba  además guarda capturas en capturas/
//   CARAS=carpeta           usa nico.mjpeg, ana.mjpeg… de esa carpeta como cámaras
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { createSocket } from 'node:dgram'
import { once } from 'node:events'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { cpus, loadavg, tmpdir } from 'node:os'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { fakeCloudflare, rememberedLink } from './cloudflare.mjs'
import { cast } from './personajes.mjs'
import { typing, writeWav } from './sonido.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const shots = process.env.CAPTURAS || /^(vistas|estrecho|mac|extras|fijo|corte|companeros|notas|juntos|mando|cartas|movil|sala)/.test(process.argv[2]) ? `${root}capturas/` : ''
if (shots) mkdirSync(shots, { recursive: true })

/* Con el ordenador ocupado en otras cosas, la fluidez no dice nada de la llamada: se mira que todo llegue, y con más paciencia. */
const load = loadavg()[0]
const busy = load > cpus().length * 2
const patience = busy ? 3 : 1
if (busy) console.log(`Ordenador muy ocupado (carga ${Math.round(load)}): no se mira la calidad ni la fluidez, solo que llegue.`)

/* Cada parte tiene su servidor y sus personas, así van a la vez */

const browsers = []
const servers = []
const apps = []

async function start(...flags) {
  const server = spawn(`${root}src-tauri/target/debug/examples/servidor`, flags, { stdio: ['pipe', 'pipe', 'inherit'] })
  servers.push(server)
  const lines = createInterface({ input: server.stdout })
  const hear = async () => JSON.parse((await once(lines, 'line'))[0])
  const room = await hear()
  return {
    room,
    site: `http://127.0.0.1:${room.port}`,
    /** Otra llamada, y cómo entrar en ella. */
    again: () => (server.stdin.write('nueva\n'), hear()),
    end: () => server.stdin.write('terminar\n'),
  }
}

async function person({ room, site, link }, name, { host = false, size = [1120, 720], mobile = false, prefs, calm = false, mic, upload, tap = false, sheet = false, strait, face } = {}) {
  const file = process.env.CARAS && `${process.env.CARAS}/${name.toLowerCase()}.mjpeg`
  const browser = await chromium.launch({
    channel: 'chrome',
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream=fps=30,device-count=2',
      ...(file && existsSync(file) ? [`--use-file-for-fake-video-capture=${file}`] : []),
      ...(mic ? [`--use-file-for-fake-audio-capture=${mic}`] : []),
      '--autoplay-policy=no-user-gesture-required',
      // Por los altavoces de verdad no sale nada: quien usa este ordenador puede estar en una llamada.
      '--mute-audio',
      // Con el codificador del Mac, este Chrome que se hace pasar por un teléfono se congela unos segundos al empezar.
      ...(mobile ? ['--disable-accelerated-video-encode'] : []),
    ],
  })
  browsers.push(browser)
  const context = await browser.newContext({
    viewport: { width: size[0], height: size[1] },
    deviceScaleFactor: 2,
    locale: 'es-ES',
    ...(mobile && { isMobile: true, hasTouch: true, userAgent: MOBILE }),
  })
  const page = await context.newPage()
  page.setDefaultTimeout(12_000 * patience)
  page.on('pageerror', e => fail(`${name}: ${e.message}`))
  // `calm`: en la prueba se corta el servidor a propósito.
  if (!calm)
    page.on('console', m => {
      if (!['error', 'warning'].includes(m.type()) || /ScriptProcessorNode/.test(m.text())) return
      // Un fallo nuestro que se ha recogido sin romper nada sigue siendo un fallo.
      if (/(Type|Reference|Range|Syntax)Error/.test(m.text())) fail(`${name}: ${m.text().slice(0, 300)}`)
      else console.log(`          [${name}] ${m.text().slice(0, 300)}`)
    })
  await page.addInitScript(spy)
  if (tap) await page.addInitScript(faucet)
  if (sheet) await page.addInitScript(desk)
  if (face) await page.addInitScript(cast, face)
  if (strait) {
    // Todo lo suyo pasa por la misma línea, también los archivos.
    const line = { free: 0 }
    await page.exposeFunction('through', (ip, port) => narrow(ip, port, strait, line))
    await page.addInitScript(detour)
  }
  if (host) await page.addInitScript(tauri, room)
  if (upload) {
    // Megabits de subida. Chrome solo lo tiene en cuenta si se dice antes de conectar.
    const line = await context.newCDPSession(page)
    await line.send('Network.enable')
    await line.send('Network.emulateNetworkConditions', { offline: false, latency: 20, downloadThroughput: -1, uploadThroughput: upload * 125_000, packetLoss: 0, packetQueueLength: 200, packetReordering: false })
  }
  // El micro de mentira son pitidos: el filtro de ruido los borraría, y parecería que nadie habla.
  await page.addInitScript(p => window === top && (localStorage.videollamadas ??= JSON.stringify(p)), { clean: false, ...prefs })
  await page.goto(link ?? (host ? `${site}/` : `${site}/r/${room.room}`))
  return page
}
const MOBILE = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36'

/** Guarda las conexiones para poder medirlas y cortarlas. */
function spy() {
  // El marco que calienta el codificador va aislado: ahí no hay nada que mirar.
  if (window !== top) return
  window.pcs = []
  window.sockets = []
  // El rato más largo que la página ha estado sin responder.
  window.frozen = 0
  let beat = performance.now()
  setInterval(() => {
    window.frozen = Math.max(window.frozen, performance.now() - beat)
    beat = performance.now()
  }, 50)
  const [Pc, Ws] = [RTCPeerConnection, WebSocket]
  window.RTCPeerConnection = class extends Pc {
    constructor(c) {
      super(c)
      window.pcs.push(this)
    }
  }
  window.WebSocket = class extends Ws {
    constructor(...a) {
      super(...a)
      window.sockets.push(this)
    }
  }
}

/** Un grifo entre la cámara y la página: al cerrarlo dejan de llegar imágenes, sin aviso, como cuando Chrome se atasca. */
function faucet() {
  if (window !== top) return
  window.opened = 0
  const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
  navigator.mediaDevices.getUserMedia = async wanted => {
    const stream = await real(wanted)
    const [cam] = stream.getVideoTracks()
    if (!cam) return stream
    window.opened++
    let open = true
    window.stopCam = () => (open = false)
    const out = new MediaStreamTrackGenerator({ kind: 'video' })
    const gate = new TransformStream({ transform: (frame, next) => (open ? next.enqueue(frame) : frame.close()) })
    new MediaStreamTrackProcessor({ track: cam }).readable.pipeThrough(gate).pipeTo(out.writable).catch(() => {})
    for (const name of ['getSettings', 'getCapabilities', 'getConstraints', 'applyConstraints']) out[name] = (...a) => cam[name](...a)
    const stop = out.stop.bind(out)
    out.stop = () => (cam.stop(), stop())
    return new MediaStream([out, ...stream.getAudioTracks()])
  }
}

/** Un paso estrecho hasta esa dirección: `mb` megabits por segundo de ida, con 200 ms de cola y 15 de retraso. Dice por qué puerto. */
async function narrow(ip, port, mb, line = { free: 0 }) {
  const [near, far] = [createSocket('udp4'), createSocket('udp4')]
  sockets.push(near, far)
  let from = null
  near.on('message', (data, who) => {
    from = who
    const now = performance.now()
    line.free = Math.max(line.free, now)
    if (line.free - now > 200) return
    line.free += (data.length * 8) / (mb * 1000)
    setTimeout(() => far.send(data, port, ip, () => {}), line.free - now + (Number(process.env.RETRASO) || 15))
  })
  far.on('message', data => from && near.send(data, from.port, from.address, () => {}))
  near.bind(0)
  await once(near, 'listening')
  return near.address().port
}
const sockets = []

/** Quien entra solo da la dirección del paso estrecho, y no busca al otro por su cuenta. Así lo que le mandan pasa por ahí. */
function detour() {
  if (window !== top) return
  const clean = sdp => sdp.replace(/^a=candidate:.*\r\n/gm, '')
  const { addIceCandidate, setRemoteDescription } = RTCPeerConnection.prototype
  RTCPeerConnection.prototype.addIceCandidate = async () => {}
  RTCPeerConnection.prototype.setRemoteDescription = function (d) {
    return setRemoteDescription.call(this, { type: d.type, sdp: clean(d.sdp) })
  }
  const pipe = RTCDataChannel.prototype.send
  RTCDataChannel.prototype.send = function (data) {
    const m = typeof data === 'string' && data.startsWith('{"t":"road"') ? JSON.parse(data) : null
    if (!m) return pipe.call(this, data)
    for (const k of ['offer', 'answer']) if (m[k]) m[k] = clean(m[k])
    if (!m.ice) return pipe.call(this, JSON.stringify(m))
    const parts = m.ice.candidate.split(' ')
    if (parts[2].toLowerCase() !== 'udp' || !/^\d+(\.\d+){3}$/.test(parts[4]) || parts[7] !== 'host') return
    void window.through(parts[4], Number(parts[5])).then(port => {
      parts[5] = port
      m.ice.candidate = parts.join(' ')
      pipe.call(this, JSON.stringify(m))
    })
  }
  const { send } = WebSocket.prototype
  WebSocket.prototype.send = function (text) {
    const m = typeof text === 'string' && text.startsWith('{') ? JSON.parse(text) : null
    if (m?.data?.sdp) m.data.sdp = clean(m.data.sdp)
    if (m?.data?.k !== 'candidate') return send.call(this, m ? JSON.stringify(m) : text)
    const parts = m.data.candidate.candidate.split(' ')
    if (parts[2].toLowerCase() !== 'udp' || !/^\d+(\.\d+){3}$/.test(parts[4]) || parts[7] !== 'host') return
    void window.through(parts[4], Number(parts[5])).then(port => {
      parts[5] = port
      m.data.candidate.candidate = parts.join(' ')
      send.call(this, JSON.stringify(m))
    })
  }
}

/** Una pantalla de mentira de 2560×1440: código que se desplaza, que es lo que más cuesta mandar bien. `film`: un vídeo. */
function desk() {
  if (window !== top) return
  window.picked = 0
  navigator.mediaDevices.getDisplayMedia = async ({ video }) => {
    window.picked++
    const [w, h] = [2560, 1440]
    const [page, view] = [new OffscreenCanvas(w, h * 3), Object.assign(document.createElement('canvas'), { width: w, height: h })]
    const p = page.getContext('2d')
    p.fillStyle = '#fff'
    p.fillRect(0, 0, w, h * 3)
    p.font = '26px monospace'
    for (let y = 0; y < h * 3; y += 36) {
      p.fillStyle = ['#1a1a1a', '#7a3e9d', '#448c27', '#aa3731', '#325cc0'][(y / 36) % 5]
      p.fillText(Array.from({ length: 22 }, (_, i) => ((y * 7919 + i * 104729) % 2 ** 31).toString(36)).join(' '), 40 + ((y / 36) % 4) * 40, y + 28)
    }
    const c = view.getContext('2d')
    let n = 0
    const draw = () => {
      n++
      // Tres segundos leyendo y dos bajando.
      const at = Math.floor(n / 150) * 720 + Math.max(0, (n % 150) - 90) * 12
      c.drawImage(page, 0, -(at % (h * 2)))
      if (window.film) for (let i = 0; i < 40; i++) {
        c.fillStyle = `hsl(${(i * 47 + n * 3) % 360} 80% 50%)`
        c.beginPath()
        c.arc(w / 2 + Math.cos(n / 20 + i) * i * 28, h / 2 + Math.sin(n / 17 + i * 2) * i * 16, 90, 0, 7)
        c.fill()
      }
    }
    draw()
    const clock = setInterval(draw, 33)
    const stream = view.captureStream(30)
    const [track] = stream.getVideoTracks()
    const stop = track.stop.bind(track)
    track.stop = () => (clearInterval(clock), stop())
    const real = track.getSettings.bind(track)
    track.getSettings = () => ({ ...real(), width: w, height: h, frameRate: 30, displaySurface: 'window' })
    track.applyConstraints = async () => {}
    window.wantedVideo = video
    return stream
  }
}

/** Lo mínimo de Tauri para ver en Chrome la interfaz de escritorio. `tauriSay` es lo que contesta a cada orden. */
function tauri(room) {
  if (window !== top) return
  const [calls, back, on] = [[], {}, {}]
  const say = {
    start_call: { room: room.room, hostKey: room.hostKey, server: `ws://127.0.0.1:${room.port}/ws` },
    link_state: { state: 'off' },
    own_link: room.own ?? null,
    spare_ips: [],
    'plugin:window|is_fullscreen': false,
    team: { card: { name: '', photo: '' }, mood: 'active', busy: false, auto: false, bubbles: true, friends: [] },
    is_tucked: false,
    at_login: false,
  }
  let n = 0
  Object.assign(window, { isTauri: true, tauriCalls: calls, tauriSay: say, tauriEmit: (event, payload) => on[event]?.({ event, id: 0, payload }) })
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: event => delete on[event] }
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main', windowLabel: 'main' } },
    transformCallback: fn => ((back[++n] = fn), n),
    unregisterCallback() {},
    async invoke(command, args) {
      calls.push([command, args])
      if (command === 'plugin:event|listen') on[args.event] = back[args.handler]
      const answer = command in say ? say[command] : ++n
      return typeof answer === 'function' ? answer(args) : answer
    },
  }
}

const folders = []
function folder() {
  folders.push(mkdtempSync(`${tmpdir()}/videollamadas-datos-`))
  return folders.at(-1)
}

/** La app de Mac, con sus datos en otra carpeta. Se le habla por la entrada, con cada orden numerada. */
function desktopApp(extra) {
  // Sin PATH no encuentra cloudflared, y sin él no hay túnel.
  const env = { ...process.env, ...(process.env.SIN_LINK && { PATH: '' }), DATOS: folder(), ...extra }
  const app = spawn(`${root}src-tauri/target/debug/examples/app`, { stdio: ['pipe', 'pipe', 'inherit'], env })
  servers.push(app)
  const waiting = new Map()
  let n = 0
  createInterface({ input: app.stdout }).on('line', line => {
    const [, id, answer] = line.match(/^(\d+) (.*)$/) ?? []
    waiting.get(Number(id))?.(answer)
  })
  const ask = order =>
    new Promise((done, failed) => {
      const id = ++n
      // Mientras carga la página las respuestas se pierden: mejor fallar pronto y volver a preguntar.
      const late = setTimeout(() => (waiting.delete(id), failed(new Error('la app no contesta'))), 3000)
      waiting.set(id, answer => (clearTimeout(late), waiting.delete(id), done(answer)))
      app.stdin.write(`${JSON.stringify({ id, ...order })}\n`)
    })
  const run = async js => {
    const out = await ask({ js })
    return out && out !== 'null' ? JSON.parse(out) : null
  }
  const each = 'const named = (name, where) => [...where.querySelectorAll("button")].find(b => (b.getAttribute("aria-label") ?? b.innerText).trim() === name)'
  const hands = {
    run,
    isOpen: () => app.exitCode === null && app.signalCode === null,
    closed: once(app, 'exit').then(() => true),
    pressClose: () => app.stdin.write('{"id":0,"close":true}\n'),
    pressQuit: () => app.stdin.write('{"id":0,"quit":true}\n'),
    /** `all`: junto con el marco de lo que se comparte. */
    photo: async (name, all) => (await sleep(600), ask({ photo: `${shots}${name}.png`, ...(all && { all }) })),
    photoMini: async name => (await sleep(600), ask({ photo: `${shots}${name}.png`, mini: true })),
    /** La etiqueta de ese marco: «Dejar de compartir» o, a la izquierda, «Cambiar». */
    pressTag: async (swap = false) => (await ask({ tag: swap ? 40 : 150 })) === 'true',
    /** Como al irse a otra app que la tapa entera: la página se da por escondida. */
    hide: hidden => ask({ hidden }),
    /** Otra de sus ventanas: las burbujas o su etiqueta. */
    inside: label => ({
      run: async js => JSON.parse((await ask({ js, in: label })) || 'null'),
      twice: (x, y) => ask({ twice: [x, y], in: label }),
      frame: async () => JSON.parse(await ask({ frame: label })),
      photo: async name => (await sleep(500), ask({ photo: `${shots}${name}.png`, in: label })),
    }),
    cursor: (x, y) => ask({ cursor: [x, y] }),
    /** La misma pantalla con la ventana lo más estrecha que se puede, y otra vez como estaba. */
    async narrow(name) {
      await ask({ size: [380, 720] })
      await hands.photo(name)
      await ask({ size: [1120, 720] })
    },
    /** Lo que habría hecho quien tiene el mando a distancia, desde la última vez que se preguntó. */
    remote: async () => JSON.parse(await ask({ remote: true })),
    /** Como ⌘H. */
    hideApp: () => ask({ away: true }),
    invoke(command, args = {}) {
      return this.evaluate(`() => window.__TAURI_INTERNALS__.invoke(${JSON.stringify(command)}, ${JSON.stringify(args)})`)
    },
    /** Una función asíncrona no puede contestar al momento: deja su resultado y se pasa a recogerlo. */
    async evaluate(fn) {
      const id = `answer${++n}`
      await run(`(${fn})().then(a => (window.${id} = { a }), e => (window.${id} = { e: String(e) })); 0`)
      for (let i = 0; i < 60; i++) {
        const got = await run(`window.${id} ?? null`)
        if (got?.e) throw new Error(got.e)
        if (got) return got.a
        await sleep(50)
      }
      throw new Error('la app no termina de contestar')
    },
    sees: text => run(`document.body.innerText.includes(${JSON.stringify(text)})`),
    /** `where`: el documento, si no es el de la ventana principal. */
    async press(name, where = 'document') {
      const click = `(() => { ${each}; const it = named(${JSON.stringify(name)}, ${where}); it?.click(); return !!it })()`
      for (let i = 0; i < 30; i++) {
        if (await run(click)) return
        await sleep(100)
      }
      throw new Error(`en la app no está «${name}»`)
    },
    /** Con la ventana escondida, el aviso ya contestado sigue ahí hasta que se vuelve: hay que buscar el de esa persona. */
    letIn(name) {
      return run(`(() => { const yes = document.querySelector('.knock[aria-label="${name} quiere entrar"] .main'); yes?.click(); return !!yes })()`)
    },
    type: (label, text) =>
      run(`(() => { const i = document.querySelector('[aria-label="${label}"]'); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true })()`),
  }
  apps.push(hands)
  return hands
}

/** Lo que se recibe de cada persona conectada: por orden, su cámara y su pantalla. */
const received = page =>
  page.evaluate(async () => {
    const out = []
    // Las de los archivos no llevan imagen.
    for (const pc of window.pcs.filter(pc => pc.connectionState === 'connected' && pc.getTransceivers().length)) {
      const stats = [...(await pc.getStats()).values()]
      const lane = i => {
        const s = stats.find(s => s.type === 'inbound-rtp' && s.kind === 'video' && s.mid === pc.getTransceivers()[i].mid)
        return { h: s?.frameHeight ?? 0, w: s?.frameWidth ?? 0, fps: s?.framesPerSecond ?? 0, codec: stats.find(c => c.id === s?.codecId)?.mimeType, bytes: s?.bytesReceived ?? 0 }
      }
      const audio = stats.filter(s => s.type === 'inbound-rtp' && s.kind === 'audio').map(s => s.bytesReceived)
      out.push({ cam: lane(1), screen: lane(2), audio })
    }
    return out
  })

/** Cómo llega la primera persona durante un rato: lo más que se para la imagen, la voz que ha habido que tapar y lo que baja un archivo. */
const steady = (page, seconds) =>
  page.evaluate(async seconds => {
    const pc = window.pcs.find(pc => pc.connectionState === 'connected')
    const look = async () => {
      const stats = [...(await pc.getStats()).values()]
      const lane = i => stats.find(s => s.type === 'inbound-rtp' && s.mid === pc.getTransceivers()[i].mid)
      // Los archivos van por sus propias conexiones.
      const every = await Promise.all(window.pcs.filter(pc => pc.connectionState === 'connected').map(pc => pc.getStats()))
      const data = every.flatMap(all => [...all.values()]).filter(s => s.type === 'data-channel').reduce((n, s) => n + s.bytesReceived, 0)
      return { at: performance.now(), voice: lane(0), cam: lane(1), data }
    }
    const first = await look()
    let [last, moved, still] = [first, first.at, 0]
    while (last.at - first.at < seconds * 1000) {
      await new Promise(done => setTimeout(done, 50))
      const now = await look()
      if (now.cam.framesDecoded !== last.cam.framesDecoded) moved = now.at
      still = Math.max(still, now.at - moved)
      last = now
    }
    const since = (lane, key) => last[lane][key] - first[lane][key]
    return {
      still: still / 1000,
      tall: last.cam.frameHeight,
      fps: since('cam', 'framesDecoded') / seconds,
      covered: since('voice', 'concealedSamples') / since('voice', 'totalSamplesReceived'),
      file: ((last.data - first.data) * 8) / seconds / 1e6,
    }
  }, seconds)

/** Volumen de la voz que llega de la primera persona, en decibelios, durante un rato. */
async function loudness(page, ms = 1500) {
  const now = () =>
    page.evaluate(async () => {
      const pc = window.pcs.find(pc => pc.connectionState === 'connected')
      const s = [...(await pc.getStats()).values()].find(s => s.type === 'inbound-rtp' && s.kind === 'audio' && s.mid === pc.getTransceivers()[0].mid)
      return [s.totalAudioEnergy, s.totalSamplesDuration]
    })
  const before = await now()
  await sleep(ms)
  const [energy, time] = (await now()).map((v, i) => v - before[i])
  return Math.round(10 * Math.log10(energy / time + 1e-12))
}

/** Lo que llega por el carril del ordenador: de cada oído, qué parte es silencio y qué parte la nota que toca y nada más. */
const ears = (page, seconds) =>
  page.evaluate(async seconds => {
    const pc = window.pcs.find(pc => pc.connectionState === 'connected')
    const c = new AudioContext()
    const take = c.createScriptProcessor(4096, 2, 2)
    const heard = [[], []]
    take.onaudioprocess = e => heard.forEach((all, ear) => all.push(e.inputBuffer.getChannelData(ear).slice()))
    c.createMediaStreamSource(new MediaStream([pc.getTransceivers()[3].receiver.track])).connect(take).connect(c.destination)
    await new Promise(done => setTimeout(done, seconds * 1000))
    await c.close()
    return heard.map((parts, ear) => {
      const all = parts.flatMap(p => [...p])
      const size = Math.round(c.sampleRate / 50)
      const turn = (2 * Math.PI * [440, 660][ear]) / c.sampleRate
      let [silent, clean, count] = [0, 0, 0]
      for (let at = 0; at + size <= all.length; at += size, count++) {
        let [cos, sin, power] = [0, 0, 0]
        for (let i = 0; i < size; i++) {
          const v = all[at + i]
          cos += v * Math.cos(turn * i)
          sin += v * Math.sin(turn * i)
          power += v * v
        }
        if (power / size < 1e-4) silent++
        else if ((2 * (cos ** 2 + sin ** 2)) / size / power > 0.95) clean++
      }
      return { silent: silent / count, clean: clean / count }
    })
  }, seconds)

/* Comprobaciones */

let failures = 0
const began = Date.now()
const clock = () => `${((Date.now() - began) / 1000).toFixed(1).padStart(5)} s`
function ok(text) {
  console.log(`${clock()}  ✓ ${text}`)
}
function fail(text) {
  failures++
  console.log(`${clock()}  ✗ ${text}`)
}
async function check(text, test, ms = 8000) {
  const until = Date.now() + ms * patience
  let last
  while (Date.now() < until) {
    try {
      last = await test()
      if (last) return ok(`${text}${typeof last === 'string' ? `: ${last}` : ''}`), true
    } catch (e) {
      last = e.message.split('\n')[0]
    }
    await new Promise(r => setTimeout(r, 120))
  }
  fail(`${text}${last ? ` (${last})` : ''}`)
  if (shots) {
    for (const [i, b] of browsers.entries()) for (const c of b.contexts()) for (const p of c.pages()) await p.screenshot({ path: `${shots}fallo-${i}.png` }).catch(() => {})
    for (const [i, a] of apps.entries()) if (a.isOpen()) await a.photo(`fallo-app-${i}`).catch(() => {})
  }
  return false
}
const shot = async (page, name) => {
  if (!shots) return
  await sleep(600)
  await page.screenshot({ path: `${shots}${name}.png`, timeout: 25_000 * patience })
}
const sees = (page, text) => page.getByText(text).first().isVisible()
const button = (page, name) => page.getByRole('button', { name, exact: true })
const field = page => page.getByLabel('Mensaje', { exact: true })
const write = async (page, text) => (await field(page).fill(text), page.keyboard.press('Enter'))
/** La imagen de alguien, en grande. La mía no cuenta: a solas también lo está. */
const big = (page, name) => page.locator('.tile.big').filter({ hasText: name }).locator('video.showing')
const sleep = ms => new Promise(r => setTimeout(r, ms))
/** Hay alguien, y su imagen llega así. Sin nadie no vale: «todas» sería verdad. */
const all = async (page, test) => {
  const people = await received(page)
  return people.length > 0 && people.every(p => test(p.cam))
}
/** ¿Se mueve, y con ese alto al menos? */
const flows = (picture, tall = 1, fps = 6) => Math.min(picture.w, picture.h) >= (busy ? 1 : tall) && picture.fps >= (busy ? 1 : fps)
/** `people` personas, o alguna más, y todas en Full HD y fluidas. */
const fullHd = (page, people) => async () => {
  const all = await received(page)
  const text = all.map(p => `${p.cam.w}×${p.cam.h} a ${Math.round(p.cam.fps)} fps, ${p.cam.codec}`).join(' | ')
  if (all.length < people || all.some(p => !flows(p.cam, 1080, 20))) throw new Error(`llega ${text || 'nada'}`)
  return text
}

/** Llegan todas las personas, fluidas y con este alto al menos. */
const everyone = (page, people, tall = 180) => async () => {
  const all = await received(page)
  const text = all.map(p => `${p.cam.w}×${p.cam.h} a ${Math.round(p.cam.fps)} fps`).join(' | ')
  if (all.length !== people || all.some(p => !flows(p.cam, tall, 12))) throw new Error(`llega ${text || 'nada'}`)
  return text
}

async function two() {
  /* Dos personas */
  const call = await start()
  const { room, site } = call
  // Ana eligió otro día un micro y una cámara que ya no están.
  const [nico, ana] = await Promise.all([person(call, 'Nico', { host: true }), person(call, 'Ana', { prefs: { mic: 'no-esta', cam: 'no-esta' } })])
  await check('la app arranca en su inicio', () => sees(nico, '¿Hablamos?'))
  await shot(nico, '01-inicio-app')
  await button(nico, 'Nueva llamada').click()
  await check('sin nombre no crea la llamada, y dice por qué', async () => (await sees(nico, 'Escribe tu nombre para crear la llamada.')) && (await nico.evaluate(() => !window.tauriCalls.some(([c]) => c === 'start_call'))))
  await nico.getByLabel('Tu nombre').fill('Nico')
  await check('se ve la cámara antes de llamar', () => nico.locator('video.showing').first().isVisible(), 20000)
  await nico.locator('.own .row').click()
  await nico.evaluate(() => document.activeElement.blur())
  await nico.keyboard.press('v')
  await sleep(300)
  await check('con un recuadro abierto, las teclas no apagan la cámara', () => nico.locator('video.showing').first().isVisible(), 500)
  await nico.keyboard.press('Escape')
  await sleep(500)
  await shot(nico, '02-inicio-con-camara')
  await button(nico, 'Nueva llamada').click()
  await check('al crear, espera el link', () => sees(nico, 'Preparando el link…'))
  await shot(nico, '03-preparando-link')
  await nico.evaluate(url => window.tauriEmit('link', { state: 'ready', url }), site)
  await button(nico, 'Copiar link').click()
  await check('copia el link de la llamada', () => nico.evaluate(link => window.tauriCalls.some(([c, a]) => c.includes('write_text') && a.text === link), `${site}/r/${room.room}`))
  await shot(nico, '04-link-listo')
  const passing = () => sees(nico, 'Pasa este link')
  await check('copiado, el aviso del link se quita solo', async () => !(await passing()))
  await button(nico, 'Invitar').click()
  await check('vuelve con «Invitar»', passing)
  await button(nico, 'Cerrar').click()
  await check('y se cierra con la X', async () => !(await passing()))
  await button(nico, 'Invitar').click()

  await check('el invitado ve quién le espera', () => sees(ana, 'Nico te espera'))
  await button(ana, 'Entrar').click()
  await check('sin nombre no entra, y dice por qué', async () => (await sees(ana, 'Escribe tu nombre para entrar.')) && (await sees(ana, 'Nico te espera')))
  await ana.getByLabel('Tu nombre').fill('Ana')
  await shot(ana, '05-puerta-invitado')
  const entered = Date.now()
  await button(ana, 'Entrar').click()
  await check('Nico recibe 1080p', fullHd(nico, 1), 15000)
  await check('Ana recibe 1080p', fullHd(ana, 1), 15000)
  ok(`desde «Entrar» hasta 1080p: ${((Date.now() - entered) / 1000).toFixed(1)} s`)
  await check('al entrar alguien, el aviso del link se va', async () => !(await passing()))
  await check('llega la voz', async () => (await received(nico))[0].audio.some(b => b > 4000))
  await check('se marca quién habla', () => nico.locator('.tile.talking').first().isVisible())
  await sleep(3400)
  await shot(nico, '06-dos-escritorio')
  await shot(ana, '06-dos-invitado')

  /* Chat */
  await nico.keyboard.press('c')
  await check('el chat vacío ofrece respuestas rápidas', () => button(nico, '¿Me oyes?').isVisible())
  await write(nico, '¡Hola! Mira esto: https://ejemplo.com/es.')
  await check('el mensaje llega y avisa', async () => (await sees(ana, 'Responder')) && (await ana.locator('.badge').innerText()) === '1')
  await shot(ana, '07-aviso-mensaje')
  await button(ana, 'Responder').click()
  await check('al abrir el chat, el aviso se va', async () => !(await sees(ana, 'Responder')))
  await field(ana).pressSequentially('¡Qué bien')
  const typing = nico.getByLabel('Ana está escribiendo')
  await check('se ve que Ana está escribiendo', () => typing.isVisible())
  await write(ana, '¡Qué bien se ve!')
  await check('y deja de verse al llegar su mensaje', async () => (await sees(nico, '¡Qué bien se ve!')) && (await typing.count()) === 0)
  await write(ana, 'Voy a compartirte la pantalla y lo vemos')
  await check('la respuesta llega', () => sees(nico, 'Voy a compartirte la pantalla y lo vemos'))
  await check('el link se puede pulsar', async () => (await ana.locator('.chat a').getAttribute('href')) === 'https://ejemplo.com/es')
  await write(nico, 'https://ejemplo.com/es/docs')
  await check('un link solo sale como tarjeta', async () => (await ana.locator('.chat .card').innerText()).replace(/\s+/g, ' ') === 'ejemplo.com /es/docs')
  const last = nico.locator('.said').last()
  await last.hover()
  await last.getByLabel('Copiar mensaje').click()
  await check('un mensaje se puede copiar', () => nico.evaluate(() => window.tauriCalls.some(([c, a]) => c.includes('write_text') && a.text === 'https://ejemplo.com/es/docs')))
  await sleep(600)
  await shot(nico, '08-chat')
  for (let i = 1; i <= 12; i++) await write(ana, `Punto ${i}`)
  const list = nico.locator('.list')
  const atEnd = () => list.evaluate(l => l.scrollHeight - l.scrollTop - l.clientHeight < 2)
  await check('el chat sigue al último mensaje', async () => (await sees(nico, 'Punto 12')) && (await atEnd()))
  // Que acabe de bajar solo: si no, se llevaría el salto.
  await sleep(800)
  await list.evaluate(l => (l.scrollTop = 0))
  await button(nico, 'Ir al último mensaje').waitFor()
  await write(ana, 'Y ya está')
  await check('si se ha subido a leer, avisa sin moverlo', async () => (await sees(nico, '1 mensaje nuevo')) && !(await list.evaluate(l => l.scrollTop)))
  await button(nico, 'Ir al último mensaje').click()
  await check('y lleva hasta él', async () => (await atEnd()) && !(await sees(nico, '1 mensaje nuevo')))
  await button(ana, 'Cerrar chat').click()
  await button(nico, 'Cerrar chat').click()

  /* Silencio y cámara */
  await ana.keyboard.press('m')
  await check('se ve que Ana está en silencio', () => nico.locator('.tag .muted').first().isVisible())
  await ana.keyboard.press('v')
  await check('sin cámara se ven sus iniciales', async () => (await nico.locator('.tile.big video.showing').count()) === 0)
  await sleep(400)
  await shot(nico, '09-sin-camara')
  await check('la cámara queda apagada de verdad', () => ana.evaluate(() => window.pcs.at(-1).getSenders()[1].track === null))
  await ana.keyboard.press('v')
  await ana.keyboard.press('m')
  await check('la cámara vuelve', () => nico.locator('.tile.big video.showing').first().isVisible())
  await check('y vuelve a 1080p', fullHd(nico, 1), 10000)
  const down = () => sees(nico, 'El link se ha caído')
  await nico.evaluate(() => window.tauriEmit('link', { state: 'failed', why: 'Sin conexión' }))
  await check('si cae el link, avisa', down)

  /* Pantalla */
  await ana.keyboard.press('s')
  await check('Nico ve la pantalla de Ana en grande', () => nico.locator('.tile.screen.big video.showing').isVisible())
  await check('con su resolución', async () => {
    const [p] = await received(nico)
    return p.screen.h >= 720 && p.screen.fps > 5 && `${p.screen.w}×${p.screen.h} a ${p.screen.fps} fps`
  })
  await check('la cámara en pequeño baja sola para no gastar', async () => {
    const [p] = await received(nico)
    return p.cam.h > 0 && p.cam.h <= 400 && `${p.cam.w}×${p.cam.h}`
  })
  const shared = ana.locator('.tile.screen').filter({ hasText: 'Compartes' })
  await check('Ana ve lo que está compartiendo', () => shared.locator('video.showing').isVisible())
  await sleep(3200)
  await shot(nico, '10-pantalla')
  await shot(ana, '10-compartiendo')
  await button(shared, 'Dejar de compartir').click()
  await check('al dejar de compartir vuelve la cámara grande', () => nico.locator('.tile.big:not(.screen) video.showing').isVisible())
  await check('y el aviso del link no se queda tapando', async () => !(await down()))
}

async function four() {
  /* Cuatro y sala llena */
  const call = await start()
  const [nico, ana, eva, sam, leo] = await Promise.all([
    person(call, 'Nico', { host: true, size: [1440, 900] }),
    person(call, 'Ana', { size: [1280, 800] }),
    person(call, 'Eva', { size: [390, 844], mobile: true }),
    person(call, 'Sam', { size: [820, 1180] }),
    person(call, 'Leo', { size: [1024, 640] }),
  ])
  await nico.getByLabel('Tu nombre').fill('Nico')
  await button(nico, 'Nueva llamada').click()
  await nico.evaluate(url => window.tauriEmit('link', { state: 'ready', url }), call.site)
  await ana.getByLabel('Tu nombre').fill('Ana')
  await button(ana, 'Entrar').click()
  await sam.getByLabel('Tu nombre').fill('Sam')
  await leo.getByLabel('Tu nombre').fill('Leo')
  await check('el móvil ve la puerta', () => sees(eva, 'Nico te espera'))
  await eva.getByLabel('Tu nombre').fill('Eva')
  await shot(eva, '11-puerta-movil')
  await shot(sam, '11-puerta-tableta')
  await button(eva, 'Entrar').click()
  await Promise.all([
    check('Nico recibe a dos en 1080p', fullHd(nico, 2), 20000),
    check('Ana recibe a dos en 1080p', fullHd(ana, 2), 20000),
    check('Eva recibe a dos', everyone(eva, 2), 20000),
  ])
  await sleep(3400)
  await Promise.all([shot(nico, '12-tres'), shot(eva, '12-tres-movil')])
  await button(sam, 'Entrar').click()
  await Promise.all([
    check('entra el cuarto, y ve a los demás', everyone(sam, 3), 20000),
    check('Nico recibe a tres, a 720p o más', everyone(nico, 3, 720), 20000),
    check('Ana recibe a tres, a 720p o más', everyone(ana, 3, 720), 20000),
    check('Eva, en el móvil, a los tres', everyone(eva, 3), 20000),
  ])
  await check('a nadie se le ha congelado la página', async () => {
    const worst = Math.max(...(await Promise.all([nico, ana, eva, sam].map(p => p.evaluate(() => window.frozen)))))
    return worst < 1500 * patience && `lo peor, ${Math.round(worst)} ms`
  })
  await check('el quinto ve que está llena', () => sees(leo, 'La llamada está llena'))
  await check('y con la llamada llena no se puede invitar', async () => (await button(nico, 'Invitar').count()) === 0)
  await sleep(3400)
  await Promise.all([shot(nico, '12-cuatro'), shot(ana, '12-cuatro-otra'), shot(eva, '12-cuatro-movil'), shot(sam, '12-cuatro-tableta'), shot(leo, '12-llena')])

  /* Cortes */
  await ana.evaluate(() => window.sockets.at(-1).close())
  await check('tras un corte vuelve sin perder el vídeo', async () => (await ana.evaluate(() => window.sockets.at(-1).readyState === 1 && window.sockets.length > 1)) && (await received(ana)).length === 3)
  await ana.keyboard.press('m')
  await check('y sigue avisando de sus cambios', () => nico.locator('.tag .muted').first().isVisible())
  await ana.keyboard.press('c')
  await write(ana, 'Recargo un momento')
  await check('el chat llega a todos', async () => (await sees(nico, 'Recargo un momento')) && (await sees(eva, 'Recargo un momento')) && (await sees(sam, 'Recargo un momento')))
  await ana.reload()
  await check('al recargar la página vuelve dentro sola', async () => (await received(ana)).length === 3 && (await received(nico)).length === 3, 20000)
  await ana.keyboard.press('c')
  await check('y sus mensajes siguen siendo suyos', () => ana.locator('.said.mine', { hasText: 'Recargo un momento' }).isVisible())

  /* Salir */
  await button(eva, 'Colgar').click()
  await check('quien sale puede volver', () => button(eva, 'Volver a entrar').isVisible())
  await shot(eva, '13-salida-movil')
  await check('la cámara de quien sale se apaga', async () => (await eva.locator('video.showing').count()) === 0)
  await check('y queda sitio para el quinto', () => button(leo, 'Entrar').isEnabled())
  await button(leo, 'Entrar').click()
  await check('que entra', everyone(leo, 3), 20000)
  await sleep(3400)
  await shot(leo, '14-cuatro-pequena')
  await button(nico, 'Terminar para todos').click()
  await check('al colgar quien invita, termina para todos', async () => (await sees(ana, 'La llamada ha terminado')) && (await sees(sam, 'La llamada ha terminado')) && (await sees(leo, 'La llamada ha terminado')))
  await check('y la app vuelve al inicio', () => sees(nico, '¿Hablamos?'))
  await shot(ana, '15-terminada')
}

/** Nadie entra hasta que quien invita diga que sí, y puede sacar a quien quiera. */
async function permission() {
  const call = await start('--pregunta')
  const light = name => ({ quality: '720', name })
  const [nico, ana, eva, sam] = await Promise.all([
    person(call, 'Nico', { host: true, prefs: light('Nico') }),
    person(call, 'Ana', { prefs: light('Ana') }),
    person(call, 'Eva', { size: [390, 844], mobile: true, prefs: light('Eva') }),
    person(call, 'Sam', { size: [820, 1180], prefs: light('Sam') }),
  ])
  const knock = name => nico.getByRole('alert', { name: `${name} quiere entrar` })
  await button(nico, 'Nueva llamada').click()
  await button(ana, 'Entrar').click()
  await check('quien quiere entrar espera a que le digan que sí', () => sees(ana, 'Esperando a Nico'))
  await check('y a Nico le sale quién es', () => knock('Ana').isVisible())
  await Promise.all([shot(nico, '20-quiere-entrar'), shot(ana, '20-esperando')])
  await button(knock('Ana'), 'Dejar entrar').click()
  await check('con un sí, entra', async () => (await received(ana)).length === 1 && (await received(nico)).length === 1, 15000)
  await check('y el aviso se va', async () => (await knock('Ana').count()) === 0)

  await Promise.all([button(eva, 'Entrar').click(), button(sam, 'Entrar').click()])
  await check('pueden pedirlo dos a la vez', async () => (await knock('Eva').isVisible()) && (await knock('Sam').isVisible()))
  await Promise.all([shot(nico, '21-quieren-entrar'), shot(eva, '21-esperando-movil'), shot(sam, '21-esperando-tableta')])
  await button(knock('Eva'), 'No').click()
  await check('con un no, se le dice y no entra', () => sees(eva, 'No te han dejado entrar'))
  await shot(eva, '22-no-movil')
  await button(sam, 'Cancelar').click()
  await check('quien se cansa de esperar deja de pedirlo', async () => (await knock('Sam').count()) === 0 && (await button(sam, 'Entrar').isEnabled()))

  await ana.reload()
  await check('quien ya estaba dentro recarga y vuelve sin preguntar', async () => (await received(ana)).length === 1 && (await received(nico)).length === 1 && (await knock('Ana').count()) === 0, 20000)
  await big(nico, 'Ana').waitFor()
  const options = button(nico, 'Opciones de Ana')
  await nico.locator('.tile.big').hover()
  await options.click()
  await nico.getByLabel('Su voz', { exact: true }).fill('50')
  await check('se le puede bajar la voz', () => nico.evaluate(() => [...document.querySelectorAll('audio')].some(a => a.volume === 0.25)))
  await shot(nico, '23-opciones')
  await options.click()
  await check('el mismo botón cierra sus opciones', async () => (await nico.getByRole('dialog', { name: 'Opciones de Ana' }).count()) === 0)
  await nico.locator('.tile.big').click({ button: 'right', position: { x: 200, y: 200 } })
  await button(nico, 'Sacar de la llamada').click()
  await shot(nico, '24-sacar')
  await button(nico, 'Sí, sacar a Ana').click()
  await check('se le puede sacar', () => sees(ana, 'Te han sacado de la llamada'))
  await check('sin botón para volver de golpe', async () => (await button(ana, 'Volver a entrar').count()) === 0)
  await shot(ana, '24-fuera')
  await ana.reload()
  await button(ana, 'Entrar').click()
  await check('para volver tiene que pedirlo', () => knock('Ana').isVisible())
}

/** Nico teclea sin parar. Al otro lado no se oye, salvo que apague el filtro. */
async function noise() {
  const call = await start()
  const mic = `${folder()}/teclado.wav`
  writeWav(mic, typing())
  const [nico, ana] = await Promise.all([
    person(call, 'Nico', { host: true, mic, prefs: { quality: '720', name: 'Nico', clean: true } }),
    person(call, 'Ana', { prefs: { quality: '720', name: 'Ana' } }),
  ])
  await button(nico, 'Nueva llamada').click()
  await button(ana, 'Entrar').click()
  await check('se oyen', async () => (await received(ana))[0]?.audio.some(b => b > 4000), 20000)
  const level = async fine => {
    const db = await loudness(ana)
    if (!fine(db)) throw new Error(`se oye a ${db} dB`)
    return `${db} dB`
  }
  await check('el teclado no llega al otro lado', () => level(db => db < -65), 15000)
  await button(nico, 'Opciones de sonido').click()
  await shot(nico, '30-ruido')
  await nico.getByRole('switch', { name: 'Quitar ruido de fondo' }).click()
  await check('con el filtro apagado sí llega', () => level(db => db > -50), 15000)
  await nico.getByRole('switch', { name: 'Quitar ruido de fondo' }).click()
  await check('y al encenderlo se vuelve a ir', () => level(db => db < -65), 15000)
  await nico.keyboard.press('Escape')
  await nico.keyboard.press('m')
  await check('en silencio no sale nada', () => level(db => db < -100), 5000)
}

/** Un dibujo cualquiera, hecho en la propia página. */
const drawing = (page, w, h, hue) =>
  page.evaluate(
    async ([w, h, hue]) => {
      const canvas = new OffscreenCanvas(w, h)
      const c = canvas.getContext('2d')
      const sky = c.createLinearGradient(0, 0, 0, h)
      sky.addColorStop(0, `hsl(${hue} 70% 62%)`)
      sky.addColorStop(1, `hsl(${hue + 40} 80% 82%)`)
      c.fillStyle = sky
      c.fillRect(0, 0, w, h)
      for (let i = 0; i < 5; i++) {
        c.fillStyle = `hsl(${hue + 150} ${30 + i * 4}% ${46 - i * 8}%)`
        c.beginPath()
        c.moveTo(0, h)
        for (let x = 0; x <= w; x += 8) c.lineTo(x, h * (0.5 + i * 0.1) + Math.sin(x / (w / 9) + i * 2) * h * 0.07)
        c.lineTo(w, h)
        c.fill()
      }
      return [...new Uint8Array(await (await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 })).arrayBuffer())]
    },
    [w, h, hue],
  )
const digest = bytes => createHash('sha256').update(bytes).digest('hex')

/** Fotos y archivos por el chat: con el clip, pegados y soltados en la ventana; en la app, en el navegador y en el móvil. */
async function attachments() {
  const call = await start()
  const light = name => ({ quality: '720', name })
  const [nico, ana, eva] = await Promise.all([
    person(call, 'Nico', { host: true, prefs: light('Nico') }),
    person(call, 'Ana', { prefs: light('Ana') }),
    person(call, 'Eva', { size: [390, 844], mobile: true, prefs: light('Eva') }),
  ])
  // La app escribe en el disco: aquí se guarda lo que habría escrito.
  await nico.evaluate(() => {
    const kept = (window.kept = [])
    Object.assign(window.tauriSay, {
      save_begin: ({ name }) => (kept.push({ name, parts: [] }), kept.length - 1),
      save_write: bytes => void kept.at(-1).parts.push(bytes.slice()),
      save_end: ({ id }) => `/Users/tu/Downloads/${kept[id].name}`,
    })
  })
  await button(nico, 'Nueva llamada').click()
  await Promise.all([button(ana, 'Entrar').click(), button(eva, 'Entrar').click()])
  await check('se ven los tres', async () => (await received(nico)).length === 2 && (await received(eva)).length === 2, 20000)

  const dir = folder()
  const pdf = randomBytes(3_200_000)
  writeFileSync(`${dir}/foto.jpg`, Buffer.from(await drawing(ana, 1600, 1000, 200)))
  writeFileSync(`${dir}/Presupuesto de la web de octubre, versión final.pdf`, pdf)
  await ana.keyboard.press('c')
  await ana.locator('input[type=file]').setInputFiles([`${dir}/foto.jpg`, `${dir}/Presupuesto de la web de octubre, versión final.pdf`])
  await check('lo elegido espera a que se mande', async () => (await ana.locator('.ready li').count()) === 2)
  await field(ana).fill('¿Qué te parece?')
  await shot(ana, '40-preparado')
  await ana.keyboard.press('Enter')
  await check('avisa de que llega una foto o un archivo', () => nico.locator('.note.said').isVisible())
  await nico.keyboard.press('c')
  await button(eva, 'Chat').click()
  const photo = page => page.locator('.photo img')
  await check('la foto se ve sola, en la app y en el móvil', async () => (await photo(nico).isVisible()) && (await photo(eva).isVisible()) && (await photo(eva).evaluate(i => i.naturalWidth)) === 1600)
  await Promise.all([shot(nico, '41-archivos'), shot(eva, '41-archivos-movil')])

  const card = page => page.locator('.doc').first()
  await card(nico).click()
  await check('la app lo guarda en Descargas', () => sees(nico, 'Guardado en Descargas'), 15000)
  await check('entero', async () => (await nico.evaluate(async () => [...new Uint8Array(await crypto.subtle.digest('SHA-256', await new Blob(window.kept[0].parts).arrayBuffer()))].map(b => b.toString(16).padStart(2, '0')).join(''))) === digest(pdf))
  const saved = page => page.waitForEvent('download', { timeout: 15000 * patience }).then(async d => digest(readFileSync(await d.path())))
  await check('quien lo manda sabe a quién le ha llegado', () => sees(ana, 'Lo tiene Nico'))
  await card(eva).click()
  await check('en el móvil se queda listo para guardar', () => sees(eva, 'Toca para guardarlo'), 15000)
  await shot(nico, '42-guardado')

  /* Soltar y pegar */
  const holding = (page, name, bytes) => page.evaluateHandle(([name, bytes]) => { const d = new DataTransfer(); d.items.add(new File([Uint8Array.from(bytes)], name, { type: name.endsWith('jpg') ? 'image/jpeg' : '' })); return d }, [name, bytes])
  const [tall, notes] = [await drawing(nico, 900, 1500, 20), randomBytes(5000)]
  let dataTransfer = await holding(nico, 'alta.jpg', tall)
  // El navegador avisa sin parar mientras se arrastra algo por encima.
  await nico.evaluate(dataTransfer => (window.dragging = setInterval(() => document.querySelector('main').dispatchEvent(new DragEvent('dragover', { dataTransfer, bubbles: true, cancelable: true })), 100)), dataTransfer)
  await check('al arrastrar algo encima, dice qué pasará', () => sees(nico, 'Suéltalo para mandarlo'))
  await shot(nico, '43-soltar')
  await nico.evaluate(() => clearInterval(window.dragging))
  await nico.dispatchEvent('main', 'drop', { dataTransfer })
  await check('y al soltarlo queda preparado', async () => (await nico.locator('.ready .photo').count()) === 1 && !(await sees(nico, 'Suéltalo para mandarlo')))
  await button(nico, 'Enviar').click()
  await check('la foto llega', async () => (await photo(ana).count()) === 2 && (await photo(eva).count()) === 2)
  dataTransfer = await holding(ana, 'notas', [...notes])
  await field(ana).evaluate((el, clipboardData) => el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true })), dataTransfer)
  await button(ana, 'Quitar notas').click()
  await check('lo preparado se puede quitar', async () => (await ana.locator('.ready li').count()) === 0)

  /* Verla en grande */
  await photo(ana).first().click()
  await check('al pulsar una foto se ve en grande', () => ana.locator('dialog.look img').isVisible())
  await shot(ana, '44-foto')
  await ana.keyboard.press('ArrowRight')
  await check('con las flechas se pasa a la siguiente', () => ana.locator('dialog.look').getByText('alta.jpg').isVisible())
  await photo(eva).last().click()
  await shot(eva, '44-foto-movil')
  await button(eva, 'Cerrar').click()
  await ana.keyboard.press('Escape')

  /* Uno grande, con la llamada en marcha */
  const big = randomBytes(60_000_000)
  writeFileSync(`${dir}/video.mov`, big)
  await nico.locator('input[type=file]').setInputFiles(`${dir}/video.mov`)
  await button(nico, 'Enviar').click()
  const movie = ana.locator('.doc').filter({ hasText: 'video.mov' })
  const button2 = movie.or(ana.getByRole('button', { name: 'Cancelar' }))
  await movie.click()
  await check('se ve cuánto lleva', async () => /\d+ % de 60 MB/.test(await movie.innerText()))
  await button2.first().click()
  await check('se puede cancelar', async () => (await movie.innerText()).endsWith('60 MB') && !(await movie.innerText()).includes('%'))
  const [got] = [saved(ana), movie.click()]
  const since = Date.now()
  await check('y pedir otra vez, y llega entero', async () => (await Promise.race([got, sleep(200)])) === digest(big), 40000)
  ok(`60 MB en ${((Date.now() - since) / 1000).toFixed(1)} s`)
  await check('la llamada sigue fluida', () => all(ana, cam => flows(cam, 180, 12)))

  /* Quien lo mandó se va, y lo pasa otra persona */
  await ana.reload()
  await button(ana, 'Chat').click()
  await check('tras recargar, sus fotos se las devuelven los demás', async () => (await photo(ana).count()) === 2, 20000)
}

/** Señalar y dibujar sobre la pantalla de otra persona. */
async function drawings() {
  const call = await start()
  const light = name => ({ quality: '720', name })
  const [nico, ana, eva] = await Promise.all([
    person(call, 'Nico', { host: true, prefs: light('Nico') }),
    person(call, 'Ana', { prefs: light('Ana') }),
    person(call, 'Eva', { size: [390, 844], mobile: true, prefs: light('Eva') }),
  ])
  await button(nico, 'Nueva llamada').click()
  await Promise.all([button(ana, 'Entrar').click(), button(eva, 'Entrar').click()])
  await check('se ven los tres', async () => (await received(nico)).length === 2 && (await received(eva)).length === 2, 20000)
  await nico.keyboard.press('s')
  const screen = page => page.locator('.tile.screen.big')
  await check('los dos ven la pantalla de Nico', async () => (await screen(ana).locator('video.showing').isVisible()) && (await screen(eva).locator('video.showing').isVisible()), 20000)

  await ana.keyboard.press('d')
  await check('con la D se coge el lápiz, y dice cómo va', async () => (await button(ana, 'Señalar y dibujar').getAttribute('aria-pressed')) === 'true' && (await sees(ana, 'arrastra para dibujar')))
  const sheet = await ana.locator('.ink.pen').boundingBox()
  const video = await screen(ana).locator('video').evaluate(v => v.videoWidth / v.videoHeight)
  await check('la hoja mide lo que la imagen', () => Math.abs(sheet.width / sheet.height - video) < 0.02)
  const to = (x, y, o) => ana.mouse.move(sheet.x + x * sheet.width, sheet.y + y * sheet.height, o)
  await to(0.3, 0.4)
  await to(0.62, 0.3, { steps: 6 })
  const hand = page => page.locator('.hand').filter({ hasText: 'Ana' })
  /** Dónde señala, de 0 a 1 sobre la imagen. */
  const spot = page => hand(page).evaluate(h => [parseFloat(h.style.left), parseFloat(h.style.top)].map(Math.round))
  await check('los demás ven a dónde señala', async () => (await spot(nico)).join() === '62,30' && (await spot(eva)).join() === '62,30')
  await check('y ella no ve su propio nombre', async () => (await hand(ana).count()) === 0)

  const around = (cx, cy, rx, ry, a) => to(cx + rx * Math.cos(a), cy + ry * Math.sin(a))
  const draw = async () => {
    await around(0.36, 0.42, 0.16, 0.2, -1.9)
    await ana.mouse.down()
    for (let i = 0; i <= 26; i++) await around(0.36, 0.42, 0.16 + i * 0.0004, 0.2, -1.9 + (i / 26) * 6.7)
    await ana.mouse.up()
    await to(0.8, 0.8)
    await ana.mouse.down()
    await to(0.58, 0.6, { steps: 8 })
    await ana.mouse.up()
    await to(0.655, 0.6)
    await ana.mouse.down()
    await to(0.58, 0.6, { steps: 4 })
    await to(0.595, 0.7, { steps: 4 })
    await ana.mouse.up()
  }
  await draw()
  /** ¿Hay tinta en ese punto de la imagen? */
  const ink = (page, x, y) =>
    page.locator('.ink canvas').evaluate((c, [x, y]) => {
      const { data } = c.getContext('2d').getImageData(Math.round(x * c.width) - 6, Math.round(y * c.height) - 6, 12, 12)
      return data.some((v, i) => i % 4 === 3 && v > 200)
    }, [x, y])
  await check('lo dibujado sale en el mismo sitio a los demás', async () => (await ink(eva, 0.58, 0.6)) && (await ink(nico, 0.58, 0.6)) && !(await ink(eva, 0.36, 0.42)))
  await check('la app lo pinta también sobre la ventana de verdad', () => nico.evaluate(() => window.tauriCalls.some(([c, a]) => c === 'ink' && a.ink.name === 'Ana' && a.ink.line && a.ink.add.length >= 2)))
  if (shots) {
    // Mientras siga dibujando no se borra: da tiempo a la foto aunque el ordenador vaya lento.
    let more = true
    const still = (async () => {
      await to(0.12, 0.86)
      await ana.mouse.down()
      for (let i = 0; more; i++) await to(0.12 + (i % 2) * 0.004, 0.86)
      await ana.mouse.up()
    })()
    await Promise.all([shot(ana, '50-dibujando'), shot(eva, '50-dibujo-movil'), shot(nico, '50-dibujo-mio')])
    more = false
    await still
  }
  await check('se borra solo', async () => (await nico.locator('.ink canvas').count()) === 0 && (await eva.locator('.ink canvas').count()) === 0, 9000)

  /* Con el dedo, y a la vez que otra persona */
  await button(eva, 'Señalar y dibujar').click()
  const small = await eva.locator('.ink.pen').boundingBox()
  await eva.locator('.ink.pen').evaluate(
    (el, box) => {
      const go = (type, x, y) => el.dispatchEvent(new PointerEvent(type, { pointerId: 1, pointerType: 'touch', bubbles: true, clientX: box.x + x * box.width, clientY: box.y + y * box.height }))
      el.setPointerCapture = () => {}
      go('pointerdown', 0.1, 0.8)
      for (let i = 1; i <= 20; i++) go('pointermove', 0.1 + i * 0.02, 0.8 - Math.sin(i / 2) * 0.05)
      go('pointerup', 0.5, 0.8)
    },
    small,
  )
  await to(0.9, 0.95, { steps: 4 })
  await check('dibujan dos a la vez, cada quien con su color', async () => (await ink(ana, 0.1, 0.8)) && (await ink(nico, 0.1, 0.8)))
  await check('el dedo no se queda señalando', async () => (await nico.locator('.hand').count()) === 1)
  await shot(ana, '51-dos-dibujan')
  await ana.keyboard.press('Escape')
  await check('con Esc se suelta, y deja de señalar', async () => (await nico.locator('.hand').count()) === 0 && (await button(ana, 'Señalar y dibujar').getAttribute('aria-pressed')) === 'false')
  await nico.keyboard.press('s')
  await check('al dejar de compartir no queda nada', async () => (await ana.locator('.ink').count()) === 0 && (await eva.locator('.ink').count()) === 0)
}

/** Un vídeo por dentro: tamaño, duración, imágenes y volumen. */
function inspect(path) {
  const ask = (...args) => execFileSync('ffprobe', ['-v', 'error', ...args, '-of', 'json', path], { maxBuffer: 1e8 })
  const { streams } = JSON.parse(ask('-count_packets', '-show_entries', 'stream=codec_name,codec_type,width,height,nb_read_packets'))
  const { packets } = JSON.parse(ask('-select_streams', 'v', '-show_entries', 'packet=pts_time'))
  const video = streams.find(s => s.codec_type === 'video')
  const times = packets.map(p => Number(p.pts_time)).sort((a, b) => a - b)
  const loud = spawnSync('ffmpeg', ['-i', path, '-af', 'volumedetect', '-vn', '-f', 'null', '-'], { encoding: 'utf8' }).stderr.match(/mean_volume: (-?[\d.]+)/)?.[1]
  return { codec: `${video.codec_name} y ${streams.find(s => s.codec_type === 'audio')?.codec_name}`, w: video.width, h: video.height, long: times.at(-1) - times[0], count: times.length, loud: Number(loud) }
}

/** Grabar la llamada, con gente que entra y alguien que comparte pantalla a mitad. */
async function recorded() {
  const call = await start()
  const light = name => ({ quality: '720', name })
  const nico = await person(call, 'Nico', { host: true, prefs: light('Nico') })
  const ana = await person(call, 'Ana', { prefs: light('Ana') })
  await nico.evaluate(() => {
    const kept = (window.kept = [])
    Object.assign(window.tauriSay, {
      save_begin: ({ name, keep }) => (kept.push({ name, keep, parts: [] }), kept.length - 1),
      save_write: bytes => void kept.at(-1).parts.push(bytes.slice()),
      save_end: ({ id }) => ((kept[id].done = true), `/Users/tu/Downloads/${kept[id].name}`),
    })
  })
  await button(nico, 'Nueva llamada').click()
  await button(ana, 'Entrar').click()
  await check('se ven', async () => (await all(nico, cam => flows(cam))) && all(ana, cam => flows(cam)), 20000)
  await check('quien está invitado no puede grabar', async () => (await button(ana, 'Grabar la llamada').count()) === 0)
  await button(nico, 'Grabar la llamada').click()
  const began = Date.now()
  await check('al grabar, los demás lo ven', () => ana.locator('.rec').getByText('Graba Nico').isVisible())
  await shot(ana, '60-graba-otro')
  await sleep(3000)
  await ana.keyboard.press('s')
  await nico.locator('.tile.screen.big video.showing').waitFor()
  await ana.keyboard.press('d')
  await shot(nico, '60-grabando')
  const eva = await person(call, 'Eva', { prefs: light('Eva') })
  await button(eva, 'Entrar').click()
  await check('a quien entra después también se le dice', () => sees(eva, 'está grabando la llamada'), 15000)
  await sleep(3000)
  await button(nico, 'Dejar de grabar').click()
  const lasted = (Date.now() - began) / 1000
  await check('al parar, queda en Descargas', () => sees(nico, 'Grabación guardada en Descargas'), 15000)
  await check('y los demás dejan de verlo', async () => (await ana.locator('.rec').count()) === 0)
  const [{ name, keep }, bytes] = await nico.evaluate(async () => {
    let text = ''
    for (const b of new Uint8Array(await new Blob(window.kept[0].parts).arrayBuffer())) text += String.fromCharCode(b)
    return [window.kept[0], btoa(text)]
  })
  await check('con un nombre que se entiende, y sin perderse si la app se cierra', () => {
    if (keep && /^Llamada con Ana \(.*\)\.mp4$/.test(name)) return name
    throw new Error(`${name}, ${keep ? 'a salvo' : 'sin guardar sobre la marcha'}`)
  })
  const path = `${shots || folder() + '/'}grabacion.mp4`
  writeFileSync(path, Buffer.from(bytes, 'base64'))
  const seen = inspect(path)
  await check('es un vídeo de 1080p que dura lo que se ha grabado', () => seen.w === 1920 && seen.h === 1080 && Math.abs(seen.long - lasted) < 2.5 && `${seen.codec}, ${seen.long.toFixed(1)} s, ${Math.round(seen.count / seen.long)} imágenes por segundo`)
  await check('y se oye', () => seen.loud > -50 && `${seen.loud} dB`)

  await button(nico, 'Grabar la llamada').click()
  await sleep(2500)
  await button(nico, 'Terminar para todos').click()
  await check('al colgar grabando, el archivo se cierra bien', () => nico.evaluate(() => window.kept.length === 2 && window.kept[1].done && window.kept[1].parts.length > 0))
}

/** Con poca subida y un archivo grande a la vez, y con una cámara que deja de dar imágenes sin avisar. */
async function trouble() {
  const call = await start()
  const light = name => ({ quality: '720', name })
  // La línea estrecha se pone en quien recibe: todo lo que sale de Ana, archivos también, pasa por ella.
  const nico = await person(call, 'Nico', { host: true, prefs: light('Nico'), strait: 5 })
  const ana = await person(call, 'Ana', { prefs: light('Ana'), tap: true })
  await button(nico, 'Nueva llamada').click()
  await button(ana, 'Entrar').click()
  await check('se ven bien con 5 Mb/s de subida', async () => (await all(nico, cam => flows(cam, 700, 20))) && all(ana, cam => flows(cam, 700, 20)), 20000)

  const path = `${folder()}/video.mov`
  writeFileSync(path, randomBytes(60_000_000))
  await ana.keyboard.press('c')
  await ana.locator('input[type=file]').setInputFiles(path)
  await button(ana, 'Enviar').click()
  await nico.keyboard.press('c')
  await nico.locator('.doc').click()
  const sent = await steady(nico, 10)
  const text = `${sent.tall}p a ${Math.round(sent.fps)} imágenes por segundo, ${sent.still.toFixed(1)} s parada, voz tapada ${(sent.covered * 100).toFixed(1)} %, archivo a ${sent.file.toFixed(1)} Mb/s`
  await check('mandar un archivo no estropea la imagen ni la voz', () => {
    // Con un archivo grande la cámara va pequeña a propósito, pero ni se para ni se corta la voz.
    if (sent.still > patience || sent.covered > 0.05 * patience || (!busy && (sent.tall < 360 || sent.fps < 12)) || sent.file < 1.5) throw new Error(text)
    return text
  })
  await button(nico, 'Cancelar').click()

  await check('la cámara se ha abierto una vez', async () => (await ana.evaluate(() => window.opened)) === 1)
  await ana.evaluate(() => window.stopCam())
  const back = await steady(nico, 5 * patience)
  await check('si se para sola, vuelve en un momento', () => {
    const text = `${back.still.toFixed(1)} s sin imagen`
    if (back.still < 1 || back.still > 3.5 * patience) throw new Error(text)
    return text
  })
  await check('abriéndola otra vez, y solo una', async () => (await ana.evaluate(() => window.opened)) === 2)
}

async function wait() {
  /* Con link fijo: quien llega antes espera, y el mismo link vale para la siguiente llamada */
  const call = await start('--fijo')
  const light = { quality: '720' }
  const own = { host: 'llamadas.midominio.com', room: call.room.room, on: true }
  const [nico, ana] = await Promise.all([
    person({ ...call, room: { ...call.room, own } }, 'Nico', { host: true, prefs: { ...light, name: 'Nico' } }),
    person(call, 'Ana', { size: [390, 844], mobile: true, prefs: light }),
  ])
  const begin = async () => {
    const next = await call.again()
    await nico.evaluate(room => (window.tauriSay.start_call = { ...room, server: `ws://127.0.0.1:${room.port}/ws` }), next)
    await button(nico, 'Nueva llamada').click()
    return next.room
  }
  const together = async () => (await received(ana)).length === 1 && (await received(nico)).length === 1
  const enter = button(ana, 'Entrar')

  await check('sin llamada, el link fijo hace esperar', () => sees(ana, 'Nico aún no ha empezado'))
  await ana.getByLabel('Tu nombre').fill('Ana')
  await check('quien invita sabe que le esperan', async () => {
    // Como la app: lo repite mientras haya alguien, por si la ventana aún no escuchaba.
    await nico.evaluate(() => window.tauriEmit('waiting', 1))
    return sees(nico, 'Hay alguien esperando en tu link.')
  })
  await nico.evaluate(() => window.tauriEmit('waiting', 0))
  const first = await begin()
  await check('al empezar, se puede entrar', () => enter.isEnabled())
  await enter.click()
  await check('y entra', together, 15000)

  call.end()
  await check('al terminar, sabe que puede volver por ahí', () => sees(ana, 'Si vuelve a empezar, podrás entrar desde aquí.'))
  await check('la segunda llamada tiene el mismo link', async () => (await begin()) === first)
  await check('se le abre la puerta con su nombre puesto', async () => (await enter.isEnabled()) && (await ana.getByLabel('Tu nombre').inputValue()) === 'Ana')
  await enter.click()
  await check('y entra otra vez', together, 15000)

  await ana.goto(`${call.site}/salud`)
  call.end()
  await begin()
  await ana.goto(`${call.site}/r/${first}`)
  await check('quien estaba en una no se cuela en la siguiente', async () => (await enter.isEnabled()) && (await received(ana)).length === 0)
  await check('al abrirlo otro día ya están su nombre y su cámara', async () => (await ana.getByLabel('Tu nombre').inputValue()) === 'Ana' && (await ana.locator('video.showing').first().isVisible()))
}

async function views() {
  const call = await start()
  const [nico, eva, ana] = await Promise.all([
    person(call, 'Nico', { host: true }),
    person(call, 'Eva', { size: [390, 844], mobile: true }),
    person(call, 'Ana', { size: [1440, 900] }),
  ])
  const menu = async (page, open, name) => {
    await button(page, open).click()
    await shot(page, name)
    await page.keyboard.press('Escape')
  }
  await nico.getByLabel('Tu nombre').fill('Nico')
  await nico.locator('video.showing').first().waitFor({ timeout: 20000 })
  await menu(nico, 'Opciones de sonido', 'v01-menu-sonido')
  await menu(nico, 'Opciones de cámara', 'v02-menu-camara')
  await button(nico, 'Me han pasado un link').click()
  await shot(nico, 'v03-pegar-link')
  await button(nico, 'Nueva llamada').click()
  await nico.evaluate(url => window.tauriEmit('link', { state: 'ready', url }), call.site)

  await eva.getByLabel('Tu nombre').fill('Eva')
  await shot(eva, 'v04-puerta-movil')
  await eva.setViewportSize({ width: 844, height: 330 })
  await shot(eva, 'v04-puerta-tumbado')
  await eva.setViewportSize({ width: 390, height: 844 })
  await button(eva, 'Entrar').click()
  await big(nico, 'Eva').waitFor({ timeout: 20000 })
  await sleep(3500)
  await Promise.all([shot(nico, 'v05-dos-con-movil'), shot(eva, 'v05-dos-movil')])
  await menu(nico, 'Estado de la conexión', 'v06-conexion')
  await button(nico, 'Invitar').click()
  await shot(nico, 'v07-invitar')
  await button(nico, 'Invitar').click()

  const tablet = { width: 820, height: 1180 }
  await ana.getByLabel('Tu nombre').fill('Ana')
  await shot(ana, 'v04-puerta-escritorio')
  await ana.setViewportSize(tablet)
  await shot(ana, 'v04-puerta-tableta')
  await button(ana, 'Entrar').click()
  await big(nico, 'Ana').waitFor({ timeout: 20000 })
  await sleep(3500)
  await Promise.all([shot(nico, 'v08-tres'), shot(ana, 'v08-tres-tableta'), shot(eva, 'v08-tres-movil')])
  await ana.keyboard.press('c')
  await shot(ana, 'v09-chat-tableta')
  await ana.keyboard.press('Escape')
  await ana.setViewportSize({ width: 1440, height: 900 })
  await shot(ana, 'v08-tres-grande')
  await nico.keyboard.press('c')
  await shot(nico, 'v09-tres-chat')
  await nico.keyboard.press('Escape')
  await sleep(500)
  await nico.locator('.tile.big').first().hover()
  await button(nico, 'Ver en grande: Eva').click()
  await shot(nico, 'v10-una-en-grande')
  await menu(eva, 'Opciones', 'v11-opciones-movil')
  await button(eva, 'Chat').click()
  await field(eva).fill('Os veo genial desde el móvil')
  await button(eva, 'Enviar').click()
  await shot(eva, 'v12-chat-movil')
  await button(eva, 'Cerrar chat').click()

  await ana.keyboard.press('s')
  await nico.locator('.tile.screen.big video.showing').waitFor()
  await sleep(4600)
  await nico.mouse.move(560, 10)
  await Promise.all([shot(nico, 'v13-pantalla'), shot(eva, 'v13-pantalla-movil'), shot(ana, 'v13-compartiendo')])
  await eva.setViewportSize({ width: 844, height: 390 })
  await shot(eva, 'v14-pantalla-movil-tumbado')
  await menu(nico, 'Opciones de pantalla', 'v15-menu-pantalla')
}

/** El link fijo: el inicio, su diálogo y la puerta de quien llega antes. */
async function ownViews() {
  const call = await start('--fijo')
  const own = { host: 'llamadas.midominio.com', room: call.room.room, on: true }
  const [nico, eva, ana] = await Promise.all([
    person(call, 'Nico', { host: true, prefs: { name: 'Nico' } }),
    person(call, 'Eva', { size: [390, 844], mobile: true, prefs: { name: 'Eva' } }),
    person(call, 'Ana', { size: [1440, 900], prefs: { name: 'Ana' } }),
  ])
  const say = (command, answer) => nico.evaluate(([c, a]) => (window.tauriSay[c] = a), [command, answer])
  const emit = (event, payload) => nico.evaluate(([e, p]) => window.tauriEmit(e, p), [event, payload])
  const asked = () => nico.waitForFunction(() => window.tauriDone)
  const answer = async out => (await asked(), nico.evaluate(out => (window.tauriDone(out), delete window.tauriDone), out))
  await nico.locator('video.showing').first().waitFor({ timeout: 20000 })
  await shot(nico, 'f01-inicio')
  await nico.getByRole('button', { name: 'Link fijo' }).click()
  await shot(nico, 'f02-nombre')
  await nico.evaluate(() => (window.tauriSay.connect_own = () => new Promise(done => (window.tauriDone = done))))
  await button(nico, 'Conectar con Cloudflare').click()
  await asked()
  await emit('own-page', 'https://dash.cloudflare.com/argotunnel?prueba')
  await shot(nico, 'f03-permiso')
  await emit('own-page', '')
  await shot(nico, 'f04-creando')
  await answer({ state: 'taken', host: own.host })
  await shot(nico, 'f05-ocupado')
  await emit('link', { state: 'opening' })
  await button(nico, 'Usarlo aquí igualmente').click()
  await answer({ state: 'done', own })
  await shot(nico, 'f06-listo')
  await emit('link', { state: 'ready', url: `https://${own.host}` })
  await shot(nico, 'f07-funciona')
  await button(nico, 'Cerrar').click()
  await shot(nico, 'f08-inicio-con-link')
  await emit('waiting', 1)
  await shot(nico, 'f09-alguien-espera')
  await emit('waiting', 0)
  await button(nico, 'Cambiar o quitar el link').click()
  await shot(nico, 'f10-cambiar')
  await button(nico, 'Quitar el link fijo').click()
  await shot(nico, 'f11-quitar')
  await button(nico, 'Volver').click()
  await button(nico, 'Renovar el link').click()
  await shot(nico, 'f12-otro-codigo')
  await nico.keyboard.press('Escape')
  await emit('link', { state: 'failed', why: 'Tu dominio tiene los WebSockets apagados en Cloudflare' })
  await shot(nico, 'f13-no-responde')
  await nico.setViewportSize({ width: 380, height: 560 })
  await shot(nico, 'f14-ventana-pequena')
  await button(nico, 'Cambiar o quitar el link').click()
  await button(nico, 'Conectar otra vez').click()
  await shot(nico, 'f15-nombre-pequeno')
  await nico.keyboard.press('Escape')
  await nico.setViewportSize({ width: 1120, height: 720 })
  await say('switch_own', { ...own, on: false })
  await nico.getByRole('switch', { name: 'Link fijo' }).click()
  await shot(nico, 'f16-apagado')

  await Promise.all([shot(eva, 'f20-espera-movil'), shot(ana, 'f20-espera-escritorio')])
  await eva.setViewportSize({ width: 844, height: 330 })
  await ana.setViewportSize({ width: 820, height: 1180 })
  await Promise.all([shot(eva, 'f21-espera-tumbado'), shot(ana, 'f21-espera-tableta')])
  await eva.setViewportSize({ width: 390, height: 844 })
  const { room, hostKey, port } = await call.again()
  await say('switch_own', own)
  await nico.getByRole('switch', { name: 'Link fijo' }).click()
  await say('start_call', { room, hostKey, server: `ws://127.0.0.1:${port}/ws` })
  await emit('link', { state: 'ready', url: `https://${own.host}` })
  await button(nico, 'Nueva llamada').click()
  await shot(nico, 'f22-pasa-este-link')
  await emit('link', { state: 'ready', url: 'https://tres-palabras-cualquiera.trycloudflare.com' })
  await shot(nico, 'f23-de-repuesto')
  await button(eva, 'Entrar').click()
  await big(nico, 'Eva').waitFor({ timeout: 20000 })
  call.end()
  await shot(eva, 'f24-terminada-movil')
}

/** La app lleva la interfaz dentro desde que se compiló. Si es de antes, hay que volver a compilarla. */
const latest = async app => readFileSync(`${root}dist/index.html`, 'utf8').includes(await app.run('new URL(document.querySelector("script[src]").src).pathname'))

/** Apaga un interruptor del inicio. */
const turnOff = (app, text) => app.run(`(() => { const s = [...document.querySelectorAll('[role=switch]')].find(s => s.innerText.includes(${JSON.stringify(text)})); if (s.getAttribute('aria-checked') === 'true') s.click(); return s.getAttribute('aria-checked') === 'false' })()`)
/** En las pruebas no se abre ningún puerto del router. */
const noPorts = app => turnOff(app, 'redes difíciles')

/** Como recién instalada: lo que la página recuerda, WebKit lo guarda de una prueba a otra. */
async function fresh(app) {
  await check('la app abre en su inicio', () => app.sees('¿Hablamos?'), 20000)
  await check('lleva la última interfaz', () => latest(app), 1000)
  await app.run('localStorage.clear(); sessionStorage.clear(); window.old = true; location.reload(); 0')
  await check('y sin nada de antes', () => app.run('!window.old && document.body.innerText.includes("¿Hablamos?")'), 20000)
}

/** Abre la app con todo de cero, menos la carpeta de datos que se le dé. */
async function opened(extra) {
  const app = desktopApp(extra)
  await fresh(app)
  // Escondida, WebKit no enciende la cámara hasta que se vuelve a ver, y la llamada se queda en «Creando…».
  await check('la página se da por visible', () => app.run('!document.hidden'), 2000)
  await app.run(`(${spy})()`)
  await check('sin abrir puertos', () => noPorts(app))
  await check('ni preguntar quién entra', () => turnOff(app, 'antes de dejar entrar'))
  await app.type('Tu nombre', 'Nico')
  return app
}
const linkOf = app => app.evaluate(async () => (await window.__TAURI_INTERNALS__.invoke('link_state')).url ?? '')
const roomOf = async app => JSON.parse(await app.run(`sessionStorage.getItem('dentro')`)).room

async function fixedLink() {
  const cloud = await fakeCloudflare()
  servers.push({ kill: cloud.close })
  const data = folder()
  const app = await opened({ DATOS: data, PATH: cloud.path })

  /* Conectar el dominio */
  await app.run(`document.querySelector('.own .row').click()`)
  await app.type('Nombre del link', cloud.host.split('.')[0])
  await app.photo('c01-nombre')
  await app.press('Conectar con Cloudflare')
  await check('si el nombre ya lleva a otro sitio, lo dice', () => app.sees('Ese nombre ya se usa'), 15000)
  await app.photo('c02-ocupado')
  await app.press('Usarlo aquí igualmente')
  await check('queda conectado', () => app.sees('Este es tu link'), 15000)
  await app.photo('c03-listo')
  await check('comprueba que llega de verdad', () => app.sees('Ya funciona.'), 45000)
  await check('no queda el permiso en el disco', () => !existsSync(`${tmpdir()}/videollamadas-permiso`))
  await app.press('Cerrar')
  await app.photo('c04-inicio')

  /* Dos llamadas */
  const own = await app.evaluate(() => window.__TAURI_INTERNALS__.invoke('own_link'))
  const link = `https://${own.host}/r/${own.room}`
  const eva = await person({ link }, 'Eva', { size: [390, 844], mobile: true, calm: true })
  await check('quien llega antes espera en la puerta', () => sees(eva, 'Nico aún no ha empezado'), 15000)
  await check('y la app avisa', () => app.sees('Hay alguien esperando en tu link.'))
  await app.photo('c05-alguien-espera')
  await eva.getByLabel('Tu nombre').fill('Eva')
  for (const time of ['primera', 'segunda']) {
    await app.press('Nueva llamada')
    await check(`${time} llamada: mismo link, al momento`, async () => `${await linkOf(app)}/r/${await roomOf(app)}` === link, 2000)
    await check('se abre la puerta, con su nombre puesto', async () => (await button(eva, 'Entrar').isEnabled()) && (await eva.getByLabel('Tu nombre').inputValue()) === 'Eva')
    await button(eva, 'Entrar').click()
    await check('se ven', async () => (await received(eva)).some(p => flows(p.cam)) && (await received(app)).some(p => flows(p.cam)), 20000)
    await app.press('Colgar')
    await check('al terminar, puede volver por ahí', () => sees(eva, 'podrás entrar desde aquí'))
  }

  /* Abrir la app otro día, renovar el link y quitarlo */
  await app.run('localStorage.clear()')
  app.pressClose()
  await check('se cierra', () => Promise.race([app.closed, sleep(100)]), 9000)
  const later = await opened({ DATOS: data, PATH: cloud.path })
  await check('al volver a abrirla, el link sigue ahí', async () => (await linkOf(later)) === `https://${own.host}`, 30000)
  await later.press('Nueva llamada')
  await check('y a quien se quedó esperando se le abre la puerta', () => sees(eva, 'Nico te espera'), 20000)
  await later.press('Colgar')
  await later.press('Cambiar o quitar el link')
  await later.press('Renovar el link')
  await later.press('Renovarlo')
  await check('con otro código, el link viejo ya no vale', () => sees(eva, 'Esta llamada ya terminó'))
  await later.press('Cerrar')
  await later.press('Cambiar o quitar el link')
  await later.press('Cambiar el nombre o el dominio')
  await later.press('Conectar con Cloudflare')
  await check('conectar otra vez el mismo nombre no pregunta nada', async () => (await later.sees('Este es tu link')) && !(await later.sees('Ese nombre ya se usa')), 15000)
  await later.press('Cerrar')
  await later.press('Cambiar o quitar el link')
  await later.press('Quitar el link fijo')
  await later.press('Quitarlo')
  await check('al quitarlo no queda ni la llave', () => readdirSync(data).length === 0)
  await later.run('localStorage.clear()')
}

/** El túnel del link fijo ya no existe, y Cloudflare lo rechaza de verdad. */
async function fallback() {
  const data = folder()
  const host = 'llamadas-de-mentira.trycloudflare.com'
  rememberedLink(data, host, 'abc-defg-hij')
  const app = await opened({ DATOS: data })
  await app.press('Nueva llamada')
  let link = ''
  await check('si el fijo no responde, sale uno al azar', async () => (link = await linkOf(app)) && !link.includes(host) && link, 40000)
  await check('avisando de que es de repuesto', () => app.sees('Este vale solo para esta llamada.'))
  await app.photo('c10-de-repuesto')
  const ana = await person({ link: `${link}/r/${await roomOf(app)}` }, 'Ana', { calm: true })
  await check('por el que se entra', () => sees(ana, 'Nico te espera'), 15000)
  await app.press('Colgar')
  await check('y dice que Cloudflare ha rechazado el fijo', () => app.sees('Cloudflare ya no lo reconoce'), 70000)
  await app.photo('c11-rechazado')
  await app.run('localStorage.clear()')
}

/** El link fijo deja de llegar con la llamada en marcha, y al rato vuelve. */
async function outage() {
  const cloud = await fakeCloudflare()
  servers.push({ kill: cloud.close })
  const data = folder()
  const [fixed, room] = [`https://${cloud.host}`, 'abc-defg-hij']
  rememberedLink(data, cloud.host, room)
  const app = await opened({ DATOS: data, PATH: cloud.path })
  await check('el link fijo responde', async () => (await linkOf(app)) === fixed, 45000)
  await app.press('Nueva llamada')
  const eva = await person({ link: `${fixed}/r/${room}` }, 'Eva', { size: [390, 844], mobile: true, calm: true })
  await eva.getByLabel('Tu nombre').fill('Eva')
  await button(eva, 'Entrar').click()
  const seen = async () => (await received(eva)).some(p => flows(p.cam)) && (await received(app)).some(p => flows(p.cam))
  await check('se ven', seen, 20000)

  cloud.cut(true)
  const broke = Date.now()
  let spare = ''
  await check('si cae en mitad de la llamada, sale uno al azar', async () => (spare = await linkOf(app)) && spare !== fixed && `en ${((Date.now() - broke) / 1000).toFixed(0)} s`, 60000)
  const ana = await person({ link: `${spare}/r/${room}` }, 'Ana', { calm: true })
  await ana.getByLabel('Tu nombre').fill('Ana')
  await button(ana, 'Entrar').click()
  await check('por el que entra alguien más', async () => (await received(ana)).some(p => flows(p.cam)), 20000)
  await sleep(Math.max(0, broke + 50_000 - Date.now()))
  await check('quien ya estaba no pierde la llamada', seen)
  await app.photo('c20-sin-el-fijo')
  await shot(eva, 'c21-sin-el-fijo-movil')

  cloud.cut(false)
  await check('al volver, se reparte otra vez el fijo', async () => (await linkOf(app)) === fixed, 30000)
  await check('y los tres están en la misma llamada', async () => (await received(eva)).length === 2 && (await received(ana)).length === 2 && (await received(app)).length === 2, 20000)
  await app.press('Terminar para todos')
  await check('al terminar, quien entró por el fijo puede volver', () => sees(eva, 'podrás entrar desde aquí'))
  await check('y quien entró por el de repuesto, no', () => sees(ana, 'La llamada ha terminado'))
  await app.run('localStorage.clear()')
}

/** Con esta subida, cómo llega una pantalla con la cámara encendida: lo peor y lo normal, segundo a segundo. */
async function sharing(upload, { film = false, seconds = 22 } = {}) {
  const call = await start()
  const nico = await person(call, 'Nico', { host: true, prefs: { name: 'Nico' } })
  const ana = await person(call, 'Ana', { prefs: { name: 'Ana', ...(film && { screen: 'motion' }) }, upload, sheet: true })
  await ana.evaluate(film => (window.film = film), film)
  await button(nico, 'Nueva llamada').click()
  await button(ana, 'Entrar').click()
  await check(`con ${upload} Mb/s, se ven`, async () => (await received(ana)).length === 1 && all(nico, cam => flows(cam)), 20000)
  await sleep(4000)
  await ana.keyboard.press('s')
  await check(`con ${upload} Mb/s, llega la pantalla`, async () => (await received(nico))[0]?.screen.h > 0, 15000)
  const seen = []
  let last = null
  for (let i = 0; i < seconds; i++) {
    await sleep(1000)
    const [now] = await received(nico)
    if (last && now) seen.push({ h: now.screen.h, fps: now.screen.fps, cam: now.cam.h, mb: ((now.screen.bytes - last.screen.bytes) * 8) / 1e6, camMb: ((now.cam.bytes - last.cam.bytes) * 8) / 1e6, codec: now.screen.codec })
    last = now
  }
  const mean = key => seen.reduce((n, s) => n + s[key], 0) / seen.length
  const heights = seen.map(s => s.h)
  const quality = await ana.evaluate(async () => {
    const pc = window.pcs.find(pc => pc.connectionState === 'connected')
    const s = [...(await pc.getStats()).values()].find(s => s.type === 'outbound-rtp' && s.mid === pc.getTransceivers()[2].mid)
    return { qp: s.qpSum / s.framesEncoded, why: s.qualityLimitationReason, by: s.encoderImplementation }
  })
  const out = { nico, ana, least: Math.min(...heights), text: `pantalla ${heights.join(' ')}; ${mean('fps').toFixed(0)} fps, ${mean('mb').toFixed(2)} Mb/s; cámara ${seen.at(-1).cam}p, ${mean('camMb').toFixed(2)} Mb/s; ${seen.at(-1).codec} ${JSON.stringify(quality)}` }
  if (shots) await nico.screenshot({ path: `${shots}p-${upload}${film ? '-video' : ''}.png` })
  return out
}

/** Con poca subida, la pantalla compartida es lo primero. */
/** Ver un vídeo a la vez: Nico en Chrome, Ana en la app de verdad y Eva, que no lo ha bajado, en el teléfono. */
async function films() {
  const dir = folder()
  const path = `${dir}/viaje.mp4`
  const made = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30:d=40', '-f', 'lavfi', '-i', 'sine=440:d=40', '-c:v', process.platform === 'darwin' ? 'h264_videotoolbox' : 'libx264', '-b:v', '2M', '-g', '30', '-pix_fmt', 'yuv420p', '-c:a', 'aac', path])
  if (made.status !== 0) return console.log('Sin ffmpeg no hay vídeo que probar.')
  const app = await opened({ PATH: '' })
  await app.press('Nueva llamada')
  await check('crea la llamada', () => app.sees('Esperando a que entre alguien'), 15000)
  const { server, room } = JSON.parse(await app.run(`sessionStorage.getItem('dentro')`))
  const link = `${server.replace('ws', 'http').replace('/ws', '')}/r/${room}`
  const light = name => ({ quality: '720', name })
  const [ana, eva] = await Promise.all([person({ link }, 'Ana', { prefs: light('Ana') }), person({ link }, 'Eva', { size: [390, 844], mobile: true, prefs: light('Eva') })])
  await Promise.all([button(ana, 'Entrar').click(), button(eva, 'Entrar').click()])
  await check('se ven los tres', async () => (await received(ana)).length === 2 && (await received(app)).length === 2, 30000)
  await ana.keyboard.press('c')
  await ana.locator('input[type=file]').setInputFiles(path)
  await ana.locator('.ready').waitFor()
  await field(ana).press('Enter')
  await button(ana, 'Ver juntos').waitFor()
  await shot(ana, 'v01-ver-juntos')
  await button(ana, 'Ver juntos').click()
  await check('a los demás les sale, y se baja solo si quieren', async () => (await app.sees('Bajarlo y verlo')) && (await sees(eva, 'Bajarlo y verlo')))
  await app.photo('v02-bajarlo')
  await app.run(`[...document.querySelectorAll('.film .btn')][0].click(); 0`)
  const film = page => page.evaluate(() => { const v = document.querySelector('.film video'); return v && v.readyState > 1 ? { at: v.currentTime, when: performance.timeOrigin + performance.now(), going: !v.paused, w: v.videoWidth } : null })
  const inApp = () => app.run(`(() => { const v = document.querySelector('.film video'); return v && v.readyState > 1 ? { at: v.currentTime, when: performance.timeOrigin + performance.now(), going: !v.paused, w: v.videoWidth } : null })()`)
  await check('la app lo guarda y lo reproduce desde Descargas', async () => (await inApp())?.w === 1280, 20000)
  await check('Ana ve quién falta', () => sees(ana, 'Eva aún no lo tiene'))
  await button(ana, 'Reproducir para todos').click()
  /** Cuánto se llevan, contando que no se les pregunta a la vez. */
  const apart = async (one, other) => { const [a, b] = await Promise.all([one(), other()]); return a?.going && b?.going ? Math.abs(a.at - b.at - (a.when - b.when) / 1000) : 9 }
  const near = async (one, other) => { const off = await apart(one, other); if (off > 0.15) throw new Error(`${off.toFixed(2)} s`); return `${(off * 1000).toFixed()} ms` }
  await check('van a la vez', () => near(() => film(ana), inApp), 12000)
  await app.photo('v03-app')
  await shot(ana, 'v04-chrome')
  await ana.setViewportSize({ width: 820, height: 1100 })
  await shot(ana, 'v04-tableta')
  await ana.setViewportSize({ width: 1120, height: 720 })
  await button(eva, /Bajarlo/).click().catch(() => eva.locator('.film .btn').click())
  await check('Eva llega tarde y se pone donde van', () => near(() => film(ana), () => film(eva)), 25000)
  await shot(eva, 'v05-telefono')
  await app.press('Parar para todos')
  await check('quien quiera lo para, y se para para todos en el mismo sitio', async () => {
    const all = await Promise.all([film(ana), inApp(), film(eva)])
    return all.every(v => !v.going) && Math.max(...all.map(v => v.at)) - Math.min(...all.map(v => v.at)) < 0.1
  })
  await ana.locator('.film input[type=range]').evaluate(i => { i.value = 25; i.dispatchEvent(new Event('input')); i.dispatchEvent(new Event('change')) })
  await check('saltar también es para todos', async () => (await Promise.all([film(ana), inApp(), film(eva)])).every(v => Math.abs(v.at - 25) < 0.2))
  await button(ana, 'Reproducir para todos').click()
  await check('y siguen a la vez desde ahí', async () => (await film(eva)).at > 25 && near(() => film(eva), inApp), 12000)
  await button(ana, 'Cerrar el vídeo para todos').click()
  await check('al cerrarlo se va para todos', async () => (await app.run(`!document.querySelector('.film')`)) && (await eva.locator('.film').count()) === 0)
}

/** Las notas de la llamada: Ana y Eva hablan de verdad, con voces del Mac, y la app dice quién ha dicho qué. */
async function notes() {
  const dir = folder()
  const talk = {
    Ana: [[0.5, 'Hola. He mirado los vuelos a Lisboa, y el más barato sale el viernes por ochenta euros.'], [14, 'Vale. Yo reservo el hotel esta tarde, en el barrio de Chiado.']],
    Eva: [[7.5, 'Perfecto, cogemos ese. Yo compro los billetes mañana por la mañana.']],
  }
  for (const [name, voice] of [['Ana', 'Mónica'], ['Eva', 'Paulina']]) {
    const parts = talk[name].map(([at, text], i) => {
      if (spawnSync('say', ['-v', voice, '-o', `${dir}/${name}${i}.wav`, '--data-format=LEI16@48000', text]).status !== 0) throw new Error(`falta la voz ${voice}`)
      return ['-itsoffset', '0', '-i', `${dir}/${name}${i}.wav`, at]
    })
    const delays = parts.map((p, i) => `[${i}]adelay=${p[4] * 1000}:all=1[a${i}]`).join(';')
    const mixed = spawnSync('ffmpeg', ['-v', 'error', ...parts.flatMap(p => p.slice(2, 4)), '-filter_complex', `${delays};${parts.map((_, i) => `[a${i}]`).join('')}amix=${parts.length}:normalize=0,apad=whole_dur=24[o]`, '-map', '[o]', '-ac', '1', `${dir}/${name}.wav`])
    if (mixed.status !== 0) throw new Error(String(mixed.stderr))
  }
  const data = folder()
  const app = await opened({ PATH: '', DATOS: data })
  await app.press('Nueva llamada')
  await check('crea la llamada', () => app.sees('Esperando a que entre alguien'), 15000)
  const { server, room } = JSON.parse(await app.run(`sessionStorage.getItem('dentro')`))
  const link = `${server.replace('ws', 'http').replace('/ws', '')}/r/${room}`
  const [ana, eva] = await Promise.all([
    person({ link }, 'Ana', { mic: `${dir}/Ana.wav`, prefs: { quality: '720', name: 'Ana' } }),
    person({ link }, 'Eva', { mic: `${dir}/Eva.wav`, size: [390, 844], mobile: true, prefs: { quality: '720', name: 'Eva' } }),
  ])
  await Promise.all([button(ana, 'Entrar').click(), button(eva, 'Entrar').click()])
  await check('se ven los tres', async () => (await received(ana)).length === 2 && (await received(app)).length === 2, 30000)
  await app.press('Tomar notas de la llamada')
  await check('los demás lo ven siempre', async () => (await sees(ana, 'Notas de Nico')) && (await sees(eva, 'Notas de Nico')))
  await app.photo('n01-tomando')
  await shot(eva, 'n02-telefono')
  await sleep(26_000)
  await app.press('Dejar de tomar notas')
  await check('y ven que se ha acabado', async () => (await ana.locator('.rec').count()) === 0)
  await check('el resumen sale en poco rato', async () => {
    const said = await app.run(`document.querySelector('.top').innerText + ' | ' + (document.querySelector('.notes')?.innerText ?? '')`)
    if (/Resumen listo/.test(said)) return true
    const left = readdirSync(`${data}/notas`).flatMap(d => readdirSync(`${data}/notas/${d}`).map(f => `${f} ${statSync(`${data}/notas/${d}/${f}`).size}`))
    throw new Error(`${said.replace(/\s+/g, ' ')} [${left}]`)
  }, 20000)
  await app.press('Ver')
  await check('se abre', () => app.run(`!!document.querySelector('.recap[open] li')`))
  await app.photo('n03-resumen')
  await app.narrow('n04-estrecho')
  const said = await app.run(`[...document.querySelectorAll('.recap details p')].map(p => p.textContent)`)
  console.log(`          ${said.join('\n          ')}`)
  await check('cada frase es de quien la ha dicho', () => said.some(l => /^Ana.*(vuelos|Lisboa)/s.test(l)) && said.some(l => /^Eva.*billetes/s.test(l)) && !said.some(l => /^Eva.*(Lisboa|hotel)/s.test(l) || /^Ana.*billetes/s.test(l)))
  console.log(`          ${(await app.run(`[...document.querySelectorAll('.recap li')].map(p => p.textContent)`)).join(' | ')}`)
  await check('queda en Descargas, y las voces no quedan en ningún sitio', () => readdirSync(`${data}/descargas`).some(f => /^Notas con .*\.md$/.test(f)) && readdirSync(`${data}/notas`).length === 0)
  await app.press('Mandar al chat')
  await check('se puede mandar al chat', async () => (await app.run(`!document.querySelector('.recap[open]')`)) && /mensaje|chat/i.test(await ana.locator('body').innerText()))
}

/** Manejar a distancia la pantalla de otra persona, con su permiso. */
async function reins() {
  const call = await start()
  const light = name => ({ quality: '720', name })
  const [nico, ana, eva] = await Promise.all([person(call, 'Nico', { host: true, prefs: light('Nico') }), person(call, 'Ana', { prefs: light('Ana') }), person(call, 'Eva', { size: [390, 844], mobile: true, prefs: light('Eva') })])
  await button(nico, 'Nueva llamada').click()
  await Promise.all([button(ana, 'Entrar').click(), button(eva, 'Entrar').click()])
  await check('se ven los tres', async () => (await received(nico)).length === 2 && (await received(ana)).length === 2, 20000)
  await nico.keyboard.press('s')
  const screen = ana.locator('.tile.screen.big')
  await check('Ana ve la pantalla', () => screen.locator('video.showing').isVisible(), 20000)
  await check('y puede pedir el control', () => button(ana, 'Controlar su pantalla').isVisible())
  await check('desde el teléfono no se ofrece', async () => (await button(eva, 'Controlar su pantalla').count()) === 0)
  const acts = () => nico.evaluate(() => window.tauriCalls.filter(([c]) => c === 'control_act').flatMap(([, a]) => a.acts))
  const spot = await screen.locator('.sheet').boundingBox()
  const to = (x, y) => [spot.x + x * spot.width, spot.y + y * spot.height]
  await ana.mouse.click(...to(0.5, 0.5))
  await check('sin permiso no pasa nada', async () => (await acts()).length === 0)
  await button(ana, 'Controlar su pantalla').click()
  const ask = nico.locator('.lend')
  await check('a Nico se le pregunta', () => ask.getByText('Pide controlar tu ratón').isVisible())
  await shot(nico, 'm01-pide')
  await nico.setViewportSize({ width: 380, height: 720 })
  await shot(nico, 'm01-pide-estrecho')
  await nico.setViewportSize({ width: 1120, height: 720 })
  await shot(ana, 'm02-espera')
  await ask.getByRole('button', { name: 'No' }).click()
  await check('si dice que no, Ana lo sabe', () => sees(ana, 'Nico ha dicho que no.'))
  await button(ana, 'Controlar su pantalla').click()
  await ask.getByRole('button', { name: 'Dejar', exact: true }).click()
  await check('si la deja, lo tiene', () => button(ana, 'Soltar el control').isVisible())
  await check('y Nico lo tiene a la vista', () => ask.getByText('Ana controla tu pantalla').isVisible())
  await shot(nico, 'm03-controlan')
  await nico.setViewportSize({ width: 380, height: 720 })
  await shot(nico, 'm03-controlan-estrecho')
  await nico.setViewportSize({ width: 1120, height: 720 })
  await shot(ana, 'm04-controla')
  await ana.mouse.dblclick(...to(0.25, 0.75))
  await check('el doble clic llega en su sitio', async () => {
    const downs = (await acts()).filter(a => a.t === 'down')
    return downs.length === 2 && downs[1].count === 2 && Math.abs(downs[1].x - 0.25) < 0.01 && Math.abs(downs[1].y - 0.75) < 0.01
  })
  await ana.mouse.move(...to(0.2, 0.2))
  await ana.mouse.down()
  await ana.mouse.move(...to(0.6, 0.4), { steps: 5 })
  await ana.mouse.up()
  await check('arrastrar: pulsa, mueve y suelta', async () => /down(,move)+,up$/.test((await acts()).map(a => a.t).join()))
  await ana.evaluate(() => addEventListener('wheel', e => (window.turned = (window.turned ?? 0) + e.deltaY), { capture: true, passive: true }))
  await ana.mouse.wheel(0, 240)
  await check('la rueda', async () => { const all = (await acts()).filter(a => a.t === 'wheel'); const real = await ana.evaluate(() => window.turned); if (!real || all.reduce((n, a) => n + a.dy, 0) !== real) throw new Error(JSON.stringify([all, (await acts()).slice(-3)])); return true }, 4000)
  await ana.keyboard.insertText('Mañana, café 👍')
  await check('escribe con acentos y emojis', async () => (await acts()).some(a => a.text === 'Mañana, café 👍'))
  await ana.keyboard.type('ms')
  await check('las letras van allí, no a los atajos de aquí', async () => (await acts()).filter(a => a.t === 'text').map(a => a.text).join('').endsWith('ms') && (await button(ana, 'Silenciar').count()) >= 1)
  await ana.keyboard.press('Enter')
  await ana.keyboard.press('Meta+c')
  await check('Intro y los atajos', async () => { const keys = (await acts()).filter(a => a.t === 'key'); return keys.length === 2 && keys[0].code === 'Enter' && keys[1].code === 'KeyC' && keys[1].with.main })
  await ask.getByRole('button', { name: 'Quitar' }).click()
  await check('Nico lo quita cuando quiere', async () => (await sees(ana, 'Ya no controlas')) && (await button(ana, 'Controlar su pantalla').isVisible()))
  const before = (await acts()).length
  await ana.mouse.click(...to(0.5, 0.5))
  await sleep(300)
  await check('y ya no llega nada', async () => (await acts()).length === before)
  await button(ana, 'Controlar su pantalla').click()
  await ask.getByRole('button', { name: 'Dejar', exact: true }).click()
  await button(ana, 'Soltar el control').waitFor()
  await nico.keyboard.press('s')
  await check('al dejar de compartir se acaba', async () => (await ask.count()) === 0 && (await nico.evaluate(() => window.tauriCalls.filter(([c]) => c === 'control_stop').length)) >= 2)
}

/** El chat con un compañero, esté o no, y la versión nueva que uno reparte al otro. */
async function letters() {
  const homes = [folder(), folder()]
  rememberedLink(homes[0], '127.0.0.1', 'abc-defg-hij')
  // Una llave de usar y tirar, solo para esta prueba.
  const tauri = (...args) => execFileSync(process.execPath, [`${root}node_modules/@tauri-apps/cli/tauri.js`, 'signer', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  tauri('generate', '--ci', '-p', 'prueba', '-w', `${homes[0]}/llave`)
  const LLAVE = readFileSync(`${homes[0]}/llave.pub`, 'utf8').trim()
  const nico = desktopApp({ DATOS: homes[0], PATH: '' })
  let ana = desktopApp({ DATOS: homes[1], PATH: '', LLAVE })
  for (const [app, name] of [[nico, 'Nico'], [ana, 'Ana']]) {
    await fresh(app)
    await noPorts(app)
    await app.type('Tu nombre', name)
  }
  await sleep(1000)
  await ana.invoke('team_join', { link: await nico.invoke('team_invite') })
  await check('son compañeros', () => nico.run(`!!document.querySelector('.mates .mate.active')`), 15000)
  const friend = async app => (await app.invoke('team')).friends[0].id
  const talk = async app => app.invoke('plugin:event|emit', { event: 'talk-friend', payload: await friend(app) })
  const write = (app, text) => app.run(`(() => { const i = document.querySelector('.talk textarea'); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input', { bubbles: true })); setTimeout(() => document.querySelector('.talk form').requestSubmit(), 60); return true })()`)
  const said = (app, text) => app.run(`[...document.querySelectorAll('.talk .bubble')].some(b => b.innerText.includes(${JSON.stringify(text)}))`)
  await nico.run(`document.querySelector('.mates .friend .bubble').click(); 0`)
  await nico.photo('c01-ficha')
  await nico.press('Escribir')
  await check('se abre su chat', () => nico.sees('Escríbele cuando quieras'))
  await nico.photo('c02-vacio')
  await write(nico, '¿Lo vemos mañana?')
  await check('le llega', () => ana.sees('¿Lo vemos mañana?'))
  await check('y sale en su burbuja que hay uno sin leer', () => ana.inside('burbujas').run(`document.querySelector('.mate em')?.innerText === '1'`))
  await ana.photo('c03-aviso')
  await ana.inside('burbujas').photo('c04-burbuja')
  await talk(ana)
  await check('lo lee', () => said(ana, '¿Lo vemos mañana?'))
  await check('y ya no cuenta', async () => (await ana.invoke('team')).friends[0].unread === 0)
  await write(ana, 'Vale, a las diez')
  await check('contesta', () => said(nico, 'Vale, a las diez'))
  await check('quien escribe sabe que ha llegado', () => ana.sees('Entregado'))

  ana.pressQuit()
  await ana.closed
  await check('Ana cierra la app', () => nico.sees('Desconectado'), 10000)
  await write(nico, 'Te dejo el vídeo')
  await nico.evaluate(`async () => { const all = new Uint8Array(30e6); for (let i = 0; i < all.length; i += 65536) crypto.getRandomValues(all.subarray(i, Math.min(all.length, i + 65536))); const box = new DataTransfer(); box.items.add(new File([all], 'Vídeo del viaje.mov')); const i = document.querySelector('.talk input[type=file]'); i.files = box.files; i.dispatchEvent(new Event('change')); window.print = [...new Uint8Array(await crypto.subtle.digest('SHA-256', all))].map(b => b.toString(16).padStart(2, '0')).join('') }`)
  const print = await nico.run('window.print')
  await check('se queda esperando', () => nico.sees('Le llegará cuando se conecte'))
  await nico.photo('c05-espera')

  /* Vuelve otro día, y además Nico tiene una versión nueva */
  const versions = `${homes[0]}/versiones`
  mkdirSync(versions)
  writeFileSync(`${versions}/Asoma.nueva`, 'de mentira: solo se comprueba que llega y que la firma vale')
  tauri('sign', '-f', `${homes[0]}/llave`, '-p', 'prueba', `${versions}/Asoma.nueva`)
  const build = { file: 'Asoma.nueva', signature: readFileSync(`${versions}/Asoma.nueva.sig`, 'utf8').trim() }
  writeFileSync(`${versions}/version.json`, JSON.stringify({ version: '9.9.9', files: { 'darwin-aarch64': build, 'darwin-x86_64': build } }))
  ana = desktopApp({ DATOS: homes[1], PATH: '', LLAVE })
  const saved = `${homes[1]}/descargas/Vídeo del viaje.mov`
  await check('al volver le llega solo el archivo, entero', () => existsSync(saved) && createHash('sha256').update(readFileSync(saved)).digest('hex') === print, 25000)
  await check('y la copia que esperaba se borra', () => readdirSync(`${homes[0]}/pendientes`).length === 0)
  await check('le ofrece la versión nueva, bien firmada', () => ana.sees('versión nueva de Asoma: 9.9.9'), 10000)
  await ana.photo('c06-version')
  await talk(ana)
  await check('lo de antes sigue ahí', async () => (await said(ana, '¿Lo vemos mañana?')) && said(ana, 'Te dejo el vídeo'))
  await ana.photo('c07-vuelve')
  await nico.photo('c08-entregado')
  await nico.narrow('c09-estrecho')
}

/** Un vídeo grande se puede mandar más ligero. */
async function lighter() {
  const dir = folder()
  const film = `${dir}/viaje.mov`
  const made = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=3840x2160:r=30:d=24', '-f', 'lavfi', '-i', 'sine=440:d=24', '-vf', 'noise=alls=12:allf=t', '-c:v', process.platform === 'darwin' ? 'h264_videotoolbox' : 'libx264', '-b:v', '45M', '-pix_fmt', 'yuv420p', '-c:a', 'aac', film])
  if (made.status !== 0) return console.log('Sin ffmpeg no hay vídeo que probar.')
  const call = await start()
  const [nico, ana] = await Promise.all([person(call, 'Nico', { host: true, prefs: { name: 'Nico' } }), person(call, 'Ana', { prefs: { name: 'Ana' } })])
  await button(nico, 'Nueva llamada').click()
  await button(ana, 'Entrar').click()
  await check('se ven', async () => (await received(nico)).length === 1 && (await received(ana)).length === 1, 25000)
  await nico.keyboard.press('c')
  await nico.locator('input[type=file]').setInputFiles(film)
  const light = nico.getByRole('switch', { name: /Enviar ligero/ })
  await check('ofrece mandarlo ligero', () => light.innerText().then(t => t.replace(/\n/g, ', ')), 10000)
  await shot(nico, 'l1-ofrece')
  const from = performance.now()
  await light.click()
  await nico.locator('textarea').fill('El viaje')
  await sleep(1200)
  await shot(nico, 'l2-aligerando')
  await nico.keyboard.press('Enter')
  await check('el mensaje sale ya', () => sees(ana, 'El viaje'), 3000)
  await check('y el vídeo, al acabar', async () => (await nico.locator('.doc').count()) === 1 && `${((performance.now() - from) / 1000).toFixed(1)} s para 24 s en 4K`, 60000)
  await shot(nico, 'l3-enviado')
  await ana.keyboard.press('c')
  const saved = ana.waitForEvent('download', { timeout: 30_000 })
  await ana.locator('.doc').first().click()
  const path = await (await saved).path()
  await check('se abre, con imagen y sonido, y pesa menos', () => {
    const { stdout } = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,width,height,duration', '-of', 'csv=p=0', path], { encoding: 'utf8' })
    const [was, is] = [film, path].map(p => statSync(p).size / 1e6)
    if (!/h264,1920,1080/.test(stdout) || !/aac/.test(stdout) || is > 0.6 * was) throw new Error(`${stdout} ${was} ${is}`)
    return `${was.toFixed()} MB a ${is.toFixed()} MB`
  })
}

/** Cómo se reparte lo que sale en la llamada, en kb/s: lo que cabe y, de cada carril, lo que se le deja, lo que gasta y lo alto que va. */
const share = page =>
  page.evaluate(async () => {
    const pc = window.pcs.findLast(pc => pc.connectionState === 'connected' && pc.getTransceivers().length)
    const look = async () => [...(await pc.getStats()).values()]
    const was = await look()
    await new Promise(r => setTimeout(r, 500))
    const now = await look()
    const fits = now.find(s => s.type === 'candidate-pair' && s.availableOutgoingBitrate)?.availableOutgoingBitrate
    const lanes = now.filter(s => s.type === 'outbound-rtp').map(s => {
      const sent = s.bytesSent - (was.find(w => w.id === s.id)?.bytesSent ?? 0)
      return `${s.mid}: ${Math.round((s.targetBitrate ?? 0) / 1e3)}/${Math.round((sent * 16) / 1e3)}${s.frameHeight ? ` ${s.frameHeight}p` : ''}`
    })
    return `cabe ${Math.round(fits / 1e3)} | ${lanes.join(' | ')}`
  })

/** Un archivo grande por una línea limitada: que la llene, que no se lleve por delante la llamada y que siga al colgar. */
async function hauled() {
  const mb = Number(process.env.MB) || 20
  const call = await start()
  const nico = await person(call, 'Nico', { host: true, prefs: { name: 'Nico' } })
  const ana = await person(call, 'Ana', { prefs: { name: 'Ana' }, strait: process.env.DIRECTO ? undefined : mb })
  await button(nico, 'Nueva llamada').click()
  await button(ana, 'Entrar').click()
  await check('se ven', async () => (await received(nico)).length === 1 && (await received(ana)).length === 1, 25000)
  if (process.env.PANTALLA) {
    await nico.evaluate(desk)
    await nico.keyboard.press('s')
  }
  await sleep(5000)
  if (process.env.DETALLE) console.log('antes', await share(nico))
  const dir = folder()
  const seconds = Number(process.env.SEGUNDOS) || 28
  const bytes = randomBytes(Math.round((mb * 1e6 * seconds) / 8))
  writeFileSync(`${dir}/vídeo.mov`, bytes)
  await nico.keyboard.press('c')
  await nico.locator('input[type=file]').setInputFiles(`${dir}/vídeo.mov`)
  await nico.keyboard.press('Enter')
  await ana.keyboard.press('c')
  await ana.locator('.doc').first().click()
  const saved = ana.waitForEvent('download', { timeout: 60_000 })
  const from = performance.now()
  const part = () => ana.locator('.doc .note').first().innerText().catch(() => '')
  const steps = []
  const seen = []
  for (let i = 0; i < 5; i++) {
    await sleep(3000)
    const [{ cam, screen }] = await received(ana)
    seen.push(screen.h ? `${screen.h}p ${screen.fps}` : `${cam.h}p ${cam.fps}`)
    if (process.env.DETALLE) console.log(await share(nico))
    steps.push(Math.round((parseInt(await part()) / 100) * (bytes.length / 1e6)))
  }
  await shot(ana, 'r1-llega')
  await shot(nico, 'r1-sale')
  await check('la imagen sigue', async () => (await received(ana)).every(p => flows(p.cam)) && seen.join(', '))
  await button(nico, 'Colgar').first().click()
  await check('al colgar, el archivo sigue', async () => (await sees(ana, 'Llega de Nico')) && (await sees(nico, 'Enviando a Ana')))
  await Promise.all([shot(ana, 'r2-colgado'), shot(nico, 'r2-colgado-sale')])
  const file = await saved
  const took = (performance.now() - from) / 1000
  await check('llega entero', async () => digest(readFileSync(await file.path())) === digest(bytes))
  await check(`aprovecha la línea de ${mb} Mb/s`, () => {
    const real = (bytes.length * 8) / 1e6 / took
    const text = `${real.toFixed(1)} Mb/s; MB a los 3, 6, 9… s: ${steps.join(' ')}`
    if (!busy && real < 0.6 * mb) throw new Error(text)
    return text
  }, 1)
  await check('y el aviso se quita', async () => !(await sees(nico, 'Enviando a Ana')))
}

async function screens() {
  const text = (upload, options) => sharing(upload, options).then(r => ({ ...r, upload, film: options?.film }))
  for (const round of [[text(5), text(2.5)], [text(1.2), text(2.5, { film: true })]]) {
    for (const r of await Promise.all(round))
      await check(`con ${r.upload} Mb/s${r.film ? ' y un vídeo' : ''}, la pantalla no baja de HD`, () => {
        if (!busy && r.least < 720) throw new Error(r.text)
        return r.text
      }, 1)
  }
}

/** Cambiar de ventana y de calidad sin dejar de compartir. */
async function swaps() {
  const call = await start()
  const nico = await person(call, 'Nico', { host: true, prefs: { name: 'Nico' } })
  const ana = await person(call, 'Ana', { prefs: { name: 'Ana' }, sheet: true })
  await button(nico, 'Nueva llamada').click()
  await button(ana, 'Entrar').click()
  await check('se ven', async () => all(nico, cam => flows(cam)), 20000)
  await ana.keyboard.press('s')
  const tall = async () => (await received(nico))[0]?.screen.h
  await check('la pantalla llega entera', async () => (await tall()) === 1440 && '1440p', 15000)
  await sleep(4500)
  await shot(ana, 'q1-compartiendo')
  await ana.evaluate(() => (window.first = document.querySelector('.tile.screen video').srcObject.getVideoTracks()[0]))
  const swap = button(ana, 'Cambiar de ventana')
  await swap.click()
  await check('«Cambiar» pone otra ventana', () => ana.evaluate(() => window.picked === 2 && window.first.readyState === 'ended' && document.querySelector('.tile.screen video').srcObject.getVideoTracks()[0].readyState === 'live'))
  await check('y a Nico le llega sin dejar de ver', async () => (await nico.locator('.tile.screen.big video.showing').isVisible()) && (await received(nico))[0].screen.fps > 5)
  await ana.evaluate(() => {
    window.real = navigator.mediaDevices.getDisplayMedia
    navigator.mediaDevices.getDisplayMedia = async () => (window.picked++, Promise.reject(new DOMException('Permission denied', 'NotAllowedError')))
  })
  await ana.keyboard.press('Shift+S')
  await check('si se arrepiente, sigue la de antes', async () => (await ana.evaluate(() => window.picked === 3)) && (await ana.locator('.tile.screen video.showing').count()) === 1)
  await ana.evaluate(() => (navigator.mediaDevices.getDisplayMedia = window.real))
  await button(ana, 'Opciones de pantalla').click()
  await shot(ana, 'q2-menu')
  await ana.getByRole('radiogroup', { name: 'Calidad de la pantalla' }).getByRole('radio', { name: '720p' }).click()
  await check('en 720p, llega a 720p', async () => (await tall()) === 720)
  await ana.getByRole('radiogroup', { name: 'Calidad de la pantalla' }).getByRole('radio', { name: 'Máxima' }).click()
  await check('y en Máxima vuelve a subir', async () => (await tall()) === 1440 && '1440p', 25000)
  await ana.keyboard.press('Escape')
  for (const [w, h, name] of [[760, 700, 'tableta'], [480, 640, 'estrecha'], [380, 560, 'minima']]) {
    await ana.setViewportSize({ width: w, height: h })
    await sleep(500)
    await shot(ana, `q3-${name}`)
  }
  await ana.setViewportSize({ width: 1120, height: 720 })
  await nico.keyboard.press('v')
  await ana.locator('.tile.screen').hover()
  const grow = ana.locator('.tile.screen .grow')
  if (await grow.count()) await grow.first().click()
  await shot(ana, 'q4-en-grande')
  await button(ana, 'Dejar de compartir').first().click()
  await check('y al parar, la cámara recupera su calidad', async () => (await received(nico))[0].cam.h >= 1080 && '1080p', 15000)
}

/** La app de Mac, que lleva el motor de Safari, por un paso estrecho. */
async function narrowMac() {
  const mb = Number(process.env.MB ?? 2.5)
  const app = desktopApp()
  await fresh(app)
  await check('la página se da por visible', () => app.run('!document.hidden'), 2000)
  await app.run(`(${spy})()`)
  await noPorts(app)
  await app.type('Tu nombre', 'Nico')
  await app.press('Nueva llamada')
  await check('crea la llamada', () => app.sees('Esperando a que entre alguien'), 15000)
  const { server, room } = JSON.parse(await app.run(`sessionStorage.getItem('dentro')`))
  const ana = await person({ link: `${server.replace('ws', 'http').replace('/ws', '')}/r/${room}` }, 'Ana', { prefs: { name: 'Ana' }, strait: process.env.DIRECTO ? undefined : mb })
  await button(ana, 'Entrar').click()
  await check('la app pregunta si la deja entrar', () => app.letIn('Ana'), 15000)
  await check(`se ven por un paso de ${mb} Mb/s`, async () => all(ana, cam => flows(cam)), 25000)
  await sleep(3000)
  // Lo que enseña la pantalla de mentira de WebKit apenas se mueve.
  await app.run(`(${desk})(); window.film = ${!!process.env.FILM}; 0`)
  await app.press('Compartir pantalla')
  await check('Chrome ve la pantalla de la app', async () => (await received(ana))[0]?.screen.h > 0, 15000)
  const seen = []
  for (let i = 0; i < 25; i++) {
    await sleep(1000)
    const [p] = await received(ana)
    if (p) seen.push(p)
  }
  await Promise.all([app.photo('n1-compartiendo'), shot(ana, 'n1-recibe')])
  const text = `pantalla ${seen.map(s => `${s.screen.h}/${Math.round(s.screen.fps)}`).join(' ')}; ${(((seen.at(-1).screen.bytes - seen[0].screen.bytes) * 8) / 1e6 / (seen.length - 1)).toFixed(2)} Mb/s; ${seen.at(-1).screen.codec}; cámara ${seen.at(-1).cam.h}p`
  if (process.env.DETALLE) console.log(JSON.stringify(await app.evaluate(async () => { const s = window.pcs.at(-1).getSenders()[2]; const p = s.getParameters(); const o = [...(await s.getStats()).values()].find(x => x.type === 'outbound-rtp'); return { encodings: p.encodings, first: p.codecs[0].mimeType, each: o.totalEncodeTime / o.framesEncoded * 1000, o: { w: o.frameWidth, h: o.frameHeight, why: o.qualityLimitationReason, target: o.targetBitrate, by: o.encoderImplementation }, fits: [...(await window.pcs.at(-1).getStats()).values()].map(x => x.availableOutgoingBitrate).filter(Boolean) } })))
  await check('la pantalla no baja de HD', () => {
    if (!busy && seen.slice(1).some(s => s.screen.h < 720)) throw new Error(text)
    return text
  }, 1)
}

async function mac() {
  const app = desktopApp()
  await fresh(app)
  // Escondida, WebKit no enciende la cámara hasta que se vuelve a ver, y la llamada se queda en «Creando…».
  await check('la página se da por visible', () => app.run('!document.hidden'), 2000)
  await app.run(`(${spy})()`)
  await app.photo('m01-inicio')
  // Con datos imposibles no llegan a hacer nada: solo se mira si la ventana tiene permiso para pedirlo.
  await check('la ventana puede copiar, abrir links y ponerse a pantalla completa', async () => {
    const errors = await app.evaluate(async () => {
      const calls = [['plugin:clipboard-manager|write_text', { text: 1 }], ['plugin:opener|open_url', { url: 1 }], ['plugin:window|set_fullscreen', { label: 'main', value: 'x' }], ['plugin:window|destroy', { label: 1 }], ['plugin:window|request_user_attention', { label: 'main', value: 'x' }]]
      return Promise.all(calls.map(([command, args]) => window.__TAURI_INTERNALS__.invoke(command, args).then(() => `${command} no se quejó`, e => String(e))))
    })
    if (!errors.every(e => e.includes('invalid args'))) throw new Error(errors.join(' | '))
    return true
  })
  await check('se puede apagar la ayuda de red', () => noPorts(app))
  await app.run(`window.__TAURI_INTERNALS__.invoke('plugin:event|listen', { event: 'unshare', target: { kind: 'Any' }, handler: window.__TAURI_INTERNALS__.transformCallback(() => (window.told = true)) }); 0`)
  const what = await app.run('({ screen: false, width: innerWidth * devicePixelRatio, height: innerHeight * devicePixelRatio })')
  await check('encuentra la ventana que se comparte y la rodea', async () => (await app.invoke('frame', { what })) === true)
  await app.photo('m02-marco', true)
  await check('la etiqueta del marco avisa a la página', async () => (await app.pressTag()) && (await app.run('window.told === true')))
  await app.invoke('unframe')
  await app.press('Nueva llamada')
  await check('sin nombre no crea la llamada', () => app.sees('Escribe tu nombre para crear la llamada.'))
  await app.type('Tu nombre', 'Nico')
  await app.press('Nueva llamada')
  await check('crea la llamada', () => app.sees('Esperando a que entre alguien'), 15000)
  const asked = Date.now()
  await app.photo('m03-preparando')
  const { server, room } = JSON.parse(await app.run(`sessionStorage.getItem('dentro')`))
  const inside = server.replace('ws', 'http').replace('/ws', '')

  /* Lo normal es crear, copiar el link e irse a pasarlo: quien entre mientras tiene que ver y oír igual */
  await app.hide(true)
  await check('al irse a otra app, la ventana queda escondida', () => app.run('document.hidden'))

  /* El link público, mientras lo demás se prueba por dentro */
  const outside = (async () => {
    let link = inside
    if (!process.env.SIN_LINK) await check('sale el link público', async () => (link = await linkOf(app)) && `en ${((Date.now() - asked) / 1000).toFixed(0)} s`, 45000)
    const eva = await person({ link: `${link}/r/${room}` }, 'Eva', { size: [390, 844], mobile: true })
    await check('quien lo abre desde fuera ve la puerta', () => sees(eva, 'Nico te espera'), 15000)
    await eva.getByLabel('Tu nombre').fill('Eva')
    await button(eva, 'Entrar').click()
    await check('la app pregunta también por ella', () => app.letIn('Eva'), 15000)
    await check('y entra', async () => (await received(eva)).length === 2 && (await received(eva)).every(p => flows(p.cam)), 20000)
    return eva
  })()

  const ana = await person({ link: `${inside}/r/${room}` }, 'Ana')
  await ana.getByLabel('Tu nombre').fill('Ana')
  await button(ana, 'Entrar').click()
  await check('la app pregunta si la deja entrar', () => app.letIn('Ana'), 15000)
  await Promise.all([
    check('escondida, la app solo pide lo que cabe en la ventanita', () => all(app, cam => flows(cam, 1, 15) && Math.min(cam.w, cam.h) === 360), 20000),
    check('Chrome recibe la cámara de la app, fluida', async () => {
      const [p] = await received(ana)
      return p && flows(p.cam, 1, 21) && `${p.cam.w}×${p.cam.h} a ${p.cam.fps} fps, ${p.cam.codec}`
    }, 25000),
  ])
  await check('llega la voz a los dos', async () => (await received(app))[0].audio.some(b => b > 4000) && (await received(ana))[0].audio.some(b => b > 4000))
  await app.hide(false)
  await check('y al volver, sigue igual', async () => !(await app.run('document.hidden')) && all(app, cam => flows(cam, 1, 21)))
  await check('y recibe 1080p de Chrome', fullHd(app, 1), 20000)
  await sleep(3000)
  await Promise.all([app.photo('m04-dos'), shot(ana, 'm04-dos-chrome')])

  await ana.keyboard.press('c')
  await write(ana, '¿Me ves bien?')
  await check('el chat llega a la app', () => app.sees('¿Me ves bien?'))
  await app.press('Responder')
  await app.photo('m05-chat')
  await app.press('Cerrar chat')
  await button(ana, 'Cerrar chat').click()

  const screen = page => async () => {
    const p = (await received(page)).find(p => p.screen.h >= 720)
    return p && `${p.screen.w}×${p.screen.h}`
  }
  await ana.keyboard.press('s')
  await check('la app ve la pantalla de Chrome', screen(app), 15000)
  await app.photo('m06-pantalla')
  await button(ana.locator('.tile.screen'), 'Dejar de compartir').click()
  await app.press('Compartir pantalla')
  await check('Chrome ve la pantalla de la app', screen(ana), 15000)
  await Promise.all([app.photo('m07-compartiendo'), shot(ana, 'm07-pantalla-chrome')])
  await app.run(`(() => { const d = navigator.mediaDevices; const real = d.getDisplayMedia.bind(d); window.swapped = []; d.getDisplayMedia = o => real(o).then(s => (window.swapped.push('bien'), s), e => { window.swapped.push(e.name); throw e }) })()`)
  await check('«Cambiar», en la etiqueta del marco, deja elegir otra ventana', async () => (await app.invoke('frame', { what })) && (await app.pressTag(true)))
  await check('y se sigue compartiendo', async () => {
    const got = await app.run('window.swapped')
    if (got[0] !== 'bien') throw new Error(JSON.stringify(got))
    return app.run('!!document.querySelector(".tile.screen")')
  })
  await check('y la etiqueta del marco lo para', async () => (await app.invoke('frame', { what })) && (await app.pressTag()) && (await app.run('!document.querySelector(".tile.screen")')) && !(await ana.locator('.tile.screen').count()))

  const eva = await outside
  await app.photo('m08-tres')
  app.pressQuit()
  await check('«Salir», en el menú, pregunta antes', () => app.sees('¿Terminar la llamada?'))
  await app.press('Seguir en la llamada')
  app.pressClose()
  await check('al cerrar la ventana en plena llamada, pregunta', () => app.sees('¿Terminar la llamada?'))
  await app.photo('m09-cerrar')
  await app.run('localStorage.clear()')
  app.press('Terminar y cerrar').catch(() => {})
  await check('al confirmar se cierra', () => Promise.race([app.closed, sleep(100)]), 9000)
  await check('y se lo dice a quien estaba dentro', async () => (await sees(ana, 'La llamada ha terminado')) && (await sees(eva, 'La llamada ha terminado')))
}

/** Lo que solo hace la app de Mac. Aquí nadie sale a internet: ni túnel ni puertos. */
async function extras() {
  const data = folder()
  const app = await opened({ PATH: '', DATOS: data })
  await app.press('Nueva llamada')
  await check('crea la llamada', () => app.sees('Esperando a que entre alguien'), 15000)
  const { server, room } = JSON.parse(await app.run(`sessionStorage.getItem('dentro')`))
  const ana = await person({ link: `${server.replace('ws', 'http').replace('/ws', '')}/r/${room}` }, 'Ana', { prefs: { name: 'Ana' } })
  await button(ana, 'Entrar').click()
  await check('se ven', async () => (await received(app)).some(p => flows(p.cam)) && (await received(ana)).some(p => flows(p.cam)), 30000)

  /* El sonido del ordenador: en las pruebas, un La en el oído izquierdo y un Mi en el derecho */
  await app.press('Compartir pantalla')
  await check('va con el sonido del ordenador sin pedirlo, y lo dice', () => app.run('!!document.querySelector(".tile.screen .tag [aria-label=\\"con sonido\\"]")'))
  await app.photo('x01-con-sonido')
  const enough = busy ? 0.8 : 0.95
  await check('a Ana le llega lo que suena, cada cosa por su oído y sin cortes', async () => {
    const [left, right] = await ears(ana, 3)
    if (Math.min(left.clean, right.clean) < enough) throw new Error(JSON.stringify([left, right]))
    return true
  }, 15000)

  /* Ana dibuja en Chrome, y sale sobre la ventana de verdad. La pantalla de mentira no es ninguna, así que se rodea la propia. */
  const what = await app.run('({ screen: false, width: innerWidth * devicePixelRatio, height: innerHeight * devicePixelRatio })')
  await check('rodea la ventana', async () => (await app.invoke('frame', { what })) === true)
  const sheet = ana.locator('.tile.screen.big')
  await sheet.locator('video.showing').waitFor()

  /* Y la maneja. Aquí la app no toca nada: apunta lo que haría */
  await button(ana, 'Controlar su pantalla').click()
  await app.press('Dejar')
  await button(ana, 'Soltar el control').waitFor()
  await app.remote()
  const over = await sheet.locator('.sheet').boundingBox()
  await ana.mouse.move(over.x + over.width / 4, over.y + over.height / 2)
  const did = []
  await check('el ratón cae en su sitio de la ventana de verdad', async () => {
    did.push(...(await app.remote()))
    const { at: [x, y, w, h] } = await app.inside('main').frame()
    const [, , mx, my] = did.findLast(d => d.startsWith('mueve'))?.split(' ').map(Number) ?? []
    // La «y» de la prueba sale de abajo: solo se compara el ancho.
    return Math.abs(mx - (x + w / 4)) < 3 && h > 0 && my > 0 && y < 0
  })
  await check('si otra ventana la tapa no se pulsa en la otra: se trae delante', async () => {
    // Si quien usa este Mac mueve su ratón, manda él y lo de Ana no cuenta un momento: por eso se insiste.
    await ana.mouse.down()
    await ana.mouse.up()
    await sleep(150)
    did.push(...(await app.remote()))
    return did.some(d => d === 'delante' || d.startsWith('pulsa 0'))
  })
  await app.press('Quitar')
  await button(ana, 'Controlar su pantalla').waitFor()
  await ana.keyboard.press('d')
  const { x, y, width, height } = await sheet.locator('.ink').boundingBox()
  const go = (h, v, steps = 12) => ana.mouse.move(x + width * h, y + height * v, { steps })
  await go(0.2, 0.3, 1)
  await ana.mouse.down()
  for (const [h, v] of [[0.6, 0.25], [0.65, 0.6], [0.25, 0.65], [0.2, 0.3]]) await go(h, v)
  await ana.mouse.up()
  await check('lo que dibuja Ana sale también sobre la ventana de verdad', async () => {
    const color = await app.run(`getComputedStyle(document.querySelector('.hand')).getPropertyValue('--color').trim()`)
    await Promise.all([app.photo('x02-sola'), app.photo('x02-trazos', true)])
    const painted = name =>
      ana.evaluate(
        async ([image, color]) => {
          const picture = await createImageBitmap(new Blob([Uint8Array.from(atob(image), c => c.charCodeAt(0))]))
          const c = new OffscreenCanvas(picture.width, picture.height).getContext('2d')
          c.fillStyle = color
          c.fillRect(0, 0, 1, 1)
          const want = c.getImageData(0, 0, 1, 1).data
          c.drawImage(picture, 0, 0)
          const all = c.getImageData(0, 0, picture.width, picture.height).data
          let count = 0
          for (let i = 0; i < all.length; i += 4) if ([0, 1, 2].every(k => Math.abs(all[i + k] - want[k]) < 24)) count++
          return count
        },
        [readFileSync(`${shots}${name}.png`, 'base64'), color],
      )
    const [alone, over] = [await painted('x02-sola'), await painted('x02-trazos')]
    if (over < alone + 4000) throw new Error(`${alone} y ${over} puntos de ese color`)
    return true
  }, 4000)
  await ana.keyboard.press('Escape')
  await app.invoke('unframe')
  await app.press('Dejar de compartir')
  await check('al dejar de compartir deja de oírse', async () => (await ears(ana, 0.6)).every(ear => ear.silent === 1))

  /* Guardar de verdad, en una carpeta de prueba */
  const file = randomBytes(5e6)
  const saved = `${data}/descargas/Materiales del curso.zip`
  await button(ana, 'Chat').click()
  await ana.locator('input[type=file]').setInputFiles({ name: 'Materiales del curso.zip', mimeType: 'application/zip', buffer: file })
  await ana.locator('.ready').waitFor()
  await field(ana).press('Enter')
  await app.press('Chat')
  await check('llega el archivo', () => app.run(`!!document.querySelector('.doc')`))
  await app.run(`document.querySelector('.doc').click(); 0`)
  await check('se guarda entero en Descargas', () => existsSync(saved) && digest(readFileSync(saved)) === digest(file), 20000)
  await check('marcado como venido de fuera, para que macOS avise al abrirlo', () => execFileSync('xattr', ['-p', 'com.apple.quarantine', saved], { encoding: 'utf8' }).includes('Asoma'))
  await app.photo('x03-guardado')
  await app.press('Chat')

  /* Grabar, irse a otra app a mitad y volver desde la ventanita */
  await app.press('Grabar la llamada')
  const began = Date.now()
  await check('graba, y Ana lo ve', () => ana.locator('.rec').getByText('Graba Nico').isVisible())
  await sleep(1500)
  await app.hide(true)
  const mini = `window.open('', 'mini')`
  const faces = () => app.run(`document.hidden && ${mini}.document.visibilityState === 'visible' && [...${mini}.document.querySelectorAll('video')].some(v => v.videoWidth && !v.paused)`)
  await check('al irse a otra app salen las caras en una ventanita', faces)
  await app.photoMini('x04-ventanita')
  await app.invoke('plugin:event|emit', { event: 'mute', payload: null })
  await check('el atajo silencia desde fuera', () => ana.locator('.tile.big .muted').isVisible())
  await app.press('Activar micro', `${mini}.document`)
  await check('y la ventanita lo vuelve a abrir', async () => (await ana.locator('.tile.big .muted').count()) === 0)
  await app.press('Volver a la llamada', `${mini}.document`)
  await check('por ella se vuelve a la llamada', () => app.run('!document.hidden'))
  await app.hideApp()
  await check('al esconder la app con ⌘H también salen', faces)
  await app.press('Volver a la llamada', `${mini}.document`)
  await check('y se vuelve igual', () => app.run('!document.hidden'))
  await app.hide(false)
  await sleep(1000)
  await app.press('Dejar de grabar')
  const lasted = (Date.now() - began) / 1000
  await check('la grabación queda en Descargas', () => app.sees('Grabación guardada en Descargas'), 15000)
  const video = readdirSync(`${data}/descargas`).find(name => /^Llamada con Ana .*\.mp4$/.test(name))
  const seen = inspect(`${data}/descargas/${video}`)
  await check('entera, aunque la ventana se haya escondido', () => {
    const text = `${seen.w}×${seen.h}, ${seen.codec}, ${seen.long.toFixed(1)} s de ${lasted.toFixed(1)}`
    if (seen.w !== 1920 || Math.abs(seen.long - lasted) > (busy ? 1.5 : 0.7)) throw new Error(text)
    return text
  })
  await check('y se oye', () => seen.loud > -60 && `${seen.loud} dB`)
}

/* Compañeros: Nico tiene link fijo, que aquí es este mismo equipo, y Ana se conecta a él */
async function mates() {
  const homes = [folder(), folder()]
  rememberedLink(homes[0], '127.0.0.1', 'abc-defg-hij')
  const [nico, ana] = homes.map(DATOS => desktopApp({ DATOS, PATH: '' }))
  for (const [app, name] of [[nico, 'Nico'], [ana, 'Ana']]) {
    await fresh(app)
    await app.run(`(${spy})()`)
    await noPorts(app)
    await app.type('Tu nombre', name)
  }
  await nico.photo('b01-sin-nadie')
  await sleep(1000)
  const link = await nico.invoke('team_invite')
  await ana.press('Añadir compañero')
  await ana.type('Invitación', `Pega esto: ${link}`)
  await ana.photo('b02-pegar')
  await ana.press('Añadir')

  /* Verse */
  const [his, hers] = [nico.inside('burbujas'), ana.inside('burbujas')]
  const seen = (it, mood) => it.run(`!!document.querySelector('.mate.${mood}')`)
  await check('Nico ve a Ana en verde, en su burbuja', () => seen(his, 'active'), 15000)
  await check('y Ana a Nico', () => seen(hers, 'active'))
  const place = async () => {
    const { at: [x, y, w, h], free: [fx, fy, fw, fh], seen } = await his.frame()
    return { x, y, w, h, left: Math.abs(x - fx) < 2, right: Math.abs(x + w - fx - fw) < 2, fx, fy, fw, fh, seen }
  }
  await check('están a la derecha de la pantalla', async () => { const p = await place(); return p.seen && p.right })
  await his.photo('b03-verde')
  await nico.photo('b04-ventana')
  // Eligiendo un archivo, como lo haría la persona: aquí no se abre la ventana de Finder.
  const choose = (app, color, type) => app.run(`(async () => { const c = document.createElement('canvas'); c.width = 900; c.height = 600; const p = c.getContext('2d'); p.fillStyle = '${color}'; p.fillRect(0, 0, 900, 600); p.fillStyle = '#fff'; p.beginPath(); p.arc(450, 240, 110, 0, 7); p.arc(450, 640, 220, 0, 7); p.fill(); const box = new DataTransfer(); box.items.add(new File([await new Promise(r => c.toBlob(r, '${type}'))], 'yo', { type: '${type}' })); const input = document.querySelector('input[type=file][aria-label="Elegir mi foto"]'); input.files = box.files; input.dispatchEvent(new Event('change', { bubbles: true })) })(); 0`)
  const face = it => it.run(`document.querySelector('.mate img')?.naturalWidth === 192`)
  await nico.press('Mi foto')
  await nico.photo('b04-mi-foto')
  await nico.press('Mi foto')
  await ana.press('Mi foto')
  await choose(ana, '#d9532c', 'image/png')
  await check('Ana elige foto y Nico la ve en su burbuja', () => face(his))
  await ana.photo('b04-con-foto')
  await ana.press('Mi foto')
  await nico.press('Mi foto')
  await choose(nico, '#2f6b4f', 'image/jpeg')
  await check('y al revés', () => face(hers))
  const before = await hers.run(`document.querySelector('.mate img').src`)
  const heic = `${homes[0]}/yo.heic`
  execFileSync('sips', ['-s', 'format', 'heic', `${root}src-tauri/icons/icon.png`, '--out', heic], { stdio: 'ignore' })
  await nico.run(`(() => { const box = new DataTransfer(); box.items.add(new File([Uint8Array.from(atob('${readFileSync(heic).toString('base64')}'), c => c.charCodeAt(0))], 'yo.heic', { type: 'image/heic' })); const input = document.querySelector('input[type=file][aria-label="Elegir mi foto"]'); input.files = box.files; input.dispatchEvent(new Event('change', { bubbles: true })) })(); 0`)
  await check('también una de iPhone', async () => (await hers.run(`document.querySelector('.mate img').src`)) !== before)
  await choose(nico, '#2f6b4f', 'image/jpeg')
  await nico.press('Mi foto')
  const quiet = seconds => writeFileSync(`${homes[1]}/quieto`, String(seconds))
  quiet(12 * 60)
  await check('un rato sin tocar nada: naranja', () => seen(his, 'idle'))
  await his.photo('b05-naranja')
  // La ventana está tapada, y tapada también tiene que cambiar: es el color de verdad, no la clase.
  await check('y el punto se pinta naranja', async () => (await his.run(`getComputedStyle(document.querySelector('.mate i')).backgroundColor`)) === 'rgb(255, 166, 43)', 500)
  await his.run(`document.querySelector('.bubbles button').dispatchEvent(new PointerEvent('pointerenter')); 0`)
  const tag = nico.inside('ficha')
  await check('al señalarla dice quién es y desde cuándo', async () => (await tag.run('document.body.innerText'))?.replace(/\s+/g, ' ') === 'Ana Ausente desde hace 12 min' && (await tag.frame()).seen)
  await check('la etiqueta sale a su lado', async () => { const [p, t] = [await place(), (await tag.frame()).at]; return Math.abs(t[0] + t[2] - p.x) < 2 && t[1] > p.y - 20 })
  await tag.photo('b06-etiqueta')
  await his.run(`document.querySelector('.bubbles').dispatchEvent(new PointerEvent('pointerleave')); 0`)
  await check('y se va', async () => !(await tag.frame()).seen)
  quiet(3 * 3600)
  await check('mucho rato: gris', () => seen(his, 'away'))
  await his.photo('b07-gris')
  await ana.invoke('team_set', { busy: true })
  await check('no molestar: rojo', () => seen(his, 'busy'))
  await his.photo('b08-rojo')
  await ana.invoke('team_set', { busy: false })
  quiet(0)
  await check('vuelve: verde', () => seen(his, 'active'))

  /* Moverlas */
  const { x, y, w, fx, fy, fw } = await place()
  const pointer = (type, dx, dy) => his.run(`document.querySelector('.bubbles button').dispatchEvent(new PointerEvent('${type}', { bubbles: true, pointerId: 1, button: 0, clientX: 38, clientY: 38, screenX: ${dx}, screenY: ${dy} })); 0`)
  // Los sucesos inventados no se pueden capturar como los del ratón.
  await his.run('Element.prototype.setPointerCapture = () => {}; 0')
  const carry = async (from, to) => {
    await nico.cursor(...from)
    await pointer('pointerdown', ...from)
    for (let i = 1; i <= 8; i++) {
      const at = from.map((v, k) => v + ((to[k] - v) * i) / 8)
      await nico.cursor(...at)
      await pointer('pointermove', ...at)
      await sleep(30)
    }
  }
  await carry([x + 38, y + 38], [fx + fw * 0.3, fy + 500])
  await check('cogidas, siguen al ratón', async () => { const p = await place(); return Math.abs(p.x + 38 - (fx + fw * 0.3)) < 30 && Math.abs(p.y + 38 - (fy + 500)) < 30 })
  await sleep(200)
  await pointer('pointerup', 0, 0)
  const path = []
  for (const until = Date.now() + 1300; Date.now() < until; ) path.push((await place()).x)
  await check('al soltarlas vuelan al lado más cercano, y se quedan', async () => (await place()).left)
  await check('con rebote', () => Math.min(...path) < fx - 4 && `se pasan ${Math.round(fx - Math.min(...path))} puntos en ${new Set(path.map(Math.round)).size} posiciones vistas`, 100)
  await check('recuerdan el sitio', () => JSON.parse(readFileSync(`${homes[0]}/burbujas.json`, 'utf8')).left === true, 1000)
  await carry([fx + 38, fy + 500], [fx + fw * 0.8, fy + 300])
  await pointer('pointerup', 0, 0)
  await check('y al otro lado', async () => (await place()).right)

  /* Llamarse: doble clic con el ratón, no con el código de la página */
  const together = async () => (await received(nico)).some(p => flows(p.cam)) && (await received(ana)).some(p => flows(p.cam))
  // Apunta cada nota que suena de verdad: con el sonido dormido no cuenta.
  const listen = `(() => { window.notes = []; const start = OscillatorNode.prototype.start; OscillatorNode.prototype.start = function (at) { if (this.context.state === 'running') window.notes.push([Math.round(this.frequency.value), at - this.context.currentTime, performance.now()]); return start.call(this, at) } })(); 0`
  await Promise.all([ana.run(listen), nico.run(listen)])
  const heard = (who, hz) => who.run(`window.notes.some(n => n[0] === ${hz})`)
  const forget = () => Promise.all([ana.run('window.notes = [], 0'), nico.run('window.notes = [], 0')])
  await his.twice(38, 38)
  await check('doble clic, y a Ana le suena', () => ana.sees('Te está llamando'), 15000)
  await check('con su tono, sin haber tocado nada, y a Nico el de estar llamando', async () => (await heard(ana, 988)) && (await heard(nico, 330)))
  await check('Nico ve que está llamando', () => nico.sees('Llamando…'))
  await ana.photo('b09-suena')
  await nico.photo('b10-llamando')
  await hers.photo('b11-burbuja-suena')
  await ana.press('Contestar')
  await check('contesta y se ven, sin preguntar nada', together, 30000)
  await check('al contestar suena en los dos', async () => (await heard(ana, 2637)) && (await heard(nico, 2637)))
  await sleep(3200)
  await check('ya no sigue llamando, ni suena además el de entrar', async () => {
    const after = who => who.run(`(() => { const at = window.notes.find(n => n[0] === 2637)[2]; return window.notes.filter(n => n[2] > at + 100 || n[0] === 523).map(n => n[0]) })()`)
    const extra = [...(await after(ana)), ...(await after(nico))]
    if (extra.length) throw new Error(extra.join(' '))
    return true
  })
  await ana.press('Apagar cámara')
  await check('sin cámara, en la llamada se ve su foto', () => nico.run(`[...document.querySelectorAll('.tile img')].some(i => i.naturalWidth === 192 && i.checkVisibility({ opacityProperty: true }))`))
  await nico.photo('b12-hablando')
  await ana.press('Encender cámara')
  quiet(3 * 3600)
  await sleep(2500)
  await check('hablando se está, aunque no se toque nada', () => seen(his, 'active'), 500)
  quiet(0)
  await nico.press('Colgar')
  await check('termina para los dos', () => ana.sees('La llamada ha terminado'))
  await hers.twice(38, 38)
  await check('ahora llama Ana, y suena en casa de Nico', () => nico.sees('Te está llamando'), 15000)
  await nico.press('Contestar')
  await check('se ven otra vez', together, 30000)
  await ana.press('Colgar')
  await nico.press('Colgar')

  /* Con la ventana cerrada */
  await sleep(500)
  ana.pressClose()
  await check('cerrar la ventana la esconde, y la app sigue', async () => (await ana.invoke('is_tucked')) && ana.isOpen())
  await check('con la cámara apagada', async () => (await ana.evaluate(() => window.__TAURI_INTERNALS__.invoke('is_tucked'))) && !(await ana.run(`[...document.querySelectorAll('video')].some(v => v.srcObject?.getVideoTracks().some(t => t.readyState === 'live'))`)))
  await check('y Nico la sigue viendo', () => seen(his, 'active'), 500)
  await forget()
  await his.twice(38, 38)
  await check('si la llaman, sale', async () => (await ana.sees('Te está llamando')) && !(await ana.invoke('is_tucked')), 15000)
  await check('y suena', () => heard(ana, 988))
  await ana.press('Ahora no')
  await check('dice que no: Nico se entera y no se queda en una llamada vacía', async () => (await nico.sees('ahora no puede')) && nico.sees('¿Hablamos?'))
  await check('y la ventana de Ana se vuelve a esconder', () => ana.invoke('is_tucked'))
  await ana.invoke('team_set', { auto: true })
  await his.twice(38, 38)
  await check('con «Contestar solo» entra directa', together, 40000)
  // La tarjeta de «Llamando…» tiene otro «Colgar», y tarda un momento en irse.
  await check('la tarjeta de llamar se quita', () => nico.run('[...document.querySelectorAll("button")].filter(b => (b.getAttribute("aria-label") ?? b.innerText).trim() === "Colgar").length === 1'))
  await nico.press('Colgar')
  await sleep(500)
  ana.pressQuit()
  await check('salir cierra la app de verdad', () => Promise.race([ana.closed, sleep(100)]), 9000)
  await check('y Nico la ve desconectada', () => seen(his, 'off'))
  await his.photo('b13-desconectada')
  await nico.press('Mi foto')
  await nico.photo('b14-como-me-ven')
  await nico.run('localStorage.clear()')
}

/** Enseñar el móvil: un iPhone de mentira y, con `EMULADOR=1` y un emulador abierto, un Android de verdad. */
async function mobile() {
  const data = folder()
  // En vez del receptor de AirPlay, uno que manda un vídeo grabado.
  const fake = `${data}/receptor`
  writeFileSync(fake, `#!/bin/sh\nexec '${process.execPath}' '${root}scripts/movil/iphone.mjs'\n`, { mode: 0o755 })
  if (process.env.CASA_ANDROID) cpSync(process.env.CASA_ANDROID, `${data}/android/.android`, { recursive: true })
  const app = await opened({ PATH: '', DATOS: data, RECEPTOR: fake, TARDA: '4000' })
  await app.press('Nueva llamada')
  await check('crea la llamada', () => app.sees('Esperando a que entre alguien'), 15000)
  const { server, room } = JSON.parse(await app.run(`sessionStorage.getItem('dentro')`))
  const ana = await person({ link: `${server.replace('ws', 'http').replace('/ws', '')}/r/${room}` }, 'Ana')
  await ana.getByLabel('Tu nombre').fill('Ana')
  await button(ana, 'Entrar').click()
  await check('Ana entra', async () => (await received(ana)).length === 1, 20000)

  await app.press('Opciones de pantalla')
  await app.photo('t01-opciones')
  await app.press('Mostrar mi móvil')
  await check('pregunta qué móvil es', () => app.sees('¿Qué móvil tienes?'))
  await app.photo('t02-cual')
  await app.press('iPhone')
  await check('dice qué tocar en el iPhone', () => app.sees('Duplicar pantalla'))
  await app.photo('t03-iphone')
  await app.narrow('t03-iphone-estrecho')
  await check('avisa de que se ha conectado', () => app.sees('iPhone de Ana ya está aquí'), 8000)
  const screen = async () => (await received(ana))[0].screen
  const seen = new Set()
  await check('Ana ve el móvil de pie', async () => {
    const s = await screen()
    return s.h > s.w && s.h >= 1280 && `${s.w}×${s.h}, ${s.codec}`
  }, 12000)
  await check('y tumbado, al girarlo', async () => {
    const s = await screen()
    if (s.w) seen.add(s.w > s.h)
    return s.w > s.h && `${s.w}×${s.h}`
  }, 12000)
  await check('el aviso se ha quitado solo', async () => !(await app.run('!!document.querySelector(".mobile")')))
  await check('y suena en casa de Ana', () =>
    ana.evaluate(async () => {
      const pc = window.pcs.find(pc => pc.connectionState === 'connected')
      const c = new AudioContext()
      const look = c.createAnalyser()
      look.fftSize = 4096
      c.createMediaStreamSource(new MediaStream([pc.getTransceivers()[3].receiver.track])).connect(look)
      await new Promise(done => setTimeout(done, 700))
      const all = new Float32Array(look.frequencyBinCount)
      look.getFloatFrequencyData(all)
      await c.close()
      const top = all.indexOf(Math.max(...all)) * (c.sampleRate / look.fftSize)
      return Math.abs(top - 880) < 25 && `${Math.round(top)} Hz`
    }), 8000)
  await app.photo('t04-compartiendo')
  await shot(ana, 't04-compartiendo-ana')
  await check('de un móvil no se ofrece el control', async () => (await button(ana, 'Controlar su pantalla').count()) === 0)
  // El vídeo dura ocho segundos. Después el móvil está quieto.
  await sleep(5000)
  const before = await screen()
  await sleep(2000)
  await check('quieto, sigue llegando imagen', async () => (await screen()).bytes > before.bytes)
  await app.hide(true)
  const hidden = await screen()
  await sleep(2500)
  await check('con la ventana escondida, también', async () => (await screen()).bytes > hidden.bytes)
  await app.hide(false)
  await app.press('Dejar de compartir')
  await check('al parar, Ana deja de verlo', async () => (await ana.locator('.tile.screen').count()) === 0)
  await check('y el receptor se apaga', async () => {
    const left = execFileSync('/bin/ps', ['-axo', 'command']).toString()
    return !left.split('\n').some(l => l.includes('movil/iphone.mjs') && !l.includes('/bin/ps'))
  }, 4000)

  await app.press('Opciones de pantalla')
  await app.press('Mostrar mi móvil')
  await app.press('Android')
  if (!process.env.EMULADOR) {
    await check('en Android enseña un QR', () => app.run('!!document.querySelector(".mobile .qr path")'), 15000)
    await app.photo('t05-android')
    await app.narrow('t05-android-estrecho')
    await app.press('Cancelar')
    await check('y se cancela', async () => !(await app.run('!!document.querySelector(".mobile")')))
  } else {
    await check('Ana ve el Android', async () => {
      const s = await screen()
      return s.h > s.w && s.h >= 1280 && (await ana.locator('.tile.screen').count()) > 0 && `${s.w}×${s.h}`
    }, 25000)
    await sleep(1500)
    await app.photo('t06-android')
    await shot(ana, 't06-android-ana')
    await app.press('Dejar de compartir')
    await check('al parar, Ana deja de verlo', async () => (await ana.locator('.tile.screen').count()) === 0)
  }
  await app.run('localStorage.clear()')
}

/** La sala abierta entre compañeros, y probar el micro y la conexión antes de entrar. */
async function room() {
  const homes = [folder(), folder()]
  rememberedLink(homes[0], '127.0.0.1', 'abc-defg-hij')
  const [nico, ana] = homes.map(DATOS => desktopApp({ DATOS, PATH: '' }))
  for (const [app, name] of [[nico, 'Nico'], [ana, 'Ana']]) {
    await fresh(app)
    await app.run(`(${spy})()`)
    await noPorts(app)
    await app.type('Tu nombre', name)
  }
  const has = (app, name) => app.run(`[...document.querySelectorAll('button')].some(b => (b.getAttribute('aria-label') ?? b.innerText).trim() === '${name}')`)
  await check('sin compañeros no se ofrece la sala', async () => !(await has(nico, 'Abrir mi sala')))
  await sleep(1000)
  await ana.invoke('team_join', { link: await nico.invoke('team_invite') })
  await check('con uno que entra por mi link, sí', () => has(nico, 'Abrir mi sala'), 15000)
  await check('quien no tiene link fijo no la ve', async () => !(await has(ana, 'Abrir mi sala')))
  await nico.photo('s01-inicio')
  await nico.narrow('s01-inicio-estrecho')
  const [his, hers] = [nico.inside('burbujas'), ana.inside('burbujas')]

  /* La sala */
  await nico.press('Abrir mi sala')
  await check('se abre, sin aviso del link y con la cámara apagada', async () => (await nico.sees('Tu sala está abierta')) && !(await nico.run('!!document.querySelector(".pass")')) && (await has(nico, 'Encender cámara')), 15000)
  await check('Ana la ve en su burbuja', () => hers.run('!!document.querySelector(".mate.room")'))
  await check('y se lo dice un aviso', () => ana.sees('está en su sala'))
  await ana.photo('s02-aviso')
  await hers.photo('s03-burbuja')
  await ana.run(`document.querySelector('.friend .bubble').click(); 0`)
  await ana.photo('s04-ficha')
  await ana.run(`document.querySelector('.friend .bubble').click(); 0`)
  await nico.run(`window.rang = 0; new MutationObserver(() => document.body.innerText.includes('Te está llamando') && window.rang++).observe(document.body, { subtree: true, childList: true }); 0`)
  await ana.press('Entrar')
  const inside = async app => (await received(app)).length === 1
  await check('entra con un clic', async () => (await inside(nico)) && (await inside(ana)), 20000)
  await check('y a Nico no le ha sonado nada', async () => (await nico.run('window.rang')) === 0 && !(await nico.run('document.body.innerText.includes("quiere entrar")')))
  await check('su voz llega', async () => (await received(ana))[0].audio.some(b => b > 3000))
  await ana.photo('s05-dentro')
  await check('la burbuja cuenta quién está', () => hers.run(`document.querySelector('.bubbles button').getAttribute('aria-label').includes('En su sala, con Ana')`))
  await nico.press('Invitar')
  await nico.photo('s06-invitar')
  await ana.press('Colgar')
  await check('Ana sale y la sala sigue', async () => (await nico.sees('Ana ha salido')) && (await nico.run(`!!sessionStorage.getItem('dentro')`)))
  await sleep(1500)
  await hers.twice(38, 38)
  await check('doble clic en la burbuja, y dentro otra vez', async () => (await inside(nico)) && (await inside(ana)), 20000)
  await ana.press('Colgar')
  await sleep(500)
  await nico.press('Colgar')
  await check('al cerrarla, la burbuja vuelve a estar como siempre', async () => !(await hers.run('!!document.querySelector(".mate.room")')))
  await check('y la cámara de Nico, encendida otra vez para la próxima', () => has(nico, 'Apagar cámara'))
  ana.pressQuit()
  await check('Ana cierra la app', () => Promise.race([ana.closed, sleep(100)]), 9000)

  /* Probar antes de entrar. Lo que se mide es de mentira: 9 Mb/s */
  const slow = `(() => { const real = window.fetch; let line = Promise.resolve(); window.fetch = (url, o) => !String(url).includes('speed.cloudflare') ? real(url, o) : (line = line.then(() => new Promise(r => setTimeout(r, ((o?.body?.length ?? 0) * 8) / 9e6 * 1000 + 5)))).then(() => new Response('')) })(); 0`
  await nico.run(slow)
  await nico.press('Probar micro y conexión')
  await nico.photo('s07-probar')
  await nico.press('Empezar')
  await check('pide que hables', () => nico.sees('Di algo ahora…'), 5000)
  await check('oye el micro y lo dice', () => nico.sees('Se te oye bien.'), 9000)
  await check('y se puede volver a oír', async () => (await has(nico, 'Parar')) || (await has(nico, 'Oírme')))
  await check('mide la conexión', () => nico.sees('Mb/s: 1080p con una persona'), 9000)
  await nico.photo('s08-probado')
  await nico.narrow('s08-probado-estrecho')
  await nico.press('Cerrar')
  await nico.run('localStorage.clear()')

  const web = await person(await start(), 'Eva', { size: [390, 844], mobile: true })
  await web.evaluate(slow)
  await button(web, 'Probar micro y conexión').click()
  await button(web, 'Empezar').click()
  await check('en el navegador del móvil también', async () => (await sees(web, 'Se te oye bien.')) && (await sees(web, 'Mb/s: 1080p con una persona')), 12000)
  await shot(web, 's09-movil')
}

/** Las capturas de la landing: la app de verdad, con personajes en vez de cámaras. */
async function landing() {
  const call = await start()
  const mute = { mic: '' }
  const [nico, ana, sam, eva] = await Promise.all([
    person(call, 'Nico', { host: true, size: [1440, 900], face: 'nico', prefs: mute }),
    person(call, 'Ana', { size: [1440, 900], face: 'ana', prefs: mute }),
    person(call, 'Sam', { size: [1280, 800], face: 'sam', prefs: mute }),
    person(call, 'Eva', { size: [390, 844], face: 'eva', prefs: mute, mobile: true }),
  ])
  const keep = async (page, name) => {
    const png = await page.screenshot()
    execFileSync('cwebp', ['-quiet', '-q', '88', '-m', '6', '-o', `${root}web/img/${name}.webp`, '--', '-'], { input: png })
  }
  await nico.getByLabel('Tu nombre').fill('Nico')
  await nico.locator('video.showing').first().waitFor({ timeout: 20000 })
  await button(nico, 'Nueva llamada').click()
  await nico.evaluate(url => window.tauriEmit('link', { state: 'ready', url }), call.site)
  for (const [page, name] of [[ana, 'Ana'], [eva, 'Eva'], [sam, 'Sam']]) {
    await page.getByLabel('Tu nombre').fill(name)
    if (name === 'Eva') (await sleep(900), await keep(page, 'puerta-movil'))
    await button(page, 'Entrar').click()
    await sleep(1200)
  }
  // Solo habla Ana: los pitidos de los demás, fuera.
  await nico.keyboard.press('m')
  await sam.keyboard.press('m')
  await button(eva, 'Silenciar').click()
  await check('están los cuatro', everyone(nico, 3, 720), 25000)
  await sleep(5000)
  await keep(nico, 'cuatro')

  const screen = page => page.locator('.tile.screen.big')
  await button(nico, 'Compartir pantalla').click()
  await screen(ana).locator('video').waitFor({ timeout: 20000 })
  await sleep(4500)
  await button(ana, 'Señalar y dibujar').click()
  const box = await screen(ana).locator('video').boundingBox()
  const to = (x, y, o) => ana.mouse.move(box.x + x * box.width, box.y + y * box.height, o)
  await sleep(4000)
  await to(0.39, 0.27)
  await ana.mouse.down()
  for (let i = 0; i <= 30; i++) await to(0.485 + 0.115 * Math.cos(-2.6 + i * 0.22), 0.245 + 0.12 * Math.sin(-2.6 + i * 0.22))
  await ana.mouse.up()
  await to(0.8, 0.5)
  await ana.mouse.down()
  await to(0.625, 0.31, { steps: 8 })
  await ana.mouse.up()
  await to(0.665, 0.3)
  await ana.mouse.down()
  await to(0.625, 0.31, { steps: 4 })
  await to(0.637, 0.375, { steps: 4 })
  await ana.mouse.up()
  await to(0.66, 0.4)
  await keep(ana, 'pantalla')
  await button(nico, 'Dejar de compartir').first().click()

  /* El chat, en una llamada a dos */
  await ana.keyboard.press('Escape')
  await button(eva, 'Colgar').click()
  await button(sam, 'Colgar').click()
  await ana.keyboard.press('c')
  await nico.keyboard.press('c')
  await write(nico, '¿Qué os parece el cartel?')
  await sleep(700)
  await write(ana, '¡Me encanta! El título, un poco más grande.')
  await sleep(700)
  await write(nico, 'Hecho. Os paso el vídeo entero, pesa 2 GB')
  await sleep(700)
  await write(ana, 'Venga, que va directo')
  await sleep(6000)
  await keep(ana, 'chat')
}

const parts = { web: landing, sala: room, movil: mobile, companeros: mates, cartas: letters, mando: reins, juntos: films, notas: notes, dos: two, cuatro: four, espera: wait, permiso: permission, ruido: noise, archivos: attachments, rapido: hauled, ligero: lighter, dibujo: drawings, grabar: recorded, apuros: trouble, pantalla: screens, cambiar: swaps, estrecho: narrowMac, mac, extras, fijo: () => Promise.all([fixedLink(), fallback()]), corte: outage, vistas: views, 'vistas-fijo': ownViews }
/** Las que van a la vez. La de cuatro, sola: son cinco navegadores mandando vídeo. */
const rounds = process.argv[2] ? [[process.argv[2]]] : [['dos', 'espera'], ['permiso', 'ruido'], ['archivos', 'dibujo'], ['grabar', 'apuros'], ['pantalla'], ['cambiar'], ['cuatro']]
for (const round of rounds) {
  let late
  await Promise.race([
    Promise.all(round.map(name => parts[name]().catch(e => fail(`${name}: ${e.message}`)))),
    new Promise(done => (late = setTimeout(done, (/^(fijo|corte|companeros|sala)$/.test(round[0]) ? 170_000 : 100_000) * patience))).then(() => fail('se ha quedado parada')),
  ])
  clearTimeout(late)
  await Promise.all(browsers.splice(0).map(b => b.close().catch(() => {})))
}
for (const s of servers) s.kill()
for (const f of folders) rmSync(f, { recursive: true, force: true })
console.log(failures ? `\n${failures} fallos` : '\nTodo bien')
process.exit(failures ? 1 : 0)
