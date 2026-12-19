import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { IDBFactory } from 'fake-indexeddb'
import type { Editor } from '@tiptap/core'
import MarkdownEditor from '@/components/ui/MarkdownEditor.vue'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { readDocumentDraft } from '@/utils/documentDrafts'
import { DOCS } from '@/data/fixtures'

async function mountDebouncedEditor(modelValue = '初始') {
  if (!Range.prototype.getClientRects) {
    Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [] })
  }
  if (!Range.prototype.getBoundingClientRect) {
    Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ top: 0, right: 0, bottom: 0, left: 0, width: 0, height: 0, x: 0, y: 0 }),
    })
  }
  const wrapper = mount(MarkdownEditor, { props: { modelValue }, attachTo: document.body })
  await nextTick()
  await vi.advanceTimersByTimeAsync(0)
  return wrapper
}

describe('MarkdownEditor 去抖序列化与立即 flush 保障', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    localStorage.clear()
    vi.stubGlobal('indexedDB', new IDBFactory())
    setActivePinia(createPinia())
  })

  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('连续输入去抖合并为一次序列化与字数统计刷新', async () => {
    const w = await mountDebouncedEditor('')
    const e = (w.vm as unknown as { editor: Editor }).editor
    const initialCountEmits = w.emitted('character-count')?.length ?? 0

    e.commands.insertContent('一')
    await vi.advanceTimersByTimeAsync(80)
    e.commands.insertContent('二')
    await vi.advanceTimersByTimeAsync(80)
    e.commands.insertContent('三')

    // 仍在去抖窗口内，尚未触发全量序列化与字数事件
    expect(w.emitted('update:modelValue')).toBeUndefined()
    expect(w.emitted('content-change')).toBeUndefined()
    expect(w.emitted('character-count')?.length ?? 0).toBe(initialCountEmits)

    // 到达 200ms 字数去抖窗口
    await vi.advanceTimersByTimeAsync(200)
    expect(w.emitted('character-count')?.slice(-1)[0]).toEqual([3])
    expect(w.emitted('update:modelValue')).toBeUndefined()

    // 到达 350ms 序列化去抖窗口
    await vi.advanceTimersByTimeAsync(150)
    expect(w.emitted('update:modelValue')).toHaveLength(1)
    expect(w.emitted('update:modelValue')![0]).toEqual(['一二三'])
    expect(w.emitted('content-change')).toHaveLength(1)
    w.unmount()
  })

  it('失焦、切后台、pagehide 与卸载时立即 flush，确保草稿零丢失', async () => {
    const emitted: string[] = []
    const w = mount(MarkdownEditor, {
      props: {
        modelValue: '',
        'onUpdate:modelValue': (value: string) => emitted.push(value),
      },
      attachTo: document.body,
    })
    await nextTick()
    await vi.advanceTimersByTimeAsync(0)
    const e = (w.vm as unknown as { editor: Editor }).editor

    // 1. blur 立即 flush
    e.commands.insertContent('失焦前')
    expect(emitted).toEqual([])
    e.emit('blur', { editor: e, event: new FocusEvent('blur'), transaction: e.state.tr })
    expect(emitted).toEqual(['失焦前'])

    // 2. visibilitychange(hidden) 立即 flush
    e.commands.insertContent('切后台')
    expect(emitted).toHaveLength(1)
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    expect(emitted).toEqual(['失焦前', '失焦前切后台'])

    // 3. pagehide 立即 flush
    e.commands.insertContent('关页')
    window.dispatchEvent(new Event('pagehide'))
    expect(emitted).toEqual(['失焦前', '失焦前切后台', '失焦前切后台关页'])

    // 4. 组件卸载立即 flush
    e.commands.insertContent('卸载')
    w.unmount()
    expect(emitted).toEqual(['失焦前', '失焦前切后台', '失焦前切后台关页', '失焦前切后台关页卸载'])
  })

  it('文档草稿走异步去抖 IndexedDB，不再同步阻塞写入 localStorage', async () => {
    vi.useRealTimers()
    vi.stubGlobal('indexedDB', new IDBFactory())
    setActivePinia(createPinia())
    useSessionStore().accept({
      accountId: 'acc-h3',
      member: { id: 'member-h3', name: '测试', initial: '测', color: '#64748b', role: '' },
      identities: [],
      createdAt: '2026-12-19T00:00:00',
    })
    const data = useDataStore()
    data.docs['doc-h3'] = {
      ...Object.values(DOCS)[0]!,
      id: 'doc-h3',
      title: '大文档',
      rev: 1,
      content: { version: 1, document: null, markdown: '初始' },
    }
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem')

    data.setDocEdit('doc-h3', {
      content: { version: 1, document: { type: 'doc', content: [] }, markdown: '第一次修改' },
    })
    data.setDocEdit('doc-h3', {
      content: { version: 1, document: { type: 'doc', content: [] }, markdown: '连续第二次修改' },
    })
    await data.flushLocalDocDraft('doc-h3')

    // 正常 IndexedDB 路径不写入 wao-docs-v1 localStorage
    expect(setItemSpy).not.toHaveBeenCalledWith(expect.stringContaining('wao-docs-v1'), expect.anything())
    expect(localStorage.getItem('wao-docs-v1:member-h3')).toBeNull()
    const saved = await readDocumentDraft('member-h3', 'doc-h3')
    expect(saved?.content.markdown).toBe('连续第二次修改')
  })
})
