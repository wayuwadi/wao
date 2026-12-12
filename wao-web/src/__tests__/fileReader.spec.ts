import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { frontMatter, prettyJson, quoteText, packageTree } from '@/components/reader/fileText'
import FileReader from '@/components/reader/FileReader.vue'
import QuoteDialog from '@/components/reader/QuoteDialog.vue'
import LocalFiles from '@/components/reader/LocalFiles.vue'
import FileReferences from '@/components/reader/FileReferences.vue'
import { renderMarkdown } from '@/utils/markdown'

const store = vi.hoisted(() => ({
  kbs: [{ id: 'kb', name: '团队', folders: [{ id: 'folder', name: '说明' }] }],
  addTask: vi.fn(async () => ({ task: { id: 'task' }, persisted: true })),
  taskSaveState: () => 'saved',
  addNote: vi.fn(async () => 'note'),
  addDoc: vi.fn(async () => 'doc'),
}))
vi.mock('@/stores/data', () => ({ useDataStore: () => store }))
vi.mock('@/stores/session', () => ({
  useSessionStore: () => ({ readOwner: 'test-owner', userId: 'reader' }),
}))
vi.mock('@/composables/toast', () => ({ toast: vi.fn() }))
const wrappers: VueWrapper[] = []
afterEach(() => {
  for (const w of wrappers.splice(0)) w.unmount()
  delete window.waoLocalFile
  vi.clearAllMocks()
})
const global = { stubs: { teleport: true } }
describe('统一阅读器', () => {
  it('单独展示多行元数据和表格，不加载外部资源或执行 HTML', async () => {
    const text =
      '---\nname: workspace\ndescription: >\n  保存\n  小记\n---\n# 说明\n\n|键|值|\n|---|---|\n|一|二|\n\n<script>alert(1)</script> ![x](https://example.test/pixel)'
    const wrapper = mount(FileReader, { props: { text, name: 'SKILL.md' } })
    wrappers.push(wrapper)
    await flushPromises()
    expect(wrapper.get('.metadata').text()).toContain('保存 小记')
    expect(wrapper.findAll('table')).toHaveLength(2)
    expect(wrapper.get('.markdown-body').text()).not.toContain('description')
    expect(wrapper.find('img,script').exists()).toBe(false)
    expect(wrapper.get('select').text()).toContain('说明')
    expect(frontMatter('---\nname: [x\n---\nOK').fields).toEqual([])
    expect(frontMatter('---\nx: &x [*x]\n---\nOK').fields).toEqual([])
  })
  it('保留超长数字、重复键和转义，不格式化非法 JSON', () => {
    expect(prettyJson('{"id":99999999999999999999,"id":"a, \\"b\\""}')).toBe(
      '{\n  "id": 99999999999999999999,\n  "id": "a, \\"b\\""\n}',
    )
    expect(prettyJson('{"bad":}')).toBeNull()
    expect(
      packageTree([{ path: 'a/b/c.ts' }, { path: 'a/b/d.md' }])[0]?.children?.[0]?.children,
    ).toHaveLength(2)
  })
  it('原文含 Markdown 围栏时选区仍在同一代码块中', () => {
    const text = '~~~\n<script>unsafe</script>\n~~~'
    const html = renderMarkdown(quoteText('source.ts', { start: 2, end: 4, text }))
    expect(html).toContain('L2–4')
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;')
  })
  it.each(['小记', '待办', '知识库'])(
    '明确保存到%s时带行号，不发送本机路径或整份文件',
    async (target) => {
      const token = 'a'.repeat(64)
      window.waoLocalFile = vi.fn().mockResolvedValue(token)
      const wrapper = mount(QuoteDialog, {
        props: {
          name: 'source.ts',
          range: { start: 1, end: 2, text: 'let count=2' },
          source: { local: 'private', version: 'b'.repeat(64) },
        },
        global,
      })
      wrappers.push(wrapper)
      await wrapper.get('select').setValue(target)
      expect(window.waoLocalFile).not.toHaveBeenCalled()
      await wrapper.get('footer .wao-button--primary').trigger('click')
      await flushPromises()
      const calls =
        target === '小记'
          ? store.addNote.mock.calls
          : target === '待办'
            ? store.addTask.mock.calls
            : store.addDoc.mock.calls
      expect(calls).toHaveLength(1)
      const payload = JSON.stringify(calls)
      expect(payload).toContain('let count=2')
      expect(payload).toContain('#wao-file=local.' + token + '.1.2.')
      expect(payload).not.toContain('private')
      expect(wrapper.emitted('close')).toHaveLength(1)
    },
  )
  it('从渲染后的引用返回本机，拒绝把路径作为引用', async () => {
    window.waoLocalFile = vi.fn()
    wrappers.push(mount(FileReferences))
    const token = '1'.repeat(64)
    const node = document.createElement('div')
    node.innerHTML = renderMarkdown(
      quoteText('x.ts', { start: 3, end: 5, text: 'code' }, '#wao-file=local.' + token + '.3.5.'),
    )
    document.body.append(node)
    const open = vi.fn()
    window.addEventListener('wao-file-open', open)
    node.querySelector('a')!.click()
    expect(open.mock.calls[0]?.[0].detail).toMatchObject({
      id: token,
      anchor: { start: 3, end: 5 },
    })
    node.querySelector('a')!.href = '#wao-file=local./tmp/file.3.5.'
    node.querySelector('a')!.click()
    expect(open).toHaveBeenCalledTimes(1)
    node.remove()
    window.removeEventListener('wao-file-open', open)
  })
  it('写草稿失败时保留当前编辑，恢复后才允许关闭', async () => {
    let fail = true
    window.waoLocalFile = vi.fn(async ({ op }) => {
      if (op === 'inbox') return [{ id: 'test', name: 'x.md' }]
      if (op === 'read') return { text: 'before', version: 'v1' }
      if (op === 'draft' && fail) throw Error('空间不足')
    }) as typeof window.waoLocalFile
    const wrapper = mount(LocalFiles, { global: { stubs: { teleport: true, FileReader: true } } })
    wrappers.push(wrapper)
    await flushPromises()
    const reader = wrapper.findComponent(FileReader)
    reader.vm.$emit('edit', 'after')
    await wrapper.get('.dialog-close').trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('空间不足')
    expect(wrapper.findComponent(FileReader).props('text')).toBe('after')
    fail = false
    await wrapper.get('.dialog-close').trigger('click')
    await flushPromises()
    expect(window.waoLocalFile).toHaveBeenCalledWith({
      op: 'draft',
      id: 'test',
      draft: { version: 'v1', text: 'after' },
    })
    expect(wrapper.find('.dialog-close').exists()).toBe(false)
  })
})
