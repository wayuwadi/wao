<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import type { UrgentNotice } from '@/api/conversations'
import { useConversations } from '@/stores/conversations'
import { useSessionStore } from '@/stores/session'
import { desktopHost } from '@/utils/desktopHost'
import { playNotificationSound } from '@/utils/notificationSound'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'

const store = useConversations()
const session = useSessionStore()
const router = useRouter()
const scope = computed(() => session.account?.accountId && session.userId && !session.recoveryRequired
  ? session.account.accountId + ':' + session.userId : '')
const pending = computed(() => scope.value && store.ready ? store.state.urgent ?? [] : [])
const notice = computed(() => pending.value[0])
const inFront = ref(false)
const busy = ref(false)
const issue = ref('')
const deliveredHere = new Set<string>()
const chimedHere = new Set<string>()

function focusChanged() {
  inFront.value = !document.hidden && document.hasFocus()
}

onMounted(() => {
  focusChanged()
  window.addEventListener('focus', focusChanged)
  window.addEventListener('blur', focusChanged)
  document.addEventListener('visibilitychange', focusChanged)
})
onBeforeUnmount(() => {
  window.removeEventListener('focus', focusChanged)
  window.removeEventListener('blur', focusChanged)
  document.removeEventListener('visibilitychange', focusChanged)
})

function target(item: UrgentNotice) {
  const path = router.currentRoute.value.name === 'communication-window' ? '/communication/window' : '/communication'
  return { path, query: { room: item.roomId, message: String(item.seq) } }
}

async function acknowledge(open: boolean) {
  const item = notice.value
  const account = scope.value
  if (!item || busy.value) return
  busy.value = true
  issue.value = ''
  try {
    await store.confirmUrgent(item.roomId, item.seq)
    if (open && account === scope.value) await router.push(target(item))
  } catch {
    if (account === scope.value) issue.value = '确认失败，请重试'
  } finally {
    busy.value = false
  }
}

watch(scope, () => {
  issue.value = ''
  deliveredHere.clear()
  chimedHere.clear()
})
watch([notice, inFront], ([item, foreground]) => {
  if (!item || !scope.value) return
  const id = item.roomId + ':' + item.seq
  if (foreground) {
    if (!chimedHere.has(id)) {
      chimedHere.add(id)
      void playNotificationSound()
    }
    return
  }
  const account = scope.value
  const key = 'wao.im.urgent.' + account
  const deliver = async () => {
    if (scope.value !== account || inFront.value || notice.value?.roomId !== item.roomId
      || notice.value.seq !== item.seq || deliveredHere.has(id)) return
    let sent: string[] = []
    try {
      const value: unknown = JSON.parse(localStorage.getItem(key) || '[]')
      if (Array.isArray(value)) sent = value
    } catch { /* Continue while local storage is unavailable. */ }
    if (sent.includes(id)) return
    const host = desktopHost()
    const title = 'WAO · 加急通知'
    try {
      if (host?.notifyCommunication) await host.notifyCommunication(item.roomId, title)
      else if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        const banner = new Notification(title, { body: '打开 WAO 查看并确认', tag: key, silent: true })
        banner.onclick = () => { window.focus(); void router.push(target(item)); banner.close() }
        void playNotificationSound()
      } else return
    } catch { return }
    if (scope.value !== account) return
    deliveredHere.add(id)
    try { localStorage.setItem(key, JSON.stringify([...sent.slice(-99), id])) } catch { /* In-app confirmation is still available. */ }
  }
  if (navigator.locks) void navigator.locks.request(key, deliver).catch(() => {})
  else void deliver()
}, { flush: 'post' })
</script>

<template>
  <template v-if="notice && inFront">
    <Teleport to="body">
      <div :key="'fx:' + notice.roomId + ':' + notice.seq" class="urgent-screen-fx" aria-hidden="true">
        <div class="urgent-edge-base" />
        <div class="urgent-edge-breath" />
        <div class="urgent-corner-sheen" />
        <div class="urgent-entry-ripple" />
      </div>
    </Teleport>
    <SettingsDialogShell :key="notice.roomId + ':' + notice.seq"
      title="加急通知" icon="ri-alarm-warning-line" width="460px" height="auto" close-disabled
      :description="notice.sender + ' 发来的加急消息' + (notice.roomTitle ? ' · ' + notice.roomTitle : '')">
      <div class="urgent-body">
        <div class="urgent-status">
          <span class="urgent-pulse-dot" aria-hidden="true" />
          <span>待确认加急提醒</span>
        </div>
        <p class="urgent-preview">{{ notice.preview }}</p>
        <p v-if="pending.length > 1" class="urgent-other">另有 {{ pending.length - 1 }} 条待确认</p>
        <p v-if="issue" class="urgent-error" role="alert">{{ issue }}</p>
      </div>
      <template #footer>
        <div class="urgent-actions">
          <WaoButton :disabled="busy" @click="acknowledge(false)">确认收到</WaoButton>
          <WaoButton variant="primary" :disabled="busy" @click="acknowledge(true)">确认并查看消息</WaoButton>
        </div>
      </template>
    </SettingsDialogShell>
  </template>
</template>

<style scoped>
.urgent-screen-fx {
  position: fixed;
  inset: 0;
  z-index: 3001;
  pointer-events: none;
  overflow: hidden;
}
.urgent-edge-base {
  position: absolute;
  inset: 0;
  box-shadow: var(--wao-urgent-aura-shadow);
}
.urgent-edge-breath {
  position: absolute;
  inset: 0;
  box-shadow: var(--wao-urgent-aura-shadow-peak);
  animation: urgentEdgeBreath 3.4s ease-in-out infinite;
}
.urgent-corner-sheen {
  position: absolute;
  inset: -8%;
  background: var(--wao-urgent-sheen-bg);
  animation: urgentSheenDrift 6.8s ease-in-out infinite;
}
.urgent-entry-ripple {
  position: absolute;
  left: 50%;
  top: 50%;
  width: min(62vw, 440px);
  aspect-ratio: 1;
  border-radius: 50%;
  border: 2px solid var(--wao-urgent-ripple-border);
  box-shadow: var(--wao-urgent-ripple-shadow);
  transform: translate(-50%, -50%) scale(0.5);
  opacity: 0;
  animation: urgentRippleOut 1.5s cubic-bezier(0.16, 1, 0.3, 1) 1 forwards;
}
.urgent-body {
  padding: var(--wao-space-3);
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-2);
}
.urgent-status {
  display: inline-flex;
  align-items: center;
  gap: var(--wao-space-1);
  align-self: flex-start;
  padding: 4px 10px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-danger-bg);
  border: 1px solid var(--wao-danger-line);
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-caption);
  font-weight: 600;
}
.urgent-pulse-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--wao-danger);
  animation: urgentDotPulse 2.4s ease-in-out infinite;
}
.urgent-preview {
  margin: 0;
  padding: var(--wao-space-2);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text);
  font-size: var(--wao-font-body);
  line-height: var(--wao-line-body);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: min(260px, 38dvh);
  overflow-y: auto;
}
.urgent-other {
  margin: 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
}
.urgent-error {
  margin: 0;
  padding: var(--wao-space-1) 12px;
  border: 1px solid var(--wao-danger-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-help);
}
.urgent-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: var(--wao-space-1);
}
@keyframes urgentEdgeBreath {
  0%, 100% { opacity: 0.25; }
  50% { opacity: 0.95; }
}
@keyframes urgentSheenDrift {
  0%, 100% { opacity: 0.55; transform: scale(1) translate3d(0, 0, 0); }
  50% { opacity: 0.9; transform: scale(1.03) translate3d(1%, -1%, 0); }
}
@keyframes urgentRippleOut {
  0% { opacity: 0.72; transform: translate(-50%, -50%) scale(0.5); }
  100% { opacity: 0; transform: translate(-50%, -50%) scale(1.9); }
}
@keyframes urgentDotPulse {
  0%, 100% { opacity: 0.5; transform: scale(0.92); }
  50% { opacity: 1; transform: scale(1.12); }
}
@media (prefers-reduced-motion: reduce) {
  .urgent-edge-breath,
  .urgent-corner-sheen,
  .urgent-entry-ripple,
  .urgent-pulse-dot {
    animation: none;
  }
  .urgent-entry-ripple {
    display: none;
  }
}
@media (max-width: 650px) {
  .urgent-body {
    padding: var(--wao-space-2);
  }
}
</style>
