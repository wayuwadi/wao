<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, onBeforeUnmount, watch } from 'vue'
import { ConfigProvider, theme as antTheme } from 'ant-design-vue'
import { useTheme } from '@/composables/theme'
import { useDataStore } from '@/stores/data'
import { useRoomCall } from '@/stores/roomCall'
import { usePresence } from '@/stores/presence'
import { useSessionStore } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import { clearToasts } from '@/composables/toast'
import { RouterView, useRouter } from 'vue-router'
import ConversationUrgentAlert from '@/components/chat/ConversationUrgentAlert.vue'
import ToastHost from '@/components/ui/ToastHost.vue'
import LookupHost from '@/components/lookup/LookupHost.vue'
import WebScreenshotHost from '@/components/screenshot/WebScreenshotHost.vue'
import SessionRecovery from '@/components/login/SessionRecovery.vue'
import { SESSION_EXPIRED_EVENT } from '@/utils/sessionRecovery'
import { restJourneyRequested } from '@/composables/restJourney'
import RestEntryTransition from '@/components/relax/RestEntryTransition.vue'
import { writingJourneyRequested } from '@/composables/writingJourney'
import WritingEntryTransition from '@/components/home/WritingEntryTransition.vue'
import { createWorkspaceReloader } from '@/utils/workspaceReload'
const calls = useRoomCall()
const RoomCall = defineAsyncComponent(() => import('@/components/chat/RoomCall.vue'))
const presence = usePresence()
let stopPresence: (() => void) | undefined
const localFiles = !!window.waoLocalFile
const LocalFiles = defineAsyncComponent(() => import('@/components/reader/LocalFiles.vue'))
const FileReferences = defineAsyncComponent(() => import('@/components/reader/FileReferences.vue'))
const { effective } = useTheme()
const componentTheme = computed(() => ({
  algorithm: effective.value === 'dark' ? antTheme.darkAlgorithm : antTheme.defaultAlgorithm,
  token: { colorPrimary: effective.value === 'dark' ? '#5365d8' : '#4358d6' },
}))
watch(() => useSessionStore().userId, clearToasts, { flush: 'sync' })
const saveOptions = {
  flush: () => useDataStore().flushWorkspace(),
  member: () => useSessionStore().userId,
}
const reloadWorkspace = createWorkspaceReloader(saveOptions)
function openTask(event: Event) {
  const id = (event as CustomEvent<unknown>).detail
  if (typeof id === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(id)) useUiStore().openTask(id)
}
const router = useRouter()
function legacyPetOpen(event: StorageEvent) {
  if (event.key !== 'wao-desktop-open-request' || !event.newValue) return
  try {
    const request = JSON.parse(event.newValue)
    if (request.member !== useSessionStore().userId || Math.abs(Date.now() - request.time) > 5000)
      return
    if (request.action === 'open-chat') openChat()
    else if (/^task\/[A-Za-z0-9_-]{1,100}$/.test(request.action))
      useUiStore().openTask(request.action.slice(5))
  } catch {
    /* Ignore malformed signals from old windows. */
  }
}
function openChat() {
  void router.push('/communication')
}
function recoverSession() {
  useSessionStore().requireRecovery()
}
onMounted(() => {
  stopPresence = presence.start()
  window.waoDesktop?.bindUpdateGuard?.(createWorkspaceReloader({ ...saveOptions, saveOnly: true }))
  window.addEventListener(SESSION_EXPIRED_EVENT, recoverSession)
  window.addEventListener('wao-workspace-reload', reloadWorkspace)
  window.addEventListener('wao-open-chat', openChat)
  window.addEventListener('wao-open-task', openTask)
  window.addEventListener('storage', legacyPetOpen)
})
onBeforeUnmount(() => {
  stopPresence?.()
  window.waoDesktop?.bindUpdateGuard?.()
  window.removeEventListener(SESSION_EXPIRED_EVENT, recoverSession)
  window.removeEventListener('wao-workspace-reload', reloadWorkspace)
  window.removeEventListener('wao-open-chat', openChat)
  window.removeEventListener('wao-open-task', openTask)
  window.removeEventListener('storage', legacyPetOpen)
})
</script>

<template>
  <ConfigProvider :theme="componentTheme">
    <RouterView />
    <SessionRecovery v-if="useSessionStore().recoveryRequired" />
    <template v-if="useSessionStore().readOwner">
      <LocalFiles v-if="localFiles" :key="useSessionStore().readOwner" />
      <FileReferences :key="useSessionStore().readOwner + '-refs'" />
    </template>
    <RoomCall v-if="calls.active" v-bind="calls.active" v-model:mini="calls.mini" @close="calls.close" />
    <ToastHost />
    <WebScreenshotHost />
    <LookupHost v-if="useSessionStore().readOwner" :key="useSessionStore().readOwner" />
    <ConversationUrgentAlert />
    <RestEntryTransition v-if="restJourneyRequested" />
    <WritingEntryTransition v-if="writingJourneyRequested" :journey="writingJourneyRequested" />
  </ConfigProvider>
</template>
