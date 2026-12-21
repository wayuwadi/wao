import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { reactive } from 'vue'
import LookupHost from '@/components/lookup/LookupHost.vue'
import LookupCard from '@/components/lookup/LookupCard.vue'
import LookupView from '@/views/LookupView.vue'
import LookupWindow from '@/components/lookup/LookupWindow.vue'
import { lookup, searchWords, retryWord, bookmarkWord, type Word } from '@/api/lookup'
import {
  defaultTarget,
  lookupSentence,
  openLookup,
  parseLookupDefinition,
  readLookupSelection,
} from '@/composables/lookup'

const session = reactive({ readOwner: 'a' })
vi.mock('@/stores/session', () => ({ useSessionStore: () => session }))
vi.mock('vue-router', () => ({ useRoute: () => ({ path: '/notes', fullPath: '/notes' }) }))
vi.mock('@/api/lookup', () => ({
  lookup: vi.fn(),
  bookmarkWord: vi.fn(),
  searchWords: vi.fn(),
  updateWord: vi.fn(),
  retryWord: vi.fn(),
}))

const word: Word = {
  id: 'a',
  term: 'ship',
  meaning: '发布',
  hits: 2,
  mastered: false,
  revision: 2,
  firstSeen: '2026-12-01',
  lastSeen: '2026-12-10',
}
const result = { word, answer: '发布', pending: false }
beforeEach(() => {
  vi.resetAllMocks()
  session.readOwner = 'a'
  localStorage.clear()
  vi.mocked(lookup).mockResolvedValue(result)
  vi.mocked(searchWords).mockResolvedValue([word])
})
afterEach(() => {
  document.body.replaceChildren()
})

it('仅在消息和授权正文读取选区，划选不触发请求', async () => {
  const host = mount(LookupHost)
  const root = document.createElement('div')
  root.innerHTML = '<div class="im-bubble"><span class="im-body">We ship tomorrow.</span></div>'
  document.body.appendChild(root)
  const node = root.querySelector('span')!.firstChild!
  const range = new Range()
  range.setStart(node, 3)
  range.setEnd(node, 7)
  range.getBoundingClientRect = () => new DOMRect(5, 5, 50, 20)
  window.getSelection()!.removeAllRanges()
  window.getSelection()!.addRange(range)
  node.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
  await flushPromises()
  expect(lookup).not.toHaveBeenCalled()
  document.querySelector<HTMLButtonElement>('.lookup-trigger')!.click()
  await flushPromises()
  expect(lookup).not.toHaveBeenCalled()
  document.querySelector<HTMLButtonElement>('.lookup-card .wao-button')!.click()
  await flushPromises()
  expect(lookup).toHaveBeenCalledWith(expect.objectContaining({ text: 'ship', context: undefined }))
  expect(document.body.textContent).toContain('查过 2 次')
  root.querySelector('span')!.className = ''
  expect(readLookupSelection()).toBeUndefined()
  host.unmount()
})

it('语境仅在主动追问时附加，查看词本不发起查词', async () => {
  expect(defaultTarget('跟进')).toBe('EN')
  expect(lookupSentence('Hi. We ship tomorrow. Bye', 7, 11)).toBe('We ship tomorrow')
  const card = mount(LookupCard, {
    props: { input: { text: 'ship', word, context: 'We ship tomorrow' }, pinned: false },
  })
  await flushPromises()
  expect(lookup).not.toHaveBeenCalled()
  await card.get('.actions button').trigger('click')
  expect(lookup).toHaveBeenCalledWith(
    expect.objectContaining({ context: 'We ship tomorrow', translateOnly: true }),
  )
  card.unmount()
})

it('未收录保留答案，仅补写相同请求', async () => {
  vi.mocked(lookup).mockResolvedValueOnce({ word: null, pending: true, answer: '发布' })
  vi.mocked(retryWord).mockResolvedValueOnce(result)
  const card = mount(LookupCard, { props: { input: { text: 'ship' }, pinned: false } })
  await flushPromises()
  expect(card.text()).toContain('发布')
  await card.get('.body button').trigger('click')
  await flushPromises()
  expect(retryWord).toHaveBeenCalledWith(vi.mocked(lookup).mock.calls[0]![0].requestId)
  expect(lookup).toHaveBeenCalledTimes(1)
  expect(card.text()).toContain('已收录')
  card.unmount()
})

it('切换账号清除草稿和词条，迟到的旧响应不再显示', async () => {
  let release!: (w: Word[]) => void
  vi.mocked(searchWords)
    .mockImplementationOnce(() => new Promise((resolve) => (release = resolve)))
    .mockResolvedValue([])
  const view = mount(LookupView)
  await view.get('textarea').setValue('secret')
  session.readOwner = 'b'
  release([word])
  await flushPromises()
  expect(view.get('textarea').element.value).toBe('')
  expect(view.text()).not.toContain('ship')
  view.unmount()
})

it('Mac 无权限可手动粘贴，预览不会上传', async () => {
  const win = mount(LookupWindow, {
    props: { read: async () => ({ text: '', permission: false }), pin: vi.fn(), close: vi.fn() },
  })
  await flushPromises()
  expect(win.text()).toContain('辅助功能')
  await win.get('textarea').setValue('ship')
  expect(lookup).not.toHaveBeenCalled()
  await win.get('form').trigger('submit')
  await flushPromises()
  expect(lookup).toHaveBeenCalledOnce()
  win.unmount()
})

it('主动连续查询忽略先发后到的结果', async () => {
  localStorage.setItem('wao-lookup-disclosure:a', '1')
  const active = mount(LookupHost)
  let finish!: (v: typeof result) => void
  vi.mocked(lookup).mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
  openLookup({ text: 'old' })
  await flushPromises()
  openLookup({ text: 'ship' })
  await flushPromises()
  finish({ ...result, answer: '旧释义' })
  await flushPromises()
  expect(document.body.textContent).not.toContain('旧释义')
  expect(document.body.textContent).toContain('发布')
  active.unmount()
})

it('升级恢复查词草稿不自动提交，不将未修改的划词当作草稿', async () => {
  const win = mount(LookupWindow, {
    props: {
      read: async () => ({ text: 'selection', permission: true, draft: 'unfinished' }),
      pin: vi.fn(),
      close: vi.fn(),
    },
  })
  await flushPromises()
  expect(win.get<HTMLTextAreaElement>('textarea').element.value).toBe('unfinished')
  expect(win.vm.upgradeDraft()).toBe('unfinished')
  await win.get('textarea').setValue('selection')
  expect(win.vm.upgradeDraft()).toBe('')
  expect(lookup).not.toHaveBeenCalled()
  win.unmount()
})

it('未自动收录的普通短语可以手动保存，失败重试复用同一请求且无需再翻译', async () => {
  const text = 'Pursuing goal'
  vi.mocked(lookup).mockResolvedValue({ word: null, pending: false, answer: '追求目标' })
  vi.mocked(bookmarkWord)
    .mockRejectedValueOnce(new Error('保存失败'))
    .mockResolvedValue({ ...word, term: text })
  const card = mount(LookupCard, { props: { input: { text }, pinned: false } })
  await flushPromises()
  const save = card.get('.actions button')
  expect(save.text()).toContain('加入单词本')
  await save.trigger('click')
  await flushPromises()
  expect(card.text()).toContain('保存失败')
  await save.trigger('click')
  await flushPromises()
  expect(lookup).toHaveBeenCalledTimes(1)
  expect(bookmarkWord).toHaveBeenCalledTimes(2)
  expect(bookmarkWord).toHaveBeenLastCalledWith(
    vi.mocked(lookup).mock.calls[0]![0].requestId,
    text,
    '追求目标',
  )
  expect(card.text()).toContain('已收录')
  card.unmount()
})

it('Mac 浮条点击解释只解释选区，点击保存会补收整句', async () => {
  const text = 'We ship tomorrow.'
  vi.mocked(lookup).mockResolvedValue({ word: null, pending: false, answer: '明天发货' })
  vi.mocked(bookmarkWord).mockResolvedValue({ ...word, term: text })
  for (const action of ['explain', 'save'] as const) {
    const win = mount(LookupWindow, {
      props: {
        read: async () => ({ text, permission: true, action, owner: 'a' }),
        pin: vi.fn(),
        close: vi.fn(),
      },
    })
    await flushPromises()
    if (action === 'explain') {
      expect(lookup).toHaveBeenCalledWith(
        expect.objectContaining({ text, question: expect.stringContaining('解释') }),
      )
      expect(bookmarkWord).not.toHaveBeenCalled()
    } else {
      expect(bookmarkWord).toHaveBeenCalledExactlyOnceWith(expect.any(String), text, '明天发货')
      expect(win.text()).toContain('已收录')
    }
    win.unmount()
  }
})

it('缓存命中时也刷新，不把上个登录账号的内容带入下一次挂载', async () => {
  const previous = mount(LookupView)
  await flushPromises()
  expect(previous.text()).toContain('ship')
  previous.unmount()
  session.readOwner = 'other'
  vi.mocked(searchWords).mockResolvedValueOnce([])
  const next = mount(LookupView)
  await next.vm.$nextTick()
  expect(next.text()).not.toContain('ship')
  await flushPromises()
  expect(next.text()).toContain('还没有收录单词')
  next.unmount()
})

it('关闭短语自动收录后保留翻译和手动收录入口', async () => {
  localStorage.setItem('wao-lookup-options:a', JSON.stringify({ phrases: false }))
  vi.mocked(lookup).mockResolvedValue({ word: null, pending: false, answer: '追求目标' })
  const card = mount(LookupCard, {
    props: { input: { text: 'Pursuing goal', owner: 'a' }, pinned: false },
  })
  await flushPromises()
  expect(lookup).toHaveBeenCalledWith(expect.objectContaining({ translateOnly: true }))
  expect(card.text()).toContain('加入单词本')
  expect(bookmarkWord).not.toHaveBeenCalled()
  card.unmount()
})

it('Mac 查词窗口把返回操作并入卡片顶栏，点击继续查词回到输入框', async () => {
  const win = mount(LookupWindow, {
    props: {
      read: async () => ({ text: 'parallel', permission: true, action: 'translate', owner: 'a' }),
      pin: vi.fn<() => Promise<void>>(),
      close: vi.fn<() => Promise<void>>(),
    },
  })
  await flushPromises()
  expect(win.find('.window > .back').exists()).toBe(false)
  const back = win.get('.lookup-card .card-header .back-btn')
  expect(back.text()).toContain('继续查词')
  await back.trigger('click')
  await flushPromises()
  expect(win.find('textarea').exists()).toBe(true)
  win.unmount()
})

it('查词卡片拆分词性与搭配并在同一行展示收录状态与快捷操作，复制保留完整原文', async () => {
  const full = 'adj. 平行的；并行的；类似的。搭配：parallel lines 平行线'
  const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  const card = mount(LookupCard, {
    props: {
      input: { text: 'parallel', word: { ...word, term: 'parallel', meaning: full } },
      pinned: false,
    },
  })
  await flushPromises()
  expect(card.get('.part').text()).toBe('adj.')
  expect(card.get('.meaning').text()).toContain('平行的；并行的；类似的。')
  expect(card.get('.collocation').text()).toBe('搭配：parallel lines 平行线')
  expect(card.get('.meta-bar .saved').text()).toContain('已收录 · 查过 2 次')
  expect(card.find('.meta-bar .actions button').exists()).toBe(true)
  await card.get('.copy-btn').trigger('click')
  expect(writeText).toHaveBeenCalledWith(full)
  card.unmount()
})

it('同面板聚合展示翻译、场景解释与 AI 音标，并支持点击重新解读刷新缓存释义', async () => {
  const parsed = parseLookupDefinition(
    'n. 松弛；Slack。\n解释：常见于职场和开发团队使用的即时通讯协作软件。\n搭配：Slack channel 工作群频道\n音标：/slæk/',
  )
  expect(parsed).toEqual({
    ipa: '/slæk/',
    part: 'n.',
    meaning: '松弛；Slack。',
    explain: '常见于职场和开发团队使用的即时通讯协作软件。',
    example: '搭配：Slack channel 工作群频道',
  })

  vi.mocked(lookup).mockResolvedValueOnce({
    word: { ...word, term: 'Slack', meaning: 'n. 松弛；Slack。\n解释：团队协作即时通讯软件。' },
    ipa: '/slæk/',
    answer: 'n. 松弛；Slack。\n解释：团队协作即时通讯软件。',
    pending: false,
  })
  const card = mount(LookupCard, {
    props: { input: { text: 'Slack', word: { ...word, term: 'Slack', meaning: 'n. 松弛。' } }, pinned: false },
  })
  await flushPromises()
  expect(card.find('.explanation').exists()).toBe(false)

  await card.get('[title*="重新用 AI 生成"]').trigger('click')
  await flushPromises()
  expect(lookup).toHaveBeenLastCalledWith(
    expect.objectContaining({
      text: 'Slack',
      translateOnly: false,
      refresh: true,
    }),
  )
  expect(card.get('.explanation').text()).toContain('团队协作即时通讯软件。')
  expect(card.get('.ipa').text()).toBe('/slæk/')
  card.unmount()
})

it('聊天输入框选中英文单词仅展示一个划词工具栏且不重复叠加', async () => {
  const host = mount(LookupHost)
  const compose = document.createElement('div')
  compose.className = 'im-compose'
  const textarea = document.createElement('textarea')
  textarea.value = 'evaluation'
  textarea.getBoundingClientRect = () => new DOMRect(10, 20, 120, 40)
  compose.appendChild(textarea)
  document.body.appendChild(compose)

  textarea.focus()
  textarea.setSelectionRange(0, 10)
  textarea.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }))
  await flushPromises()
  textarea.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }))
  await flushPromises()

  const bars = document.querySelectorAll('.selection-bar')
  expect(bars).toHaveLength(1)
  const labels = Array.from(bars[0]!.querySelectorAll('button')).map((b) => b.textContent?.trim())
  expect(labels).toEqual(['查词', '解释', '保存', '复制'])
  expect(lookup).not.toHaveBeenCalled()
  host.unmount()
})

it('划词浮条在触发 copy 事件后立即收起，已展开的查词卡片内复制不误关', async () => {
  localStorage.setItem('wao-lookup-disclosure:a', '1')
  const host = mount(LookupHost)
  const root = document.createElement('div')
  root.innerHTML = '<div class="im-bubble"><span class="im-body">We ship tomorrow.</span></div>'
  document.body.appendChild(root)
  const node = root.querySelector('span')!.firstChild!
  const range = new Range()
  range.setStart(node, 3)
  range.setEnd(node, 7)
  range.getBoundingClientRect = () => new DOMRect(5, 5, 50, 20)
  window.getSelection()!.removeAllRanges()
  window.getSelection()!.addRange(range)
  node.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
  await flushPromises()
  expect(document.querySelector('.selection-bar')).not.toBeNull()

  // 按 Cmd+C 触发 copy 事件，划词浮条立刻收起
  root.querySelector('span')!.dispatchEvent(new Event('copy', { bubbles: true }))
  await flushPromises()
  expect(document.querySelector('.selection-bar')).toBeNull()

  // 主动展开查词卡片后，在卡片内复制释义不会误关卡片
  openLookup({ text: 'ship' })
  await flushPromises()
  const card = document.querySelector('.lookup-card')
  expect(card).not.toBeNull()
  card!.dispatchEvent(new Event('copy', { bubbles: true }))
  await flushPromises()
  expect(document.querySelector('.lookup-card')).not.toBeNull()
  host.unmount()
})
