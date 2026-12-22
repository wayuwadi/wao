import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import OfflineDrawings from '@/components/drawings/OfflineDrawings.vue'
import { setOfflineDrawingOwner, drawingWorkspace } from '@/utils/drawingWorkspace'
import * as drawingDrafts from '@/utils/drawingDrafts'
import { buildDrawioEnvelope } from '@/utils/drawioScene'

vi.mock('@/utils/drawingDrafts', () => ({
  readDrawingSnapshot: vi.fn(),
  readDrawingDraft: vi.fn(),
}))

vi.mock('@excalidraw/excalidraw', () => ({
  Excalidraw: () => null,
}))

const DRAWIO_XML =
  '<mxfile host="wao" compressed="false"><diagram id="page-1" name="Page-1"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="2" value="离线架构" vertex="1" parent="1"/></root></mxGraphModel></diagram></mxfile>'

describe('OfflineDrawings Draw.io 离线查看与导出', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    vi.clearAllMocks()
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')))
    setOfflineDrawingOwner('acc1', 'm1')
    drawingWorkspace('acc1', 'm1').write(['d-drawio'], 'd-drawio')
    vi.mocked(drawingDrafts.readDrawingSnapshot).mockResolvedValue({
      id: 'd-drawio',
      title: '离线流程图',
      revision: 2,
      sceneJson: buildDrawioEnvelope({
        xml: DRAWIO_XML,
        previewSvg: '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="120" height="80"/></svg>',
      }),
    })
    vi.mocked(drawingDrafts.readDrawingDraft).mockResolvedValue(null)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('识别 wao-drawio 展示安全 <img> 缓存预览并支持导出 .drawio 源文件', async () => {
    const createObjectURL = vi.fn(() => 'blob:offline-drawio')
    const revokeObjectURL = vi.fn()
    URL.createObjectURL = createObjectURL
    URL.revokeObjectURL = revokeObjectURL
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

    const wrapper = mount(OfflineDrawings)
    try {
      await flushPromises()
      const img = wrapper.get('.offline-drawio-img')
      expect(img.attributes('src')?.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true)
      expect(wrapper.text()).toContain('离线查看 · 已保存到本机')

      const exportBtn = wrapper.findAll('button').find((b) => b.text().includes('导出 .drawio'))!
      await exportBtn.trigger('click')
      expect(createObjectURL).toHaveBeenCalledTimes(1)
      expect(clickSpy).toHaveBeenCalledTimes(1)
    } finally {
      wrapper.unmount()
    }
  })
})
