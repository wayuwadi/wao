import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, flushPromises, enableAutoUnmount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fetchPreference, savePreference } from '@/api/favorites'
import { apiReorderKbs } from '@/api/board'
import {
  KB_SPACE_REORDER_DRAG_TYPE,
  computeReorderedKbIds,
  mergeKbSpaceOrder,
} from '@/composables/kbSpaceDragReorder'
import Workspace from '@/views/KnowledgeWorkspaceView.vue'
import { seedDataStore } from './helpers/seedDataStore'
import { useSessionStore } from '@/stores/session'
import { toast } from '@/composables/toast'

vi.mock('@/api/favorites', async original => ({
  ...await original<typeof import('@/api/favorites')>(),
  fetchPreference: vi.fn(),
  savePreference: vi.fn(),
}))
vi.mock('@/api/board', async original => ({
  ...await original<typeof import('@/api/board')>(),
  apiReorderKbs: vi.fn(),
}))
vi.mock('@/composables/toast', () => ({
  toast: vi.fn(),
}))
vi.mock('@/views/KbDetailView.vue', () => ({
  default: { template: '<div class="kb-detail-stub" />' },
}))

enableAutoUnmount(afterEach)

function createMockDataTransfer(initial: Record<string, string> = {}): DataTransfer {
  const store = new Map<string, string>(Object.entries(initial))
  return {
    effectAllowed: 'all',
    dropEffect: 'none',
    get types() {
      return [...store.keys()]
    },
    setData(type: string, value: string) {
      store.set(type, value)
    },
    getData(type: string) {
      return store.get(type) ?? ''
    },
  } as unknown as DataTransfer
}

function dispatchPointerDown(el: Element, init: { clientX: number; clientY: number; pointerType?: string; button?: number }) {
  const ev = new MouseEvent('pointerdown', {
    bubbles: true,
    cancelable: true,
    button: init.button ?? 0,
    clientX: init.clientX,
    clientY: init.clientY,
  })
  Object.defineProperty(ev, 'pointerType', { value: init.pointerType ?? 'mouse' })
  el.dispatchEvent(ev)
}

function mockRowRect(el: Element, top: number, height = 36) {
  vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
    top,
    bottom: top + height,
    left: 0,
    right: 200,
    width: 200,
    height,
    x: 0,
    y: top,
    toJSON: () => ({}),
  } as DOMRect)
}

describe('知识库左侧「我的知识库」拖拽排序', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    setActivePinia(createPinia())
    vi.mocked(fetchPreference).mockReset().mockResolvedValue('')
    vi.mocked(savePreference).mockReset().mockResolvedValue(undefined)
    vi.mocked(apiReorderKbs).mockReset().mockImplementation(async (ids: string[]) => ids)
    vi.mocked(toast).mockReset()
  })

  afterEach(() => {
    document.body.innerHTML = ''
  })

  async function setupWorkspace() {
    useSessionStore().account = { accountId: 'acc-1', member: { id: 'wg' } } as never
    const data = seedDataStore()
    data.apiLive = true
    const template = data.kbs.find(kb => !kb.notes)!
    const notesKb = data.kbs.find(kb => kb.notes)
    data.kbs = [
      { ...template, id: 'kb-wage', name: '娃哥工作', perm: '成员可编辑', ownerId: 'wg', notes: false },
      { ...template, id: 'kb-chat', name: '群聊沉淀', perm: '成员可编辑', ownerId: 'wg', notes: false },
      { ...template, id: 'kb-mine', name: '我的工作', perm: '仅自己', ownerId: 'wg', notes: false },
      ...(notesKb ? [notesKb] : []),
    ]
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/knowledge', name: 'knowledge', component: Workspace },
        { path: '/notes', name: 'notes', component: Workspace },
        { path: '/drawings', name: 'drawings', component: Workspace },
        { path: '/voice-recordings', name: 'voice-recordings', component: Workspace },
      ],
    })
    await router.push('/knowledge')
    const wrapper = mount(Workspace, {
      attachTo: document.body,
      global: { plugins: [router], stubs: { KnowledgeIconPicker: true, teleport: true } },
    })
    await flushPromises()
    return { data, router, wrapper }
  }

  function renderedKbIds(wrapper: ReturnType<typeof mount>) {
    return wrapper.findAll('.library-entry').map(el => el.attributes('data-kb-id'))
  }

  it('确定性排序合并规则：保留有效序、去重、忽略已删/无权限 ID，新增空间追加到末尾', () => {
    expect(
      mergeKbSpaceOrder(
        ['kb-1', 'kb-2', 'kb-3', 'kb-new'],
        ['kb-deleted', 'kb-3', 'kb-unauthorized', 'kb-3', '  ', 'kb-1'],
      ),
    ).toEqual(['kb-3', 'kb-1', 'kb-2', 'kb-new'])

    expect(computeReorderedKbIds(['kb-1', 'kb-2', 'kb-3'], 'kb-3', 'kb-1', false)).toEqual([
      'kb-3', 'kb-1', 'kb-2',
    ])
    expect(computeReorderedKbIds(['kb-1', 'kb-2', 'kb-3'], 'kb-1', 'kb-3', true)).toEqual([
      'kb-2', 'kb-3', 'kb-1',
    ])
    // 相对位置未变化返回 null，避免无意义的写请求
    expect(computeReorderedKbIds(['kb-1', 'kb-2', 'kb-3'], 'kb-1', 'kb-2', false)).toBeNull()
    expect(computeReorderedKbIds(['kb-1', 'kb-2', 'kb-3'], 'kb-2', 'kb-2', true)).toBeNull()
  })

  it('拖拽第 3 项到第 1 项上方：展示插入指示线、乐观更新、持久化成功并兼容 WKWebView 负载', async () => {
    const { wrapper } = await setupWorkspace()
    expect(renderedKbIds(wrapper)).toEqual(['kb-wage', 'kb-chat', 'kb-mine'])

    const entries = wrapper.findAll('.library-entry')
    const headings = wrapper.findAll('.library-heading')
    mockRowRect(headings[0]!.element, 100, 36)
    mockRowRect(headings[2]!.element, 176, 36)

    const dt = createMockDataTransfer()
    dispatchPointerDown(headings[2]!.element, { clientX: 80, clientY: 194 })
    await headings[2]!.trigger('dragstart', { dataTransfer: dt })

    // WKWebView 必须写入 text/plain 与专属 MIME
    expect(dt.getData('text/plain')).toBe('kb-mine')
    expect(dt.getData(KB_SPACE_REORDER_DRAG_TYPE)).toBe('kb-mine')
    expect(entries[2]!.classes()).toContain('is-dragging')

    // 悬停到第 1 项上半区 -> 出现上方插入指示线
    await headings[0]!.trigger('dragover', { dataTransfer: dt, clientX: 80, clientY: 108 })
    expect(entries[0]!.classes()).toContain('kb-order-before')
    expect(entries[0]!.classes()).not.toContain('kb-order-after')

    // 松手完成排序
    await headings[0]!.trigger('drop', { dataTransfer: dt, clientX: 80, clientY: 108 })
    await flushPromises()

    expect(renderedKbIds(wrapper)).toEqual(['kb-mine', 'kb-wage', 'kb-chat'])
    expect(apiReorderKbs).toHaveBeenCalledTimes(1)
    expect(apiReorderKbs).toHaveBeenCalledWith(['kb-mine', 'kb-wage', 'kb-chat'])
    expect(entries[0]!.classes()).not.toContain('kb-order-before')
    expect(wrapper.find('.library-entry.is-dragging').exists()).toBe(false)
  })

  it('保存接口失败时立即回滚到拖拽前顺序并给出友好轻提示', async () => {
    let rejectSave!: (reason?: unknown) => void
    vi.mocked(apiReorderKbs).mockImplementationOnce(
      () => new Promise((_, reject) => { rejectSave = reject }),
    )
    const { wrapper } = await setupWorkspace()
    const headings = wrapper.findAll('.library-heading')
    mockRowRect(headings[0]!.element, 100, 36)

    const dt = createMockDataTransfer()
    await headings[2]!.trigger('dragstart', { dataTransfer: dt })
    await headings[0]!.trigger('dragover', { dataTransfer: dt, clientX: 80, clientY: 106 })
    const dropPromise = headings[0]!.trigger('drop', { dataTransfer: dt, clientX: 80, clientY: 106 })
    await flushPromises()

    // 乐观更新立即生效
    expect(renderedKbIds(wrapper)).toEqual(['kb-mine', 'kb-wage', 'kb-chat'])

    // 后端返回错误 -> 立即回滚 + 友好轻提示
    rejectSave(new Error('网络异常'))
    await dropPromise
    await flushPromises()

    expect(renderedKbIds(wrapper)).toEqual(['kb-wage', 'kb-chat', 'kb-mine'])
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('知识库排序保存失败'), 'ri-error-warning-line')
  })

  it('拖拽位移小于阈值不触发排序，普通点击切换知识库与更多菜单不受影响', async () => {
    const { wrapper, router } = await setupWorkspace()
    const headings = wrapper.findAll('.library-heading')
    const entries = wrapper.findAll('.library-entry')
    mockRowRect(headings[0]!.element, 100, 36)
    mockRowRect(headings[1]!.element, 138, 36)

    // 轻微抖动 (< 6px) 不亮指示线、不触发重排
    const dt = createMockDataTransfer()
    dispatchPointerDown(headings[1]!.element, { clientX: 80, clientY: 140 })
    await headings[1]!.trigger('dragstart', { dataTransfer: dt })
    await headings[0]!.trigger('dragover', { dataTransfer: dt, clientX: 82, clientY: 138 })
    expect(entries[0]!.classes()).not.toContain('kb-order-before')
    expect(entries[0]!.classes()).not.toContain('kb-order-after')
    await headings[0]!.trigger('drop', { dataTransfer: dt, clientX: 82, clientY: 138 })
    await headings[1]!.trigger('dragend')
    await flushPromises()

    expect(apiReorderKbs).not.toHaveBeenCalled()
    expect(renderedKbIds(wrapper)).toEqual(['kb-wage', 'kb-chat', 'kb-mine'])

    // 普通点击正常切换知识库
    await wrapper.get('.library-row[title="群聊沉淀"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query.kb).toBe('kb-chat')

    // 更多操作按钮不启动排序拖拽
    const moreBtn = headings[0]!.get('.library-more')
    const moreDt = createMockDataTransfer()
    await moreBtn.trigger('dragstart', { dataTransfer: moreDt })
    expect(moreDt.getData(KB_SPACE_REORDER_DRAG_TYPE)).toBe('')
  })

  it('上方固定入口「小记」「草图」「录音纪要」绝对不可拖且不出现排序插入线', async () => {
    const { wrapper } = await setupWorkspace()
    const quickRows = wrapper.findAll('.quick-row')
    expect(quickRows).toHaveLength(3)
    expect(quickRows.map(r => r.text().trim())).toEqual(['小记', '草图', '录音纪要'])

    for (const row of quickRows) {
      expect(row.attributes('draggable')).not.toBe('true')
      expect(row.find('[draggable="true"]').exists()).toBe(false)
      expect(row.find('.library-drag-handle').exists()).toBe(false)
      expect(row.classes()).not.toContain('kb-order-before')
      expect(row.classes()).not.toContain('kb-order-after')
    }

    // 拖拽下方知识库经过上方固定入口时，固定入口不出现任何排序插入线
    const headings = wrapper.findAll('.library-heading')
    const dt = createMockDataTransfer()
    await headings[2]!.trigger('dragstart', { dataTransfer: dt })
    await quickRows[0]!.trigger('dragover', { dataTransfer: dt, clientX: 60, clientY: 40 })
    expect(quickRows[0]!.classes()).not.toContain('kb-order-before')
    expect(quickRows[0]!.classes()).not.toContain('kb-order-after')
    await headings[2]!.trigger('dragend')
  })

  it('外部文档/小记拖入知识库事件零冲突：不拦截非知识库排序拖拽', async () => {
    const { wrapper } = await setupWorkspace()
    const heading = wrapper.findAll('.library-heading')[0]!
    const entry = wrapper.findAll('.library-entry')[0]!

    // 模拟外部文档/小记拖拽（不含 KB_SPACE_REORDER_DRAG_TYPE）
    const externalDt = createMockDataTransfer({ 'application/x-wao-doc-move': 'doc-42', 'text/plain': 'doc-42' })
    let parentSawDragOver = false
    let parentSawDrop = false
    const onParentOver = () => { parentSawDragOver = true }
    const onParentDrop = () => { parentSawDrop = true }
    entry.element.addEventListener('dragover', onParentOver)
    entry.element.addEventListener('drop', onParentDrop)

    const overEvent = new Event('dragover', { bubbles: true, cancelable: true })
    Object.defineProperty(overEvent, 'dataTransfer', { value: externalDt })
    heading.element.dispatchEvent(overEvent)

    const dropEvent = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(dropEvent, 'dataTransfer', { value: externalDt })
    heading.element.dispatchEvent(dropEvent)
    await flushPromises()

    // 不拦截冒泡、不 preventDefault、不显示排序插入线、不调用排序接口
    expect(overEvent.defaultPrevented).toBe(false)
    expect(dropEvent.defaultPrevented).toBe(false)
    expect(parentSawDragOver).toBe(true)
    expect(parentSawDrop).toBe(true)
    expect(entry.classes()).not.toContain('kb-order-before')
    expect(entry.classes()).not.toContain('kb-order-after')
    expect(apiReorderKbs).not.toHaveBeenCalled()
  })

  it('Mac WKWebView 拖拽兼容铁律：KnowledgeWorkspaceView 模板严禁在可拖元素或手柄上绑定 @mousedown.prevent', () => {
    const source = readFileSync(
      resolve(process.cwd(), 'src/views/KnowledgeWorkspaceView.vue'),
      'utf8',
    )
    expect(source).not.toMatch(/@mousedown\.prevent/)
  })
})
