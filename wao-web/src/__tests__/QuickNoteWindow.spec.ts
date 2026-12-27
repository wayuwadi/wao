// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent } from 'vue'
import { useSessionStore } from '@/stores/session'
import { useDataStore } from '@/stores/data'
import { connectQuickNote, serveQuickNote } from '@/components/notes/quickNoteBridge'
import QuickNoteWindow from '@/components/notes/QuickNoteWindow.vue'
import { readNoteDraft } from '@/utils/noteDraftStorage'
import type { Doc } from '@/types'

const Editor = defineComponent({
  props: ['modelValue', 'focusRequest'], emits: ['update:modelValue'],
  template: '<textarea :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
})
beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  setActivePinia(createPinia())
  useSessionStore().accept({ member: { id: 'fixture', name: '测试', initial: '测', color: '', role: '成员' },
    accountId: 'test', identities: [], createdAt: '' })
  useDataStore().apiLive = true
})
afterEach(() => vi.restoreAllMocks())

it('小窗优先关闭标签输入，保留独立草稿，重试复用同一文档编号，成功后才通知收起', async () => {
  const bridge = connectQuickNote(crypto.randomUUID())
  const save = vi.spyOn(bridge, 'save').mockRejectedValueOnce(Error('未连接'))
    .mockImplementation(async req => ({ id: req.docId, title: '', content: req.content, blocks: [] } as unknown as Doc))
  const control = vi.fn().mockResolvedValue(undefined)
  const panel = mount(QuickNoteWindow, { props: { bridge, control }, attachTo: document.body,
    global: { stubs: { MarkdownEditor: Editor } } })
  try {
    await flushPromises()
    const editor = panel.get('textarea')
    await editor.setValue('周末想法')
    await panel.get('.add-tag').trigger('click')
    await panel.get('.inline-tag-create input').trigger('keydown', { key: 'Escape' })
    expect(control).not.toHaveBeenCalled()
    await editor.trigger('keydown', { key: 'Escape' })
    expect(control).toHaveBeenCalledWith('hide')
    expect(readNoteDraft('wao-quick-note-draft-v1:fixture:mac-quick')).toContain('周末想法')
    expect(readNoteDraft('wao-quick-note-draft-v1:fixture:floating')).toBeFalsy()
    await editor.trigger('keydown', { key: 'Enter', metaKey: true })
    await flushPromises()
    expect(panel.text()).toContain('未连接')
    expect(control).not.toHaveBeenCalledWith('saved')
    await panel.get('.save-note').trigger('click')
    await flushPromises()
    expect(save.mock.calls[1]![0].docId).toBe(save.mock.calls[0]![0].docId)
    expect(control).toHaveBeenCalledWith('saved')
    expect(panel.get('textarea').element.value).toBe('')
  } finally { panel.unmount(); bridge.close() }
})

it('锁屏只保留草稿，升级自动提交独立小窗正文，失败不会确认保存', async () => {
  const bridge = connectQuickNote(crypto.randomUUID())
  const save = vi.spyOn(bridge, 'save').mockRejectedValueOnce(Error('未连接'))
    .mockImplementation(async req => ({ id: req.docId } as Doc))
  const panel = mount(QuickNoteWindow, { props: { bridge, control: vi.fn() },
    global: { stubs: { MarkdownEditor: Editor } } })
  try {
    await flushPromises()
    await panel.get('textarea').setValue('升级前的快速小记')
    expect(panel.vm.flushDraft()).toBe(true)
    expect(save).not.toHaveBeenCalled()
    await expect(panel.vm.saveForUpgrade()).rejects.toThrow('未连接')
    expect(readNoteDraft('wao-quick-note-draft-v1:fixture:mac-quick')).toContain('升级前的快速小记')
    expect(await panel.vm.saveForUpgrade()).toBe(true)
    expect(save.mock.calls[1]![0].docId).toBe(save.mock.calls[0]![0].docId)
    expect(readNoteDraft('wao-quick-note-draft-v1:fixture:mac-quick')).toBeNull()
  } finally { panel.unmount(); bridge.close() }
})

it('主窗口拒绝未就绪的内存保存，使用工作区小记接口，传递最小账号信息', async () => {
  const token = crypto.randomUUID()
  const close = serveQuickNote(token)
  const bridge = connectQuickNote(token)
  const data = useDataStore()
  const add = vi.spyOn(data, 'addNote').mockResolvedValue('id-1')
  vi.spyOn(data, 'docById').mockReturnValue({ id: 'id-1' } as Doc)
  const request = { docId: 'id-1', title: '', content: { version: 1 as const, document: null, markdown: '正文' },
    tags: ['想法'], autoTitle: true, autoImage: false, autoPolish: true, autoPolishDisabled: true }
  try {
    const context = await bridge.context()
    expect(context.member.id).toBe('fixture')
    expect(Object.keys(context).sort()).toEqual(['accountId', 'defaults', 'member'])
    data.apiLive = false
    await expect(bridge.save(request)).rejects.toThrow('尚未就绪')
    expect(add).not.toHaveBeenCalled()
    data.apiLive = true
    await expect(bridge.save(request)).resolves.toEqual({ id: 'id-1' })
    expect(add).toHaveBeenCalledWith('正文', '', 'id-1', request.content, ['想法'], { autoPolishDisabled: true })
  } finally { bridge.close(); close() }
})

it('收到 wao-note-open-all 时先同步落盘草稿再调用 openNotes，卸载后移除监听并兜底异常', async () => {
  const bridge = connectQuickNote(crypto.randomUUID())
  const observedDrafts: Array<string | null> = []
  const openNotes = vi.fn(async (_closeSelf: boolean) => {
    observedDrafts.push(readNoteDraft('wao-quick-note-draft-v1:fixture:mac-quick'))
  })
  const panel = mount(QuickNoteWindow, {
    props: { bridge, control: vi.fn().mockResolvedValue(undefined), openNotes },
    global: { stubs: { MarkdownEditor: Editor } },
  })
  try {
    await flushPromises()
    await panel.get('textarea').setValue('跳转前尚未保存的小记')
    window.dispatchEvent(new CustomEvent('wao-note-open-all', { detail: { closeSelf: true } }))
    expect(openNotes).toHaveBeenNthCalledWith(1, true)
    expect(observedDrafts[0]).toContain('跳转前尚未保存的小记')

    openNotes.mockRejectedValueOnce(new Error('ipc failed'))
    window.dispatchEvent(new CustomEvent('wao-note-open-all', { detail: { closeSelf: false } }))
    await flushPromises()
    expect(openNotes).toHaveBeenNthCalledWith(2, false)
  } finally {
    panel.unmount()
    bridge.close()
  }
  window.dispatchEvent(new CustomEvent('wao-note-open-all', { detail: { closeSelf: true } }))
  expect(openNotes).toHaveBeenCalledTimes(2)
})
