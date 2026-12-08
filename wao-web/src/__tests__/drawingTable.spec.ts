import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { emptyTable, pasteCells, readTable, drawTable, type TableData } from '@/utils/drawingTable'
import DrawingTableDialog from '@/components/drawings/DrawingTableDialog.vue'

vi.mock('@excalidraw/excalidraw', () => ({
  convertToExcalidrawElements: (items: Array<{ id: string; label?: { text: string } }>) =>
    items.flatMap(item => item.label ? [item, { id: 'label-' + item.id, type: 'text', containerId: item.id,
      ...item.label, originalText: item.label.text, height: 20, width: 64 }] : [item]),
  newElementWith: (el: object, patch: object) => ({ angle: 0, ...el, ...patch }),
}))

describe('画板表格', () => {
  it('按剪贴板范围填表，保留空白、引号和多行单元格，越界不改原表', () => {
    const cells = pasteCells(emptyTable().cells, 0, 0, '标题\t备注\r\n示例\t"第一行\n""第二行"""\r\n')
    expect(cells.map(line => line.map(c => c.text))).toEqual([['标题', '备注'], ['示例', '第一行\n"第二行"']])
    const next = pasteCells(cells, 1, 1, '代办\t\t已完成')
    expect(next[1]!.map(c => c.text)).toEqual(['示例', '代办', '', '已完成'])
    expect(() => pasteCells(cells, 0, 0, '格\t'.repeat(12))).toThrow('最多')
    expect(cells[0]).toHaveLength(2)
  })

  it('整表同组，重新读取绑定文字并保留已有单元格 ID、位置和其他画板内容', () => {
    const data = emptyTable()
    data.cells = pasteCells(data.cells, 0, 0, '事项\t进度\n评审\t待办')
    const first = drawTable([], data, { x: 300, y: 200 })
    const group = Object.keys(first.selectedGroupIds)[0]!
    expect(Object.keys(first.selectedElementIds)).toHaveLength(4)
    const scene = JSON.parse(JSON.stringify(first.elements))
    const original = readTable(scene, group)!
    expect(original.data.cells[1]![0]!.text).toBe('评审')
    original.data.cells[1]![0]!.text = '复核'
    original.data.cells.push([{ text: '验收' }, { text: '' }])
    const updated = drawTable(scene, original.data, { x: 0, y: 0 }, original)
    const after = readTable(updated.elements, group)!
    expect(after.data.cells[1]![0]).toEqual({ id: original.data.cells[1]![0]!.id, text: '复核' })
    expect([after.x, after.y]).toEqual([original.x, original.y])
    expect(after.data.cells).toHaveLength(3)
    scene[0].locked = true
    expect(readTable(scene, group)).toBeUndefined()
  })

  it('以当前单元格插入、删除和撤销，提交前不写入画布', async () => {
    const data = emptyTable()
    const wrapper = mount(DrawingTableDialog, { props: { modelValue: data, start: [0, 0], editing: false, error: '',
      'onUpdate:modelValue': (value: TableData) => { void wrapper.setProps({ modelValue: value }) } },
      global: { stubs: { SettingsDialogShell: { template: '<div><slot/><slot name="footer"/></div>' } } } })
    const click = (label: string) => wrapper.findAll('button').find(b => b.text() === label)!.trigger('click')
    await wrapper.get('textarea').setValue('项目')
    await click('右侧加列')
    expect(wrapper.findAll('textarea')).toHaveLength(16)
    await click('删除当前行')
    expect(wrapper.findAll('textarea')).toHaveLength(12)
    await click('撤销删除')
    expect(wrapper.get('textarea').element.value).toBe('项目')
    expect(wrapper.emitted('apply')).toBeUndefined()
    await click('插入画板')
    expect(wrapper.emitted('apply')).toHaveLength(1)
    wrapper.unmount()
  })
})
