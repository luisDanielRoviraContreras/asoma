<script setup lang="ts">
import { computed, ref, useTemplateRef } from 'vue'
import { call } from '../lib/call'
import { own } from '../lib/desk'
import { openTalk } from '../lib/letters'
import { moodText } from '../lib/mates'
import { notify } from '../lib/notice'
import { mine } from '../lib/photo'
import { hasName, prefs } from '../lib/prefs'
import { useCopy } from '../lib/share'
import { callMate, forgetMate, fresh, joinMate, mate, newInvite, setAuto, setBubbles, setBusy, setLogin, setPhoto, stays, team, update } from '../lib/team'
import Icon from './Icon.vue'
import Mate from './Mate.vue'
import Pop from './Pop.vue'
import Switch from './Switch.vue'

/** Los compañeros, arriba en la ventana: verlos, llamarlos, añadir otro, y cómo me ven a mí. */

const open = ref('')
const toggle = (what: string) => (open.value = open.value === what ? '' : what)
const shown = computed(() => mate(open.value))
const dropping = ref(false)
function ring(id: string) {
  open.value = ''
  void callMate(id)
}
async function drop(id: string) {
  if (!dropping.value) return void (dropping.value = true)
  open.value = ''
  dropping.value = false
  await forgetMate(id).catch(notify)
}
const flip = (get: () => boolean, set: (on: boolean) => Promise<unknown>) => computed({ get, set: on => void set(on).catch(notify) })
const busy = flip(() => team.busy, setBusy)
const auto = flip(() => team.auto, setAuto)
const bubbles = flip(() => team.bubbles, setBubbles)
const login = flip(() => team.login, setLogin)

async function pick(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file) await setPhoto(file).catch(() => notify('Esa imagen no se puede abrir.'))
}

/* Añadir a alguien */

const box = useTemplateRef('box')
const invite = ref('')
const pasted = ref('')
const wrong = ref('')
const message = computed(() => `Para vernos en Asoma: instala la app, ábrela, pulsa «Añadir compañero» y pega esto.\n${invite.value}`)
const { done, take } = useCopy(() => message.value)
function add() {
  invite.value = pasted.value = wrong.value = ''
  box.value?.showModal()
}
async function copyInvite() {
  try {
    invite.value ||= await newInvite()
    await take()
  } catch (e) {
    wrong.value = String(e)
  }
}
async function join() {
  if (!hasName()) return void (wrong.value = 'Escribe antes tu nombre en la pantalla de inicio: es el que verá.')
  try {
    await joinMate(pasted.value)
    box.value?.close()
  } catch (e) {
    wrong.value = String(e)
  }
}
</script>

<template>
  <div class="mates">
    <div v-for="f in team.friends" :key="f.id" class="spot friend">
      <button class="bubble" :aria-expanded="open === f.id" :aria-label="`${f.name}, ${moodText(f, team.since)}`" :title="`${f.name} · ${moodText(f, team.since)}`" @click="(dropping = false), toggle(f.id)" @dblclick="ring(f.id)">
        <Mate :name="f.name" :photo="f.photo" :mood="f.mood" :unread="f.unread" :room="!!f.room" />
      </button>
      <Pop v-if="shown?.id === f.id" align="end" side="bottom" :label="f.name" @close="open = ''">
        <div class="card">
          <Mate class="large" :name="f.name" :photo="f.photo" :mood="f.mood" :room="!!f.room" />
          <h2>{{ f.name }}</h2>
          <p>{{ moodText(f, team.since) }}</p>
          <button class="btn main sq" :disabled="!f.room && (f.mood === 'off' || f.mood === 'busy')" @click="ring(f.id)"><Icon :name="f.room ? 'friend' : 'cam'" :size="19" />{{ f.room ? 'Entrar' : 'Llamar' }}</button>
          <button class="btn sq" @click="(open = ''), openTalk(f.id)"><Icon name="chat" :size="19" />{{ f.unread ? `Escribir (${f.unread} sin leer)` : 'Escribir' }}</button>
          <button class="btn bare" @click="drop(f.id)">{{ dropping ? '¿Seguro? Se borra vuestro chat' : 'Quitar compañero' }}</button>
        </div>
      </Pop>
    </div>

    <button class="more" :class="{ alone: !team.friends.length }" aria-label="Añadir compañero" title="Añadir compañero" @click="add">
      <Icon name="friend" :size="18" /><span v-if="!team.friends.length">Añadir compañero</span>
    </button>

    <div class="spot">
      <button class="bubble" :aria-expanded="open === 'me'" aria-label="Mi foto" title="Tu foto y cómo te ven" @click="toggle('me')"><Mate :name="prefs.name" :photo="mine.photo" :mood="team.mood" /></button>
      <Pop v-if="open === 'me'" align="end" side="bottom" label="Mi foto" @close="open = ''">
        <div class="card">
          <label class="photo" title="Cambiar la foto">
            <Mate class="large" :name="prefs.name" :photo="mine.photo" :mood="team.mood" />
            <input class="sr" type="file" accept="image/*" aria-label="Elegir mi foto" @change="pick" />
          </label>
          <h2>{{ prefs.name || 'Sin nombre' }}</h2>
          <p>Así te ven los demás</p>
          <label class="btn main sq">{{ mine.photo ? 'Cambiar foto' : 'Elegir foto' }}<input class="sr" type="file" accept="image/*" tabindex="-1" @change="pick" /></label>
          <button v-if="mine.photo" class="btn bare" @click="setPhoto(null)">Quitar foto</button>
        </div>
        <button v-if="fresh" class="btn main sq" :disabled="call.phase !== 'out'" @click="update()">Actualizar a la {{ fresh }}</button>
        <div v-if="stays()" class="set">
          <Switch v-model="busy" label="No molestar" note="Te ven en rojo y no te suena ninguna llamada." />
          <Switch v-model="auto" label="Contestar solo" note="Si te llaman, entras directo, con cámara y micro." />
          <Switch v-model="bubbles" label="Burbujas en la pantalla" note="Arrástralas al lado que quieras. Doble clic, y llamas." />
          <Switch v-model="login" label="Abrir al encender el ordenador" note="Sin ventana: solo las burbujas." />
        </div>
      </Pop>
    </div>

    <dialog ref="box" class="ask sq">
      <h2>Añadir compañero</h2>
      <p>Los dos veréis si el otro está con el ordenador, y os llamaréis con doble clic. Hace falta la app en los dos.</p>
      <div class="do">
        <template v-if="own?.on">
          <button class="btn main sq" @click="copyInvite"><Icon :name="done ? 'ok' : 'copy'" :size="19" />{{ done ? 'Copiada. Pásasela' : 'Copiar invitación' }}</button>
          <p class="hint">Vale para una persona y dura siete días.</p>
        </template>
        <p v-else class="hint">Para invitar tú hace falta un link fijo encendido. Si lo tiene la otra persona, que te invite ella.</p>
        <form @submit.prevent="join">
          <input v-model="pasted" class="field sq" aria-label="Invitación" :placeholder="own?.on ? 'O pega la que te han pasado' : 'Pega su invitación'" spellcheck="false" autocomplete="off" />
          <button class="btn sq" :class="{ main: !own?.on }" :disabled="!pasted.trim()">Añadir</button>
        </form>
        <p v-if="wrong" class="wrong" role="alert">{{ wrong }}</p>
        <button class="btn bare" @click="box?.close()">Cerrar</button>
      </div>
    </dialog>
  </div>
</template>

<style scoped>
.mates {
  --face: 28px;
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.spot {
  position: relative;
  flex: none;
}
/* Si no caben, se montan unas sobre otras. */
.friend {
  flex: 0 1 var(--face);
  min-width: 0;
}
.friend:has(+ .more) {
  flex-shrink: 0;
}
.bubble {
  display: block;
  border-radius: 50%;
  transition: scale 0.3s var(--spring);
}
.more {
  display: flex;
  align-items: center;
  flex: none;
  justify-content: center;
  gap: 7px;
  width: 28px;
  height: 28px;
  border-radius: 99px;
  background: var(--s1);
  color: var(--ink2);
}
.alone {
  width: auto;
  height: 32px;
  padding: 0 13px 0 11px;
}
.card {
  --face: 72px;
  --behind: #1c1c1e;
  display: grid;
  justify-items: center;
  padding: 16px 10px 6px;
  text-align: center;
}
.card .large {
  --dot: 15px;
}
.card h2 {
  max-width: 100%;
  margin-top: 12px;
  font-size: 19px;
  overflow-wrap: anywhere;
}
.card p {
  margin: 3px 0 14px;
  color: var(--ink2);
}
.card .btn {
  width: 100%;
  cursor: pointer;
}
.card .btn + .btn:not(.bare) {
  margin-top: 8px;
}
.photo {
  cursor: pointer;
}
.photo:focus-within {
  border-radius: 50%;
  outline: 2px solid var(--ink);
  outline-offset: 4px;
}
.set {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 10px 8px;
  border-top: 1px solid var(--line);
}
.ask form {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 8px;
  margin-top: 6px;
}
.hint {
  padding: 0 4px;
  font-size: 13.5px;
  color: var(--ink3);
  text-wrap: pretty;
}
.wrong {
  padding: 2px 4px;
  font-size: 14px;
  color: #ff9a93;
}
@media (hover: hover) {
  .bubble:hover {
    scale: 1.1;
  }
  .more:hover {
    background: var(--s2);
    color: var(--ink);
  }
}
</style>
