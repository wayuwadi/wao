import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import type { ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import type { ExcalidrawEmbeddableElement } from '@excalidraw/excalidraw/element/types'
import type { AppState, ExcalidrawInitialDataState } from '@excalidraw/excalidraw/types'
import SharedDrawingCanvas from '@/components/drawings/SharedDrawingCanvas.vue'
import { localHtmlLink } from '@/utils/drawingHtml'

const { renderSpy, restoreSpy, installZoomSpy } = vi.hoisted(() => ({
  renderSpy: vi.fn(),
  restoreSpy: vi.fn((scene: ExcalidrawInitialDataState) => ({
    elements: scene.elements ?? [],
    files: scene.files ?? {},
    appState: { viewBackgroundColor: scene.appState?.viewBackgroundColor ?? '#ffffff' },
  })),
  installZoomSpy: vi.fn(() => vi.fn()),
}))

vi.mock('@excalidraw/excalidraw', () => ({
  CaptureUpdateAction: { NEVER: 'NEVER', IMMEDIATELY: 'IMMEDIATELY' },
  Excalidraw: () => null,
  restore: restoreSpy,
}))

vi.mock('react-dom/client', async () => {
  const actual = await vi.importActual<typeof import('react-dom/client')>('react-dom/client')
  return {
    ...actual,
    createRoot: (container: Element) =>
      container.classList?.contains('shared-drawing-canvas')
        ? { render: renderSpy, unmount: vi.fn() }
        : actual.createRoot(container),
  }
})

vi.mock('@/utils/drawingZoom', () => ({
  installDrawingZoom: installZoomSpy,
}))

interface ExcalidrawProps {
  viewModeEnabled: boolean
  validateEmbeddable: (link: string) => boolean
  renderEmbeddable: (element: ExcalidrawEmbeddableElement, state: AppState) => ReactElement
  onLinkOpen: (element: ExcalidrawEmbeddableElement, event: { preventDefault: () => void }) => void
  excalidrawAPI: (api: {
    getSceneElements: () => ExcalidrawEmbeddableElement[]
    updateScene: ReturnType<typeof vi.fn>
    addFiles: ReturnType<typeof vi.fn>
    scrollToContent: ReturnType<typeof vi.fn>
    refresh: ReturnType<typeof vi.fn>
  }) => void
  onChange: (elements: ExcalidrawEmbeddableElement[], state: Partial<AppState>) => void
}

function makeHtmlEmbed(overrides: Partial<ExcalidrawEmbeddableElement> = {}): ExcalidrawEmbeddableElement {
  return {
    id: 'html-card-1',
    type: 'embeddable',
    x: 240,
    y: 160,
    width: 720,
    height: 480,
    angle: 0,
    isDeleted: false,
    link: localHtmlLink('#seq'),
    customData: {
      waoHtml: {
        name: '维修链路时序图.html',
        source: '<div id="seq"><h1>新维修链路梳理</h1><svg width="200" height="80"></svg></div>',
      },
    },
    ...overrides,
  } as unknown as ExcalidrawEmbeddableElement
}

describe('SharedDrawingCanvas 嵌入 HTML 只读渲染', () => {
  beforeEach(() => {
    renderSpy.mockReset()
    restoreSpy.mockClear()
    installZoomSpy.mockClear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('校验仅放行本机嵌入 HTML，以隔离沙箱渲染并在 19% 与 100% 缩放及全屏切换时同步刷新', async () => {
    const embed = makeHtmlEmbed()
    const scene: ExcalidrawInitialDataState = {
      elements: [embed],
      appState: { viewBackgroundColor: '#ffffff' },
      files: {},
    }
    const wrapper = mount(SharedDrawingCanvas, { props: { scene } })
    try {
      const { props } = renderSpy.mock.lastCall![0] as ReactElement<ExcalidrawProps>
      expect(props.viewModeEnabled).toBe(true)
      expect(props.validateEmbeddable(localHtmlLink('#seq'))).toBe(true)
      expect(props.validateEmbeddable('https://example.test/embed')).toBe(false)
      expect(props.validateEmbeddable('javascript:alert(1)')).toBe(false)

      const updateScene = vi.fn()
      const addFiles = vi.fn()
      const scrollToContent = vi.fn()
      const refresh = vi.fn()
      props.excalidrawAPI({
        getSceneElements: () => [embed],
        updateScene,
        addFiles,
        scrollToContent,
        refresh,
      })

      // 首次就绪按视口适应（如 19% 缩略全局视角）
      props.onChange([embed], { isLoading: false, zoom: { value: 0.19 } as AppState['zoom'] })
      expect(scrollToContent).toHaveBeenCalledWith([embed], { fitToViewport: true, viewportZoomFactor: 0.94 })

      // 验证 renderEmbeddable 在 19% 与 100% 缩放下的隔离沙箱 iframe 输出
      const iframeHost = document.createElement('div')
      const reactRoot = createRoot(iframeHost)
      try {
        flushSync(() => reactRoot.render(props.renderEmbeddable(embed, {
          activeEmbeddable: null,
          zoom: { value: 0.19 },
        } as AppState)))
        const previewIframe = iframeHost.querySelector('iframe')!
        expect(previewIframe).not.toBeNull()
        expect(previewIframe.getAttribute('title')).toBe('维修链路时序图.html')
        expect(previewIframe.getAttribute('sandbox')).toBe('')
        expect(previewIframe.getAttribute('referrerpolicy')).toBe('no-referrer')
        expect(previewIframe.hasAttribute('src')).toBe(false)
        expect(previewIframe.srcdoc).toContain('新维修链路梳理')
        expect(previewIframe.srcdoc).toContain(`script-src 'none'`)

        flushSync(() => reactRoot.render(props.renderEmbeddable(embed, {
          activeEmbeddable: { element: embed, state: 'active' },
          zoom: { value: 1 },
        } as AppState)))
        const liveIframe = iframeHost.querySelector('iframe')!
        expect(liveIframe.className).toContain('wao-html-active')
        expect(liveIframe.getAttribute('sandbox')).toBe('allow-scripts')
        expect(liveIframe.getAttribute('sandbox')).not.toContain('allow-same-origin')
        expect(liveIframe.getAttribute('referrerpolicy')).toBe('no-referrer')
        expect(liveIframe.srcdoc).toContain('location.hash="#seq"')
      } finally {
        reactRoot.unmount()
      }

      // 切换全屏后触发 Excalidraw 坐标刷新，避免内嵌 HTML 覆盖层漂移
      const rafCallbacks: FrameRequestCallback[] = []
      vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
        rafCallbacks.push(cb)
        return rafCallbacks.length
      })
      document.dispatchEvent(new Event('fullscreenchange'))
      expect(rafCallbacks).toHaveLength(1)
      rafCallbacks[0]!(16)
      expect(refresh).toHaveBeenCalledOnce()
    } finally {
      wrapper.unmount()
    }
  })

  it('只读点击外弹图标进入放大查看而非打开编辑框，并在画布更新及退出时正确同步状态', async () => {
    const embedV1 = makeHtmlEmbed()
    const embedV2 = makeHtmlEmbed({
      customData: {
        waoHtml: {
          name: '维修链路时序图-v2.html',
          source: '<div id="seq">v2</div>',
        },
      },
    })
    let liveElements: ExcalidrawEmbeddableElement[] = [embedV1]
    const wrapper = mount(SharedDrawingCanvas, {
      props: { scene: { elements: [embedV1], appState: { viewBackgroundColor: '#ffffff' }, files: {} } },
    })
    try {
      const { props } = renderSpy.mock.lastCall![0] as ReactElement<ExcalidrawProps>
      const updateScene = vi.fn()
      props.excalidrawAPI({
        getSceneElements: () => liveElements,
        updateScene,
        addFiles: vi.fn(),
        scrollToContent: vi.fn(),
        refresh: vi.fn(),
      })
      props.onChange([embedV1], { isLoading: false })

      const preventDefault = vi.fn()
      props.onLinkOpen(embedV1, { preventDefault })
      await nextTick()
      expect(preventDefault).toHaveBeenCalledOnce()
      expect(wrapper.find('.page-tools').exists()).toBe(true)
      expect(wrapper.get('.page-tools strong').text()).toBe('维修链路时序图.html')
      expect(wrapper.text()).not.toContain('编辑 HTML')
      expect(updateScene).toHaveBeenLastCalledWith({
        appState: { activeEmbeddable: { element: embedV1, state: 'active' } },
        captureUpdate: 'NEVER',
      })

      // 调整阅读比例
      await wrapper.get('[aria-label="放大页面"]').trigger('click')
      expect(wrapper.get('[aria-label="重置页面比例"]').text()).toBe('110%')

      // 后台场景更新保留当前放大查看并重绑新元素引用
      liveElements = [embedV2]
      await wrapper.setProps({
        scene: { elements: [embedV2], appState: { viewBackgroundColor: '#ffffff' }, files: {} },
      })
      expect(wrapper.get('.page-tools strong').text()).toBe('维修链路时序图-v2.html')
      expect(updateScene).toHaveBeenLastCalledWith({
        elements: [embedV2],
        appState: {
          viewBackgroundColor: '#ffffff',
          activeEmbeddable: { element: embedV2, state: 'active' },
        },
        captureUpdate: 'NEVER',
      })

      // 点击「返回画布」退出放大查看并清空 activeEmbeddable
      await wrapper.get('.page-tools button').trigger('click')
      expect(wrapper.find('.page-tools').exists()).toBe(false)
      expect(updateScene).toHaveBeenLastCalledWith({
        appState: { activeEmbeddable: null },
        captureUpdate: 'NEVER',
      })
    } finally {
      wrapper.unmount()
    }
  })
})
