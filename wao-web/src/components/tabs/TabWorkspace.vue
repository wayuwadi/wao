<script setup lang="ts">
import {
  computed,
  markRaw,
  onBeforeUnmount,
  shallowReactive,
  watch,
} from 'vue'
import {
  loadRouteLocation,
  useRoute,
  useRouter,
  type RouteLocationNormalizedLoaded,
} from 'vue-router'
import { drawingWorkspace } from '@/utils/drawingWorkspace'
import { tabFromRoute } from '@/config/nav'
import { useTabsStore } from '@/stores/tabs'
import { useSessionStore } from '@/stores/session'
import { useDrawingWindow } from '@/stores/drawingWindow'
import { useFloatingTabsStore } from '@/stores/floatingTabs'
import WaoButton from '@/components/ui/WaoButton.vue'
import TabPage from './TabPage.vue'
import TabWindow from './TabWindow.vue'

const route = useRoute()
const router = useRouter()
const tabs = useTabsStore()
const session = useSessionStore()
const windows = useFloatingTabsStore()
const drawings = useDrawingWindow()
onBeforeUnmount(() => {
  windows.keys = []
  windows.front = ''
})
const pages = shallowReactive(new Map<string, RouteLocationNormalizedLoaded>())
const retained = new Set<string>()
const errors = shallowReactive(new Map<string, string>())
const active = computed(() => tabFromRoute(route)?.key || route.path)
function snapshot(location: RouteLocationNormalizedLoaded) {
  return markRaw({ ...location })
}
watch(
  () => route.fullPath,
  () => {
    if (!windows.keys.includes(active.value) || !pages.has(active.value))
      pages.set(active.value, snapshot(route))
    if (
      active.value.startsWith('kb:') ||
      active.value === 'knowledge' ||
      active.value === 'notes' ||
      active.value === 'drawings' ||
      active.value === 'communication'
    ) retained.add(active.value)
    for (const key of pages.keys()) {
      if (key !== active.value && !retained.has(key) && !windows.keys.includes(key))
        pages.delete(key)
    }
  },
  { immediate: true, flush: 'sync' },
)

// After refreshing another module, prepare the last open drawing while the
// user works there. A concurrent navigation always owns the newer route snapshot.
watch(
  [() => session.account?.accountId, () => session.userId, () => tabs.tabs.some(tab => tab.key === 'drawings')],
  async ([account, member, opened], _, onCleanup) => {
    if (!opened || !member || pages.has('drawings') || !drawingWorkspace(account, member).read().active) return
    let cancelled = false
    onCleanup(() => { cancelled = true })
    try {
      const location = await loadRouteLocation(router.resolve('/drawings'))
      if (!cancelled && !pages.has('drawings')) {
        retained.add('drawings')
        pages.set('drawings', snapshot(location))
      }
    } catch { /* The regular navigation can retry loading the route. */ }
  },
  { immediate: true },
)

async function loadPage(key: string) {
  const tab = tabs.tabs.find((item) => item.key === key)
  if (!tab) return
  errors.delete(key)
  try {
    const location = await loadRouteLocation(router.resolve(tab.path))
    if (windows.keys.includes(key)) pages.set(key, snapshot(location))
  } catch {
    errors.set(key, '页面加载失败，请重试')
  }
}
watch(
  () => [...windows.keys],
  async (keys) => {
    for (const key of keys) {
      retained.add(key)
      if (!pages.has(key)) void loadPage(key)
    }
    if (keys.includes(active.value)) {
      const next = tabs.tabs.find((tab) => !keys.includes(tab.key))
      if (next) await router.push(next.path)
    }
  },
)
watch(
  () => tabs.tabs.map((tab) => tab.key),
  (keys) => {
    for (const key of new Set([...pages.keys(), ...windows.keys])) {
      if (!keys.includes(key)) {
        pages.delete(key)
        retained.delete(key)
        errors.delete(key)
        windows.dock(key)
      }
    }
  },
)
watch(() => drawings.detached, detached => {
  if (!detached) return
  // The independent editor may switch files. Drop a stale deep link before remounting.
  const tab = tabs.tabs.find(item => item.key === 'drawings')
  if (tab) tab.path = '/drawings'
  if (pages.has('drawings')) pages.set('drawings', snapshot({ ...pages.get('drawings')!, fullPath: '/drawings', query: {} }))
  if (active.value === 'drawings') {
    const next = tabs.tabs.find(item => item.key !== 'drawings' && !windows.keys.includes(item.key))
    if (next) void router.push(next.path)
  }
})
watch(() => route.fullPath, () => {
  if (!drawings.detached || active.value !== 'drawings') return
  const id = route.query.drawing
  void drawings.show({ type: 'show', drawing: typeof id === 'string' ? id : undefined })
  if (id) void router.replace('/drawings')
})
async function dock(key: string) {
  const location = pages.get(key)
  const tab = tabs.tabs.find((item) => item.key === key)
  if (!tab) return
  const failure = await router.push(location?.fullPath || tab.path)
  if (!failure || router.currentRoute.value.fullPath === location?.fullPath) windows.dock(key)
}
const entries = computed(() => [...new Set([...pages.keys(), ...windows.keys])])
function rememberLocation(key: string, location: RouteLocationNormalizedLoaded) {
  pages.set(key, snapshot(location))
  const tab = tabs.tabs.find((item) => item.key === key)
  if (tab) tab.path = location.fullPath
}
</script>

<template>
  <TabWindow
    v-for="key in entries"
    :key="
      key === 'drawings' || key === 'communication' || key === 'knowledge' || key === 'notes'
        ? JSON.stringify([key, session.account?.accountId, session.userId])
        : key
    "
    :page-key="key"
    :label="tabs.tabs.find((tab) => tab.key === key)?.label || '页面'"
    :floating="windows.keys.includes(key)"
    :visible="key === active || windows.keys.includes(key)"
    @dock="dock(key)"
  >
    <div v-if="key === 'drawings' && drawings.detached" class="drawing-window-actions">
      <p>草图已在独立窗口打开</p>
      <WaoButton @click="drawings.show()">显示独立窗口</WaoButton>
      <WaoButton @click="drawings.show({ type: 'close' })">收回主窗口</WaoButton>
    </div>
    <TabPage
      v-else-if="pages.has(key)"
      :page-key="key"
      :location="pages.get(key)!"
      :floating="windows.keys.includes(key)"
      @navigate="rememberLocation(key, $event)"
    />
    <div v-else-if="errors.has(key)" role="alert">
      {{ errors.get(key) }} <button @click="loadPage(key)">重试</button>
    </div>
    <div v-else aria-busy="true"></div>
  </TabWindow>
  <p v-if="windows.keys.includes(active)">
    此页面已在悬浮窗口打开。<button @click="dock(active)">收回主窗口</button>
  </p>
</template>

<style scoped>
.drawing-window-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: var(--wao-space-2);
  padding: var(--wao-space-3);
}
</style>
