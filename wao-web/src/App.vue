<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, onBeforeUnmount, watch } from 'vue'
import { ConfigProvider, theme as antTheme } from 'ant-design-vue'
import { useTheme } from '@/composables/theme'
import { setWaoTimeIsolated, useWaoTimeGlobal } from '@/composables/waoTimeGlobal'
import { useDataStore } from '@/stores/data'
import { useDailyRitualsStore } from '@/stores/dailyRituals'
import { usePreferenceStore } from '@/stores/preferences'
import { usePresence } from '@/stores/presence'
import { useSessionStore } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import { clearToasts } from '@/composables/toast'
import { RouterView, useRoute, useRouter } from 'vue-router'
import ConversationUrgentAlert from '@/components/chat/ConversationUrgentAlert.vue'
import DailyRitualCapsule from '@/components/overlays/DailyRitualCapsule.vue'
import SpeechReaderMiniBar from '@/components/overlays/SpeechReaderMiniBar.vue'
import WaterRestReminderHost from '@/components/overlays/WaterRestReminderHost.vue'
import DirectMediaFloatingPip from '@/components/chat/media/DirectMediaFloatingPip.vue'
import DirectCallFloatingBanner from '@/components/chat/media/DirectCallFloatingBanner.vue'
import { useWeReadStore } from '@/stores/weread'
import DirectMediaScreenPickerModal from '@/components/chat/media/DirectMediaScreenPickerModal.vue'
import ToastHost from '@/components/ui/ToastHost.vue'
import ConfirmActionHost from '@/components/ui/ConfirmActionHost.vue'
import LookupHost from '@/components/lookup/LookupHost.vue'
import WebScreenshotHost from '@/components/screenshot/WebScreenshotHost.vue'
import SessionRecovery from '@/components/login/SessionRecovery.vue'
import { SESSION_EXPIRED_EVENT } from '@/utils/sessionRecovery'
import { writingJourneyRequested } from '@/composables/writingJourney'
import { createWorkspaceReloader } from '@/utils/workspaceReload'
import { listenLookupOpenPanel } from '@/composables/lookup'
import { bindPageVisibilityPause } from '@/utils/pageVisibilityPause'
const presence = usePresence()
const dailyRituals = useDailyRitualsStore()
let stopPresence: (() => void) | undefined
let stopDailyRituals: (() => void) | undefined
let stopLookupOpenPanel: (() => void) | undefined
let stopVisibilityPause: (() => void) | undefined
const localFiles = !!window.waoLocalFile
const LocalFiles = defineAsyncComponent(() => import('@/components/reader/LocalFiles.vue'))
const FileReferences = defineAsyncComponent(() => import('@/components/reader/FileReferences.vue'))
const WritingEntryTransition = defineAsyncComponent(() => import('@/components/home/WritingEntryTransition.vue'))
const AutoEvolveModal = defineAsyncComponent(() => import('@/components/autoEvolve/AutoEvolveModal.vue'))
const PersonalRecapModal = defineAsyncComponent(() => import('@/components/home/PersonalRecapModal.vue'))
const { effective } = useTheme()
const session = useSessionStore()
const preferences = usePreferenceStore()
const route = useRoute()
const ISOLATED_ROUTE_NAMES = new Set([
  'intro',
  'login',
  'design-reference',
  'feishu-callback',
  'auth-claim',
  'client-download',
  'historical-client-download',
  'desktop-download',
  'file-download',
  'material-share',
  'share-task',
  'share-note',
  'share-drawing',
  'share-doc',
  'share-tianren',
  'desktop-pet',
  'connection-recovery',
])
const isIsolatedRoute = computed(
  () =>
    !session.authed ||
    route?.meta?.public === true ||
    (typeof route?.name === 'string' && ISOLATED_ROUTE_NAMES.has(route.name)),
)
watch(
  isIsolatedRoute,
  (isolated) => {
    setWaoTimeIsolated(isolated)
  },
  { immediate: true },
)
watch(
  () => [route?.path ?? '', isIsolatedRoute.value, route?.name === 'communication-window'] as const,
  ([path, isolated, detachedChat]) => {
    dailyRituals.syncRoute(path, isolated || detachedChat)
  },
  { immediate: true },
)
// 保证 /communication/window 等不挂载 AppLayout 的独立路由也能读取成员偏好。
watch(
  () => [session.authed, session.currentUser.id] as const,
  ([authed, memberId]) => {
    if (!authed || !memberId) return
    preferences.prepareForMember(memberId)
    void preferences.load()
  },
  { immediate: true },
)
const waoTime = useWaoTimeGlobal({ rootHost: true })
const componentTheme = computed(() => ({
  algorithm: effective.value === 'dark' ? antTheme.darkAlgorithm : antTheme.defaultAlgorithm,
  token: {
    colorPrimary: waoTime.globalCyberActive.value
      ? '#5b6ef8'
      : effective.value === 'dark'
        ? '#5365d8'
        : '#4358d6',
  },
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
function openNotes() {
  void router.push('/notes')
}
/** 跨端快捷键直达：进入录音纪要并通知列表刷新、聚焦最新一条。 */
function openVoiceRecordings() {
  void Promise.resolve(router.push({ name: 'voice-recordings' })).then(() => {
    window.dispatchEvent(new CustomEvent('wao-voice-recordings-focus-latest'))
  })
}
/** Mac 原生阅读窗「回书房同步笔记」事件：若当前不在阅读书房则切回并交由书房自动选中刷新。 */
function handleWeReadFocusNotes(event: Event) {
  const detail = (event as CustomEvent<{ bookId?: string }>).detail
  const bookId = typeof detail?.bookId === 'string' ? detail.bookId.trim() : ''
  useWeReadStore().requestFocusNotes(bookId)
  if (route?.name !== 'reading') {
    void router.push({ name: 'reading' })
  }
}
function openLookupPanel(payload: { text: string }) {
  const trimmed = payload.text.trim()
  const target = trimmed ? { path: '/lookup', query: { q: trimmed } } : { path: '/lookup' }
  void Promise.resolve(router.push(target)).then(() => {
    if (trimmed) {
      window.dispatchEvent(new CustomEvent('wao-lookup-locate', { detail: { text: trimmed } }))
    }
  })
}
function recoverSession() {
  useSessionStore().requireRecovery()
}
onMounted(() => {
  stopVisibilityPause = bindPageVisibilityPause()
  stopPresence = presence.start()
  stopDailyRituals = dailyRituals.startRuntimeListeners()
  stopLookupOpenPanel = listenLookupOpenPanel(openLookupPanel)
  window.waoDesktop?.bindUpdateGuard?.(
    createWorkspaceReloader({ ...saveOptions, saveOnly: true, bestEffort: true }),
    () => useDataStore().inspectUnsavedForUpgrade?.() ?? { docs: [], tasks: [] },
  )
  window.addEventListener(SESSION_EXPIRED_EVENT, recoverSession)
  window.addEventListener('wao-workspace-reload', reloadWorkspace)
  window.addEventListener('wao-open-chat', openChat)
  window.addEventListener('wao-open-notes', openNotes)
  window.addEventListener('wao-open-voice-recordings', openVoiceRecordings)
  window.addEventListener('wao-weread-focus-notes', handleWeReadFocusNotes)
  window.addEventListener('wao-open-task', openTask)
  window.addEventListener('storage', legacyPetOpen)
})
onBeforeUnmount(() => {
  stopVisibilityPause?.()
  stopPresence?.()
  stopDailyRituals?.()
  stopLookupOpenPanel?.()
  window.waoDesktop?.bindUpdateGuard?.()
  window.removeEventListener(SESSION_EXPIRED_EVENT, recoverSession)
  window.removeEventListener('wao-workspace-reload', reloadWorkspace)
  window.removeEventListener('wao-open-chat', openChat)
  window.removeEventListener('wao-open-notes', openNotes)
  window.removeEventListener('wao-open-voice-recordings', openVoiceRecordings)
  window.removeEventListener('wao-weread-focus-notes', handleWeReadFocusNotes)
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
    <ToastHost />
    <ConfirmActionHost />
    <WebScreenshotHost />
    <LookupHost v-if="useSessionStore().readOwner" :key="useSessionStore().readOwner" />
    <ConversationUrgentAlert />
    <DailyRitualCapsule
      v-if="useSessionStore().readOwner && !isIsolatedRoute && route?.name !== 'communication-window'"
    />
    <SpeechReaderMiniBar
      v-if="useSessionStore().readOwner && !isIsolatedRoute && route?.name !== 'communication-window'"
    />
    <WaterRestReminderHost v-if="useSessionStore().readOwner && !isIsolatedRoute" />
    <template v-if="useSessionStore().readOwner && !isIsolatedRoute">
      <DirectCallFloatingBanner />
      <DirectMediaFloatingPip />
      <DirectMediaScreenPickerModal />
      <AutoEvolveModal />
      <PersonalRecapModal />
    </template>
    <WritingEntryTransition v-if="writingJourneyRequested" :journey="writingJourneyRequested" />
    <div v-if="waoTime.entryAuraActive.value" class="wao-time-entry-aura" aria-hidden="true" />
  </ConfigProvider>
</template>

<style scoped>
.wao-time-entry-aura {
  position: fixed;
  inset: 0;
  z-index: 4000;
  pointer-events: none;
  box-shadow: var(--wao-cyber-entry-aura);
  animation: waoTimeEntryAura 1.2s ease-out forwards;
}
@keyframes waoTimeEntryAura {
  0% {
    opacity: 0;
  }
  28% {
    opacity: 1;
  }
  100% {
    opacity: 0;
  }
}
@media (prefers-reduced-motion: reduce) {
  .wao-time-entry-aura {
    display: none;
  }
}
</style>
