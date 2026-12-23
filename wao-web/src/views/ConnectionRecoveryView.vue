<script setup lang="ts">
import { offlineDrawingOwner } from '@/utils/drawingWorkspace'
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useSessionStore } from '@/stores/session'
import WaoButton from '@/components/ui/WaoButton.vue'
const route = useRoute()
const router = useRouter()
const session = useSessionStore()
const retrying = ref(false)
const target = computed(() => {
  const value = route.query.redirect
  return typeof value === 'string' && value.startsWith('/') && !value.startsWith('//')
    && !value.startsWith('/connection-recovery') ? value : '/'
})
const OfflineDrawings = defineAsyncComponent(() => import('@/components/drawings/OfflineDrawings.vue'))
const offlineTarget = computed(() => {
  const url = new URL(target.value, location.origin)
  return url.pathname === '/drawings' && session.connectionRetryable && offlineDrawingOwner() ? url : null
})
const pauses = [1500, 5000, 15000, 30000]
let attempt = 0
let timer: ReturnType<typeof setTimeout>
let active = true
function schedule() {
  clearTimeout(timer)
  if (active && session.connectionRetryable && !document.hidden && navigator.onLine !== false) {
    timer = setTimeout(reconnect, pauses[Math.min(attempt++, pauses.length - 1)])
  }
}
function resume() {
  if (session.connectionRetryable && !document.hidden && navigator.onLine !== false) { attempt = 0; void reconnect() }
}
onMounted(() => {
  if (offlineTarget.value) return
  window.addEventListener('online', resume)
  document.addEventListener('visibilitychange', resume)
  schedule()
})
onBeforeUnmount(() => {
  active = false
  clearTimeout(timer)
  window.removeEventListener('online', resume)
  document.removeEventListener('visibilitychange', resume)
})
async function reconnect() {
  if (retrying.value) return
  retrying.value = true
  clearTimeout(timer)
  try {
    await session.initialize()
    if (active && !session.connectionError) await router.replace(target.value)
    else schedule()
  } finally {
    retrying.value = false
  }
}
</script>

<template>
  <OfflineDrawings v-if="offlineTarget" :requested="offlineTarget.searchParams.get('drawing') ?? undefined" />
  <main v-else class="connection-page">
    <section aria-labelledby="connection-heading">
      <h1 id="connection-heading">暂时无法连接 WAO</h1>
      <p>还无法确认登录状态，不代表你已经退出登录。请检查网络后重试，连接恢复后会继续打开原页面。</p>
      <p v-if="session.connectionError" class="error" role="alert">{{ session.connectionError }}</p>
      <WaoButton variant="primary" :loading="retrying" :disabled="retrying" @click="reconnect">
        {{ retrying ? '正在重新连接…' : '重新连接' }}
      </WaoButton>
      <p v-if="retrying" role="status">正在确认登录状态，请稍候。</p>
    </section>
  </main>
</template>

<style scoped>
.connection-page { min-height: 100dvh; display: grid; place-items: center; padding: var(--wao-space-3); background: var(--wao-bg-page); color: var(--wao-text); }
section { width: min(100%, 480px); padding: 28px; border: 1px solid var(--wao-line); border-radius: var(--wao-radius-card); background: var(--wao-bg-card); }
h1 { font-size: var(--wao-font-title); font-weight: var(--wao-weight-heading); line-height: var(--wao-line-heading); margin: 0 0 var(--wao-space-2); color: var(--wao-text); }
p { line-height: var(--wao-line-body); font-size: var(--wao-font-body); color: var(--wao-text-3); overflow-wrap: anywhere; }
.error { color: var(--wao-danger-strong); }
</style>
