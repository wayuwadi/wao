import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick, ref, watch } from 'vue'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import ConfirmActionDialog from '@/components/ui/ConfirmActionDialog.vue'
import DataLoadStatus from '@/components/ui/DataLoadStatus.vue'
import SaveHint from '@/components/ui/SaveHint.vue'
import SettingsSearch from '@/components/settings/SettingsSearch.vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import { vDialogFocus } from '@/utils/dialogFocus'
import type { DataDomain, DataLoadState } from '@/stores/data'
import { DATA_DOMAIN_LABELS } from '@/utils/pageDataDomains'

enableAutoUnmount(afterEach)
afterEach(() => { document.body.innerHTML = '' })

describe('确认操作的可恢复反馈', () => {
  it('已聚焦的入口打开弹窗后优先聚焦指定输入框，关闭恢复入口', async () => {
    const trigger = document.body.appendChild(document.createElement('button'))
    trigger.focus()
    const w = mount(SettingsDialogShell, { props: { title: '创建' }, attachTo: document.body,
      slots: { default: '<input><textarea autofocus>草稿</textarea>' } })
    await flushPromises()
    expect(document.activeElement).toBe(document.querySelector('textarea'))
    expect((document.activeElement as HTMLTextAreaElement).value).toBe('草稿')
    w.unmount()
    expect(document.activeElement).toBe(trigger)
  })
  it('自动跳过非输入控件、禁用、隐藏、只读及内层弹窗', async () => {
    mount(SettingsDialogShell, { props: { title: '选择' }, attachTo: document.body,
      slots: { default: `<button>关闭</button><input type="checkbox"><input type="file">
        <input readonly><input inert><fieldset disabled><input autofocus></fieldset>
        <div style="display:none"><input></div><div role="dialog"><input></div>
        <input type="search"><textarea></textarea>` } })
    await flushPromises()
    expect(document.activeElement).toBe(document.querySelector('input[type="search"]'))
  })
  it.each([true, false])('表单异步就绪时仅在用户未主动操作时聚焦，用户已操作 %s', async (interacted) => {
    mount(SettingsDialogShell, { props: { title: '搜索' }, attachTo: document.body,
      slots: { default: '<input disabled>' } })
    await flushPromises()
    const field = document.querySelector('input')!
    const close = document.querySelector<HTMLButtonElement>('.dialog-close')!
    if (interacted) close.focus()
    field.disabled = false
    await flushPromises()
    expect(document.activeElement).toBe(interacted ? close : field)
  })
  it('独立表单和内嵌设置不抢走已有的输入焦点', async () => {
    const w = mount(defineComponent({
      directives: { dialogFocus: vDialogFocus }, components: { SettingsDialogShell },
      template: '<div v-dialog-focus><input type="search"></div><SettingsDialogShell title="内嵌" embedded><input /></SettingsDialogShell>',
    }), { attachTo: document.body })
    await flushPromises()
    expect(document.activeElement).toBe(w.get('[type="search"]').element)
  })
  it('标题默认完整换行，按需限行仍保留完整的名称与读屏文本', async () => {
    const title = '很长的资源名称'.repeat(35)
    const wrapper = mount(SettingsDialogShell, { props: { title }, attachTo: document.body })
    const heading = () => document.querySelector<HTMLHeadingElement>('[role="dialog"] h2')!
    expect(heading().classList.contains('limited-title')).toBe(false)
    await wrapper.setProps({ titleMaxLines: 2 })
    expect(heading().classList.contains('limited-title')).toBe(true)
    expect(heading().style.getPropertyValue('--dialog-title-lines')).toBe('2')
    expect(heading().textContent).toBe(title)
    expect(heading().title).toBe(title)
    expect(heading().getAttribute('aria-label')).toBe(title)
    await wrapper.setProps({ titleMaxLines: undefined })
    expect(heading().classList.contains('limited-title')).toBe(false)
  })
  it('业务表单已主动聚焦输入框时，外壳不会在挂载后抢回焦点', async () => {
    const Host = defineComponent({
      components: { SettingsDialogShell },
      setup() {
        const open = ref(false), input = ref<HTMLInputElement>()
        watch(open, async (visible) => {
          if (visible) { await nextTick(); input.value?.focus() }
        })
        return { open, input }
      },
      template: '<button @click="open=true">打开表单</button><SettingsDialogShell v-if="open" title="表单"><input ref="input" aria-label="名称" /></SettingsDialogShell>',
    })
    const wrapper = mount(Host, { attachTo: document.body })
    await wrapper.get('button').trigger('click'); await flushPromises()
    expect(document.activeElement).toBe(document.querySelector('[aria-label="名称"]'))
  })
  it('编辑器已经消费的 Tab 保持编辑焦点，不被外层焦点循环覆盖', async () => {
    mount(SettingsDialogShell, { props: { title: '写作' }, slots: { default: '<div contenteditable="true" tabindex="0">正文</div>' }, attachTo: document.body })
    await flushPromises()
    const editor = document.querySelector<HTMLElement>('[contenteditable]')!
    editor.focus()
    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    tab.preventDefault()
    editor.dispatchEvent(tab)
    expect(document.activeElement).toBe(editor)
  })
  it('内层弹窗消费 Tab 后，外层不再次移动焦点', async () => {
    mount(SettingsDialogShell, { props: { title: '外层' }, slots: { default: () => h(SettingsDialogShell, { title: '内层' }, () => h('button', '内层最后操作')) }, attachTo: document.body, global: { stubs: { teleport: true } } })
    await flushPromises()
    const inner = document.querySelector<HTMLElement>('[aria-label="内层"]')!
    expect(document.activeElement).toBe(inner)
    const last = inner.querySelector<HTMLButtonElement>('.dialog-content button')!
    last.focus()
    last.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
    expect(document.activeElement).toBe(inner.querySelector('.dialog-close'))
  })
  it('初始焦点反向 Tab 留在弹窗内，跳过隐藏控件并包含链接', async () => {
    mount(SettingsDialogShell, { props: { title: '键盘演示' }, slots: { default: '<div style="display:none"><button>隐藏按钮</button></div><a href="#help">帮助</a>', footer: '<button>取消</button>' }, attachTo: document.body })
    await flushPromises()
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    expect(document.activeElement).toBe(dialog)
    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }))
    expect(document.activeElement?.textContent).toBe('取消')
    // jsdom 不执行默认 Tab 行为，手动聚焦首项再验证边界循环。
    const close = document.querySelector<HTMLElement>('.dialog-close')!
    close.focus()
    close.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }))
    expect(document.activeElement?.textContent).toBe('取消')
  })
  it('确认前不执行；失败保留原因；重试期间禁止重复提交和关闭', async () => {
    let finish!: () => void
    const run = vi.fn<() => Promise<void>>().mockRejectedValueOnce(new Error('删除失败，文件仍保留')).mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
    const wrapper = mount(ConfirmActionDialog, { props: { action: { title: '删除文件', description: '删除示例.txt，不可恢复。', run } }, attachTo: document.body })
    const button = () => document.querySelector<HTMLButtonElement>('.confirmation-actions .wao-button--danger')!
    expect(run).not.toHaveBeenCalled()
    button().click()
    await flushPromises()
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('文件仍保留')
    expect(wrapper.emitted('close')).toBeUndefined()
    button().click()
    await flushPromises()
    expect(button().disabled).toBe(true)
    expect(document.querySelector<HTMLButtonElement>('.dialog-close')?.disabled).toBe(true)
    button().click()
    document.querySelector('.settings-dialog-mask')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flushPromises()
    expect(run).toHaveBeenCalledTimes(2)
    expect(wrapper.emitted('close')).toBeUndefined()
    finish()
    await flushPromises()
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('取消不执行删除', async () => {
    const run = vi.fn<() => void>()
    const wrapper = mount(ConfirmActionDialog, { props: { action: { title: '删除文件', description: '示例', run } }, attachTo: document.body })
    document.querySelector<HTMLButtonElement>('.confirmation-actions .wao-button--secondary')!.click()
    await flushPromises()
    expect(run).not.toHaveBeenCalled()
    expect(wrapper.emitted('close')).toHaveLength(1)
  })
})

it('其他模块仍加载时可重试当前失败模块，次要错误默认折叠', async () => {
  const states = Object.fromEntries(Object.keys(DATA_DOMAIN_LABELS).map(domain => [domain, 'loaded'])) as Record<DataDomain, DataLoadState>
  states.docs = 'error'; states.files = 'error'; states.tasks = 'loading'
  const wrapper = mount(DataLoadStatus, { props: { states, activeDomains: ['docs'] } })
  expect(wrapper.get('[role="alert"]').text()).toContain('文档读取失败')
  expect(wrapper.get('[role="alert"]').text()).not.toContain('文件超时')
  expect(wrapper.get('details').attributes('open')).toBeUndefined()
  expect(wrapper.find('[role="status"]').exists()).toBe(false)
  await wrapper.get('[aria-label="重新读取文档"]').trigger('click')
  expect(wrapper.emitted('retry')).toEqual([['docs']])
})

it('保存重试覆盖旧错误，草稿不误报为已同步', async () => {
  const wrapper = mount(SaveHint, { props: { failed: true, errorMessage: '网络中断', savedAt: '2026-10-29T09:00:00Z' } })
  expect(wrapper.get('[role="status"]').text()).toBe('网络中断')
  await wrapper.setProps({ saving: true })
  expect(wrapper.text()).toBe('保存中…')
  await wrapper.setProps({ saving: false, failed: false, draft: true })
  expect(wrapper.text()).toBe('本机草稿 · 尚未同步')
})

it('临时读取故障简洁反馈，自动恢复无需逐项点击', () => {
  const states = Object.fromEntries(Object.keys(DATA_DOMAIN_LABELS).map(domain => [domain, 'loaded'])) as Record<DataDomain, DataLoadState>
  states.knowledge = 'error'; states.files = 'error'
  const wrapper = mount(DataLoadStatus, { props: { states, activeDomains: ['knowledge'], recovering: new Set<DataDomain>(['knowledge', 'files']) } })
  expect(wrapper.text()).toContain('连接暂时不稳定')
  expect(wrapper.text()).not.toContain('正在自动重新读取')
  expect(wrapper.text()).not.toContain('timeout of 10000ms exceeded')
  expect(wrapper.findAll('button')).toHaveLength(0)
})

it('设置搜索只发出导航意图，导航未完成时保留搜索结果', async () => {
  const wrapper = mount(SettingsSearch, { props: { currentTab: 'common' } })
  await wrapper.get('input').setValue('密码')
  expect(wrapper.text()).toContain('账号与登录')
  await wrapper.findAll('button').find(button => button.text().includes('账号与登录'))!.trigger('click')
  expect(wrapper.emitted('navigate')).toEqual([['account']])
  expect(wrapper.get<HTMLInputElement>('input').element.value).toBe('密码')
  await wrapper.setProps({ currentTab: 'account' })
  expect(wrapper.get<HTMLInputElement>('input').element.value).toBe('')
})

it('设置搜索能找到每周起始日，中文取消候选不清词，清除后可继续输入', async () => {
  const wrapper = mount(SettingsSearch, { attachTo: document.body, props: { currentTab: 'common' } })
  const input = wrapper.get<HTMLInputElement>('input')
  await input.setValue('每周')
  expect(wrapper.text()).toContain('外观与陪伴')
  await input.trigger('keydown', { key: 'Escape', isComposing: true })
  await input.trigger('keydown', { key: 'Escape', keyCode: 229 })
  expect(input.element.value).toBe('每周')
  await wrapper.get('.clear-search').trigger('click')
  expect(input.element.value).toBe('')
  expect(document.activeElement).toBe(input.element)
  wrapper.unmount()
})

it('各模块刷新不渲染全局提示', async () => {
  const states = Object.fromEntries(Object.keys(DATA_DOMAIN_LABELS).map(domain => [domain, 'loaded'])) as Record<DataDomain, DataLoadState>
  const wrapper = mount(DataLoadStatus, { props: { states, activeDomains: ['docs', 'tasks', 'schedule'] } })
  for (const domain of ['docs', 'tasks', 'schedule'] as DataDomain[]) {
    await wrapper.setProps({ states: { ...states, [domain]: 'loading' } })
    expect(wrapper.find('[role="status"]').exists()).toBe(false)
    expect(wrapper.text()).toBe('')
    expect(wrapper.find('.data-load-status').exists()).toBe(false)
    await wrapper.setProps({ states: { ...states } })
    expect(wrapper.find('[role="status"]').exists()).toBe(false)
  }
})
