import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import DrawioCanvas from '@/components/drawings/DrawioCanvas.vue'
import { buildDrawioEnvelope, EMPTY_DRAWIO_SCENE, EMPTY_DRAWIO_XML } from '@/utils/drawioScene'

const UPDATED_XML =
  '<mxfile host="wao" compressed="false"><diagram id="page-1" name="Page-1"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="2" value="核心服务" vertex="1" parent="1"/></root></mxGraphModel></diagram></mxfile>'

function attachFakeContentWindow(iframe: HTMLIFrameElement) {
  const postMessage = vi.fn()
  const fakeWindow = { postMessage } as unknown as Window
  Object.defineProperty(iframe, 'contentWindow', {
    configurable: true,
    value: fakeWindow,
  })
  return { fakeWindow, postMessage }
}

function dispatchDrawioMessage(data: unknown, source: MessageEventSource | null, origin = window.location.origin) {
  window.dispatchEvent(
    new MessageEvent('message', {
      data: typeof data === 'string' ? data : JSON.stringify(data),
      origin,
      source,
    }),
  )
}

describe('DrawioCanvas', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('校验 origin 与 source，完成 configure/init/autosave/save 协议交互且导出超时不阻塞保存', async () => {
    const focusSpy = vi.fn()
    vi.stubGlobal('waoDrawingFocus', focusSpy)

    const wrapper = mount(DrawioCanvas, {
      attachTo: document.body,
      props: {
        sceneJson: EMPTY_DRAWIO_SCENE,
        sceneKey: 'd1:1',
        name: '系统架构',
        syncStatusText: '已保存到账号',
        syncStatusKind: 'saved',
      },
    })
    try {
      const iframe = wrapper.get('iframe').element as HTMLIFrameElement
      expect(iframe.getAttribute('data-wao-custom-undo')).toBe('true')
      expect(iframe.getAttribute('src')).toContain('drawio/index.html?')
      expect(iframe.getAttribute('src')).not.toMatch(/diagrams\.net/i)
      // 空白态展示轻量引导条
      expect(wrapper.find('.drawio-guide-bar').exists()).toBe(true)

      const { fakeWindow, postMessage } = attachFakeContentWindow(iframe)

      // 错误 origin / 错误 source 的消息必须被严格忽略
      dispatchDrawioMessage({ event: 'configure' }, fakeWindow, 'https://evil.example')
      dispatchDrawioMessage({ event: 'init' }, window, window.location.origin)
      expect(postMessage).not.toHaveBeenCalled()
      expect(wrapper.emitted('ready')).toBeUndefined()

      // 合法 configure → 回复默认中文字体栈与非压缩配置
      dispatchDrawioMessage({ event: 'configure' }, fakeWindow)
      expect(postMessage).toHaveBeenCalledTimes(1)
      const cfgPayload = JSON.parse(postMessage.mock.calls[0]![0])
      expect(cfgPayload.action).toBe('configure')
      expect(cfgPayload.config.compressXml).toBe(false)
      expect(cfgPayload.config.defaultFonts).toContain('PingFang SC')

      // 合法 init → 发送 load(autosave=1) 并触发 ready
      dispatchDrawioMessage({ event: 'init' }, fakeWindow)
      expect(wrapper.emitted('ready')).toHaveLength(1)
      const loadPayload = JSON.parse(postMessage.mock.calls[1]![0])
      expect(loadPayload).toEqual({ action: 'load', xml: EMPTY_DRAWIO_XML, autosave: 1 })

      // autosave → 立即发射 change 更新 XML，不等待缩略图导出；引导条自动隐藏
      dispatchDrawioMessage({ event: 'autosave', xml: UPDATED_XML }, fakeWindow)
      await flushPromises()
      expect(wrapper.emitted('change')).toHaveLength(1)
      expect(wrapper.find('.drawio-guide-bar').exists()).toBe(false)
      const emittedScene = JSON.parse(wrapper.emitted('change')![0]![0] as string)
      expect(emittedScene.xml).toBe(UPDATED_XML)
      expect(emittedScene.stats.nodeCount).toBe(1)

      // 后台已发出 export(svg)，模拟 1.5s 超时未回执：绝不阻塞后续 save 保存
      expect(postMessage.mock.calls.some((call) => JSON.parse(call[0]).action === 'export')).toBe(true)
      await vi.advanceTimersByTimeAsync(1_600)

      dispatchDrawioMessage({ event: 'save', xml: UPDATED_XML }, fakeWindow)
      expect(wrapper.emitted('save')).toHaveLength(1)

      // 再次编辑并收到 export SVG（含 XSS 脚本）→ 净化后写入 previewSvg
      const xmlV2 = UPDATED_XML.replace('核心服务', '核心网关')
      dispatchDrawioMessage({ event: 'autosave', xml: xmlV2 }, fakeWindow)
      await vi.advanceTimersByTimeAsync(300)
      dispatchDrawioMessage(
        {
          event: 'export',
          format: 'svg',
          data: '<svg xmlns="http://www.w3.org/2000/svg" onload="evil()"><script>bad()</script><rect width="10" height="10"/></svg>',
        },
        fakeWindow,
      )
      await flushPromises()
      const changes = wrapper.emitted('change')!
      const latest = JSON.parse(changes[changes.length - 1]![0] as string)
      expect(latest.previewSvg).toContain('<rect')
      expect(latest.previewSvg).not.toMatch(/script|onload/i)

      // Mac 焦点桥接：进入画布为 true，卸载/失焦为 false
      await wrapper.get('.drawio-stage').trigger('pointerdown')
      expect(focusSpy).toHaveBeenCalledWith(true)
      await wrapper.setProps({ inactive: true })
      expect(focusSpy).toHaveBeenLastCalledWith(false)
    } finally {
      wrapper.unmount()
    }
  })

  it('10 秒未收到 init 时降级为只读本地预览，支持下载 .drawio 与重试加载', async () => {
    const createObjectURL = vi.fn(() => 'blob:drawio-xml')
    const revokeObjectURL = vi.fn()
    URL.createObjectURL = createObjectURL
    URL.revokeObjectURL = revokeObjectURL
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

    const cachedScene = buildDrawioEnvelope({
      xml: UPDATED_XML,
      previewSvg: '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="120" height="80"/></svg>',
    })
    const wrapper = mount(DrawioCanvas, {
      props: {
        sceneJson: cachedScene,
        sceneKey: 'd2:1',
        name: '订单架构',
      },
    })
    try {
      expect(wrapper.find('.drawio-fallback').exists()).toBe(false)
      await vi.advanceTimersByTimeAsync(10_000)
      await flushPromises()

      expect(wrapper.emitted('ready')).toHaveLength(1)
      expect(wrapper.find('.drawio-fallback').exists()).toBe(true)
      const previewImg = wrapper.get('.fallback-preview-img')
      expect(previewImg.attributes('src')?.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true)

      // 下载 .drawio 源文件
      const downloadBtn = wrapper.findAll('button').find((b) => b.text().includes('下载 .drawio 源文件'))!
      await downloadBtn.trigger('click')
      expect(createObjectURL).toHaveBeenCalledTimes(1)
      expect(clickSpy).toHaveBeenCalledTimes(1)

      // 重试加载恢复 iframe
      const retryBtn = wrapper.findAll('button').find((b) => b.text().includes('重试加载'))!
      await retryBtn.trigger('click')
      await flushPromises()
      expect(wrapper.find('.drawio-fallback').exists()).toBe(false)
      expect(wrapper.find('iframe').exists()).toBe(true)
    } finally {
      wrapper.unmount()
    }
  })

  it('顶部 34px 工具条支持打开历史版本并恢复，以及暴露 exportFile', async () => {
    const createObjectURL = vi.fn(() => 'blob:export')
    const revokeObjectURL = vi.fn()
    URL.createObjectURL = createObjectURL
    URL.revokeObjectURL = revokeObjectURL
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

    const wrapper = mount(DrawioCanvas, {
      props: {
        sceneJson: EMPTY_DRAWIO_SCENE,
        sceneKey: 'd3:1',
        name: '流程',
        currentRevision: 3,
        versions: [
          { revision: 3, createdAt: '2026-12-20T10:00:00Z' },
          { revision: 2, createdAt: '2026-12-19T10:00:00Z' },
        ],
      },
    })
    try {
      const historyBtn = wrapper.findAll('button').find((b) => b.text().includes('历史版本'))!
      await historyBtn.trigger('click')
      expect(wrapper.emitted('load-versions')).toHaveLength(1)
      const v2Btn = wrapper.findAll('.version-row').find((b) => b.text().includes('版本 2'))!
      await v2Btn.trigger('click')
      expect(wrapper.emitted('restore-version')?.[0]?.[0]).toMatchObject({ revision: 2 })

      await (wrapper.vm as unknown as { exportFile: (f: 'drawio') => Promise<void> }).exportFile('drawio')
      expect(createObjectURL).toHaveBeenCalled()
      expect(clickSpy).toHaveBeenCalled()
    } finally {
      wrapper.unmount()
    }
  })

  it('加载超时后保留已保存状态条样式与图标，并输出完整非侵入式诊断日志', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const wrapper = mount(DrawioCanvas, {
      props: {
        sceneJson: EMPTY_DRAWIO_SCENE,
        sceneKey: 'd4:1',
        name: '未命名草图',
        syncStatusText: '已保存到账号',
        syncStatusKind: 'saved',
      },
    })
    try {
      const iframe = wrapper.get('iframe').element as HTMLIFrameElement
      const { fakeWindow } = attachFakeContentWindow(iframe)

      // 模拟 iframe 仅完成了 configure，随后在 init 前发生异常（如 CSP 拦截）
      await wrapper.get('iframe').trigger('load')
      dispatchDrawioMessage({ event: 'configure' }, fakeWindow)

      // 加载中：状态条仍忠实展示账号保存态，不误用告警/错误态
      const statusBefore = wrapper.get('.topbar-status')
      expect(statusBefore.classes()).toContain('status-saved')
      expect(statusBefore.classes()).not.toContain('status-error')
      expect(statusBefore.get('i').classes()).toContain('ri-checkbox-circle-line')

      await vi.advanceTimersByTimeAsync(10_000)
      await flushPromises()

      expect(wrapper.find('.drawio-fallback').exists()).toBe(true)
      // 回归验证：左上角必须仍为绿色已保存，绝不出现红色“⚠ 已保存到账号”
      const statusAfter = wrapper.get('.topbar-status')
      expect(statusAfter.text()).toBe('已保存到账号')
      expect(statusAfter.classes()).toContain('status-saved')
      expect(statusAfter.classes()).not.toContain('status-error')
      expect(statusAfter.get('i').classes()).toContain('ri-checkbox-circle-line')
      expect(statusAfter.get('i').classes()).not.toContain('ri-error-warning-line')

      // 诊断日志完整记录 iframe URL、origin、configure/init 状态与事件序列
      expect(warnSpy).toHaveBeenCalledWith(
        '[WAO Draw.io] 编辑器加载异常诊断',
        expect.objectContaining({
          reason: 'timeout',
          iframeSrc: expect.stringContaining('drawio/index.html?'),
          pageOrigin: window.location.origin,
          iframeLoaded: true,
          receivedConfigure: true,
          receivedInit: false,
          receivedEvents: ['configure'],
        }),
      )

      // 未传入 syncStatusText 时，降级态才展示只读预览模式错误态
      await wrapper.setProps({ syncStatusText: '' })
      const fallbackStatus = wrapper.get('.topbar-status')
      expect(fallbackStatus.text()).toBe('只读预览模式')
      expect(fallbackStatus.classes()).toContain('status-error')
      expect(fallbackStatus.get('i').classes()).toContain('ri-error-warning-line')
    } finally {
      wrapper.unmount()
    }
  })

  it('兼容 custom-scheme 下的 opaque origin ("null") 回退并继续拦截跨源消息', async () => {
    const originalLocation = window.location
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...originalLocation, origin: 'null' },
    })
    const wrapper = mount(DrawioCanvas, {
      props: {
        sceneJson: EMPTY_DRAWIO_SCENE,
        sceneKey: 'd5:1',
        name: '自定义协议草图',
      },
    })
    try {
      const iframe = wrapper.get('iframe').element as HTMLIFrameElement
      const { fakeWindow, postMessage } = attachFakeContentWindow(iframe)

      dispatchDrawioMessage({ event: 'configure' }, fakeWindow, 'https://evil.example')
      expect(postMessage).not.toHaveBeenCalled()

      dispatchDrawioMessage({ event: 'configure' }, fakeWindow, 'null')
      expect(postMessage).toHaveBeenCalledTimes(1)
      expect(postMessage.mock.calls[0]![1]).toBe('*')

      dispatchDrawioMessage({ event: 'init' }, fakeWindow, 'null')
      expect(wrapper.emitted('ready')).toHaveLength(1)
    } finally {
      wrapper.unmount()
      Object.defineProperty(window, 'location', {
        configurable: true,
        value: originalLocation,
      })
    }
  })

  it('忽略仅改动 <mxfile> 易变属性（modified/etag/agent/version/host）的 autosave，不触发无意义保存', async () => {
    const wrapper = mount(DrawioCanvas, {
      props: {
        sceneJson: EMPTY_DRAWIO_SCENE,
        sceneKey: 'd6:1',
        name: '未命名草图',
      },
    })
    try {
      const iframe = wrapper.get('iframe').element as HTMLIFrameElement
      const { fakeWindow } = attachFakeContentWindow(iframe)

      dispatchDrawioMessage({ event: 'init' }, fakeWindow)
      const volatileOnlyXml = EMPTY_DRAWIO_XML.replace(
        '<mxfile host="wao" compressed="false">',
        '<mxfile host="tauri.localhost" modified="2026-12-22T06:45:00.000Z" agent="Mozilla/5.0" etag="r1" version="33.0.7" compressed="false">',
      )
      dispatchDrawioMessage({ event: 'autosave', xml: volatileOnlyXml }, fakeWindow)
      await flushPromises()
      expect(wrapper.emitted('change')).toBeUndefined()

      // 真实图形改动仍正常发射 change
      dispatchDrawioMessage({ event: 'autosave', xml: UPDATED_XML }, fakeWindow)
      await flushPromises()
      expect(wrapper.emitted('change')).toHaveLength(1)
    } finally {
      wrapper.unmount()
    }
  })
})
