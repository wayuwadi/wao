import { describe, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import WaoSelect from '@/components/ui/WaoSelect.vue'

describe('WaoSelect', () => {
  const options = [
    { value: 'a', label: '按目录' },
    { value: 'b', label: '最近更新', description: '按修改时间排序' },
    { value: 'c', label: '禁用项', disabled: true },
  ]

  it('打开自定义下拉菜单、切换选项并触发 update:modelValue 与 change', async () => {
    const wrapper = mount(WaoSelect, {
      props: { modelValue: 'a', options, ariaLabel: '排序方式', size: 'compact' },
    })
    const trigger = wrapper.get('[role="combobox"]')
    expect(trigger.text()).toContain('按目录')
    expect(trigger.attributes('data-value')).toBe('a')

    await trigger.trigger('click')
    const rendered = wrapper.findAll('[role="option"]')
    expect(rendered).toHaveLength(3)
    expect(rendered[0]!.attributes('aria-selected')).toBe('true')
    expect(rendered[2]!.attributes('disabled')).toBeDefined()

    await rendered[1]!.trigger('click')
    await flushPromises()
    expect(wrapper.emitted('update:modelValue')).toEqual([['b']])
    expect(wrapper.emitted('change')).toEqual([['b']])
    expect(wrapper.find('[role="listbox"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('禁用状态不展开菜单', async () => {
    const wrapper = mount(WaoSelect, {
      props: { modelValue: 'a', options, ariaLabel: '禁用选择', disabled: true },
    })
    await wrapper.get('[role="combobox"]').trigger('click')
    expect(wrapper.find('[role="listbox"]').exists()).toBe(false)
    wrapper.unmount()
  })
})
