import { createWorkspaceReloader } from '@/utils/workspaceReload'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import TaskComments from '@/components/task/TaskComments.vue'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import { seedDataStore } from './helpers/seedDataStore'
import { apiUploadTaskCommentImage } from '@/api/board'

vi.mock('@/api/board', async original => ({ ...await original<typeof import('@/api/board')>(), apiUploadTaskCommentImage: vi.fn() }))

enableAutoUnmount(afterEach)
let serial = 0
beforeEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
  setActivePinia(createPinia())
  useSessionStore().accept({ accountId:'test', member:{ id:'me', name:'本人', initial:'本', role:'', color:'' }, identities:[], createdAt:'' })
  seedDataStore()
})
function setup() {
  const data = useDataStore()
  const id = `comment-test-${++serial}`
  data.tasks = [{ ...data.tasks[0]!, id, comments:[], subs:[{ id:'sub', text:'子任务', done:false, comments:[] }] }]
  const mountFor = (subId?: string) => mount(TaskComments, { props:{ taskId:id, subId } })
  return { data, id, mountFor }
}
describe('任务侧栏评论', () => {
  it('上传图片期间收起评论侧栏，待图片写入草稿后才允许刷新', async () => {
    const { mountFor } = setup()
    const view = mountFor()
    const prepare = createWorkspaceReloader({ flush: async () => true, member: () => 'me', saveOnly: true })
    let complete!: (value: Awaited<ReturnType<typeof apiUploadTaskCommentImage>>) => void
    vi.mocked(apiUploadTaskCommentImage).mockImplementationOnce(() => new Promise(resolve => { complete = resolve }))
    const input = view.get('input[type="file"]')
    Object.defineProperty(input.element, 'files', { value: [new File(['image'], 'picture.png', { type: 'image/png' })] })
    await input.trigger('change')
    view.unmount()
    const allowedDuringUpload = await prepare()
    complete({ id:'uploaded', url:'/api/images/uploaded/raw' } as Awaited<ReturnType<typeof apiUploadTaskCommentImage>>)
    await flushPromises()
    expect(allowedDuringUpload).toBe(false)
    expect(await prepare()).toBe(true)
    expect(Object.values(localStorage)).toContain('![图片](/api/images/uploaded/raw)')
  })
  it('收起任务侧栏后，刷新仍会重试写入只存在内存中的评论草稿', async () => {
    const { mountFor } = setup()
    const view = mountFor()
    const storage = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
    await view.get('[aria-label="评论内容"]').setValue('离开侧栏前输入的评论')
    const key = storage.mock.calls.find(([, text]) => text === '离开侧栏前输入的评论')![0]
    view.unmount()
    const prepare = createWorkspaceReloader({ flush: async () => true, member: () => 'me', saveOnly: true })
    expect(await prepare()).toBe(false)
    storage.mockRestore()
    expect(await prepare()).toBe(true)
    expect(localStorage.getItem(key)).toBe('离开侧栏前输入的评论')
  })
  it('刷新等待评论编辑保存，写入失败时保留输入', async () => {
    const { data, id, mountFor } = setup()
    data.taskById(id)!.comments = [{ id:'mine', who:'me', time:'today', text:'原文' }]
    const view = mountFor()
    const prepare = createWorkspaceReloader({ flush: async () => true, member: () => 'me', saveOnly: true })
    await view.get('[aria-label="修改评论"]').trigger('click')
    await view.get('[aria-label="修改评论内容"]').setValue('更改')
    vi.spyOn(data, 'flushTask').mockResolvedValue()
    vi.spyOn(data, 'taskSaveState').mockReturnValue('saved')
    expect(await prepare()).toBe(true)
    expect(data.taskById(id)?.comments[0]?.text).toBe('更改')
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
    await view.get('[aria-label="评论内容"]').setValue('未发送')
    expect(await prepare()).toBe(false)
    expect(view.get('[aria-label="评论内容"]').element).toHaveProperty('value', '未发送')
  })
  it('八张评论图片中点击最后一张会打开对应原图', async () => {
    const { data, id, mountFor } = setup()
    const dialog = HTMLDialogElement.prototype
    const original = Object.getOwnPropertyDescriptor(dialog, 'showModal')
    if (!original) Object.defineProperty(dialog, 'showModal', { configurable: true, value() {} })
    onTestFinished(() => { if (!original) Reflect.deleteProperty(dialog, 'showModal') })
    const images = Array.from({ length: 8 }, (_, i) => `/api/images/image-${i + 1}/raw`)
    data.taskById(id)!.comments = [{ id: 'eight', who: 'me', time: '2026-12-10', text: images.map(src => `![图](${src})`).join(' ') }]
    const view = mountFor()
    const buttons = view.findAll('button[aria-label="查看评论原图"]')
    expect(buttons).toHaveLength(8)
    await buttons[7]!.trigger('click')
    expect(document.querySelector('dialog[aria-label="评论原图"] img')?.getAttribute('src')).toBe(images[7])
  })
  it('上传图片后保留可发送草稿，并在主任务评论中显示图片', async () => {
    const { data, id, mountFor } = setup()
    vi.mocked(apiUploadTaskCommentImage).mockResolvedValue({ id:'image-1', url:'/api/images/image-1/raw' } as Awaited<ReturnType<typeof apiUploadTaskCommentImage>>)
    vi.spyOn(data, 'taskSaveState').mockReturnValue('saved')
    vi.spyOn(data, 'flushTask').mockResolvedValue()
    const w = mountFor()
    const file = new File(['image'], 'family.png', { type:'image/png' })
    Object.defineProperty(w.get('input[type="file"]').element, 'files', { configurable:true, value:[file] })
    await w.get('input[type="file"]').trigger('change'); await flushPromises()
    expect(apiUploadTaskCommentImage).toHaveBeenCalledWith(id, file)
    expect(w.get('[aria-label="评论内容"]').element).toHaveProperty('value', '![图片](/api/images/image-1/raw)')
    expect(w.get('[aria-label="评论图片预览"] img').attributes('src')).toBe('/api/images/image-1/raw')
    await w.get('[aria-label="评论内容"]').trigger('keydown', { key:'Enter' }); await flushPromises()
    expect(data.taskById(id)?.comments[0]?.text).toBe('![图片](/api/images/image-1/raw)')
    expect(w.get('.comment-body img').attributes('src')).toBe('/api/images/image-1/raw')
  })

  it('图片上传失败保留文字草稿，子任务可发送图片评论', async () => {
    const { data, id, mountFor } = setup()
    vi.mocked(apiUploadTaskCommentImage).mockRejectedValueOnce(new Error('上传失败'))
      .mockResolvedValueOnce({ id:'image-2', url:'/api/images/image-2/raw' } as Awaited<ReturnType<typeof apiUploadTaskCommentImage>>)
    vi.spyOn(data, 'taskSaveState').mockReturnValue('saved')
    vi.spyOn(data, 'flushTask').mockResolvedValue()
    const w = mountFor('sub')
    await w.get('[aria-label="评论内容"]').setValue('家里的日子')
    const input = w.get('input[type="file"]')
    Object.defineProperty(input.element, 'files', { configurable:true, value:[new File(['a'], 'a.png', { type:'image/png' })] })
    await input.trigger('change'); await flushPromises()
    expect(w.get('[role="alert"]').text()).toContain('上传失败')
    expect(w.get('[aria-label="评论内容"]').element).toHaveProperty('value', '家里的日子')
    await input.trigger('change'); await flushPromises()
    await w.get('[aria-label="评论内容"]').trigger('keydown', { key:'Enter' }); await flushPromises()
    expect(data.subById(id, 'sub')?.comments?.[0]?.text).toContain('![图片](/api/images/image-2/raw)')
  })
  it('输入法确认和 Shift+Enter 不发送，保存失败后重试不重复追加', async () => {
    const { data, id, mountFor } = setup()
    let state: 'error' | 'saved' = 'error'
    vi.spyOn(data, 'taskSaveState').mockImplementation(() => state)
    const flush = vi.spyOn(data, 'flushTask').mockResolvedValue()
    const update = vi.spyOn(data, 'patchTask')
    const w = mountFor()
    const input = w.get('[aria-label="评论内容"]')
    await input.setValue('第一行\n第二行')
    await input.trigger('keydown', { key:'Enter', isComposing:true })
    await input.trigger('keydown', { key:'Enter', shiftKey:true })
    expect(update).not.toHaveBeenCalled()
    await input.trigger('keydown', { key:'Enter' }); await flushPromises()
    expect(data.taskById(id)?.comments.map(comment => comment.text)).toEqual(['第一行\n第二行'])
    expect(w.find('.comment-compose ~ .comment-list .comment').exists()).toBe(true)
    expect(input.element).toHaveProperty('value', '')
    expect(w.get('[role="alert"]').text()).toContain('重试保存')
    state = 'saved'
    await w.findAll('button').find(button => button.text() === '重试保存任务')!.trigger('click'); await flushPromises()
    expect(update).toHaveBeenCalledTimes(1)
    expect(flush).toHaveBeenCalledTimes(2)
    expect(data.taskById(id)?.comments).toHaveLength(1)
  })

  it('切走再切回时保留草稿并锁定在途请求，避免重复发送', async () => {
    const { data, id, mountFor } = setup()
    let finish!: () => void
    vi.spyOn(data, 'taskSaveState').mockReturnValue('saved')
    const flush = vi.spyOn(data, 'flushTask').mockImplementation(() => new Promise(resolve => { finish = resolve }))
    const update = vi.spyOn(data, 'patchTask')
    const first = mountFor()
    await first.get('[aria-label="评论内容"]').setValue('只发送一次')
    await first.get('[aria-label="评论内容"]').trigger('keydown', { key:'Enter' })
    first.unmount()
    const reopened = mountFor()
    expect(data.taskById(id)?.comments.map(comment => comment.text)).toEqual(['只发送一次'])
    expect(reopened.get('[aria-label="评论内容"]').attributes('disabled')).toBeDefined()
    finish(); await flushPromises()
    expect(update).toHaveBeenCalledTimes(1)
    expect(flush).toHaveBeenCalledTimes(1)
    expect(reopened.get('[aria-label="评论内容"]').element).toHaveProperty('value', '')
  })

  it('子任务评论写入对应子项，保存失败后重试任务而不重复添加', async () => {
    const { data, id, mountFor } = setup()
    let state: 'error' | 'saved' = 'error'
    vi.spyOn(data, 'taskSaveState').mockImplementation(() => state)
    const flush = vi.spyOn(data, 'flushTask').mockResolvedValue()
    const update = vi.spyOn(data, 'updateSub')
    const w = mountFor('sub')
    await w.get('[aria-label="评论内容"]').setValue('子项的评论')
    await w.get('[aria-label="评论内容"]').trigger('keydown', { key:'Enter' }); await flushPromises()
    expect(data.subById(id, 'sub')?.comments?.map(item => item.text)).toEqual(['子项的评论'])
    expect(data.taskById(id)?.comments).toEqual([])
    expect(w.get('[role="alert"]').text()).toContain('重试保存')
    state = 'saved'
    await w.findAll('button').find(button => button.text() === '重试保存任务')!.trigger('click'); await flushPromises()
    expect(update).toHaveBeenCalledTimes(1)
    expect(flush).toHaveBeenCalledTimes(2)
    expect(w.find('[role="alert"]').exists()).toBe(false)
  })

  it('仅本人评论可编辑，编辑与删除定位到该子任务', async () => {
    const { data, id, mountFor } = setup()
    data.subById(id, 'sub')!.comments = [
      { id:'mine', who:'me', time:'2026-11-06T10:00:00+08:00', text:'原文' },
      { id:'theirs', who:'other', time:'2026-11-06T10:01:00+08:00', text:'他人评论' },
    ]
    vi.spyOn(data, 'taskSaveState').mockReturnValue('saved')
    vi.spyOn(data, 'flushTask').mockResolvedValue()
    const w = mountFor('sub')
    expect(w.findAll('[aria-label="修改评论"]')).toHaveLength(1)
    const [theirs, mine] = w.findAll('.comment-body span')
    await theirs!.trigger('dblclick')
    expect(w.find('[aria-label="修改评论内容"]').exists()).toBe(false)
    await mine!.trigger('dblclick')
    await w.get('[aria-label="修改评论内容"]').setValue('修改后')
    await w.findAll('button').find(button => button.text() === '保存')!.trigger('click'); await flushPromises()
    expect(data.subById(id, 'sub')?.comments?.[0]?.text).toBe('修改后')
    await w.get('[aria-label="删除评论"]').trigger('click'); await flushPromises()
    const confirm = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === '确认删除')!
    confirm.click(); await flushPromises()
    expect(data.subById(id, 'sub')?.comments?.map(item => item.id)).toEqual(['theirs'])
  })

  it('编辑期间评论被其他地方修改或删除，保留输入且不覆盖新内容', async () => {
    const { data, id, mountFor } = setup()
    data.subById(id, 'sub')!.comments = [{ id:'mine', who:'me', time:'2026-11-06T10:00:00+08:00', text:'原文' }]
    const update = vi.spyOn(data, 'updateSub')
    const w = mountFor('sub')
    await w.get('[aria-label="修改评论"]').trigger('click')
    await w.get('[aria-label="修改评论内容"]').setValue('尚未保存')
    data.subById(id, 'sub')!.comments![0]!.text = '别处的新内容'
    await w.vm.$nextTick()
    expect(w.get('[aria-label="修改评论内容"]').element).toHaveProperty('value', '尚未保存')
    await w.findAll('button').find(button => button.text() === '保存')!.trigger('click')
    expect(w.get('[role="alert"]').text()).toContain('已变化')
    expect(update).not.toHaveBeenCalled()
    data.subById(id, 'sub')!.comments = []
    await w.vm.$nextTick()
    expect(w.get('[aria-label="修改评论内容"]').element).toHaveProperty('value', '尚未保存')
    expect(w.text()).toContain('编辑草稿仍保留')
  })

  it('评论编辑无法写入本机草稿且同步失败时保留编辑框并提示不要关闭', async () => {
    const { data, id, mountFor } = setup()
    data.taskById(id)!.comments=[{id:'mine',who:'me',time:'2026-11-06T10:00:00+08:00',text:'原文'}]
    vi.spyOn(data, 'taskSaveState').mockReturnValue('error')
    vi.spyOn(data, 'flushTask').mockResolvedValue()
    const w=mountFor()
    await w.get('[aria-label="修改评论"]').trigger('click')
    await w.get('[aria-label="修改评论内容"]').setValue('本机内容')
    const storage=vi.spyOn(Storage.prototype,'setItem').mockImplementation(()=>{throw new Error('quota')})
    await w.findAll('button').find(button=>button.text()==='保存')!.trigger('click');await flushPromises()
    expect(w.get('[aria-label="修改评论内容"]').element).toHaveProperty('value','本机内容')
    expect(w.get('[role="alert"]').text()).toContain('仅保存在当前页面')
    storage.mockRestore()
  })

  it('版本冲突时引导查看保存问题而不是反复重试', async () => {
    const { data, id, mountFor } = setup()
    data.taskConflicts[id]=true
    vi.spyOn(data, 'taskSaveState').mockReturnValue('error')
    vi.spyOn(data, 'flushTask').mockResolvedValue()
    const w=mountFor()
    await w.get('[aria-label="评论内容"]').setValue('冲突时的评论')
    await w.get('[aria-label="评论内容"]').trigger('keydown',{key:'Enter'});await flushPromises()
    expect(w.get('[role="alert"]').text()).toContain('别处更新')
    await w.findAll('button').find(button=>button.text()==='查看保存问题')!.trigger('click')
    expect(useUiStore().openTaskId).toBe(id)
  })

  it('冲突且本机草稿不可写时提示修改仅保存在当前页面', async () => {
    const { data, id, mountFor } = setup()
    data.taskConflicts[id]=true
    vi.spyOn(data,'taskSaveState').mockReturnValue('error')
    vi.spyOn(data,'flushTask').mockResolvedValue()
    const w=mountFor()
    await w.get('[aria-label="评论内容"]').setValue('仅在内存中的评论')
    const storage=vi.spyOn(Storage.prototype,'setItem').mockImplementation(()=>{throw new Error('quota')})
    await w.get('[aria-label="评论内容"]').trigger('keydown',{key:'Enter'});await flushPromises()
    expect(w.get('[role="alert"]').text()).toContain('仅保存在当前页面')
    expect(w.get('[role="alert"]').text()).toContain('别处更新')
    storage.mockRestore()
  })

  it('删除保存失败后关闭确认框，侧栏仍显示待保存状态', async () => {
    const { data, id, mountFor } = setup()
    data.taskById(id)!.comments=[{id:'mine',who:'me',time:'2026-11-06T10:00:00+08:00',text:'待删除'}]
    let state:'error'|'saved'='error'
    vi.spyOn(data,'taskSaveState').mockImplementation(()=>state)
    vi.spyOn(data,'flushTask').mockResolvedValue()
    const w=mountFor()
    await w.get('[aria-label="删除评论"]').trigger('click');await flushPromises()
    const findDialogButton=(text:string)=>[...document.querySelectorAll<HTMLButtonElement>('.confirmation-actions button')].find(button=>button.textContent?.trim()===text)!
    findDialogButton('确认删除').click();await flushPromises()
    expect(data.taskById(id)!.comments).toHaveLength(0)
    findDialogButton('关闭').click();await flushPromises()
    expect(w.get('[role="alert"]').text()).toContain('删除已保留在任务草稿中')
    state='saved'
    await w.findAll('button').find(button=>button.text()==='重试保存任务')!.trigger('click');await flushPromises()
    expect(w.find('[role="alert"]').exists()).toBe(false)
    expect(data.taskById(id)!.comments).toHaveLength(0)
  })
})
