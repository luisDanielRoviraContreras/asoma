<script setup lang="ts">
import { computed, onUnmounted, ref, useTemplateRef, watch } from 'vue'
import { call, create, enter, forget, giveUp, parseLink, visit } from '../lib/call'
import { desktop, fixed, waiting } from '../lib/desk'
import { phone } from '../lib/media'
import { notify } from '../lib/notice'
import { hasName, prefs } from '../lib/prefs'
import { openCheck } from '../lib/check'
import { canOpenRoom, openRoom } from '../lib/team'
import { useCopy } from '../lib/share'
import { SEATS } from '../lib/protocol'
import Icon from './Icon.vue'
import Own from './Own.vue'
import Seats from './Seats.vue'
import Switch from './Switch.vue'

/** El panel junto a mi cámara, o debajo si no cabe al lado: crear, entrar o volver. */
const { below } = defineProps<{ below?: boolean }>()

const busy = computed(() => call.phase === 'entering')
const door = computed(() => call.door)
const inside = computed(() => (door.value?.state === 'gone' ? [] : (door.value?.people ?? [])))
const host = computed(() => door.value?.host ?? '')

/** Han abierto en el navegador una invitación de compañero, que es para la app. */
const invited = !desktop && location.pathname.startsWith('/c/')
const { done: copied, take: copyInvite } = useCopy(() => location.href)

type Mode = 'mate' | 'home' | 'looking' | 'guest' | 'asking' | 'waiting' | 'full' | 'no' | 'gone' | 'ended' | 'nowhere'
const mode = computed<Mode>(() => {
  if (invited) return 'mate'
  if (call.ended) return 'ended'
  if (!call.goal || (busy.value && call.goal.hostKey)) return desktop ? 'home' : 'nowhere'
  if (call.phase === 'asking') return 'asking'
  if (!door.value) return 'looking'
  return door.value.state === 'open' ? 'guest' : door.value.state
})

const and = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} y ${names.at(-1)}`)
const title = computed(
  () =>
    ({
      mate: 'Te quieren de compañero',
      home: '¿Hablamos?',
      nowhere: 'Entrar en una llamada',
      looking: 'Buscando la llamada…',
      guest: inside.value.includes(host.value) ? `${host.value} te espera` : `Llamada de ${host.value}`,
      asking: `Esperando a ${host.value}`,
      waiting: `${host.value} aún no ha empezado`,
      full: 'La llamada está llena',
      no: 'No te han dejado entrar',
      gone: 'Esta llamada ya terminó',
      ended: { left: 'Has salido', ended: 'La llamada ha terminado', lost: 'Se ha perdido la conexión', out: 'Te han sacado de la llamada' }[call.ended?.why ?? 'left'],
    })[mode.value],
)
const text = computed(() => {
  const free = SEATS - inside.value.length
  switch (mode.value) {
    case 'mate':
      return 'Esto va en la app, no en el navegador. Abre Asoma en tu ordenador, pulsa «Añadir compañero» y pega esta invitación.'
    case 'home':
      if (waiting.value) return waiting.value === 1 ? 'Hay alguien esperando en tu link.' : `Hay ${waiting.value} personas esperando en tu link.`
      if (fixed.value) return prefs.ask ? 'Quien abra tu link te pedirá permiso para entrar.' : 'Quien tenga tu link podrá entrar.'
      return 'Crea la llamada y pasa el link. Entran desde el navegador, sin instalar nada.'
    case 'nowhere':
      return 'Pega aquí el link que te han pasado.'
    case 'looking':
      return slow.value ? 'No se llega a ella. Puede que quien te invitó haya cerrado la app. Sigo probando.' : ''
    case 'guest':
      return inside.value.length ? `Dentro: ${and(inside.value)}. ${free === 1 ? 'Queda 1 sitio.' : `Quedan ${free} sitios.`}` : 'Aún no hay nadie dentro.'
    case 'asking':
      return 'Ya sabe que quieres entrar. Quédate aquí: entrarás en cuanto diga que sí.'
    case 'no':
      return `Si crees que es un error, escribe a ${host.value}.`
    case 'waiting':
      return 'Quédate aquí: en cuanto empiece, podrás entrar.'
    case 'full':
      return `Dentro: ${and(inside.value)}. En cuanto salga alguien, podrás entrar desde aquí.`
    case 'gone':
      return 'Pide un link nuevo a quien te invitó.'
    case 'ended':
      return [call.ended?.lasted && `Ha durado ${duration(call.ended.lasted)}.`, call.ended?.again && 'Si vuelve a empezar, podrás entrar desde aquí.'].filter(Boolean).join(' ')
  }
})

function duration(ms: number) {
  const min = Math.round(ms / 60_000)
  if (min < 1) return 'menos de un minuto'
  if (min < 60) return min === 1 ? '1 minuto' : `${min} minutos`
  return `${Math.floor(min / 60)} h ${min % 60} min`
}

/** Tarda más de lo normal en contestar. */
const slow = ref(false)
let timer = 0
watch(
  mode,
  m => {
    clearTimeout(timer)
    slow.value = false
    if (m === 'looking') timer = window.setTimeout(() => (slow.value = true), 7000)
  },
  { immediate: true },
)
onUnmounted(() => clearTimeout(timer))

/* Entrar con un link pegado */
const pasting = ref(false)
const pasted = ref('')
const input = useTemplateRef('input')
watch(input, el => el?.focus())
function follow() {
  const goal = parseLink(pasted.value)
  if (!goal) return notify('Eso no parece un link de llamada.')
  if (!desktop) return void (location.href = goal.link!)
  pasted.value = ''
  pasting.value = false
  visit(goal)
}

const words = computed<Partial<Record<Mode, string>>>(() => ({
  home: busy.value ? 'Creando…' : 'Nueva llamada',
  full: 'Esperando un sitio',
  waiting: 'Esperando a que empiece',
}))

/* Sin nombre no se llama ni se entra: al otro lado tienen que saber quién es */
const field = useTemplateRef('field')
const asked = ref(false)
watch(field, el => !hasName() && !phone && el?.focus())
function submit(e?: Event) {
  const room = ((e as SubmitEvent | undefined)?.submitter as HTMLButtonElement | null)?.value === 'room'
  if (hasName()) return room ? openRoom() : mode.value === 'home' ? create() : enter()
  asked.value = true
  field.value?.focus()
  const shake = ['0', '-7px', '6px', '-4px', '2px', '0'].map(translate => ({ translate }))
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) field.value?.animate(shake, 340)
}
</script>

<template>
  <div class="door" :class="{ below, home: mode === 'home' }">
    <Seats v-if="!['mate', 'nowhere', 'no', 'gone', 'ended'].includes(mode)" class="who" :inside :me="hasName() ? prefs.name : ''" />
    <h1>{{ title }}</h1>
    <p v-if="text" class="text">{{ text }}</p>

    <form v-if="mode === 'home' || mode === 'guest' || mode === 'full' || mode === 'waiting'" @submit.prevent="submit">
      <input
        ref="field"
        v-model="prefs.name"
        class="field sq"
        aria-label="Tu nombre"
        placeholder="Tu nombre"
        maxlength="32"
        autocomplete="given-name"
        autocapitalize="words"
        enterkeyhint="go"
        spellcheck="false"
        :aria-invalid="asked && !hasName()"
      />
      <p v-if="asked && !hasName()" class="need" role="alert">Escribe tu nombre para {{ mode === 'home' ? 'crear la llamada' : 'entrar' }}.</p>
      <div class="go">
        <button class="btn main sq" :class="{ dim: !hasName() }" :disabled="busy || mode === 'full' || mode === 'waiting'">
          <span v-if="busy" class="spin" />
          {{ words[mode] ?? (busy ? 'Entrando…' : 'Entrar') }}
        </button>
        <button v-if="mode === 'home' && canOpenRoom && !busy" class="btn sq" value="room" title="Te quedas dentro, y tus compañeros entran con un clic">Abrir mi sala</button>
      </div>
    </form>

    <button v-else-if="mode === 'mate'" class="btn main sq" @click="copyInvite"><Icon :name="copied ? 'ok' : 'copy'" :size="19" />{{ copied ? 'Copiada' : 'Copiar la invitación' }}</button>
    <template v-else-if="mode === 'asking'">
      <button class="btn main sq" disabled><span class="spin" />Esperando…</button>
      <button class="btn bare" @click="giveUp">Cancelar</button>
    </template>
    <template v-else-if="mode === 'ended'">
      <button v-if="call.ended?.why === 'left' || call.ended?.why === 'lost'" class="btn main sq" @click="enter()">Volver a entrar</button>
    </template>
    <span v-else-if="mode === 'looking'" class="spin" />

    <template v-if="mode === 'home' || mode === 'nowhere'">
      <form v-if="pasting || mode === 'nowhere'" class="paste" @submit.prevent="follow">
        <input ref="input" v-model="pasted" class="field sq" aria-label="Link de la llamada" placeholder="https://…" inputmode="url" spellcheck="false" />
        <button class="btn sq" :class="{ main: mode === 'nowhere' }" :disabled="!pasted.trim()">Entrar</button>
      </form>
      <div v-if="mode === 'home'" class="more">
        <button v-if="!pasting" class="btn bare" @click="pasting = true">
          <Icon name="link" :size="18" />
          Me han pasado un link
        </button>
        <button class="btn bare" aria-label="Probar micro y conexión" title="Probar micro y conexión" :disabled="busy" @click="openCheck"><Icon name="mic" :size="18" />Probar</button>
      </div>
      <div v-if="mode === 'home'" class="help">
        <Own />
        <Switch v-model="prefs.ask" label="Preguntar antes de dejar entrar" note="Si lo apagas, entra quien tenga el link." />
        <Switch v-model="prefs.help" label="Ayudar en redes difíciles" note="Abre un puerto del router durante la llamada." />
      </div>
    </template>
    <button v-if="mode === 'guest' || mode === 'waiting'" class="btn bare" :disabled="busy" @click="openCheck"><Icon name="mic" :size="18" />Probar micro y conexión</button>
    <button v-if="desktop && !busy && !['asking', 'home', 'nowhere'].includes(mode)" class="btn bare" @click="forget">Volver al inicio</button>
  </div>
</template>

<style scoped>
.door {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 10px;
  min-height: 100%;
  padding: 26px;
}
.who {
  margin-bottom: 14px;
}
/* Lleva más cosas que las demás, y tiene que caber entera en la ventana con la que abre la app. */
.home {
  gap: 8px;
  padding-block: 24px;
}
.home .who {
  margin-bottom: 8px;
}
h1 {
  font-size: 30px;
}
.text {
  margin-bottom: 8px;
  color: var(--ink2);
  text-wrap: pretty;
}
form {
  display: grid;
  gap: 8px;
}
.go {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.go .btn {
  flex: 1 1 auto;
  padding-inline: 14px;
}
.more {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  column-gap: 4px;
}
.more .btn {
  width: auto;
  padding-inline: 10px;
}
.paste {
  grid-template-columns: 1fr auto;
}
.need {
  padding: 0 4px 2px;
  color: #ff8078;
  font-size: 14px;
}
[aria-invalid='true'] {
  box-shadow: inset 0 0 0 2px var(--stop) !important;
}
/* Apagado, pero se puede pulsar: así dice qué falta. */
.btn.main.dim:not(:disabled) {
  background: var(--s3);
  color: var(--ink3);
}
.bare {
  min-height: 40px;
}
/* No una rejilla: la app de Mac se queda con las alturas de antes de saber su ancho. */
.help {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 4px;
  padding-top: 12px;
  border-top: 1px solid var(--line);
}
.below {
  justify-content: flex-start;
  min-height: 0;
  padding: 20px;
}
.below .who {
  position: absolute;
  top: 20px;
  right: 20px;
  --face: 34px;
}
/* A la altura de los sitios, que van a su lado: el texto empieza por debajo de los dos. */
.below h1 {
  display: grid;
  align-content: center;
  min-height: 34px;
  margin-bottom: 4px;
  font-size: 24px;
  padding-right: 158px;
}
.below .text {
  margin-bottom: 6px;
}
/* Teléfono tumbado: lo justo para que «Entrar» quede a la vista */
@media (max-height: 480px) {
  .door {
    gap: 8px;
    padding: 14px 18px;
  }
  .who {
    display: none;
  }
  h1,
  .below h1 {
    min-height: 0;
    margin: 0;
    padding: 0;
    font-size: 21px;
  }
  .text {
    margin-bottom: 4px;
  }
  form {
    grid-template-columns: 1fr auto;
  }
  .need {
    grid-row: 2;
    grid-column: 1 / -1;
  }
}
</style>
