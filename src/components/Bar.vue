<script setup lang="ts">
import { computed } from 'vue'
import { call, freeSeats, leave, openChat } from '../lib/call'
import { canShare, flip, media, phone, share, toggleCam, toggleMic, unshare } from '../lib/media'
import { useInvite } from '../lib/share'
import Icon from './Icon.vue'
import Invite from './Invite.vue'
import Key from './Key.vue'
import Options from './Options.vue'
import Voice from './Voice.vue'

const inside = computed(() => call.phase === 'in')
const room = computed(() => inside.value && freeSeats() > 0)
const { free } = useInvite()
</script>

<template>
  <nav class="bar" aria-label="Controles">
    <Key
      :label="media.micOn ? 'Silenciar' : 'Activar micro'"
      hint="M"
      menu-label="Opciones de sonido"
      :pressed="media.micOn"
      :tone="media.micOn ? undefined : 'off'"
      :warn="!!media.micTrouble"
      @press="toggleMic()"
    >
      <Voice />
      <template #menu><Options :show="['mic']" /></template>
    </Key>
    <Key
      :label="media.camOn ? 'Apagar cámara' : 'Encender cámara'"
      hint="V"
      menu-label="Opciones de cámara"
      :pressed="media.camOn"
      :tone="media.camOn ? undefined : 'off'"
      :warn="!!media.camTrouble"
      @press="toggleCam()"
    >
      <Icon :name="media.camOn ? 'cam' : 'cam-off'" />
      <template #menu><Options :show="['cam']" /></template>
    </Key>
    <Key v-if="phone && media.cam && media.cams.length > 1" label="Girar cámara" @press="flip"><Icon name="flip" /></Key>

    <Key
      v-if="inside && canShare"
      class="desk"
      :label="media.screen ? 'Dejar de compartir' : 'Compartir pantalla'"
      hint="S"
      align="center"
      menu-label="Opciones de pantalla"
      :pressed="!!media.screen"
      :tone="media.screen ? 'live' : undefined"
      @press="media.screen ? unshare() : share()"
    >
      <Icon name="screen" />
      <template #menu="{ close }"><Options :show="['screen']" @close="close" /></template>
    </Key>
    <Key v-if="inside" label="Chat" hint="C" :pressed="call.chatOpen" :tone="call.chatOpen ? 'on' : undefined" :badge="call.unread" @press="openChat()">
      <Icon name="chat" />
    </Key>
    <Key v-if="room" class="desk" label="Invitar" :pressed="call.passing" :tone="call.passing ? 'on' : undefined" @press="call.passing = !call.passing">
      <Icon name="invite" />
    </Key>

    <!-- En el teléfono no caben las flechas: todas las opciones van juntas. -->
    <Key class="phone" opens label="Opciones">
      <Icon name="settings" />
      <template #menu>
        <div v-if="room" class="pass">
          <h2>{{ free }}</h2>
          <Invite />
        </div>
        <Options :show="['mic', 'cam']" />
      </template>
    </Key>

    <Key v-if="inside" :label="call.goal?.hostKey && call.others.length > 1 ? 'Terminar para todos' : 'Colgar'" tone="stop" @press="leave">
      <Icon name="phone" class="hang" :size="24" />
    </Key>
  </nav>
</template>

<style scoped>
.bar {
  display: flex;
  justify-content: center;
  gap: 8px;
  padding: 11px 0 calc(11px + env(safe-area-inset-bottom));
}
.hang {
  rotate: 135deg;
}
.pass {
  display: grid;
  gap: 12px;
  padding: 12px;
}
h2 {
  font-size: 16px;
}
.phone {
  display: none;
}
@media (max-width: 640px) {
  .bar {
    gap: 7px;
  }
  .phone {
    display: flex;
  }
  .desk {
    display: none;
  }
}
</style>
