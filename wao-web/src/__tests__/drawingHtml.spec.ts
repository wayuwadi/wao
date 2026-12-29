import { describe, expect, it, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import type { AppState } from '@excalidraw/excalidraw/types'
import type { ExcalidrawEmbeddableElement } from '@excalidraw/excalidraw/element/types'
import DrawingHtmlDialog from '@/components/drawings/DrawingHtmlDialog.vue'
import { htmlAddress, localHtmlLink, persistedEmbed, readHtmlPage, renderHtmlEmbed, renderSharedHtmlEmbed } from '@/utils/drawingHtml'

const page = { name: 'demo.html', source: '<h1 id="C01">示例</h1><script>document.title = location.hash</script>' }
const embed = { id: 'a', type: 'embeddable', link: localHtmlLink('#C01'), customData: { waoHtml: page } } as unknown as ExcalidrawEmbeddableElement

describe('HTML 画板', () => {
  it('任意域名可用，禁止脚本、凭据及其他协议', () => {
    expect(htmlAddress('https://demo.example/page#C01')).toBe('https://demo.example/page#C01')
    for (const link of ['javascript:alert(1)', 'data:text/html,x', 'https://a:b@example.com', 'file:///secret.txt', '/relative']) {
      expect(htmlAddress(link)).toBe('')
    }
  })
  it('原生文件链接不保存绝对路径，保留定位，改成网址后移除旧源码', () => {
    const local = persistedEmbed({ ...embed, link: 'file:///private/demo.html#C01' })
    expect(local.link).toBe(localHtmlLink('C01'))
    expect(readHtmlPage(JSON.parse(JSON.stringify(local)))).toEqual(page)
    expect(persistedEmbed({ ...local, link: 'https://example.org/' }).customData).toEqual({})
  })
  it('选择文件并插入定位', async () => {
    const wrapper = mount(DrawingHtmlDialog, { props: { initial: { link: '' } },
      global: { stubs: { SettingsDialogShell: { template: '<div><slot/><slot name="footer"/></div>' } } } })
    const input = wrapper.get('input[type=file]')
    Object.defineProperty(input.element, 'files', { value: [new File([page.source], page.name)] })
    await input.trigger('change')
    await wrapper.get('input[placeholder="#C01"]').setValue('C01')
    await wrapper.findAll('button').find(b => b.text() === '嵌入画板')!.trigger('click')
    await flushPromises()
    expect(wrapper.emitted('apply')?.[0]).toEqual([{ link: embed.link, page }])
    wrapper.unmount()
  })
  it('只在激活后运行脚本，隔离来源并在页面代码之前设置定位', async () => {
    const host = document.createElement('div')
    const root = createRoot(host)
    try {
      const render = (active: boolean) => flushSync(() => root.render(renderHtmlEmbed(embed, {
        activeEmbeddable: active ? { element: embed, state: 'active' } : null,
      } as AppState)))
      render(false)
      await vi.waitFor(() => expect(host.querySelector('iframe')?.getAttribute('sandbox')).toBe(''))
      expect(host.querySelector('iframe')?.srcdoc).toContain(`script-src 'none'`)
      render(true)
      await vi.waitFor(() => expect(host.querySelector('iframe')?.getAttribute('sandbox')).toBe('allow-scripts'))
      const html = host.querySelector('iframe')!.srcdoc
      expect(html).toContain('location.hash="#C01"')
      expect(html.indexOf('location.hash=')).toBeLessThan(html.indexOf('<h1'))
    } finally { root.unmount() }
  })
  it('公开只读渲染仅允许隔离沙箱 srcdoc，禁止 allow-same-origin 与外链 iframe', async () => {
    const host = document.createElement('div')
    const root = createRoot(host)
    try {
      const renderShared = (el: ExcalidrawEmbeddableElement, active: boolean) =>
        flushSync(() => root.render(renderSharedHtmlEmbed(el, {
          activeEmbeddable: active ? { element: el, state: 'active' } : null,
        } as AppState)))

      renderShared(embed, false)
      await vi.waitFor(() => expect(host.querySelector('iframe')?.getAttribute('sandbox')).toBe(''))
      const preview = host.querySelector('iframe')!
      expect(preview.getAttribute('referrerpolicy')).toBe('no-referrer')
      expect(preview.hasAttribute('src')).toBe(false)
      expect(preview.getAttribute('sandbox')).not.toContain('allow-same-origin')
      expect(preview.srcdoc).toContain(`default-src 'none'`)
      expect(preview.srcdoc).toContain(`script-src 'none'`)

      renderShared(embed, true)
      await vi.waitFor(() => expect(host.querySelector('iframe')?.getAttribute('sandbox')).toBe('allow-scripts'))
      const activeFrame = host.querySelector('iframe')!
      expect(activeFrame.getAttribute('referrerpolicy')).toBe('no-referrer')
      expect(activeFrame.hasAttribute('src')).toBe(false)
      expect(activeFrame.getAttribute('sandbox')).toBe('allow-scripts')
      expect(activeFrame.getAttribute('sandbox')).not.toContain('allow-same-origin')
      expect(activeFrame.srcdoc).toContain('location.hash="#C01"')

      const external = { id: 'ext', type: 'embeddable', link: 'https://example.test/page', customData: {} } as unknown as ExcalidrawEmbeddableElement
      renderShared(external, true)
      expect(host.querySelector('iframe')).toBeNull()
      expect(host.textContent).toContain('此嵌入内容未在公开分享中开放')
      expect(host.textContent).not.toContain('导入 HTML')
    } finally { root.unmount() }
  })
})

describe.each(['tauri://localhost', 'http://tauri.localhost'])('%s 画板独立页面容器', origin => {
  it.each([true, false])('双击前不发送内容，激活后仅向匹配窗口的一次性通道传入页面 local=%s', (local) => {
    vi.stubGlobal('location', new URL(origin + '/drawings'))
    vi.stubGlobal('waoDesktop', {})
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const element = local ? embed : { ...embed, link: 'https://demo.example/view', customData: {} }
    const render = (active: boolean) => flushSync(() => root.render(renderHtmlEmbed(element, {
      activeEmbeddable: active ? { element, state: 'active' } : null,
    } as AppState)))
    try {
      render(false)
      expect(host.querySelector('iframe[src]')).toBeNull()
      render(true)
      const frame = host.querySelector('iframe')!
      expect(frame.getAttribute('sandbox')).toBe('allow-scripts')
      expect(frame.getAttribute('src')).toMatch(/^\/_wao\/drawing-frame#[\d-]+$/)
      expect(frame.hasAttribute('srcdoc')).toBe(false)
      const token = frame.getAttribute('src')!.split('#')[1]
      const port = { postMessage: vi.fn(), close: vi.fn() }
      function signal(source: Window, drawingFrame?: string) {
        const event = new MessageEvent('message', { source, data: { drawingFrame } })
        Object.defineProperty(event, 'ports', { value: [port] })
        window.dispatchEvent(event)
      }
      signal(window, token)
      signal(frame.contentWindow!, 'wrong')
      expect(port.postMessage).not.toHaveBeenCalled()
      signal(frame.contentWindow!, token)
      signal(frame.contentWindow!, token)
      expect(port.postMessage).toHaveBeenCalledExactlyOnceWith(local
        ? { html: expect.stringContaining('location.hash="#C01"') } : { url: element.link })
      expect(port.close).toHaveBeenCalledOnce()
    } finally {
      root.unmount()
      host.remove()
      vi.unstubAllGlobals()
    }
  })
})
