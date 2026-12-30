// Una cuenta de Cloudflare de mentira, para probar el link fijo sin tocar la de nadie.
// Delante del `cloudflared` de verdad se pone uno que da el permiso solo y dice que el túnel está abierto.
// Crear el túnel y ponerle nombre sí lo hace el de verdad, pero contra la cuenta de aquí.
// El dominio funciona en internet: es un túnel al azar que acaba en la app que haya abierto el suyo.
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { connect, createServer as listen } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

export async function fakeCloudflare() {
  const dir = mkdtempSync(join(tmpdir(), 'videollamadas-nube-'))
  const cloudflared = execFileSync('/usr/bin/which', ['cloudflared'], { encoding: 'utf8' }).trim()

  const api = createServer(async (req, res) => {
    let body = ''
    for await (const part of req) body += part
    const ask = body ? JSON.parse(body) : {}
    const say = (code, out) => (res.writeHead(code, { 'content-type': 'application/json' }), res.end(JSON.stringify({ errors: [], messages: [], ...out })))
    if (req.method === 'POST') return say(200, { success: true, result: { id: randomUUID(), name: ask.name, connections: [] } })
    if (req.method === 'PUT') {
      const zone = '.trycloudflare.com'
      const asked = ask.user_hostname
      const name = asked.endsWith(zone) ? asked : asked + zone
      // Ese nombre ya lo usa otra cosa, como pasaría con una web. Igual que el de verdad, solo lo cambia si se le da
      // entero: https://github.com/cloudflare/cloudflared/issues/649
      if (!ask.overwrite_existing || asked !== name) return say(400, { success: false, errors: [{ code: 1003, message: `Failed to create record ${name} with err An A, AAAA, or CNAME record with that host already exists.` }] })
      return say(200, { success: true, result: { cname: 'updated', name } })
    }
    say(200, { success: true, result: { id: req.url.split('/').at(-1), name: 'x', connections: [] } })
  })
  await new Promise(done => api.listen(0, '127.0.0.1', done))

  const permit = Buffer.from(JSON.stringify({ zoneID: 'zona', accountID: 'cuenta', apiToken: 'inventada' })).toString('base64')
  writeFileSync(
    join(dir, 'cloudflared'),
    `#!/bin/sh
case " $* " in
*" tunnel login "*)
  /bin/mkdir -p "$HOME/.cloudflared"
  printf -- '-----BEGIN ARGO TUNNEL TOKEN-----\\n${permit}\\n-----END ARGO TUNNEL TOKEN-----\\n' > "$HOME/.cloudflared/cert.pem" ;;
*" run --url "*)
  for it in "$@"; do case "$it" in http://127.0.0.1:*) echo "\${it##*:}" > '${dir}/puerto' ;; esac; done
  echo "2026-01-01T00:00:00Z INF Registered tunnel connection connIndex=0" >&2
  exec /bin/sleep 600 ;;
*) TUNNEL_API_URL=http://127.0.0.1:${api.address().port} exec ${cloudflared} "$@" ;;
esac
`,
  )
  chmodSync(join(dir, 'cloudflared'), 0o755)

  let broken = false
  const passing = new Set()
  const relay = listen(from => {
    if (broken) return from.destroy()
    const to = connect(Number(readFileSync(join(dir, 'puerto'), 'utf8')), '127.0.0.1')
    from.pipe(to).pipe(from)
    for (const [one, other] of [[from, to], [to, from]]) one.on('error', () => {}).on('close', () => other.destroy())
    passing.add(from)
    from.on('close', () => passing.delete(from))
  })
  await new Promise(done => relay.listen(0, '127.0.0.1', done))
  writeFileSync(join(dir, 'puerto'), '1')
  writeFileSync(join(dir, 'vacia.yml'), '{}\n')
  const tunnel = spawn(cloudflared, ['--config', join(dir, 'vacia.yml'), 'tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${relay.address().port}`], { stdio: ['ignore', 'ignore', 'pipe'] })
  /** Deja de llegar a la app, o vuelve. */
  const cut = on => {
    broken = on
    if (on) for (const it of passing) it.destroy()
  }
  const close = () => {
    tunnel.kill()
    api.close()
    relay.close()
    rmSync(dir, { recursive: true, force: true })
  }
  let error = ''
  for await (const line of createInterface({ input: tunnel.stderr })) {
    if (/1015|429/.test(line)) error = line
    const host = line.match(/https:\/\/((?!api\.)[a-z-]+\.trycloudflare\.com)/)?.[1]
    // `path` pone el `cloudflared` de mentira por delante.
    if (host) return { host, path: `${dir}:${process.env.PATH}`, cut, close }
  }
  close()
  throw new Error(error ? 'Cloudflare no da más túneles al azar en este rato. Puede durar una hora' : 'Cloudflare no da un túnel')
}

/** La memoria de una app que ya tenía un link fijo, pero cuyo túnel no existe en Cloudflare. */
export function rememberedLink(dir, host, room) {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'link-fijo.json'), JSON.stringify({ host, room, on: true, name: 'Nico' }))
  const key = { AccountTag: '0'.repeat(32), TunnelSecret: Buffer.alloc(32, 7).toString('base64'), TunnelID: randomUUID(), Endpoint: '' }
  writeFileSync(join(dir, host), JSON.stringify(key))
}
