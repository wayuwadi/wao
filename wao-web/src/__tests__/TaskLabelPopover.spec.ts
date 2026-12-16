import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { nextTick, reactive } from 'vue'
import TaskHashLabels from '@/components/task/TaskHashLabels.vue'
import TaskLabelEditor from '@/components/task/TaskLabelEditor.vue'

const fixture = vi.hoisted(() => ({ store: null as any }))
vi.mock('@/stores/taskLabels', () => ({ useTaskLabelsStore: () => fixture.store }))
vi.mock('@/composables/taskChangeFeedback', () => ({ labelFeedback: vi.fn() }))
enableAutoUnmount(afterEach)
const draftKey = 'wao-task-label-draft:account:member:t1:'
beforeEach(() => {
  localStorage.clear()
  fixture.store = reactive({
    identity: 'account:member', ready: true, loading: false, error: '', catalog: ['研发', '待确认'],
    get: () => ({ taskId: 't1', subId: '', revision: 4, tags: ['研发'] }),
    save: vi.fn(async (value: any) => ({ ...value, revision: 5 })), load: vi.fn(),
  })
})
afterEach(() => { vi.restoreAllMocks(); document.body.innerHTML = '' })
function input() { return document.querySelector<HTMLInputElement>('[aria-label="搜索或新建标签"]')! }
async function open() {
  const wrapper = mount(TaskLabelEditor, { props: { taskId: 't1', inline: true }, attachTo: document.body })
  await wrapper.get('button[aria-haspopup="dialog"]').trigger('click')
  await flushPromises()
  return wrapper
}
async function enter(text: string) {
  input().value = text
  input().dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
}

describe('任务标签紧凑浮层', () => {
  it('浮层挂到正文外，保持触发按钮并将焦点交给输入框', async () => {
    const wrapper = await open()
    expect(wrapper.find('form').exists()).toBe(false)
    expect(document.querySelector('.cell-menu form[role="dialog"]')).not.toBeNull()
    expect(wrapper.get('button[aria-haspopup="dialog"]').attributes('aria-expanded')).toBe('true')
    expect(document.activeElement).toBe(input())
  })
  it('Escape收起时保留草稿与原修订号，再打开继续编辑', async () => {
    const wrapper = await open()
    await enter('研发，尚未提交')
    input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await nextTick()
    expect(document.querySelector('.cell-menu')).toBeNull()
    expect(document.activeElement).toBe(wrapper.get('button[aria-haspopup="dialog"]').element)
    expect(JSON.parse(localStorage.getItem(draftKey)!)).toEqual({ text: '研发，尚未提交', revision: 4 })
    await wrapper.get('button[aria-haspopup="dialog"]').trigger('click')
    await flushPromises()
    expect(input().value).toBe('研发，尚未提交')
    expect(fixture.store.save).not.toHaveBeenCalled()
  })
  it('点外部只关闭浮层，明确取消才清除草稿', async () => {
    const wrapper = await open()
    await enter('草稿')
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    await nextTick()
    expect(localStorage.getItem(draftKey)).not.toBeNull()
    await wrapper.get('button[aria-haspopup="dialog"]').trigger('click')
    await flushPromises()
    const cancel = [...document.querySelectorAll<HTMLButtonElement>('.cell-menu button')].find(b => b.textContent === '取消')!
    cancel.click()
    await nextTick()
    expect(localStorage.getItem(draftKey)).toBeNull()
    expect(wrapper.emitted('done')).toHaveLength(1)
  })
  it('保存失败保留输入和错误，重试使用原任务与修订号', async () => {
    fixture.store.save.mockRejectedValueOnce(new Error('offline'))
    const wrapper = await open()
    await enter('研发，研发，新标签')
    document.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await flushPromises()
    expect(input().value).toBe('研发，研发，新标签')
    expect(document.querySelector('.cell-menu [role="alert"]')?.textContent).toContain('草稿已保留')
    expect(localStorage.getItem(draftKey)).not.toBeNull()
    document.querySelector<HTMLButtonElement>('.label-error button')!.click()
    await flushPromises()
    expect(fixture.store.save).toHaveBeenLastCalledWith({ taskId: 't1', subId: '', revision: 4, tags: ['研发', '新标签'] })
    expect(localStorage.getItem(draftKey)).toBeNull()
    expect(wrapper.emitted('done')).toBeUndefined()
    expect(input().value).toBe('')
  })
  it('保存期间不能被Escape或外部点击打断', async () => {
    let resolve!: (value: unknown) => void
    fixture.store.save.mockReturnValueOnce(new Promise(r => { resolve = r }))
    await open()
    await enter('新增')
    document.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await nextTick()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    await nextTick()
    expect(document.querySelector('.cell-menu')).not.toBeNull()
    expect(input().readOnly).toBe(true)
    resolve({ taskId: 't1', subId: '', revision: 5, tags: ['研发'] })
    await flushPromises()
    expect(document.querySelector('.cell-menu')).not.toBeNull()
  })
  it('本机草稿写入失败时不收起浮层，避免重新打开覆盖尚未保护的输入', async () => {
    await open()
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
    await enter('不能丢失的标签')
    input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    await nextTick()
    expect(input().value).toBe('不能丢失的标签')
    expect(document.querySelector('.cell-menu [role="alert"]')?.textContent).toContain('无法保护本机草稿')
  })
  it('重新读取期间切换账号，不将旧账号草稿写入新账号', async () => {
    let resolve!: () => void
    fixture.store.load.mockReturnValueOnce(new Promise<void>(r => { resolve = r }))
    fixture.store.error = '读取失败'
    const wrapper = await open()
    await enter('旧账号未保存标签')
    const reload = [...document.querySelectorAll<HTMLButtonElement>('.cell-menu button')].find(b => b.textContent?.includes('重新读取'))!
    reload.click()
    fixture.store.identity = 'other:member'
    fixture.store.error = ''
    await nextTick()
    resolve()
    await flushPromises()
    expect(localStorage.getItem('wao-task-label-draft:other:member:t1:')).toBeNull()
    expect(JSON.parse(localStorage.getItem(draftKey)!).text).toBe('旧账号未保存标签')
    await wrapper.get('button[aria-haspopup="dialog"]').trigger('click')
    await flushPromises()
    expect(input().value).toBe('')
  })
  it('独立快捷窗口自动打开时沿用内嵌表单，不再套一层浮层', async () => {
    const wrapper = mount(TaskLabelEditor, { props: { taskId: 't1', autoOpen: true }, attachTo: document.body })
    await flushPromises()
    expect(wrapper.find('form').exists()).toBe(true)
    expect(document.querySelector('.cell-menu')).toBeNull()
    expect(document.activeElement).toBe(input())
  })
})

it('连续点选卡片立即更新，第二笔保存沿用首笔返回的版本', async () => {
  const current = reactive(fixture.store.get())
  fixture.store.get = () => current
  let resolve!: () => void
  fixture.store.save.mockImplementationOnce(async (value: typeof current) => {
    await new Promise<void>(done => { resolve = done })
    Object.assign(current, value, { revision:5 })
    return current
  })
  await open()
  const click = (tag:string) => document.querySelector<HTMLButtonElement>('.suggestions button[aria-label="'+tag+'"]')!.click()
  click('待确认')
  click('研发')
  await nextTick()
  expect(fixture.store.save).toHaveBeenCalledTimes(1)
  expect(fixture.store.save.mock.calls[0][0]).toMatchObject({tags:['研发','待确认'],revision:4})
  expect(document.querySelector('.suggestions [aria-label="研发"]')?.getAttribute('aria-pressed')).toBe('false')
  resolve()
  await flushPromises()
  expect(fixture.store.save).toHaveBeenCalledTimes(2)
  expect(fixture.store.save.mock.calls[1][0]).toMatchObject({tags:['待确认'],revision:5})
  expect(localStorage.getItem(draftKey)).toBeNull()
})

it('发生版本冲突时重新读取并保留双方新增的标签，确认重试后保存', async () => {
  const current = reactive(fixture.store.get())
  fixture.store.get = () => current
  fixture.store.save.mockRejectedValueOnce({response:{status:409}})
  fixture.store.load.mockImplementationOnce(async () => Object.assign(current,{revision:7,tags:['外部']}))
  await open()
  document.querySelector<HTMLButtonElement>('.suggestions button[aria-label="待确认"]')!.click()
  await flushPromises()
  const action = () => document.querySelector<HTMLButtonElement>('.label-error button')!
  expect(action().textContent).toBe('重新读取')
  action().click()
  await flushPromises()
  expect(fixture.store.save).toHaveBeenCalledTimes(1)
  expect(action().textContent).toBe('重试')
  action().click()
  await flushPromises()
  expect(fixture.store.save).toHaveBeenLastCalledWith(expect.objectContaining({tags:['外部','待确认'],revision:7}))
})

it('标题中间选择标签只删除本次输入的井号和关键词，保留光标与其余标题', async () => {
  const anchor = document.createElement('input')
  document.body.append(anchor)
  const w = mount(TaskHashLabels, { props:{anchor, tags:'研发'}, attachTo:document.body })
  anchor.value = '复查＃待接口'
  anchor.setSelectionRange(4,4)
  anchor.dispatchEvent(new Event('input'))
  await flushPromises()
  document.querySelector<HTMLButtonElement>('.suggestions button[aria-label="待确认"]')!.click()
  await flushPromises()
  expect(w.emitted('update:tags')).toEqual([['研发，待确认']])
  expect(anchor.value).toBe('复查接口')
  expect(anchor.selectionStart).toBe(2)
  expect(document.activeElement).toBe(anchor)
  expect(fixture.store.save).not.toHaveBeenCalled()
})

it('已有任务标题忽略链接锚点和输入法确认键，选定后交给当前任务标签编辑器', async () => {
  const anchor = document.createElement('textarea')
  document.body.append(anchor)
  const editor = {selected:[],add:vi.fn(()=>true)}
  mount(TaskHashLabels,{ props:{anchor,editor}, attachTo:document.body })
  anchor.value='https://example.org/path#section'
  anchor.dispatchEvent(new Event('input'))
  await flushPromises()
  expect(document.querySelector('.suggestions')).toBeNull()
  anchor.dispatchEvent(new Event('compositionstart'))
  anchor.value='评审#研发'
  anchor.dispatchEvent(new Event('input'))
  await flushPromises()
  const confirm = () => anchor.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',cancelable:true}))
  confirm()
  expect(editor.add).not.toHaveBeenCalled()
  anchor.dispatchEvent(new Event('compositionend'))
  await flushPromises()
  expect(confirm()).toBe(false)
  expect(editor.add).toHaveBeenCalledWith('研发')
  expect(anchor.value).toBe('评审')
})
