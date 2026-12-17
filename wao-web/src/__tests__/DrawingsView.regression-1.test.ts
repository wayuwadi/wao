import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import DrawingsView from '@/views/DrawingsView.vue'
import { ref } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'
import { pageVisibleKey } from '@/composables/pageVisibility'
import {
  deleteDrawing,
  fetchDrawing,
  fetchDrawingGroups,
  fetchDrawingLibrary,
  fetchDrawings,
  fetchDrawingVersions,
  saveDrawing,
  renameDrawing,
  type DrawingFile,
} from '@/api/drawings'
import { type DrawingDraft, acknowledgeDrawingDraft, readDrawingSnapshot, writeDrawingSnapshot, forgetDrawingSnapshot, readDrawingDraft, removeDrawingDraft, writeDrawingDraft } from '@/utils/drawingDrafts'

vi.mock('@/stores/session', () => ({ useSessionStore: () => ({ userId: 'member-a' }) }))
vi.mock('@/api/drawings', () => ({
  createDrawing: vi.fn(),
  fetchDrawingGroups: vi.fn().mockResolvedValue({ groups: [], assignments: [] }),
  createDrawingGroup: vi.fn(), renameDrawingGroup: vi.fn(), moveDrawing: vi.fn(), copyDrawing: vi.fn(), saveDrawingOrder: vi.fn(),
  deleteDrawing: vi.fn(),
  fetchDrawing: vi.fn(),
  fetchDrawings: vi.fn(),
  fetchDrawingLibrary: vi.fn().mockResolvedValue([]),
  fetchDrawingVersions: vi.fn(),
  renameDrawing: vi.fn(),
  restoreDrawingVersion: vi.fn(),
  saveDrawing: vi.fn(),
}))
vi.mock('@/utils/drawingDrafts', () => ({
  acknowledgeDrawingDraft: vi.fn().mockResolvedValue(true),
  readDrawingSnapshot: vi.fn().mockResolvedValue(undefined),
  writeDrawingSnapshot: vi.fn().mockResolvedValue(undefined),
  forgetDrawingSnapshot: vi.fn().mockResolvedValue(undefined),
  readDrawingDraft: vi.fn(),
  removeDrawingDraft: vi.fn().mockResolvedValue(undefined),
  writeDrawingDraft: vi.fn(),
}))
vi.mock('@/components/drawings/DrawingCanvas.vue', () => ({
  default: {
    name: 'DrawingCanvas',
    props: ['sceneJson', 'sceneKey', 'name'],
    emits: ['change', 'ready', 'save'],
    template: '<div class="canvas-stub" />',
  },
}))

const scene = (id: string) => JSON.stringify({ elements: [{ id }], appState: {} })
const file = (id = 'a', patch: Partial<DrawingFile> = {}): DrawingFile => ({
  id,
  title: `草图 ${id}`,
  sceneJson: scene(id),
  revision: 1,
  createdAt: '2026-10-01',
  updatedAt: '2026-10-01',
  ...patch,
})
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}
const wrappers: ReturnType<typeof mount>[] = []
async function open() {
  const w = mount(DrawingsView)
  wrappers.push(w)
  await flushPromises()
  return w
}
function change(w: ReturnType<typeof mount>, value: string) {
  w.findComponent({ name: 'DrawingCanvas' }).vm.$emit('change', value)
}

// Regression: ISSUE-001 — pending edits must survive saves, switches and failures.
// Found by /qa on 2026-10-29. Report: artifacts/drawing-qa-report.md (local).
describe('草图保存与文件管理回归', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.resetAllMocks()
    localStorage.clear()
    sessionStorage.clear()
    vi.mocked(readDrawingSnapshot).mockResolvedValue(undefined)
    vi.mocked(writeDrawingSnapshot).mockResolvedValue(undefined)
    vi.mocked(forgetDrawingSnapshot).mockResolvedValue(undefined)
    vi.mocked(fetchDrawingLibrary).mockResolvedValue([])
    vi.mocked(fetchDrawingGroups).mockResolvedValue({ groups: [], assignments: [] })
    window.history.replaceState({}, '', '/drawings?drawing=a')
    vi.mocked(fetchDrawings).mockResolvedValue([file(), file('b')])
    vi.mocked(fetchDrawing).mockImplementation(async (id) => file(id))
    vi.mocked(fetchDrawingVersions).mockResolvedValue([])
    vi.mocked(readDrawingDraft).mockResolvedValue(null)
    vi.mocked(writeDrawingDraft).mockResolvedValue(undefined)
    vi.mocked(saveDrawing).mockImplementation(async (id, sceneJson, revision) =>
      file(id, { sceneJson, revision: revision + 1 }),
    )
    vi.spyOn(window, 'confirm').mockReturnValue(true)
  })
  afterEach(() => {
    wrappers.splice(0).forEach((w) => w.unmount())
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  async function routedCanvas() {
    const router = createRouter({ history: createMemoryHistory(), routes: [
      { path: '/drawings', component: DrawingsView, meta: { tabKind: 'module' } },
      { path: '/todo', component: { template: '<p>待办列表</p>' }, meta: { tabKind: 'module' } },
    ] })
    await router.push('/drawings?drawing=a')
    const w = mount({ template: '<router-view v-slot="{ Component }"><keep-alive><component :is="Component" /></keep-alive></router-view>' },
      { global: { plugins: [router] } })
    wrappers.push(w)
    await flushPromises()
    await vi.waitFor(() => expect(w.find(".canvas-stub").exists()).toBe(true))
    return { w, router }
  }

  it('云端保存挂起时可进入待办，后台按回执版本补交最后一笔', async () => {
    const pending = deferred<DrawingFile>()
    vi.mocked(saveDrawing).mockReturnValueOnce(pending.promise)
    const { w, router } = await routedCanvas()
    change(w, scene('first'))
    await w.vm.$nextTick()
    await w.get('.save-button').trigger('click')
    change(w, scene('latest'))
    const navigating = router.push('/todo')
    await flushPromises()
    expect(writeDrawingDraft).toHaveBeenLastCalledWith(expect.objectContaining({
      sceneJson: scene('latest'), pendingSave: { sceneJson: scene('first'), revision: 1 },
    }))
    expect(w.text()).toContain('待办列表')
    expect(saveDrawing).toHaveBeenCalledTimes(1)
    pending.resolve(file('a', { sceneJson: scene('first'), revision: 2 }))
    await navigating
    await flushPromises()
    expect(saveDrawing).toHaveBeenLastCalledWith('a', scene('latest'), 2)
  })

  it('本机草稿写入失败且云端未确认时保留画布和错误提示', async () => {
    vi.mocked(writeDrawingDraft).mockRejectedValue(new Error('磁盘不足'))
    vi.mocked(saveDrawing).mockReturnValueOnce(new Promise(() => {}))
    const { w, router } = await routedCanvas()
    change(w, scene('keep'))
    await w.vm.$nextTick()
    await w.get('.save-button').trigger('click')
    void router.push('/todo')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/drawings')
    expect(w.text()).toContain('本机草稿未能写入')
  })

  it('保存中继续编辑后切换文件，先保存最后一笔', async () => {
    const pending = deferred<DrawingFile>()
    vi.mocked(saveDrawing).mockReturnValueOnce(pending.promise)
    const w = await open()
    change(w, scene('first'))
    await w.vm.$nextTick()
    await w.get('.save-button').trigger('click')
    change(w, scene('last'))
    await w.vm.$nextTick()
    await w.findAll('.file-open')[1]!.trigger('click')
    expect(fetchDrawing).toHaveBeenLastCalledWith('b', expect.any(AbortSignal))
    expect(w.findComponent({ name: 'DrawingCanvas' }).props('sceneJson')).toBe(scene('last'))
    pending.resolve(file('a', { sceneJson: scene('first'), revision: 2 }))
    await flushPromises()
    expect(saveDrawing).toHaveBeenLastCalledWith('a', scene('last'), 2)
    expect(w.findComponent({ name: 'DrawingCanvas' }).props('sceneJson')).toBe(scene('b'))
    expect(fetchDrawingVersions).not.toHaveBeenCalled()
  })

  it('云端和本机均保存失败时不能切换并遗失修改', async () => {
    vi.mocked(saveDrawing).mockRejectedValue(new Error('离线'))
    vi.mocked(writeDrawingDraft).mockRejectedValue(new Error('配额不足'))
    const w = await open()
    change(w, scene('unsaved'))
    await w.vm.$nextTick()
    await w.findAll('.file-open')[1]!.trigger('click')
    await flushPromises()
    const [targetId, signal] = vi.mocked(fetchDrawing).mock.lastCall!
    expect(targetId).toBe('b')
    expect(signal?.aborted).toBe(true)
    expect(w.findComponent({ name: 'DrawingCanvas' }).props('sceneJson')).toBe(scene('unsaved'))
    expect(w.text()).not.toContain('草稿仍在本机')
  })

  it('删除失败保留未保存状态和当前内容', async () => {
    vi.mocked(deleteDrawing).mockRejectedValue(new Error('删除失败'))
    const w = await open()
    change(w, scene('keep'))
    await w.vm.$nextTick()
    await w.get('.drawing-meta [title="删除"]').trigger('click')
    await flushPromises()
    expect(w.find('.save-button').exists()).toBe(true)
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
  })

  it('冲突后继续绘制仍保留冲突状态，不能自动覆盖云端', async () => {
    vi.mocked(readDrawingDraft).mockResolvedValue({
      id: 'a',
      memberId: 'member-a',
      sceneJson: scene('draft'),
      revision: 0,
      updatedAt: 1,
    })
    const w = await open()
    change(w, scene('conflict-edit'))
    await w.vm.$nextTick()
    expect(w.find('.sync-pill.conflict').exists()).toBe(true)
    expect(w.text()).toContain('重新读取云端')
    expect(saveDrawing).not.toHaveBeenCalled()
  })

  it('浏览器仍报离线时，刷新可读取没有本机副本的草图并保存修改', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const w = await open()
    expect(fetchDrawing).toHaveBeenCalledWith('a', expect.any(AbortSignal))
    expect(w.getComponent({ name: 'DrawingCanvas' }).props('sceneJson')).toBe(scene('a'))
    document.dispatchEvent(new Event('visibilitychange'))
    change(w, scene('重新打开后的修改'))
    await w.vm.$nextTick()
    await w.get('.save-button').trigger('click')
    await flushPromises()
    expect(saveDrawing).toHaveBeenCalledWith('a', scene('重新打开后的修改'), 1)
  })

  it('离线且没有本机副本时保留目标，再次读取可直接恢复同一画布', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    vi.mocked(fetchDrawings).mockRejectedValue(new Error('Network Error'))
    vi.mocked(fetchDrawing).mockRejectedValueOnce(new Error('Network Error'))
    const w = await open()
    expect(w.text()).toContain('本机没有可用的草图副本')
    expect(w.find('.canvas-stub').exists()).toBe(false)
    await w.findAll('button').find(button => button.text() === '重试读取' && button.element.closest('.error-banner'))!.trigger('click')
    await flushPromises()
    expect(fetchDrawing).toHaveBeenCalledTimes(2)
    expect(w.getComponent({ name: 'DrawingCanvas' }).props('sceneJson')).toBe(scene('a'))
  })

  it('没有联网事件时也会自动重试暂时失败的正文请求', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    vi.mocked(fetchDrawings).mockRejectedValue(new Error('Network Error'))
    vi.mocked(fetchDrawing).mockRejectedValueOnce(new Error('Network Error'))
    const w = await open()
    expect(w.find('.canvas-stub').exists()).toBe(false)
    await vi.advanceTimersByTimeAsync(1000)
    await flushPromises()
    expect(w.getComponent({ name: 'DrawingCanvas' }).props('sceneJson')).toBe(scene('a'))
  })

  it('读取单个文件失败时重试同一文件', async () => {
    vi.mocked(fetchDrawing).mockRejectedValueOnce(new Error('读取超时'))
    const w = await open()
    await w.get('.error-banner button').trigger('click')
    await flushPromises()
    expect(fetchDrawing).toHaveBeenCalledTimes(2)
    expect(fetchDrawing).toHaveBeenLastCalledWith('a', expect.any(AbortSignal))
    expect(w.find('.canvas-stub').exists()).toBe(true)
  })

  it('切换时保留原画布到新画布就绪，读取失败可重试且不会销毁原画布', async () => {
    const w = await open()
    const original = w.findComponent({ name: 'DrawingCanvas' })
    original.vm.$emit('ready')
    vi.mocked(fetchDrawing).mockRejectedValueOnce(new Error('目标读取失败'))
    await w.findAll('.file-open')[1]!.trigger('click')
    await flushPromises()
    expect(w.find('.canvas-stub').element).toBe(original.element)
    expect(w.get('.canvas-layer').attributes('inert')).toBeUndefined()

    const target = deferred<DrawingFile>()
    vi.mocked(fetchDrawing).mockReturnValueOnce(target.promise)
    await w.get('.error-banner button').trigger('click')
    expect(w.find('.canvas-stub').element).toBe(original.element)
    expect(w.get('.canvas-layer').attributes('inert')).toBeDefined()

    target.resolve(file('b'))
    await flushPromises()
    const [retained, incoming] = w.findAllComponents({ name: 'DrawingCanvas' })
    expect(retained?.element).toBe(original.element)
    incoming!.vm.$emit('ready')
    await w.vm.$nextTick()
    expect(w.get('.parked-canvas[inert] .canvas-stub').element).toBe(original.element)
    expect(w.get('.canvas-layer:not([inert]) .canvas-stub').element).toBe(incoming!.element)
  })

  it('列表读取失败不显示为没有草图', async () => {
    vi.mocked(fetchDrawings).mockRejectedValue(new Error('列表不可用'))
    const w = await open()
    expect(w.text()).not.toContain('还没有草图')
    expect(w.text()).toContain('列表不可用')
  })

  it('云端失败但本机已记录时允许刷新', async () => {
    vi.mocked(saveDrawing).mockRejectedValue(new Error('离线'))
    const w = await open()
    change(w, scene('pending'))
    await w.vm.$nextTick()
    let pending!: Promise<unknown>
    window.dispatchEvent(
      new CustomEvent('wao-save-before-refresh', {
        detail: {
          waitUntil: (p: Promise<unknown>) => {
            pending = p
          },
        },
      }),
    )
    await expect(pending).resolves.toBeUndefined()
  })

  it('离线保持原画布，草稿落盘后允许刷新，联网自动从原版本提交最新修改', async () => {
    const w = await open()
    const original = w.get('.canvas-stub').element
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    window.dispatchEvent(new Event('offline'))
    const stored = deferred<void>()
    vi.mocked(writeDrawingDraft).mockReturnValue(stored.promise)
    change(w, scene('含原图的草稿'))
    await w.vm.$nextTick()
    await w.get('.save-button').trigger('click')
    const guard = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
    expect(guard()).toBe(true)
    stored.resolve()
    await flushPromises()
    expect(guard()).toBe(false)
    expect(saveDrawing).not.toHaveBeenCalled()
    expect(w.get('.canvas-stub').element).toBe(original)
    expect(w.get('.sync-details summary').attributes('aria-label')).toBe('已存本机')
    expect(w.find('.drawing-network-status').exists()).toBe(false)
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    window.dispatchEvent(new Event('online'))
    await flushPromises()
    expect(saveDrawing).toHaveBeenCalledExactlyOnceWith('a', scene('含原图的草稿'), 1)
    expect(w.get('.canvas-stub').element).toBe(original)
    expect(w.get('.sync-pill').attributes('aria-label')).toBe('已保存到账号')
  })

  it('断网切到另一张已打开的画板，重连后自动提交后台页签的草稿', async () => {
    const drafts = new Map<string, DrawingDraft>()
    vi.mocked(readDrawingDraft).mockImplementation(async (_, id) => drafts.get(id) ?? null)
    vi.mocked(writeDrawingDraft).mockImplementation(async draft => { drafts.set(draft.id, draft) })
    const w = await open()
    await w.findAll('.file-open')[1]!.trigger('click')
    await flushPromises()
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    window.dispatchEvent(new Event('offline'))
    vi.mocked(fetchDrawing).mockRejectedValueOnce(new Error('Network Error'))
    change(w, scene('乙图离线修改'))
    await w.findAll('[data-drawing-tab]')[0]!.trigger('click')
    await flushPromises()
    expect(w.get('[aria-selected="true"]').text()).toBe('草图 a')
    expect(drafts.get('b')?.sceneJson).toBe(scene('乙图离线修改'))
    expect(saveDrawing).not.toHaveBeenCalled()
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    window.dispatchEvent(new Event('online'))
    await flushPromises()
    expect(saveDrawing).toHaveBeenCalledExactlyOnceWith('b', scene('乙图离线修改'), 1)
    expect(acknowledgeDrawingDraft).toHaveBeenCalledWith(drafts.get('b'))
    expect(w.get('[aria-selected="true"]').text()).toBe('草图 a')
  })

  it('素材库首次读取超时自动重试，不弹出错误条', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    vi.mocked(fetchDrawingLibrary).mockRejectedValueOnce(new Error('timeout'))
    const w = await open()
    expect(w.text()).not.toContain('账号素材库读取失败')
    await vi.advanceTimersByTimeAsync(1050)
    expect(fetchDrawingLibrary).toHaveBeenCalledTimes(2)
  })

  it('离线标识未恢复时通过成功的草图读取恢复上传，不替换本地编辑', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const w = await open()
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    window.dispatchEvent(new Event('offline'))
    change(w, scene('offline edit'))
    await vi.advanceTimersByTimeAsync(1150)
    expect(saveDrawing).not.toHaveBeenCalled()
    expect(w.get('.sync-details summary').attributes('aria-label')).toBe('已存本机')
    await vi.advanceTimersByTimeAsync(2300)
    await flushPromises()
    expect(saveDrawing).toHaveBeenCalledExactlyOnceWith('a', scene('offline edit'), 1)
    expect(w.get('.sync-pill').attributes('aria-label')).toContain('已保存到账号')
  })

  it('网络指示仍在线时退避重试原快照，再用新版本保存后续编辑', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    vi.mocked(saveDrawing).mockRejectedValueOnce(Object.assign(new Error('gateway timeout'), { status: 504 }))
    const w = await open()
    change(w, scene('first'))
    await w.vm.$nextTick()
    await w.get('.save-button').trigger('click')
    await flushPromises()
    expect(w.find('.error-banner').exists()).toBe(false)
    expect(w.find('.sync-details').attributes('open')).toBeUndefined()
    expect(w.find('.sync-pill.error').exists()).toBe(false)
    change(w, scene('second'))
    await vi.advanceTimersByTimeAsync(1000)
    await flushPromises()
    expect(vi.mocked(saveDrawing).mock.calls).toEqual([
      ['a', scene('first'), 1], ['a', scene('first'), 1], ['a', scene('second'), 2],
    ])
    expect(w.get('.sync-pill').attributes('aria-label')).toBe('已保存到账号')
  })

  it('导入内容与云端一致时使用云端最新版本号', async () => {
    vi.mocked(readDrawingDraft).mockResolvedValue({
      id: 'a',
      memberId: 'member-a',
      sceneJson: scene('a'),
      revision: 0,
      updatedAt: 1,
    })
    const w = await open()
    expect(removeDrawingDraft).toHaveBeenCalledWith('member-a', 'a')
    change(w, scene('next'))
    await w.vm.$nextTick()
    await w.get('.save-button').trigger('click')
    await flushPromises()
    expect(saveDrawing).toHaveBeenCalledWith('a', scene('next'), 1)
  })

  it('重新读取云端失败时保留原画布及本机草稿', async () => {
    vi.mocked(saveDrawing).mockRejectedValue(new Error('离线'))
    const w = await open()
    change(w, scene('keep'))
    await w.vm.$nextTick()
    await w.get('.save-button').trigger('click')
    await flushPromises()
    vi.mocked(fetchDrawing).mockRejectedValue(new Error('云端不可达'))
    await w.get('.sync-details summary').trigger('click')
    await w
      .findAll('.sync-popover button')
      .find((b) => b.text() === '重新读取云端')!
      .trigger('click')
    await flushPromises()
    expect(removeDrawingDraft).not.toHaveBeenCalled()
    expect(w.findComponent({ name: 'DrawingCanvas' }).props('sceneJson')).toBe(scene('keep'))
  })

  it('保存完成后延迟草稿定时器不能重新写入过期版本', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const w = await open()
    change(w, scene('saved'))
    await w.vm.$nextTick()
    await w.get('.save-button').trigger('click')
    await flushPromises()
    expect(writeDrawingDraft).toHaveBeenCalledTimes(1)
    expect(vi.mocked(writeDrawingDraft).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(removeDrawingDraft).mock.invocationCallOrder[0]!)
    await vi.advanceTimersByTimeAsync(500)
    expect(writeDrawingDraft).toHaveBeenCalledTimes(1)
    expect(removeDrawingDraft).toHaveBeenCalledWith('member-a', 'a')
  })

  it('列表可收起展开，搜索无结果可清除', async () => {
    const w = await open()
    await w.get('[aria-label="收起文件列表"]').trigger('click')
    expect(w.find('.file-sidebar').exists()).toBe(false)
    await w.get('[aria-label="展开文件列表"]').trigger('click')
    await w.get('[aria-label="搜索草图"]').setValue('b')
    expect(w.findAll('.file-open')).toHaveLength(1)
    await w.get('[aria-label="搜索草图"]').setValue('不存在')
    expect(w.text()).toContain('没有匹配的草图')
    await w
      .findAll('button')
      .find((b) => b.text() === '清除搜索')!
      .trigger('click')
    expect(w.findAll('.file-open')).toHaveLength(2)
  })

  it('手机选中文件后收起列表，保存状态仍可读', async () => {
    vi.stubGlobal('innerWidth', 390)
    const w = await open()
    expect(w.find('.file-sidebar').exists()).toBe(false)
    expect(w.get('.sync-pill').attributes('aria-label')).toContain('已保存到账号')
    vi.unstubAllGlobals()
  })

  it('快捷键保存事件触发实际账号保存', async () => {
    const w = await open()
    change(w, scene('shortcut'))
    await w.vm.$nextTick()
    w.findComponent({ name: 'DrawingCanvas' }).vm.$emit('save')
    await flushPromises()
    expect(saveDrawing).toHaveBeenCalledWith('a', scene('shortcut'), 1)
  })

  it('场景保存的迟到响应不回退已经完成的改名', async () => {
    const pending = deferred<DrawingFile>()
    vi.mocked(saveDrawing).mockReturnValueOnce(pending.promise)
    vi.mocked(renameDrawing).mockResolvedValue(file('a', { title: '新名称' }))
    const w = await open()
    change(w, scene('edit')); await w.vm.$nextTick()
    await w.get('.save-button').trigger('click')
    await w.get('.title-trigger').trigger('click')
    await w.get('[aria-label="草图名称"]').setValue('新名称')
    await w.get('[aria-label="草图名称"]').trigger('keydown', { key: 'Enter' })
    await flushPromises()
    pending.resolve(file('a', { sceneJson: scene('edit'), revision: 2 }))
    await flushPromises()
    expect(w.get('.title-trigger').text()).toContain('新名称')
    expect(w.findAll('.file-main strong').some(node => node.text() === '新名称')).toBe(true)
  })

  it('超时后继续编辑，先确认上次保存再用新版本保存最后一笔', async () => {
    vi.mocked(saveDrawing).mockRejectedValueOnce(new Error('timeout of 10000ms exceeded'))
    const w = await open()
    change(w, scene('first'))
    await w.vm.$nextTick()
    await w.get('.save-button').trigger('click')
    await flushPromises()
    expect(writeDrawingDraft).toHaveBeenLastCalledWith(expect.objectContaining({
      pendingSave: { sceneJson: scene('first'), revision: 1 },
    }))
    change(w, scene('last'))
    await w.vm.$nextTick()
    await w.get('.save-button').trigger('click')
    await flushPromises()
    expect(vi.mocked(saveDrawing).mock.calls).toEqual([
      ['a', scene('first'), 1], ['a', scene('first'), 1], ['a', scene('last'), 2],
    ])
    expect(w.get('.sync-pill').attributes('aria-label')).toContain('已保存到账号')
  })

  it('重开草稿时识别超时但已成功的快照，保留后续编辑', async () => {
    vi.mocked(fetchDrawing).mockResolvedValue(file('a', { sceneJson: scene('first'), revision: 2 }))
    vi.mocked(readDrawingDraft).mockResolvedValue({
      id: 'a', memberId: 'member-a', sceneJson: scene('last'), revision: 1, updatedAt: 1,
      pendingSave: { sceneJson: scene('first'), revision: 1 },
    })
    const w = await open()
    expect(w.find('.sync-pill.conflict').exists()).toBe(false)
    await w.get('.save-button').trigger('click')
    await flushPromises()
    expect(saveDrawing).toHaveBeenCalledWith('a', scene('last'), 2)
  })

  it('重开未提交的超时草稿仍先重试原快照', async () => {
    vi.mocked(readDrawingDraft).mockResolvedValue({
      id: 'a', memberId: 'member-a', sceneJson: scene('last'), revision: 1, updatedAt: 1,
      pendingSave: { sceneJson: scene('first'), revision: 1 },
    })
    const w = await open()
    await w.get('.save-button').trigger('click')
    await flushPromises()
    expect(vi.mocked(saveDrawing).mock.calls).toEqual([
      ['a', scene('first'), 1], ['a', scene('last'), 2],
    ])
  })

  it('超时后返回页签先确认保存，不误报自己的版本变化', async () => {
    const visible = ref(true)
    const w = mount(DrawingsView, { global: { provide: { [pageVisibleKey as symbol]: visible } } })
    wrappers.push(w)
    await flushPromises()
    vi.mocked(saveDrawing).mockRejectedValueOnce(new Error('连接中断'))
    change(w, scene('first'))
    await w.vm.$nextTick()
    await w.get('.save-button').trigger('click')
    await flushPromises()
    change(w, scene('last'))
    visible.value = false
    await w.vm.$nextTick()
    visible.value = true
    await flushPromises()
    expect(w.find('.sync-pill.conflict').exists()).toBe(false)
    expect(saveDrawing).toHaveBeenLastCalledWith('a', scene('last'), 2)
  })

  it('重试原快照遇到真实并发修改仍保留本机草稿并停止自动保存', async () => {
    vi.mocked(saveDrawing)
      .mockRejectedValueOnce(new Error('连接中断'))
      .mockRejectedValueOnce(Object.assign(new Error('草图已在其它页面被修改'), { status: 409 }))
    const w = await open()
    change(w, scene('first'))
    await w.vm.$nextTick()
    await w.get('.save-button').trigger('click')
    await flushPromises()
    change(w, scene('last'))
    await w.vm.$nextTick()
    await w.get('.save-button').trigger('click')
    await flushPromises()
    expect(w.find('.sync-pill.conflict').exists()).toBe(true)
    expect(w.findComponent({ name: 'DrawingCanvas' }).props('sceneJson')).toBe(scene('last'))
    expect(saveDrawing).toHaveBeenCalledTimes(2)
  })
})
