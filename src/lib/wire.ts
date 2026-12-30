import type { FromServer, ToServer } from './protocol'

const BEAT = 10_000
const SILENCE = 25_000
const FIRST_WAIT = 400
const LONGEST_WAIT = 5_000

interface Handlers {
  up(): void
  down(): void
  message(m: FromServer): void
}

export type Wire = ReturnType<typeof openWire>

/** La conexión con el servidor de la llamada. Si se cae, vuelve sola. */
export function openWire(url: string, on: Handlers) {
  let ws: WebSocket | undefined
  let wait = FIRST_WAIT
  let timer = 0
  let heard = 0
  let over = false

  function dial() {
    clearTimeout(timer)
    if (over || ws) return
    const mine = new WebSocket(url)
    ws = mine
    const slow = setTimeout(() => lose(mine), 10_000)
    mine.onopen = () => {
      clearTimeout(slow)
      wait = FIRST_WAIT
      heard = Date.now()
      on.up()
    }
    mine.onmessage = e => {
      heard = Date.now()
      on.message(JSON.parse(e.data))
    }
    mine.onclose = () => {
      clearTimeout(slow)
      lose(mine)
    }
  }

  // No espera al cierre: una red muerta puede tardar un minuto en confirmarlo.
  function lose(mine: WebSocket) {
    if (mine !== ws) return
    ws = undefined
    mine.onopen = mine.onmessage = mine.onclose = null
    mine.close()
    if (over) return
    on.down()
    timer = window.setTimeout(dial, wait)
    wait = Math.min(wait * 2, LONGEST_WAIT)
  }

  function send(m: ToServer) {
    if (ws?.readyState !== WebSocket.OPEN) return false
    ws.send(JSON.stringify(m))
    return true
  }

  function check() {
    if (ws?.readyState !== WebSocket.OPEN) return
    if (Date.now() - heard > SILENCE) lose(ws)
    else send({ t: 'ping' })
  }

  const beat = setInterval(check, BEAT)
  const hurry = () => {
    wait = FIRST_WAIT
    if (ws) check()
    else dial()
  }
  addEventListener('online', hurry)
  document.addEventListener('visibilitychange', hurry)
  dial()

  return {
    send,
    close() {
      over = true
      clearInterval(beat)
      clearTimeout(timer)
      removeEventListener('online', hurry)
      document.removeEventListener('visibilitychange', hurry)
      ws?.close()
    },
  }
}
