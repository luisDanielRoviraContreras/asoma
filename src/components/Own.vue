<script setup lang="ts">
import { computed, ref, useTemplateRef } from 'vue'
import { cancelOwn, connectOwn, forgetOwn, link, open, own, ownLink, renewOwn, switchOwn } from '../lib/desk'
import { notify } from '../lib/notice'
import { prefs } from '../lib/prefs'
import { usePass } from '../lib/share'
import { team } from '../lib/team'
import Icon from './Icon.vue'
import Invite from './Invite.vue'
import Switch from './Switch.vue'

/** El link fijo: conectar mi dominio, encenderlo, copiarlo, cambiarlo o quitarlo. */

const on = computed({ get: () => !!own.value?.on, set: v => void switchOwn(v).catch(notify) })
const note = computed(() => {
  if (!on.value) return 'Apagado: cada llamada tiene un link distinto.'
  if (link.value.state === 'failed') return `${link.value.why}. Mientras, sale uno al azar.`
  return link.value.state === 'ready' ? 'Funciona con la app abierta.' : 'Conectando…'
})
/** Quienes se conectan conmigo por este link. */
const lost = computed(() => (team.friends.some(f => !f.theirs) ? ' Tus compañeros dejarán de verte: habrá que invitarlos otra vez.' : ''))
const { done, pass } = usePass(() => ownLink.value)

/* El diálogo */

type Step = 'name' | 'permit' | 'making' | 'taken' | 'done' | 'manage' | 'renew' | 'forget'
const step = ref<Step>('name')
const box = useTemplateRef('box')
const label = ref('llamadas')
/** La dirección que ya lleva a otro sitio. Con su dominio detrás, si Cloudflare lo ha dicho. */
const taken = ref('')
const whole = computed(() => taken.value.includes('.'))
/** Donde se da el permiso. */
const page = ref('')
const wrong = ref('')
const busy = ref(false)
let round = 0

const title = computed(
  () =>
    ({
      name: 'Un link siempre igual',
      permit: 'Da permiso en tu navegador',
      making: 'Creando tu link…',
      taken: 'Ese nombre ya se usa',
      done: 'Este es tu link',
      manage: 'Tu link fijo',
      renew: '¿Renovar el link?',
      forget: '¿Quitar el link fijo?',
    })[step.value],
)
const text = computed(
  () =>
    ({
      name: 'Elige cómo empieza. El resto es un dominio tuyo, que tiene que estar en tu cuenta de Cloudflare. No cuesta nada más.' + (own.value ? lost.value : ''),
      permit: 'Elige tu dominio en la página de Cloudflare y autorízalo. La app borra ese permiso en cuanto crea el link.',
      making: 'Tarda unos segundos.',
      taken: `${taken.value} lleva ahora a otro sitio. Elige otro nombre${whole.value ? ', o úsalo aquí y dejará de llevar allí' : ''}.`,
      done: 'Es siempre el mismo y funciona con la app abierta. Quien llegue antes de que empieces espera en la puerta.',
      manage: ownLink.value.replace('https://', ''),
      renew: 'Con el de ahora ya no se podrá entrar. Tendrás que pasar el nuevo a quien quieras que entre.',
      forget: 'Quien lo tenga ya no podrá entrar con él. En tu cuenta de Cloudflare quedan el túnel y el nombre: se borran allí.' + lost.value,
    })[step.value],
)
const state = computed(() => (link.value.state === 'ready' ? 'Ya funciona.' : link.value.state === 'failed' ? `${link.value.why}. Sigo probando.` : 'Comprobando que llega hasta aquí…'))
const domain = computed(() => (whole.value ? taken.value.slice(taken.value.indexOf('.')) : '.tudominio.com'))
const same = computed(() => !!taken.value && taken.value.split('.')[0] === label.value.trim().toLowerCase())

function show(next: Step) {
  step.value = next
  wrong.value = ''
  if (!box.value?.open) box.value?.showModal()
}

function change() {
  label.value = own.value?.host.split('.')[0] ?? 'llamadas'
  show('name')
}

async function connect(replace = false) {
  const mine = ++round
  const before = step.value
  page.value = wrong.value = ''
  step.value = taken.value ? 'making' : 'permit'
  try {
    const host = await connectOwn(label.value, prefs.name, replace, url => {
      if (mine !== round) return
      page.value = url
      if (url) open(url)
      else step.value = 'making'
    })
    if (mine !== round) return
    taken.value = host
    // Tal como ha quedado: «Mis llamadas» es «mis-llamadas».
    if (host) label.value = host.split('.')[0]
    step.value = host ? 'taken' : 'done'
  } catch (e) {
    if (mine !== round) return
    step.value = before
    wrong.value = String(e)
  }
}

/** Al cerrar a medias no queda nada: ni el permiso ni el túnel. */
function closed() {
  round++
  if (['permit', 'making', 'taken', 'name'].includes(step.value)) void cancelOwn()
  taken.value = ''
}

async function act(run: () => Promise<void>, then?: Step) {
  busy.value = true
  try {
    await run()
    if (then) show(then)
    else box.value?.close()
  } catch (e) {
    wrong.value = String(e)
  }
  busy.value = false
}
</script>

<template>
  <div class="own">
    <button v-if="!own" class="row" @click="show('name')">
      <span class="what">
        Link fijo
        <small>Con un dominio tuyo, el link es siempre el mismo.</small>
      </span>
      <span class="pill">Conectar</span>
    </button>
    <template v-else>
      <Switch v-model="on" label="Link fijo" :note />
      <div v-if="on" class="mine field sq">
        <span>{{ ownLink.replace('https://', '') }}</span>
        <button :aria-label="done ? 'Copiado' : 'Copiar link'" :title="done ? 'Copiado' : 'Copiar link'" @click="pass">
          <Icon :name="done ? 'ok' : 'copy'" :size="19" />
        </button>
        <button aria-label="Cambiar o quitar el link" title="Cambiar o quitar el link" @click="show('manage')">
          <Icon name="settings" :size="19" />
        </button>
      </div>
    </template>

    <dialog ref="box" class="ask sq" @close="closed">
      <h2>{{ title }}</h2>
      <p>{{ text }}</p>

      <form v-if="step === 'name' || step === 'taken'" class="do" @submit.prevent="connect()">
        <label class="label field sq">
          <input v-model="label" aria-label="Nombre del link" maxlength="63" autocapitalize="off" autocomplete="off" spellcheck="false" autofocus />
          <span>{{ domain }}</span>
        </label>
        <p v-if="wrong" class="wrong" role="alert">{{ wrong }}</p>
        <button class="btn main sq" :disabled="!label.trim() || same">{{ step === 'taken' ? 'Usar este nombre' : 'Conectar con Cloudflare' }}</button>
        <button v-if="step === 'taken' && whole" type="button" class="btn sq" :disabled="!same" @click="connect(true)">Usarlo aquí igualmente</button>
        <button type="button" class="btn bare" @click="box?.close()">Cancelar</button>
      </form>

      <div v-else-if="step === 'permit' || step === 'making'" class="do">
        <p class="wait"><span class="spin" />{{ step === 'permit' ? 'Esperando tu permiso…' : 'Hablando con Cloudflare…' }}</p>
        <button v-if="step === 'permit'" class="btn sq" :disabled="!page" @click="open(page)">Abrir otra vez la página</button>
        <button class="btn bare" @click="box?.close()">Cancelar</button>
      </div>

      <div v-else-if="step === 'done'" class="do">
        <Invite :to="ownLink" />
        <p class="wait"><span v-if="link.state !== 'ready'" class="spin" /><Icon v-else name="ok" :size="18" />{{ state }}</p>
        <button class="btn bare" @click="box?.close()">Cerrar</button>
      </div>

      <div v-else-if="step === 'manage'" class="do">
        <button class="btn sq" @click="show('renew')">Renovar el link</button>
        <button class="btn sq" @click="change">{{ link.state === 'failed' ? 'Conectar otra vez' : 'Cambiar el nombre o el dominio' }}</button>
        <button class="btn sq" @click="show('forget')">Quitar el link fijo</button>
        <button class="btn bare" @click="box?.close()">Cerrar</button>
      </div>

      <div v-else class="do">
        <p v-if="wrong" class="wrong" role="alert">{{ wrong }}</p>
        <button v-if="step === 'renew'" class="btn main sq" :disabled="busy" @click="act(renewOwn, 'done')">Renovarlo</button>
        <button v-else class="btn stop sq" :disabled="busy" @click="act(forgetOwn)">Quitarlo</button>
        <button class="btn bare" @click="show('manage')">Volver</button>
      </div>
    </dialog>
  </div>
</template>

<style scoped>
.own {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.row {
  display: flex;
  align-items: center;
  gap: 14px;
  width: 100%;
  min-height: 44px;
  text-align: left;
}
/* Se pulsa toda la fila, pero el foco se ve en su botón. */
.row:focus-visible {
  outline: 0;
}
.row:focus-visible .pill {
  outline: 2px solid var(--ink);
  outline-offset: 2px;
}
.what {
  flex: 1;
  display: grid;
  gap: 2px;
}
small {
  font-size: 13px;
  line-height: 1.4;
  color: var(--ink3);
  text-wrap: pretty;
}
.pill {
  flex: none;
  padding: 6px 13px;
  border-radius: 99px;
  background: var(--s2);
  font-size: 14px;
  font-weight: 560;
  transition: background 0.16s;
}
.mine,
.label {
  display: flex;
  align-items: center;
}
.mine {
  min-height: 44px;
  padding: 0 4px 0 16px;
  font-size: 14px;
  color: var(--ink2);
}
.mine span {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mine button {
  display: grid;
  place-items: center;
  width: 38px;
  height: 38px;
  border-radius: 12px;
}
.label {
  background: var(--s3);
}
.label:focus-within {
  box-shadow: inset 0 0 0 2px rgb(255 255 255 / 0.62);
}
.label input {
  flex: 1;
  min-width: 0;
  height: 50px;
  outline: 0;
}
.label span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 62%;
  color: var(--ink3);
}
.wait {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  min-height: 44px;
  font-size: 14px;
  color: var(--ink2);
}
.wrong {
  padding: 2px 4px;
  font-size: 14px;
  color: #ff9a93;
}
.ask h2 + p {
  overflow-wrap: anywhere;
}
@media (hover: hover) {
  .row:hover .pill {
    background: var(--s3);
  }
  .mine button:hover {
    background: var(--s3);
    color: var(--ink);
  }
}
</style>
