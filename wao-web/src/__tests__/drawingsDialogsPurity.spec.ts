import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

const listDrawingSharesMock = vi.fn()
const createDrawingShareMock = vi.fn()
const revokeDrawingShareMock = vi.fn()

vi.mock('@/api/drawingShare', () => ({
  listDrawingShares: (...args: unknown[]) => listDrawingSharesMock(...args),
  createDrawingShare: (...args: unknown[]) => createDrawingShareMock(...args),
  revokeDrawingShare: (...args: unknown[]) => revokeDrawingShareMock(...args),
  drawingShareUrl: (token: string) => `https://wao.example/s/drawing#${token}`,
}))

vi.mock('@/utils/clipboard', () => ({
  copyToClipboard: vi.fn(async () => true),
}))

vi.mock('@/utils/drawingImageExport', () => ({
  renderDrawingImage: vi.fn(async () => new Blob(['png'], { type: 'image/png' })),
}))

const uploadReferenceImageMock = vi.fn()
const startDrawingPhotoMock = vi.fn()
const fetchDrawingPhotoMock = vi.fn()

vi.mock('@/api/referenceImages', () => ({
  uploadReferenceImage: (...args: unknown[]) => uploadReferenceImageMock(...args),
}))

vi.mock('@/api/drawings', () => ({
  startDrawingPhoto: (...args: unknown[]) => startDrawingPhotoMock(...args),
  fetchDrawingPhoto: (...args: unknown[]) => fetchDrawingPhotoMock(...args),
}))

import DrawingShareDialog from '@/components/drawings/DrawingShareDialog.vue'
import DrawingTidyDialog from '@/components/drawings/DrawingTidyDialog.vue'
import DrawingPhotoDialog from '@/components/drawings/DrawingPhotoDialog.vue'
import DrawioImportDialog from '@/components/drawings/DrawioImportDialog.vue'

const DIALOG_FILES = [
  'components/drawings/DrawingShareDialog.vue',
  'components/drawings/DrawingTidyDialog.vue',
  'components/drawings/DrawingPhotoDialog.vue',
  'components/drawings/DrawioImportDialog.vue',
]

const readSrc = (rel: string) => readFileSync(resolve(__dirname, '..', rel), 'utf8')

const shellStub = {
  props: ['title', 'description', 'closeDisabled', 'appearance'],
  emits: ['close'],
  template: `
    <div class="dialog-shell" :data-appearance="appearance" :data-description="description ?? ''">
      <h2>{{ title }}</h2>
      <p v-if="description" class="shell-desc">{{ description }}</p>
      <slot />
      <div class="shell-footer"><slot name="footer" /></div>
    </div>
  `,
}

describe('草图画板四弹窗组单焦点减噪（E36）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    sessionStorage.clear()
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: vi.fn(() => 'blob:mock-preview'),
      revokeObjectURL: vi.fn(),
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    document.body.innerHTML = ''
  })

  it('源码红线：四弹窗均无 backdrop-filter，且无冗余副标题/解释废话', () => {
    for (const file of DIALOG_FILES) {
      const src = readSrc(file)
      expect(src, `${file} 禁止使用 backdrop-filter`).not.toMatch(/backdrop-filter/i)
      expect(src, `${file} 应采用紧凑弹窗外壳`).toContain('appearance="compact"')
    }
    expect(readSrc(DIALOG_FILES[0]!)).not.toContain('持有链接的人无需登录即可查看最新保存的画布')
    expect(readSrc(DIALOG_FILES[2]!)).not.toContain('上传白板或手绘图，识别后生成可编辑的框')
    expect(readSrc(DIALOG_FILES[3]!)).not.toContain('支持直接粘贴 AI 生成的 XML，或导入本地')
  })

  it('DrawingShareDialog：单焦点品牌蓝、打开自动聚焦、Esc 关闭与提交态阻塞及卸载清理', async () => {
    let resolveCreate!: (value: unknown) => void
    listDrawingSharesMock.mockResolvedValueOnce([
      { id: 's1', token: 'tok-1', createdAt: '2026-12-31T08:00:00Z', expiresAt: null },
    ])
    createDrawingShareMock.mockImplementationOnce(
      () => new Promise((resolve) => { resolveCreate = resolve }),
    )

    const onClose = vi.fn()
    const wrapper = mount(DrawingShareDialog, {
      attachTo: document.body,
      props: { drawingId: 'dr1', title: '系统架构图', onClose },
      global: { stubs: { SettingsDialogShell: shellStub } },
    })

    try {
      await flushPromises()
      // 仅 1 个实心品牌蓝主按钮
      const primaryButtons = wrapper.findAll('button.wao-button--primary')
      expect(primaryButtons).toHaveLength(1)
      expect(primaryButtons[0]!.text()).toContain('生成只读链接')

      // 打开加载完成后自动聚焦有效期下拉框
      const select = wrapper.get('select').element as HTMLSelectElement
      expect(document.activeElement).toBe(select)

      // 正常态 Esc 关闭
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      expect(onClose).toHaveBeenCalledTimes(1)

      // 提交阻塞态禁止 Esc 关闭
      await wrapper.get('form').trigger('submit')
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      expect(onClose).toHaveBeenCalledTimes(1)

      resolveCreate({ id: 's2', token: 'tok-2', createdAt: '2026-12-31T09:00:00Z', expiresAt: null })
      await flushPromises()
      expect(wrapper.text()).toContain('链接已生成')
    } finally {
      wrapper.unmount()
    }

    // 卸载后 Esc 不再触发任何事件
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('DrawingTidyDialog：仅主执行按钮为品牌蓝、模式切换中性态、自动聚焦与 Esc 关闭', async () => {
    const apply = vi.fn()
    const prepare = vi.fn().mockResolvedValue({
      changed: 2,
      moved: 2,
      routed: 1,
      skipped: 0,
      before: '{}',
      after: '{}',
      apply,
    })

    const onClose = vi.fn()
    const wrapper = mount(DrawingTidyDialog, {
      attachTo: document.body,
      props: {
        mode: 'layout',
        disabled: false,
        canvas: { hasSelection: () => false, prepare },
        onClose,
      },
      global: { stubs: { SettingsDialogShell: shellStub } },
    })

    try {
      await flushPromises()
      const primaryButtons = wrapper.findAll('button.wao-button--primary')
      expect(primaryButtons).toHaveLength(1)
      expect(primaryButtons[0]!.text()).toContain('应用整理')

      // 打开自动聚焦范围选择框
      expect(document.activeElement).toBe(wrapper.get('select[aria-label="整理范围"]').element)

      // 切换预览模式
      const compareBtn = wrapper.findAll('.tidy-segmented button').find((b) => b.text() === '并排对照')!
      await compareBtn.trigger('click')
      expect(compareBtn.attributes('aria-pressed')).toBe('true')
      expect(wrapper.findAll('figure')).toHaveLength(2)

      // Esc 一键关闭
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      expect(onClose).toHaveBeenCalledTimes(1)
    } finally {
      wrapper.unmount()
    }

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('DrawingPhotoDialog：单焦点品牌蓝、打开自动聚焦、Esc 关闭与卸载清理轮询定时器', async () => {
    vi.useFakeTimers()
    uploadReferenceImageMock.mockResolvedValueOnce({ id: 'a'.repeat(32) })
    startDrawingPhotoMock.mockResolvedValueOnce({ id: 'ac' + 'b'.repeat(24), status: 'queued' })

    const wrapper = mount(DrawingPhotoDialog, {
      attachTo: document.body,
      props: {
        owner: 'u1',
        saveDrawing: vi.fn(async () => {}),
        downloadDrawing: vi.fn(),
      },
      global: { stubs: { SettingsDialogShell: shellStub } },
    })

    try {
      await flushPromises()
      const primaryButtons = wrapper.findAll('button.wao-button--primary')
      expect(primaryButtons).toHaveLength(1)
      expect(primaryButtons[0]!.text()).toContain('识别并预览')

      // 自动聚焦上传按钮
      expect(document.activeElement).toBe(wrapper.get('.choose-surface').element)

      // Esc 关闭
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      expect(wrapper.emitted('close')).toHaveLength(1)

      // 启动轮询后卸载，确认定时器被清理不会继续请求
      const photoFile = new File(['abc'], 'board.png', { type: 'image/png' })
      const input = wrapper.get('input[type="file"]').element as HTMLInputElement
      Object.defineProperty(input, 'files', { value: [photoFile], configurable: true })
      await wrapper.get('input[type="file"]').trigger('change')
      await primaryButtons[0]!.trigger('click')
      await flushPromises()
      expect(startDrawingPhotoMock).toHaveBeenCalledTimes(1)
    } finally {
      wrapper.unmount()
    }

    await vi.advanceTimersByTimeAsync(5000)
    expect(fetchDrawingPhotoMock).not.toHaveBeenCalled()
  })

  it('DrawioImportDialog：无冗余副标题、单焦点品牌蓝、双模式自动聚焦与 Esc 关闭', async () => {
    const onClose = vi.fn()
    const wrapper = mount(DrawioImportDialog, {
      attachTo: document.body,
      props: { initialMode: 'paste', hasExistingContent: false, onClose },
      global: { stubs: { SettingsDialogShell: shellStub } },
    })

    try {
      await flushPromises()
      // 无冗余副标题
      expect(wrapper.find('.shell-desc').exists()).toBe(false)

      // 仅 1 个品牌蓝主按钮
      const primaryButtons = wrapper.findAll('button.wao-button--primary')
      expect(primaryButtons).toHaveLength(1)
      expect(primaryButtons[0]!.text()).toContain('导入到画板')

      // 默认粘贴模式自动聚焦 textarea
      expect(document.activeElement).toBe(wrapper.get('textarea').element)

      // 切换文件模式自动聚焦拖拽区
      const fileTab = wrapper.findAll('[role="tab"]').find((b) => b.text().includes('导入文件'))!
      await fileTab.trigger('click')
      await flushPromises()
      expect(document.activeElement).toBe(wrapper.get('.drop-zone').element)

      // Esc 一键关闭
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      expect(onClose).toHaveBeenCalledTimes(1)
    } finally {
      wrapper.unmount()
    }

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
