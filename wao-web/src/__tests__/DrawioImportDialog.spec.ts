import { describe, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import DrawioImportDialog from '@/components/drawings/DrawioImportDialog.vue'

const VALID_MODEL = `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="2" value="服务 A" vertex="1" parent="1"/><mxCell id="3" value="服务 B" vertex="1" parent="1"/><mxCell id="4" value="调用" edge="1" source="2" target="3" parent="1"/></root></mxGraphModel>`

describe('DrawioImportDialog', () => {
  it('支持实时预检粘贴的 AI Markdown 围栏 XML 并展示节点与连线统计', async () => {
    const wrapper = mount(DrawioImportDialog, {
      attachTo: document.body,
      props: { initialMode: 'paste', hasExistingContent: true },
      global: {
        stubs: {
          SettingsDialogShell: {
            template: '<div class="dialog-shell"><slot /><slot name="footer" /></div>',
          },
        },
      },
    })
    try {
      expect(wrapper.text()).toContain('导入将替换当前画板内容')
      const importBtn = () =>
        wrapper.findAll('button').find((b) => b.text().includes('导入到画板'))!
      expect(importBtn().attributes('disabled')).toBeDefined()

      await wrapper.get('textarea').setValue(`\`\`\`xml\n${VALID_MODEL}\n\`\`\``)
      await flushPromises()

      expect(wrapper.text()).toContain('校验通过 · 1 页 · 2 个节点 · 1 条连线')
      expect(importBtn().attributes('disabled')).toBeUndefined()

      await importBtn().trigger('click')
      const emitted = wrapper.emitted('import')
      expect(emitted).toHaveLength(1)
      const payload = emitted![0]![0] as { xml: string; metadata: { nodeCount: number; edgeCount: number } }
      expect(payload.xml).toContain('<mxfile host="wao" compressed="false">')
      expect(payload.metadata.nodeCount).toBe(2)
      expect(payload.metadata.edgeCount).toBe(1)
    } finally {
      wrapper.unmount()
    }
  })

  it('拒绝 XXE 与非法 XML 并显示友好中文错误提示', async () => {
    const wrapper = mount(DrawioImportDialog, {
      global: {
        stubs: {
          SettingsDialogShell: {
            template: '<div class="dialog-shell"><slot /><slot name="footer" /></div>',
          },
        },
      },
    })
    try {
      await wrapper.get('textarea').setValue('<!DOCTYPE svg><mxfile><diagram/></mxfile>')
      await flushPromises()
      expect(wrapper.get('[role="alert"]').text()).toContain('不安全的 XML')

      await wrapper.get('textarea').setValue('<mxfile><broken>')
      await flushPromises()
      expect(wrapper.get('[role="alert"]').text()).toContain('解析失败')
    } finally {
      wrapper.unmount()
    }
  })

  it('支持切换文件模式并解析 .drawio.svg 与拦截超大文件', async () => {
    const wrapper = mount(DrawioImportDialog, {
      props: { initialMode: 'file' },
      global: {
        stubs: {
          SettingsDialogShell: {
            template: '<div class="dialog-shell"><slot /><slot name="footer" /></div>',
          },
        },
      },
    })
    try {
      const escaped = `<mxfile host="wao" compressed="false"><diagram id="p1" name="Page-1">${VALID_MODEL}</diagram></mxfile>`
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
      const svgFile = new File(
        [`<svg xmlns="http://www.w3.org/2000/svg" content="${escaped}"></svg>`],
        'arch.drawio.svg',
        { type: 'image/svg+xml' },
      )
      await wrapper.get('.drop-zone').trigger('drop', {
        dataTransfer: { files: [svgFile] },
      })
      await flushPromises()

      expect(wrapper.text()).toContain('arch.drawio.svg')
      expect(wrapper.text()).toContain('校验通过 · 1 页 · 2 个节点 · 1 条连线')

      const hugeFile = { name: 'huge.drawio', size: 11 * 1024 * 1024, text: async () => '' } as File
      await wrapper.get('.drop-zone').trigger('drop', {
        dataTransfer: { files: [hugeFile] },
      })
      await flushPromises()
      expect(wrapper.get('[role="alert"]').text()).toContain('10 MB')
    } finally {
      wrapper.unmount()
    }
  })
})
