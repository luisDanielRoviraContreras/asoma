// Los instaladores, listos para repartir. Desde un Mac salen los dos:
//   node scripts/instalador.mjs mac        instaladores/Asoma-Mac.dmg, para cualquier Mac
//   node scripts/instalador.mjs mac-apple  lo mismo, pero solo para los de chip Apple: sin bajar lo de Intel
//   node scripts/instalador.mjs windows    instaladores/Asoma-Windows.exe (pide: brew install mingw-w64 nsis)
//   node scripts/instalador.mjs repartir   deja los dos en la app de este Mac, que se los da a los compañeros
//   node scripts/instalador.mjs preparar   solo lo que hace falta para desarrollar en este equipo
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const tauri = `${root}src-tauri`
const cache = `${tauri}/target/cloudflared`

/* El programa que abre el link público va dentro de la app. Solo vale el oficial de esta versión: al subirla hay que
   cambiar también las huellas, que salen en https://github.com/cloudflare/cloudflared/releases */
const VERSION = '2026.12.2'
const prints = {
  'cloudflared-darwin-arm64.tgz': '9a01239dc2fbdb1af4b7ea7230db612069ae2e6a2ca4466ee70e18b04b7156e3',
  'cloudflared-darwin-amd64.tgz': 'f64432dc7b116f78f70853900cc2bb2fd8bc2d9b38acd704b23dcdce2cacfa97',
  'cloudflared-windows-amd64.exe': '6957105acaf646bd45a85f651057bde93738a7124dc41d6324f8abfe530a7264',
}
const files = {
  'aarch64-apple-darwin': 'cloudflared-darwin-arm64.tgz',
  'x86_64-apple-darwin': 'cloudflared-darwin-amd64.tgz',
  'x86_64-pc-windows-gnu': 'cloudflared-windows-amd64.exe',
  'x86_64-pc-windows-msvc': 'cloudflared-windows-amd64.exe',
}
const place = target => `${tauri}/binaries/cloudflared-${target}${target.includes('windows') ? '.exe' : ''}`

async function official(file) {
  const kept = `${cache}/${VERSION}-${file}`
  if (existsSync(kept)) return readFileSync(kept)
  console.log(`Descargando ${file} ${VERSION}`)
  const res = await fetch(`https://github.com/cloudflare/cloudflared/releases/download/${VERSION}/${file}`)
  if (!res.ok) throw new Error(`GitHub responde ${res.status}`)
  const data = Buffer.from(await res.arrayBuffer())
  const print = createHash('sha256').update(data).digest('hex')
  if (print !== prints[file]) throw new Error(`${file} no es el oficial: su huella es ${print}`)
  mkdirSync(cache, { recursive: true })
  writeFileSync(kept, data)
  return data
}

async function put(target) {
  const file = files[target]
  const data = await official(file)
  writeFileSync(place(target), file.endsWith('.tgz') ? execFileSync('tar', ['-xzOf', '-', 'cloudflared'], { input: data, maxBuffer: 2 ** 28 }) : data)
  chmodSync(place(target), 0o755)
  return place(target)
}

/* El que resume las llamadas, hecho aquí mismo. Solo para Mac: usa partes de macOS 26 a las que se llega desde Swift. */
function helper(target) {
  const from = `${tauri}/resumen/main.swift`
  const to = `${tauri}/binaries/resumen-${target}`
  if (existsSync(to) && statSync(to).mtimeMs > statSync(from).mtimeMs) return to
  const chip = target.startsWith('aarch64') ? 'arm64' : 'x86_64'
  execFileSync('xcrun', ['swiftc', '-O', '-parse-as-library', '-target', `${chip}-apple-macos26.0`, from, '-o', to], { stdio: 'inherit' })
  return to
}

/* Lo de enseñar el móvil, solo en Mac: `receptor`, para el iPhone, se compila aquí; `adb` y lo que se manda al Android
   salen de la versión oficial de scrcpy, https://github.com/Genymobile/scrcpy/releases */
const SCRCPY = { version: '5.2', print: 'd17e8898825532316eb8b15fb1cd2a2c23059d621b1d5ff5918469c7b2ecf454' }
async function mobile(target) {
  const chip = target.startsWith('aarch64') ? 'arm64' : 'x86_64'
  const [receiver, adb, server] = [`receptor-${target}`, `adb-${target}`, 'scrcpy-server'].map(name => `${tauri}/binaries/${name}`)
  const from = `${tauri}/movil/receptor.c`
  if (!existsSync(receiver) || statSync(receiver).mtimeMs < statSync(from).mtimeMs) execFileSync('sh', [`${tauri}/movil/hacer.sh`, chip, receiver], { stdio: 'inherit' })
  if (existsSync(adb) && existsSync(server)) return
  const name = `scrcpy-macos-aarch64-v${SCRCPY.version}`
  console.log(`Descargando ${name}`)
  const res = await fetch(`https://github.com/Genymobile/scrcpy/releases/download/v${SCRCPY.version}/${name}.tar.gz`)
  if (!res.ok) throw new Error(`GitHub responde ${res.status}`)
  const input = Buffer.from(await res.arrayBuffer())
  if (createHash('sha256').update(input).digest('hex') !== SCRCPY.print) throw new Error(`${name} no es el oficial`)
  const take = file => execFileSync('tar', ['-xzOf', '-', `${name}/${file}`], { input, maxBuffer: 2 ** 28 })
  writeFileSync(server, take('scrcpy-server'))
  // Vale para los dos chips: se queda el que toca.
  writeFileSync(`${adb}.dos`, take('adb'))
  execFileSync('lipo', [`${adb}.dos`, '-thin', chip, '-output', adb])
  rmSync(`${adb}.dos`)
  chmodSync(adb, 0o755)
}

/* Para actualizarse sola, cada versión va firmada con esta llave, que no sale de este ordenador. Sin ella se hacen los
   instaladores igual, pero no se pueden repartir. */
const KEY = `${homedir()}/.tauri/asoma.key`
const PUB = `${tauri}/actualizar.pub`
const signed = existsSync(KEY) && existsSync(PUB)

/* Lo que cambia en tu copia y no se comparte: por ejemplo, otro `identifier`. Mismo formato que tauri.conf.json. */
const OWN = `${tauri}/propio.json`
const own = existsSync(OWN) ? JSON.parse(readFileSync(OWN, 'utf8')) : {}
const { identifier } = { ...JSON.parse(readFileSync(`${tauri}/tauri.conf.json`, 'utf8')), ...own }

function build(target, kind, name, env = {}) {
  const args = [`${root}node_modules/@tauri-apps/cli/tauri.js`, 'build', '--target', target, '--bundles', kind]
  if (existsSync(OWN)) args.push('--config', JSON.stringify(own))
  if (signed) {
    const pubkey = readFileSync(PUB, 'utf8').trim()
    args.push('--config', JSON.stringify({ bundle: { createUpdaterArtifacts: true }, plugins: { updater: { pubkey } } }))
  }
  // Con la interfaz ya hecha se pueden hacer los dos a la vez.
  if (process.env.INTERFAZ_HECHA) args.push('--config', '{"build":{"beforeBuildCommand":""}}')
  // De un Mac se reparte la app entera, no el disco.
  if (signed && kind === 'dmg') args[args.indexOf('dmg')] = 'app,dmg'
  const key = signed ? { TAURI_SIGNING_PRIVATE_KEY: KEY, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: '' } : {}
  execFileSync(process.execPath, args, { cwd: root, stdio: 'inherit', env: { ...process.env, ...key, ...env } })
  const folder = `${tauri}/target/${target}/release/bundle/${kind}`
  const { version } = JSON.parse(readFileSync(`${root}package.json`, 'utf8'))
  const made = readdirSync(folder).find(file => file.includes(`_${version}_`) && /\.(dmg|exe)$/.test(file))
  mkdirSync(`${root}instaladores`, { recursive: true })
  // De golpe: escribir encima estropearía el disco de quien aún tenga abierto el instalador anterior.
  copyFileSync(`${folder}/${made}`, `${root}instaladores/.${name}`)
  renameSync(`${root}instaladores/.${name}`, `${root}instaladores/${name}`)
  console.log(`\nListo: instaladores/${name}`)
  if (!signed) return
  const fresh = kind === 'dmg' ? `${tauri}/target/${target}/release/bundle/macos/Asoma.app.tar.gz` : `${folder}/${made}`
  const store = `${root}instaladores/versiones`
  mkdirSync(store, { recursive: true })
  const file = kind === 'dmg' ? `Asoma-${version}-mac.tar.gz` : `Asoma-${version}-windows.exe`
  copyFileSync(fresh, `${store}/${file}`)
  const list = `${store}/version.json`
  const was = existsSync(list) ? JSON.parse(readFileSync(list, 'utf8')) : {}
  const one = { file, signature: readFileSync(`${fresh}.sig`, 'utf8').trim() }
  const mac = target.startsWith('universal') ? ['darwin-aarch64', 'darwin-x86_64'] : [`darwin-${target.split('-')[0]}`]
  const mine = Object.fromEntries((kind === 'dmg' ? mac : ['windows-x86_64']).map(t => [t, one]))
  writeFileSync(list, JSON.stringify({ version, files: { ...(was.version === version && was.files), ...mine } }, null, 2))
}

const jobs = {
  async mac() {
    const both = [await put('aarch64-apple-darwin'), await put('x86_64-apple-darwin')]
    execFileSync('lipo', ['-create', ...both, '-output', place('universal-apple-darwin')])
    const two = [helper('aarch64-apple-darwin'), helper('x86_64-apple-darwin')]
    execFileSync('lipo', ['-create', ...two, '-output', `${tauri}/binaries/resumen-universal-apple-darwin`])
    for (const target of ['aarch64-apple-darwin', 'x86_64-apple-darwin']) await mobile(target)
    for (const name of ['receptor', 'adb']) execFileSync('lipo', ['-create', ...['aarch64', 'x86_64'].map(chip => `${tauri}/binaries/${name}-${chip}-apple-darwin`), '-output', `${tauri}/binaries/${name}-universal-apple-darwin`])
    build('universal-apple-darwin', 'dmg', 'Asoma-Mac.dmg')
  },
  async 'mac-apple'() {
    await put('aarch64-apple-darwin')
    helper('aarch64-apple-darwin')
    await mobile('aarch64-apple-darwin')
    build('aarch64-apple-darwin', 'dmg', 'Asoma-Mac.dmg')
  },
  async windows() {
    const target = process.platform === 'win32' ? 'x86_64-pc-windows-msvc' : 'x86_64-pc-windows-gnu'
    await put(target)
    // Sin un idioma UTF-8, makensis se cae en Mac.
    build(target, 'nsis', 'Asoma-Windows.exe', { LC_ALL: 'en_US.UTF-8' })
  },
  async repartir() {
    const store = `${root}instaladores/versiones`
    if (!existsSync(`${store}/version.json`)) throw new Error('Antes hay que hacer los instaladores, con la llave puesta')
    const home = `${homedir()}/Library/Application Support/${identifier}/versiones`
    const list = JSON.parse(readFileSync(`${store}/version.json`, 'utf8'))
    mkdirSync(home, { recursive: true })
    for (const { file } of Object.values(list.files)) copyFileSync(`${store}/${file}`, `${home}/${file}`)
    // Lo último: hasta entonces se sigue repartiendo la de antes.
    writeFileSync(`${home}/.version.json`, JSON.stringify(list))
    renameSync(`${home}/.version.json`, `${home}/version.json`)
    console.log(`Se reparte la ${list.version}: ${Object.keys(list.files).join(', ')}`)
  },
  async preparar() {
    const here = { 'darwin-arm64': 'aarch64-apple-darwin', 'darwin-x64': 'x86_64-apple-darwin', 'win32-x64': 'x86_64-pc-windows-msvc' }
    const target = here[`${process.platform}-${process.arch}`]
    if (!target) throw new Error('Solo Mac y Windows')
    if (!existsSync(place(target))) await put(target)
    if (process.platform !== 'darwin') return
    helper(target)
    await mobile(target)
  },
}

const job = jobs[process.argv[2]]
if (!job) {
  console.error('Uso: node scripts/instalador.mjs mac | mac-apple | windows | repartir | preparar')
  process.exit(1)
}
await job()
