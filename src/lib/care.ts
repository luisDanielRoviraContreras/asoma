import { watch } from 'vue'
import { call } from './call'
import { openCheck } from './check'
import { media, reopen, toggleCam } from './media'
import { notify } from './notice'

/** En plena llamada, lo que uno mismo no nota: que no le oyen o que su conexión va justa. */

const LOOK = 2000
/** Miradas seguidas que hacen falta: una mala racha corta no es para avisar. */
const BAD = 5
const UNHEARD = 45_000
const AGAIN = 180_000

let [weak, cut] = [0, 0]
let warned = -Infinity
/** Se me ha oído en esta llamada, o ya se ha avisado. */
let heard = false
let since = 0
let answered = false

watch(
  () => call.phase,
  () => ((heard = answered = false), (since = weak = cut = 0)),
)
watch(
  () => call.talking,
  talking => talking && (heard = true),
)

setInterval(() => {
  if (call.phase !== 'in' || !call.others.length) return void (since = 0)
  const now = Date.now()
  since ||= now
  answered ||= call.others.some(o => o.talking)

  // Una llamada de teléfono, u otra app, se lo ha quedado.
  cut = media.micOn && media.mic?.muted ? cut + 1 : 0
  if (cut === 2) notify({ text: 'No te oyen: otra app tiene tu micro', holds: () => !!media.mic?.muted, action: { label: 'Recuperarlo', run: () => void reopen('mic') } }, 20_000)

  // Los demás hablan y a mí no se me ha oído ni una vez.
  if (!heard && answered && media.micOn && media.mic && now - since > UNHEARD) {
    heard = true
    notify({ text: 'Aún no se te ha oído', holds: () => !call.talking, action: { label: 'Probar el micro', run: openCheck } }, 12_000)
  }

  const live = call.others.filter(o => o.link === 'live' && o.numbers)
  const poor = live.filter(o => o.numbers!.loss > 0.06 || o.numbers!.ms > 450)
  weak = poor.length ? weak + 1 : 0
  if (weak < BAD || now - warned < AGAIN) return
  warned = now
  weak = 0
  // Si va mal con todos, lo más probable es que sea lo mío.
  if (poor.length < live.length) return notify({ who: poor[0]!.name, text: 'tiene mala conexión' }, 6000)
  if (media.camOn) notify({ text: 'La conexión va justa. Acércate al wifi', action: { label: 'Apagar cámara', run: () => void toggleCam(false) } }, 9000)
  else notify('La conexión va justa. Acércate al wifi.', 6000)
}, LOOK)
