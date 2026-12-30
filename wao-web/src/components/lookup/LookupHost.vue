<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, shallowRef, watch, nextTick } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useSessionStore } from '@/stores/session'
import {
  isImeComposing,
  isPlainEscape,
  readLookupSelection,
  shortEnglish,
  type LookupInput,
} from '@/composables/lookup'
import { readLookupOptions } from '@/composables/lookupPreferences'
import LookupCard from './LookupCard.vue'

const route = useRoute()
const router = useRouter()
const session = useSessionStore()
const key = () => 'wao-lookup-disclosure:' + session.readOwner
const accepted = ref(false)
try {
  accepted.value = localStorage.getItem(key()) === '1'
} catch {
  /* ask again */
}
function accept() {
  accepted.value = true
  try {
    localStorage.setItem(key(), '1')
  } catch {
    /* this session only */
  }
}
const host = ref<HTMLElement>()
const card = ref<InstanceType<typeof LookupCard>>()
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
  if (route.path === '/lookup' || route.path.startsWith('/vault') || !value?.text.trim()) return
  generation.value++
  active.value = query
  input.value = { ...value, owner: session.readOwner }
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
  if (!readLookupOptions(session.readOwner).toolbar) return
  const value = readLookupSelection()
  if (value) open(value, false)
}
const copyError = ref(false)
async function copySelection() {
  const source = input.value
  if (!source) return
  try {
    await navigator.clipboard.writeText(source.text)
    if (source === input.value) close()
  } catch {
    if (source === input.value) copyError.value = true
  }
}
watch(input, () => {
  copyError.value = false
})
watch(
  () => session.readOwner,
  () => {
    close()
    accepted.value = false
  },
  { flush: 'sync' },
)
function openMainPanel(term: string) {
  const q = term.trim()
  close()
  if (q) {
    void router.push({ path: '/lookup', query: { q } })
    window.dispatchEvent(new CustomEvent('wao-lookup-locate', { detail: { text: q } }))
  } else {
    void router.push('/lookup')
  }
}
function escape(e: KeyboardEvent) {
  if (!input.value || !isPlainEscape(e)) return
  if (typeof document.hasFocus === 'function' && !document.hasFocus()) return
  if (isImeComposing(e) || (active.value && card.value?.isComposingEvent(e))) return
  if (active.value && card.value?.dismissOpenMenu()) {
    e.stopPropagation()
    return
  }
  if (active.value && card.value?.popHistory()) {
    e.preventDefault()
    e.stopPropagation()
    return
  }
  e.stopPropagation()
  e.preventDefault()
  close()
}
function keyboard(e: KeyboardEvent) {
  if (!e.isComposing && e.shiftKey && e.key.startsWith('Arrow')) selected(e)
}
function copied(e: Event) {
  if (!input.value || active.value || pinned.value || host.value?.contains(e.target as Node)) return
  close()
}
onMounted(() => {
  window.addEventListener('wao-lookup', explicit)
  document.addEventListener('pointerdown', outside, true)
  document.addEventListener('mouseup', selected)
  document.addEventListener('copy', copied, true)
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
  document.removeEventListener('copy', copied, true)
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
        ref="card"
        :key="generation"
        :input="input"
        :confirm="!accepted"
        :pinned="pinned"
        @pin="pinned = !pinned"
        @accept="accept"
        @close="close"
        @open-panel="openMainPanel"
      />
      <div v-else class="selection-bar" role="group" aria-label="划词工具" @mousedown.prevent>
        <i class="ri-book-open-line brand" aria-hidden="true" />
        <button class="lookup-trigger" @click="open(input, true)">
          <i class="ri-translate" />{{ shortEnglish(input.text) ? '查词' : '翻译' }}
        </button>
        <button @click="open({ ...input, action: 'explain' }, true)">
          <i class="ri-lightbulb-line" />解释
        </button>
        <button title="翻译并保存到我的单词本" @click="open({ ...input, action: 'save' }, true)">
          <i class="ri-bookmark-line" />保存
        </button>
        <button @click="copySelection">
          <i class="ri-file-copy-line" />{{ copyError ? '请手动复制' : '复制' }}
        </button>
      </div>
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
  display: flex;
  flex-direction: column;
  width: min(410px, calc(100vw - 24px));
  max-height: min(620px, calc(100dvh - 28px));
}
.selection-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  padding: 4px;
  max-width: calc(100vw - 36px);
}
.brand {
  padding: 0 10px 0 6px;
  color: var(--wao-primary-text);
  border-right: 1px solid var(--wao-line);
  margin-right: 4px;
}
.selection-bar button:hover,
.selection-bar button:focus-visible {
  color: var(--wao-primary-text);
  background: var(--wao-primary-soft);
}
.selection-bar button {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--wao-text);
  padding: 5px 8px;
  border-radius: var(--wao-radius-control);
  cursor: pointer;
  border: 0;
  background: transparent;
  font: var(--wao-font-body)/1.5 var(--wao-font);
}
</style>
