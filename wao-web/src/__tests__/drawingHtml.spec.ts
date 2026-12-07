import { describe, expect, it, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import type { AppState } from '@excalidraw/excalidraw/types'
import type { ExcalidrawEmbeddableElement } from '@excalidraw/excalidraw/element/types'
import DrawingHtmlDialog from '@/components/drawings/DrawingHtmlDialog.vue'
import { htmlAddress, localHtmlLink, persistedEmbed, readHtmlPage, renderHtmlEmbed } from '@/utils/drawingHtml'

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
})
