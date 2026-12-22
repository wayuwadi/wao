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
import {
  EMPTY_DRAWIO_XML,
  isDrawioSceneJson,
  isSafePngDataUrl,
  parseDrawioEnvelope,
  svgToSafeDataUri,
} from '@/utils/drawioScene'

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
const activeDrawio = ref<{ title: string; xml: string; previewUrl: string } | null>(null)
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
  activeDrawio.value = null
  titles.value = {}
  active.value = ''
  status.value = '请联网登录后打开草图。'
}
function identityChanged() { if (!authorized()) conceal() }

function downloadOfflineDrawio() {
  if (!activeDrawio.value) return
  const safeName = (activeDrawio.value.title || '草图').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim() || '草图'
  const blob = new Blob([activeDrawio.value.xml], { type: 'application/xml;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `${safeName}.drawio`
  document.body.appendChild(anchor)
  try {
    anchor.click()
  } finally {
    anchor.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
}

async function show(id: string) {
  if (!owner || !ids.includes(id) || !authorized()) return
  const token = ++generation
  try {
    const [snapshot, draft] = await Promise.all([readDrawingSnapshot(scope, id), readDrawingDraft(owner[1], id)])
    if (disposed || token !== generation || !authorized()) return
    if (!snapshot) { status.value = '这张草图尚未保存到本机。'; return }
    const rawScene = draft?.sceneJson ?? snapshot.sceneJson
    flush()
    active.value = id
    workspace?.write(ids, id)
    if (location.pathname === '/drawings') {
      const url = new URL(location.href)
      url.searchParams.set('drawing', id)
      history.replaceState(history.state, '', url)
    }
    status.value = draft ? '本机草稿 · 联网后自动同步' : '离线查看 · 已保存到本机'

    if (isDrawioSceneJson(rawScene)) {
      disposeZoom?.()
      disposeZoom = undefined
      root?.unmount()
      root = undefined
      const envelope = parseDrawioEnvelope(rawScene)
      const svgUri = envelope?.previewSvg ? svgToSafeDataUri(envelope.previewSvg) : ''
      const previewUrl = svgUri || (envelope?.previewPng && isSafePngDataUrl(envelope.previewPng) ? envelope.previewPng : '')
      activeDrawio.value = {
        title: snapshot.title || titles.value[id] || '草图',
        xml: envelope?.xml ?? EMPTY_DRAWIO_XML,
        previewUrl,
      }
      return
    }

    activeDrawio.value = null
    await nextTick()
    if (disposed || token !== generation || !host.value) return
    const scene: ExcalidrawInitialDataState = JSON.parse(rawScene)
    viewport = drawingViewport(JSON.stringify([...owner, id]))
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
    </nav><div class="header-right"><button v-if="activeDrawio" type="button" @click="downloadOfflineDrawio">导出 .drawio</button><span role="status">{{ status }}</span></div></header>
    <div v-if="activeDrawio" class="offline-drawio-view" aria-label="Draw.io 离线预览">
      <img v-if="activeDrawio.previewUrl" class="offline-drawio-img" :src="activeDrawio.previewUrl" :alt="activeDrawio.title" draggable="false" />
      <div v-else class="offline-drawio-empty" role="status">
        <p>该 Draw.io 画板暂无本地预览图，但完整 XML 数据已缓存。</p>
        <button type="button" @click="downloadOfflineDrawio">导出 .drawio 源文件</button>
      </div>
    </div>
    <div v-show="!activeDrawio" ref="host" class="offline-canvas"></div>
  </main>
</template>
<style scoped>
.offline-workspace { height: 100dvh; display: flex; flex-direction: column; background: var(--wao-bg-page); color: var(--wao-text); font-family: system-ui, sans-serif; }
header, nav, .header-right { display: flex; align-items: center; gap: 8px; }
header { justify-content: space-between; padding: 8px 12px; border-bottom: 1px solid var(--wao-line); flex-wrap: wrap; }
nav { max-width: 100%; overflow: auto; }
button { color: inherit; font: inherit; padding: 6px 12px; white-space: nowrap; background: transparent; border: 1px solid var(--wao-line); border-radius: var(--wao-radius-control); cursor: pointer; }
button[aria-current] { color: var(--wao-primary); background: var(--wao-primary-soft); }
header span { color: var(--wao-text-weak); }
.offline-canvas { flex: 1; min-height: 0; }
.offline-drawio-view { flex: 1; min-height: 0; display: grid; place-items: center; padding: var(--wao-space-2); background: var(--wao-bg-sub); overflow: auto; }
.offline-drawio-img { display: block; max-width: 100%; max-height: 100%; object-fit: contain; }
.offline-drawio-empty { display: flex; flex-direction: column; align-items: center; gap: var(--wao-space-1); color: var(--wao-text-3); font-size: var(--wao-font-help); }
.offline-drawio-empty p { margin: 0; }
</style>
