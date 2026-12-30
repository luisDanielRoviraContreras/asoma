<script setup lang="ts">
import { computed } from 'vue'
import { call } from '../lib/call'
import { open } from '../lib/desk'
import { stuff } from '../lib/files'
import { film, isFilm, openFilm } from '../lib/film'
import type { Line } from '../lib/protocol'
import { useCopy } from '../lib/share'
import { onlyEmoji, onlyLink, pieces } from '../lib/text'
import Face from './Face.vue'
import Icon from './Icon.vue'
import Sent from './Sent.vue'

/** Un mensaje. `first` y `last`, dentro de los seguidos de la misma persona; `named`, si hay que decir de quién es. */
const { line } = defineProps<{ line: Line; hour: string; mine: boolean; first: boolean; last: boolean; named: boolean; fresh: boolean }>()

const link = computed(() => onlyLink(line.text))
const big = computed(() => onlyEmoji(line.text))
const { done, take } = useCopy(() => line.text)
</script>

<template>
  <li class="said" :class="{ mine, first, last, fresh }">
    <small v-if="first" :class="{ sr: mine || !named }">{{ mine ? 'Tú' : line.name }}</small>
    <div class="row">
      <Face v-if="!mine" :name="line.name" :photo="call.others.find(o => o.id === line.from)?.photo" :class="{ gone: !last }" />
      <div v-if="line.file && isFilm(line.file)" class="movie">
        <Sent :line :mine />
        <button v-if="stuff(line.file).state === 'here' && film.id !== line.file.id" class="btn sq" @click="openFilm(line.file)"><Icon name="play" :size="16" />Ver juntos</button>
      </div>
      <Sent v-else-if="line.file" :line :mine />
      <a v-else-if="link" class="bubble card sq" :href="link.href" :title="hour" @click.prevent="open(link.href)">
        <span class="disc sq"><Icon name="link" :size="19" /></span>
        <span class="site">
          <b>{{ link.site }}</b>
          <span>{{ link.rest || 'Abrir link' }}</span>
        </span>
        <Icon name="away" :size="17" />
      </a>
      <p v-else-if="big" class="big" :title="hour">{{ line.text }}</p>
      <p v-else class="bubble sq" :title="hour">
        <template v-for="(p, i) in pieces(line.text)" :key="i"
          ><a v-if="p.url" :href="p.t" @click.prevent="open(p.t)">{{ p.t }}</a
          ><template v-else>{{ p.t }}</template></template
        >
      </p>
      <button v-if="!line.file" class="copy" :class="{ done }" aria-label="Copiar mensaje" @click="take"><Icon :name="done ? 'ok' : 'copy'" :size="16" /></button>
    </div>
  </li>
</template>

<style scoped>
.said {
  --big: calc(18px * var(--round));
  --tight: calc(8px * var(--round));
  margin-top: 3px;
}
.first {
  margin-top: 14px;
}
small {
  display: block;
  padding: 0 0 4px 49px;
  font-size: 12.5px;
  color: var(--ink3);
}
.row {
  display: flex;
  align-items: flex-end;
  gap: 8px;
}
.mine .row {
  flex-direction: row-reverse;
}
.row :deep(.face) {
  --face: 28px;
}
.gone {
  visibility: hidden;
}

/* La esquina de abajo apunta a quien habla. Las de en medio se aprietan: van juntos. */
.bubble {
  min-width: 0;
  padding: 9px 13px;
  border-radius: var(--big) var(--big) var(--big) var(--tight);
  background: #27272c;
  line-height: 1.4;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  text-wrap: pretty;
}
.said:not(.first) .bubble {
  border-top-left-radius: var(--tight);
}
.mine .bubble {
  border-radius: var(--big) var(--big) var(--tight) var(--big);
  background: var(--ink);
  color: var(--bg);
}
.mine:not(.first) .bubble {
  border-top-right-radius: var(--tight);
}
p {
  user-select: text;
  -webkit-user-select: text;
}
p a {
  color: inherit;
  text-underline-offset: 2px;
}
.big {
  font-size: 44px;
  line-height: 1.2;
}

.movie {
  display: grid;
  gap: 4px;
  min-width: 0;
}
.movie .btn {
  min-height: 40px;
  font-size: 14px;
}

/* Un link solo: a dónde lleva, de un vistazo. */
.card {
  display: flex;
  align-items: center;
  gap: 11px;
  width: 262px;
  padding: 9px 14px 9px 9px;
  color: inherit;
  text-decoration: none;
  white-space: nowrap;
  transition: background 0.16s;
}
.disc {
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  flex: none;
  border-radius: calc(12px * var(--round));
  background: rgb(255 255 255 / 0.1);
}
.site {
  flex: 1;
  display: grid;
  min-width: 0;
  line-height: 1.32;
}
.site > * {
  overflow: hidden;
  text-overflow: ellipsis;
}
.site b {
  font-weight: 600;
}
.site span {
  font-size: 13px;
  opacity: 0.6;
}
.card > svg {
  opacity: 0.5;
  transition: opacity 0.16s;
}
.mine .disc {
  background: rgb(0 0 0 / 0.07);
}

.copy {
  display: none;
}
@media (hover: hover) {
  .copy {
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    flex: none;
    margin: 0 -2px 5px;
    border-radius: 50%;
    color: var(--ink3);
    opacity: 0;
    transition:
      opacity 0.14s,
      background 0.14s,
      color 0.14s;
  }
  .said:hover .copy,
  .copy:focus-visible,
  .copy.done {
    opacity: 1;
  }
  .copy:hover {
    background: var(--s3);
    color: var(--ink);
  }
  .copy.done {
    color: var(--ink);
  }
  .card:hover {
    background: #303037;
  }
  .card:hover > svg {
    opacity: 1;
  }
  .mine .card:hover {
    background: #e6e6ea;
  }
}
@media (hover: none) {
  .row {
    padding-right: 34px;
  }
  .mine .row {
    padding: 0 0 0 48px;
  }
}

.fresh {
  animation: say 0.42s var(--spring);
  transform-origin: 40px 100%;
}
.fresh.mine {
  transform-origin: 100% 100%;
}
@keyframes say {
  from {
    opacity: 0;
    transform: translateY(12px) scale(0.9);
  }
}
</style>
