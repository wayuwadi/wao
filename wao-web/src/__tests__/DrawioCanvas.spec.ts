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
})
