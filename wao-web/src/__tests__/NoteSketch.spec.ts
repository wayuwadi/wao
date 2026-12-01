import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Editor } from '@tiptap/core'
import NoteComposer from '@/components/notes/NoteComposer.vue'
import MarkdownEditor from '@/components/ui/MarkdownEditor.vue'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { readNoteDraft } from '@/utils/noteDraftStorage'
import { createDrawing, fetchDrawing } from '@/api/drawings'
import { apiUploadImage } from '@/api/board'

const ink = '{"elements":[{"id":"line","isDeleted":false}],"appState":{},"files":{}}'
const board = { id:'dr-test', title:'小记草图', revision:1, sceneJson:ink, updatedAt:'', createdAt:'' }
const key = 'wao-quick-note-draft-v1:artist'
vi.mock('@/components/drawings/DrawingCanvas.vue', () => ({
  default: { name:'DrawingCanvas', props:['sceneJson'], emits:['change'], template:'<button class="test-pen" @click="$emit(\'change\', ink)">落笔</button>', data: () => ({ink}) },
}))
vi.mock('@/utils/drawingImageExport', () => ({ renderDrawingImage: async () => new Blob(['png']) }))
vi.mock('@/api/drawings', async original => ({ ...await original<typeof import('@/api/drawings')>(), createDrawing:vi.fn(), fetchDrawing:vi.fn() }))
vi.mock('@/api/board', async original => ({ ...await original<typeof import('@/api/board')>(), apiUploadImage:vi.fn() }))
let pinia = createPinia()
const hosts = new Set<ReturnType<typeof mount>>()
beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)
  localStorage.clear()
  sessionStorage.clear()
  vi.clearAllMocks()
  vi.mocked(createDrawing).mockResolvedValue(board)
  vi.mocked(fetchDrawing).mockResolvedValue(board)
  vi.mocked(apiUploadImage).mockResolvedValue({url:'/api/images/preview/raw'} as never)
  useSessionStore().accept({ member:{id:'artist',name:'测试',initial:'测'} } as never)
  useDataStore().apiLive = true
  if (!Range.prototype.getClientRects) Object.defineProperty(Range.prototype,'getClientRects',{value:() => []})
  if (!Range.prototype.getBoundingClientRect) Object.defineProperty(Range.prototype,'getBoundingClientRect',{value:() => new DOMRect()})
})
afterEach(() => { for (const host of hosts) host.unmount(); hosts.clear() })
async function openNote() {
  const w = mount(NoteComposer,{ attachTo:document.body, props:{sketchEnabled:true}, global:{plugins:[pinia],stubs:{RouterLink:true}} })
  hosts.add(w)
  await vi.waitFor(() => expect(w.find('.tiptap').exists()).toBe(true))
  const editor = (w.getComponent(MarkdownEditor).vm as unknown as {editor:Editor}).editor
  return {w, editor}
}
async function action(name:string) {
  const button = () => [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === name)
  await vi.waitFor(() => expect(button(),name).toBeDefined())
  button()!.click()
  await nextTick()
}
it('图文混排恢复落笔位置，模糊失败重试和双击只插一张图，保存后继续编辑同一画板', async () => {
  const first = await openNote()
  first.editor.commands.insertContent('前后')
  first.editor.commands.setTextSelection(2)
  await action('画一下'); await action('落笔')
  expect(JSON.parse(readNoteDraft(key)!).sketch.scene).toBe(ink)
  first.w.unmount(); hosts.delete(first.w)
  const {w,editor} = await openNote()
  await action('继续上次的草图')
  vi.mocked(createDrawing).mockRejectedValueOnce(new Error('响应中断'))
  await action('放入小记')
  await vi.waitFor(() => expect(document.body.textContent).toContain('响应中断'))
  const button = [...document.querySelectorAll('button')].find(b => b.textContent?.trim()==='放入小记')!
  button.click(); button.click()
  await vi.waitFor(() => expect(w.find('.drawingCard').exists()).toBe(true))
  expect(createDrawing).toHaveBeenCalledTimes(2)
  expect(vi.mocked(createDrawing).mock.calls[0]![2]?.requestId).toMatch(/^[a-f0-9]{32}$/)
  expect(vi.mocked(createDrawing).mock.calls[0]).toEqual(vi.mocked(createDrawing).mock.calls[1])
  expect(editor.getJSON().content?.map(n => n.type)).toEqual(['paragraph','drawingCard','paragraph'])
  editor.commands.insertContent('接着写')
  expect(editor.state.doc.child(2).textContent).toBe('接着写后')
  expect(editor.getJSON().content?.[1]?.attrs).toMatchObject({id:board.id,snapshot:'/api/images/preview/raw'})
  expect(w.text()).toContain('继续画')
  const save = vi.spyOn(useDataStore(),'addNote').mockRejectedValueOnce(new Error('离线')).mockResolvedValue('note')
  await w.get('.save-note').trigger('click'); await flushPromises()
  expect(readNoteDraft(key)).toContain('drawingCard')
  const saveButton = w.get<HTMLButtonElement>('.save-note').element
  saveButton.click()
  saveButton.click()
  await flushPromises()
  expect(save).toHaveBeenCalledTimes(2)
  expect(save.mock.calls[0]![2]).toEqual(save.mock.calls[1]![2])
  expect(readNoteDraft(key)).toBeNull()
  expect(createDrawing).toHaveBeenCalledTimes(2)
})
it('空画布退出不恢复，单独一张图可以保存',async () => {
  const {w} = await openNote()
  await action('画一下')
  await vi.waitFor(() => expect(document.querySelector('[aria-label="关闭画一下"]')).toBeTruthy())
  document.querySelector<HTMLButtonElement>('[aria-label="关闭画一下"]')!.click()
  await nextTick()
  expect(JSON.parse(readNoteDraft(key) || '{}').sketch).toBeUndefined()
  expect(createDrawing).not.toHaveBeenCalled()
  await action('画一下'); await action('落笔'); await action('放入小记')
  await vi.waitFor(() => expect(w.get('.save-note').attributes('disabled')).toBeUndefined())
  expect(w.findAll('.drawingCard')).toHaveLength(1)
})
