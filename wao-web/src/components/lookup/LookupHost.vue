<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, shallowRef, watch, nextTick } from 'vue'
import { useRoute } from 'vue-router'
import { useSessionStore } from '@/stores/session'
import { readLookupSelection, shortEnglish, type LookupInput } from '@/composables/lookup'
import LookupCard from './LookupCard.vue'

const route = useRoute()
const key = 'wao-lookup-disclosure:' + useSessionStore().readOwner
const accepted = ref(false)
try {
  accepted.value = localStorage.getItem(key) === '1'
} catch {
  /* ask again */
}
function accept() {
  accepted.value = true
  try {
    localStorage.setItem(key, '1')
  } catch {
    /* this session only */
  }
}
const host = ref<HTMLElement>()
const input = shallowRef<LookupInput>()
const active = ref(false),
  pinned = ref(false),
  generation = ref(0)
const position = ref({ left: '0px', top: '0px' })
let observer: ResizeObserver | undefined
function place() {
  const node = host.value
  if (!node) return
  const { width, height } = node.getBoundingClientRect()
  const anchor = input.value?.anchor
  const middle = anchor ? anchor.left + anchor.width / 2 : innerWidth / 2
  let y = anchor ? anchor.bottom + 8 : (innerHeight - height) / 2
  if (anchor && y + height > innerHeight - 12) y = anchor.top - height - 8
  if (innerWidth < 560 && active.value) y = innerHeight - height - 12
  position.value = {
    top: Math.max(12, Math.min(y, innerHeight - height - 12)) + 'px',
    left: Math.max(12, Math.min(middle - width / 2, innerWidth - width - 12)) + 'px',
  }
}
watch(host, (el) => {
  observer?.disconnect()
  if (el && typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(place)
    observer.observe(el)
  }
})
function close() {
  input.value = undefined
  active.value = pinned.value = false
}
watch(() => route.fullPath, close)
function open(value: LookupInput, query: boolean) {
  if (route.path.startsWith('/vault') || !value?.text.trim()) return
  generation.value++
  active.value = query
  input.value = value
  void nextTick(place)
}
function explicit(e: Event) {
  open((e as CustomEvent<LookupInput>).detail, true)
}
function outside(e: Event) {
  if (pinned.value || host.value?.contains(e.target as Node)) return
  close()
}
function selected(e: Event) {
  if (
    pinned.value ||
    host.value?.contains(e.target as Node) ||
    (e instanceof MouseEvent && e.button !== 0)
  )
    return
  const value = readLookupSelection()
  if (value) open(value, false)
}
function escape(e: KeyboardEvent) {
  if (e.key === 'Escape' && input.value && !e.isComposing) {
    e.stopPropagation()
    e.preventDefault()
    close()
  }
}
function keyboard(e: KeyboardEvent) {
  if (!e.isComposing && e.shiftKey && e.key.startsWith('Arrow')) selected(e)
}
onMounted(() => {
  window.addEventListener('wao-lookup', explicit)
  document.addEventListener('pointerdown', outside, true)
  document.addEventListener('mouseup', selected)
  document.addEventListener('keydown', escape, true)
  document.addEventListener('keyup', keyboard, true)
  document.addEventListener('scroll', outside, true)
  window.addEventListener('resize', place)
})
onBeforeUnmount(() => {
  observer?.disconnect()
  window.removeEventListener('wao-lookup', explicit)
  document.removeEventListener('pointerdown', outside, true)
  document.removeEventListener('mouseup', selected)
  document.removeEventListener('keydown', escape, true)
  document.removeEventListener('keyup', keyboard, true)
  document.removeEventListener('scroll', outside, true)
  window.removeEventListener('resize', place)
})
</script>
<template>
  <Teleport to="body">
    <div v-if="input" ref="host" class="lookup-host" :class="{ active }" :style="position">
      <LookupCard
        v-if="active"
        :key="generation"
        :input="input"
        :confirm="!accepted"
        :pinned="pinned"
        @pin="pinned = !pinned"
        @accept="accept"
        @close="close"
      />
      <button v-else class="lookup-trigger" @mousedown.prevent @click="open(input, true)">
        <i class="ri-translate-2" /> {{ shortEnglish(input.text) ? '查词' : '翻译' }}
      </button>
    </div>
  </Teleport>
</template>
<style scoped>
.lookup-host {
  position: fixed;
  z-index: 3100;
  border-radius: var(--wao-radius-card);
  border: 1px solid var(--wao-line-control);
  background: var(--wao-bg-card);
  box-shadow: var(--wao-shadow-pop);
}
.active {
  width: min(410px, calc(100vw - 24px));
  max-height: min(620px, calc(100dvh - 28px));
}
.lookup-trigger {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--wao-primary-text);
  padding: 7px 12px;
  cursor: pointer;
  border: 0;
  background: transparent;
  font: var(--wao-font-body)/1.5 var(--wao-font);
}
</style>
