import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import ShareDrawingView from '@/views/ShareDrawingView.vue'
import { readSharedDrawing, type SharedDrawing } from '@/api/publicDrawing'

const token = 'ds_' + 'a'.repeat(43)
vi.mock('vue-router', () => ({ useRoute: () => ({ hash: '#' + token }) }))
vi.mock('@/api/publicDrawing', () => ({ readSharedDrawing: vi.fn() }))
vi.mock('@/components/drawings/SharedDrawingCanvas.vue', () => ({
  default: { template: '<div class="test-shared-canvas"></div>' },
}))

const saved: SharedDrawing = {
  title: '测试画布',
  revision: 3,
  updatedAt: '2026-11-17T01:00:00Z',
  expiresAt: null,
  scene: { elements: [] },
}
const read = vi.mocked(readSharedDrawing)

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  read.mockReset()
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('同一画布使用修订号检查更新，并在撤销后卸载画布', async () => {
  // The shared HTTP client forwards server business errors as Error with a status property.
  read.mockResolvedValueOnce(saved)
    .mockResolvedValueOnce({ ...saved, title: '已改名', scene: null })
    .mockRejectedValueOnce(Object.assign(new Error('链接已撤销'), { status: 404 }))
  const wrapper = mount(ShareDrawingView)
  try {
    await flushPromises()
    await vi.dynamicImportSettled()
    const mountedCanvas = wrapper.get('.test-shared-canvas').element
    expect(read).toHaveBeenCalledWith(token, 0, expect.any(AbortSignal))
    await vi.advanceTimersByTimeAsync(5000)
    expect(read).toHaveBeenLastCalledWith(token, 3, expect.any(AbortSignal))
    expect(wrapper.get('h1').text()).toBe('已改名')
    expect(wrapper.get('.test-shared-canvas').element).toBe(mountedCanvas)
    await vi.advanceTimersByTimeAsync(5000)
    expect(wrapper.get('h1').text()).toBe('草图链接已失效')
    expect(wrapper.find('.test-shared-canvas').exists()).toBe(false)
    await vi.advanceTimersByTimeAsync(5000)
    expect(read).toHaveBeenCalledTimes(3)
  } finally {
    wrapper.unmount()
  }
})

it('链接到期时即使仍在同步也会清除画布', async () => {
  read.mockResolvedValueOnce({ ...saved, expiresAt: new Date(Date.now() + 2000).toISOString() })
  const wrapper = mount(ShareDrawingView)
  try {
    await flushPromises()
    await vi.dynamicImportSettled()
    expect(wrapper.find('.test-shared-canvas').exists()).toBe(true)
    await vi.advanceTimersByTimeAsync(2000)
    expect(wrapper.find('.test-shared-canvas').exists()).toBe(false)
    expect(wrapper.get('h1').text()).toBe('草图链接已失效')
  } finally {
    wrapper.unmount()
  }
})

it('原图下载期间持续检查权限，撤销后丢弃迟到的响应', async () => {
  let resolve!: (value: SharedDrawing) => void
  read.mockResolvedValueOnce({ ...saved, partial: true })
    .mockReturnValueOnce(new Promise(done => { resolve = done }))
    .mockRejectedValueOnce({ status: 404 })
  const wrapper = mount(ShareDrawingView)
  try {
    await flushPromises()
    await vi.dynamicImportSettled()
    expect(wrapper.find('.test-shared-canvas').exists()).toBe(true)
    expect(read).toHaveBeenLastCalledWith(token, 0, expect.any(AbortSignal), true)
    const signal = read.mock.calls[1]![2]
    await vi.advanceTimersByTimeAsync(5000)
    expect(signal.aborted).toBe(true)
    resolve(saved)
    await flushPromises()
    expect(wrapper.find('.test-shared-canvas').exists()).toBe(false)
    expect(wrapper.get('h1').text()).toBe('草图链接已失效')
  } finally { wrapper.unmount() }
})

it('原图临时失败保留预览，下一次轮询重试且不重建画布', async () => {
  read.mockResolvedValueOnce({ ...saved, partial: true }).mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce({ ...saved, scene: null }).mockResolvedValueOnce(saved)
  const wrapper = mount(ShareDrawingView)
  try {
    await flushPromises()
    await vi.dynamicImportSettled()
    const canvas = wrapper.get('.test-shared-canvas').element
    expect(wrapper.text()).toContain('正在加载原图')
    await vi.advanceTimersByTimeAsync(5000)
    expect(read).toHaveBeenCalledTimes(4)
    expect(wrapper.text()).not.toContain('正在加载原图')
    expect(wrapper.get('.test-shared-canvas').element).toBe(canvas)
  } finally { wrapper.unmount() }
})

it('识别 wao-drawio 展示可缩放 <img> 矢量预览并保持轮询更新', async () => {
  const drawioV1: SharedDrawing = {
    title: '架构分享',
    revision: 1,
    updatedAt: '2026-12-20T01:00:00Z',
    expiresAt: null,
    scene: {
      type: 'wao-drawio',
      version: 1,
      xml: '<mxfile host="wao" compressed="false"><diagram id="page-1" name="Page-1"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel></diagram></mxfile>',
      previewSvg: '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"><rect width="120" height="60"/></svg>',
      previewPng: '',
      stats: { nodeCount: 1, edgeCount: 0, pageCount: 1 },
      extractedText: [],
      appState: { viewBackgroundColor: '#ffffff' },
      elements: [],
      files: {},
    },
  }
  const drawioV2: SharedDrawing = {
    ...drawioV1,
    revision: 2,
    scene: {
      ...drawioV1.scene!,
      previewSvg: '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="120"><circle cx="50" cy="50" r="40"/></svg>',
    } as SharedDrawing['scene'],
  }
  read.mockResolvedValueOnce(drawioV1).mockResolvedValueOnce(drawioV2)
  const wrapper = mount(ShareDrawingView)
  try {
    await flushPromises()
    expect(wrapper.find('.test-shared-canvas').exists()).toBe(false)
    const img1 = wrapper.get('.share-drawio-img').attributes('src')!
    expect(img1.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true)
    expect(decodeURIComponent(img1)).toContain('<rect')

    await wrapper.get('[aria-label="放大"]').trigger('click')
    expect(wrapper.get('.share-zoom-reset').text()).toBe('125%')

    await vi.advanceTimersByTimeAsync(5000)
    await flushPromises()
    const img2 = wrapper.get('.share-drawio-img').attributes('src')!
    expect(decodeURIComponent(img2)).toContain('<circle')
  } finally { wrapper.unmount() }
})
