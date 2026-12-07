<script setup lang="ts">
import { installDrawingZoom } from '@/utils/drawingZoom'
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Excalidraw } from '@excalidraw/excalidraw'
import '@excalidraw/excalidraw/index.css'
import type { ExcalidrawInitialDataState } from '@excalidraw/excalidraw/types'
import { drawingWorkspace, offlineDrawingOwner, setOfflineDrawingOwner } from '@/utils/drawingWorkspace'
import { readDrawingDraft, readDrawingSnapshot } from '@/utils/drawingDrafts'
import { drawingViewport } from '@/utils/drawingViewport'

const props = defineProps<{ requested?: string }>()
const owner = offlineDrawingOwner()
const scope = JSON.stringify(owner)
const authorized = () => !!owner && JSON.stringify(offlineDrawingOwner()) === scope
const workspace = owner && drawingWorkspace(...owner)
const restored = workspace?.read()
const ids = restored && !restored.legacy ? restored.ids : []
const titles = ref<Record<string, string>>({})
const active = ref('')
const status = ref('正在读取本机草图…')
const tabs = computed(() => ids.filter(id => titles.value[id]))
const host = ref<HTMLElement>()
let disposeZoom: (() => void) | undefined
let root: Root | undefined
let viewport: ReturnType<typeof drawingViewport> | undefined
let generation = 0
let disposed = false
let probing = false
let timer: ReturnType<typeof setTimeout>
function flush() { viewport?.flush() }
function conceal() {
  disposeZoom?.()
  generation++
  root?.unmount()
  root = undefined
  titles.value = {}
  active.value = ''
  status.value = '请联网登录后打开草图。'
}
function identityChanged() { if (!authorized()) conceal() }

async function show(id: string) {
  if (!owner || !ids.includes(id) || !authorized()) return
  const token = ++generation
  try {
    const [snapshot, draft] = await Promise.all([readDrawingSnapshot(scope, id), readDrawingDraft(owner[1], id)])
    if (disposed || token !== generation || !authorized()) return
    if (!snapshot || !host.value) { status.value = '这张草图尚未保存到本机。'; return }
    const scene: ExcalidrawInitialDataState = JSON.parse(draft?.sceneJson ?? snapshot.sceneJson)
    flush()
    viewport = drawingViewport(JSON.stringify([...owner, id]))
    active.value = id
    workspace?.write(ids, id)
    if (location.pathname === '/drawings') {
      const url = new URL(location.href)
      url.searchParams.set('drawing', id)
      history.replaceState(history.state, '', url)
    }
    status.value = draft ? '本机草稿 · 联网后自动同步' : '离线查看 · 已保存到本机'
    const view = viewport
    root ??= createRoot(host.value)
    root.render(createElement(Excalidraw, {
      excalidrawAPI: api => {
        disposeZoom?.()
        if (host.value) disposeZoom = installDrawingZoom(host.value, api)
      },
      key: id, viewModeEnabled: true, zenModeEnabled: true, langCode: 'zh-CN',
      initialData: { ...scene, scrollToContent: !view.initial, appState: { ...scene.appState, ...view.initial, shouldCacheIgnoreZoom: false } },
      onChange: (_, state) => { if (generation === token && !state.isLoading) view.track(state) },
    }))
  } catch { if (generation === token) status.value = '本机草图暂时无法读取，请联网后重试。' }
}

async function reconnect() {
  if (disposed || probing || document.hidden) return
  probing = true
  try {
    const options = { cache: 'no-store', signal: AbortSignal.timeout(6000) } as const
    const session = await fetch('/api/auth/session', options)
    if (disposed) return
    if (session.status === 401 || session.status === 403) { setOfflineDrawingOwner(); conceal() }
    else {
      if (!session.ok) return
      const account = (await session.json()).data
      if (JSON.stringify([account?.accountId, account?.member?.id]) !== scope) {
        if (authorized()) setOfflineDrawingOwner()
        conceal()
      }
    }
    const url = '/drawings' + (active.value ? '?drawing=' + encodeURIComponent(active.value) : '')
    const response = await fetch(url, options)
    if (response.ok && response.headers.get('content-type')?.includes('text/html') && !disposed) {
      flush()
      location.replace(url)
    }
  } catch { /* continue reading until the origin responds */ }
  finally { probing = false }
}
function poll() {
  void reconnect().finally(() => { if (!disposed) timer = setTimeout(poll, 10000) })
}
onMounted(async () => {
  window.addEventListener('storage', identityChanged)
  window.addEventListener('pagehide', flush)
  window.addEventListener('online', reconnect)
  document.addEventListener('visibilitychange', reconnect)
  poll()
  if (!authorized()) { conceal(); return }
  const rows = await Promise.all(ids.map(id => readDrawingSnapshot(scope, id).then(file => [id, file && (file.title || '草图')] as const).catch(() => [id, undefined] as const)))
  if (disposed || !authorized()) return
  for (const [id, title] of rows) if (title) titles.value[id] = title
  const id = [props.requested, restored?.active, ...tabs.value].find(id => id && titles.value[id])
  if (id) { await nextTick(); await show(id) }
  else status.value = '本机没有已打开的草图，请联网后打开一次。'
})
onBeforeUnmount(() => {
  disposeZoom?.()
  disposed = true
  clearTimeout(timer)
  flush()
  root?.unmount()
  window.removeEventListener('storage', identityChanged)
  window.removeEventListener('pagehide', flush)
  window.removeEventListener('online', reconnect)
  document.removeEventListener('visibilitychange', reconnect)
})
</script>
<template>
  <main class="offline-workspace">
    <header><nav aria-label="已打开的草图">
      <button v-for="id in tabs" :key="id" :aria-current="id === active ? 'page' : undefined" @click="show(id)">{{ titles[id] }}</button>
    </nav><span role="status">{{ status }}</span></header>
    <div ref="host" class="offline-canvas"></div>
  </main>
</template>
<style scoped>
.offline-workspace { height: 100dvh; display: flex; flex-direction: column; background: var(--wao-bg-page); color: var(--wao-text); font-family: system-ui, sans-serif; }
header, nav { display: flex; align-items: center; gap: 8px; }
header { justify-content: space-between; padding: 8px 12px; border-bottom: 1px solid var(--wao-line); flex-wrap: wrap; }
nav { max-width: 100%; overflow: auto; }
button { color: inherit; font: inherit; padding: 6px 12px; white-space: nowrap; background: transparent; border: 1px solid var(--wao-line); border-radius: var(--wao-radius-control); cursor: pointer; }
button[aria-current] { color: var(--wao-primary); background: var(--wao-primary-soft); }
header span { color: var(--wao-text-weak); }
.offline-canvas { flex: 1; min-height: 0; }
</style>
