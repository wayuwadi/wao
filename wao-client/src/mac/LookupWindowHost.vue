<script setup lang="ts">
import { type Component, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import {
  type LookupInputPayload,
  shouldShowClipboardPrefillNotice,
  syncClipboardNoticeDom,
} from './lookupClipboard'

const props = defineProps<{
  lookupComponent: Component
  read: () => Promise<LookupInputPayload>
  close: () => Promise<void>
  pin: (value: boolean) => Promise<void>
  openPanel?: (text: string, closeSelf: boolean) => Promise<void> | void
  initialPinned?: boolean
}>()

const hostRef = ref<HTMLElement | null>(null)
const innerRef = ref<{ upgradeDraft?: () => string } | null>(null)
const showClipboardNotice = ref(false)
let observer: MutationObserver | null = null
let syncing = false

function syncNotice() {
  if (syncing) return
  syncing = true
  try {
    const root = hostRef.value
    if (showClipboardNotice.value && root && !root.querySelector('.compose')) {
      showClipboardNotice.value = false
    }
    syncClipboardNoticeDom(root, showClipboardNotice.value)
  } finally {
    syncing = false
  }
}

async function readInput(): Promise<LookupInputPayload> {
  const result = await props.read()
  showClipboardNotice.value = shouldShowClipboardPrefillNotice(result)
  await nextTick()
  syncNotice()
  return result
}

onMounted(() => {
  if (hostRef.value && typeof MutationObserver !== 'undefined') {
    observer = new MutationObserver(() => {
      syncNotice()
    })
    observer.observe(hostRef.value, { childList: true, subtree: true })
  }
  syncNotice()
})

onBeforeUnmount(() => {
  observer?.disconnect()
  observer = null
  syncClipboardNoticeDom(hostRef.value, false)
})

defineExpose({
  upgradeDraft: () => innerRef.value?.upgradeDraft?.() ?? '',
})
</script>

<template>
  <div ref="hostRef" class="lookup-window-host">
    <component
      :is="lookupComponent"
      ref="innerRef"
      :read="readInput"
      :close="close"
      :pin="pin"
      :open-panel="openPanel"
      :initial-pinned="initialPinned"
    />
  </div>
</template>

<style scoped>
.lookup-window-host {
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.lookup-window-host :deep(.window) {
  flex: 1;
  min-height: 0;
}
.lookup-window-host :deep([data-wao-clipboard-notice]) {
  margin: 0;
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
}
</style>
