<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import type { UrgentNotice } from '@/api/conversations'
import { useConversations } from '@/stores/conversations'
import { useSessionStore } from '@/stores/session'
import { desktopHost } from '@/utils/desktopHost'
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

async function confirm(open: boolean) {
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
})
watch([notice, inFront], ([item, foreground]) => {
  if (!item || foreground || !scope.value) return
  const account = scope.value
  const key = 'wao.im.urgent.' + account
  const id = item.roomId + ':' + item.seq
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
        const banner = new Notification(title, { body: '打开 WAO 查看并确认', tag: key })
        banner.onclick = () => { window.focus(); void router.push(target(item)); banner.close() }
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
  <SettingsDialogShell v-if="notice && inFront" :key="notice.roomId + ':' + notice.seq"
    title="加急通知" icon="ri-alarm-warning-line" width="460px" height="auto" close-disabled
    :description="notice.sender + ' 发来的加急消息' + (notice.roomTitle ? ' · ' + notice.roomTitle : '')">
    <p class="urgent-preview">{{ notice.preview }}</p>
    <p v-if="pending.length > 1" class="urgent-other">另有 {{ pending.length - 1 }} 条待确认</p>
    <p v-if="issue" role="alert">{{ issue }}</p>
    <template #footer>
      <WaoButton :disabled="busy" @click="confirm(false)">确认收到</WaoButton>
      <WaoButton variant="primary" :disabled="busy" @click="confirm(true)">确认并查看消息</WaoButton>
    </template>
  </SettingsDialogShell>
</template>

<style scoped>
.urgent-preview { white-space: pre-wrap; overflow-wrap: anywhere; }
.urgent-other { color: var(--wao-text-3); font-size: var(--wao-font-help); }
</style>
