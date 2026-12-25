import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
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
const routerPush = vi.fn()
const routerReplace = vi.fn()
vi.mock('@/stores/session', () => ({ useSessionStore: () => session }))
vi.mock('vue-router', () => ({
  useRoute: () => ({ path: '/notes', fullPath: '/notes', query: {} }),
  useRouter: () => ({ push: routerPush, replace: routerReplace }),
}))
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

it('LookupWindow 在普通态、置顶态和正文划选态按 Esc 均可关闭，失焦时不误关', async () => {
  vi.mocked(lookup).mockResolvedValue({
    word: { ...word, term: 'Composio', meaning: 'n. Composio。\n解释：Composio 是一个面向 AI 智能体的工具集成平台。' },
    answer: 'n. Composio。\n解释：Composio 是一个面向 AI 智能体的工具集成平台。',
    pending: false,
  })
  const close = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
  const hasFocusSpy = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  const composeWin = mount(LookupWindow, {
    props: {
      read: async () => ({ text: '', permission: true, owner: 'a' }),
      pin: vi.fn<() => Promise<void>>(),
      close,
    },
  })
  await flushPromises()
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
  expect(close).toHaveBeenCalledTimes(1)
  composeWin.unmount()

  close.mockClear()
  const win = mount(LookupWindow, {
    attachTo: document.body,
    props: {
      read: async () => ({ text: 'Composio', permission: true, action: 'translate', owner: 'a' }),
      pin: vi.fn<() => Promise<void>>(),
      close,
      initialPinned: true,
    },
  })
  await flushPromises()
  expect(win.get('[aria-label="取消固定"]').attributes('aria-pressed')).toBe('true')

  // 置顶态按 Esc 直接关闭
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
  expect(close).toHaveBeenCalledTimes(1)

  // 正文划选高亮态 + 置顶态按 Esc 依然直接关闭
  close.mockClear()
  const explainText = win.get('.explanation p').element.firstChild!
  const range = new Range()
  range.setStart(explainText, 0)
  range.setEnd(explainText, 8)
  window.getSelection()!.removeAllRanges()
  window.getSelection()!.addRange(range)
  expect(window.getSelection()!.toString()).toBe('Composio')
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
  expect(close).toHaveBeenCalledTimes(1)

  // 窗口失焦时不误关，恢复聚焦后按 Esc 可关闭
  close.mockClear()
  window.dispatchEvent(new Event('blur'))
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
  expect(close).not.toHaveBeenCalled()

  hasFocusSpy.mockReturnValue(false)
  window.dispatchEvent(new Event('focus'))
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
  expect(close).not.toHaveBeenCalled()

  hasFocusSpy.mockReturnValue(true)
  window.dispatchEvent(new Event('focus'))
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
  expect(close).toHaveBeenCalledTimes(1)

  window.getSelection()?.removeAllRanges()
  hasFocusSpy.mockRestore()
  win.unmount()
})

it('LookupWindow 语言菜单展开时先收起菜单再按关闭，原生菜单关闭后一次 Esc 即关闭', async () => {
  vi.mocked(lookup).mockResolvedValue({
    word: { ...word, term: 'Composio', meaning: 'n. Composio。' },
    answer: 'n. Composio。',
    pending: false,
  })
  const hasFocusSpy = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  const close = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
  const win = mount(LookupWindow, {
    attachTo: document.body,
    props: {
      read: async () => ({ text: 'Composio', permission: true, action: 'translate', owner: 'a' }),
      pin: vi.fn<() => Promise<void>>(),
      close,
      initialPinned: true,
    },
  })
  await flushPromises()
  const select = win.get('select[aria-label="翻译成"]')

  // 鼠标打开下拉菜单：第 1 次 Esc 仅收起菜单，第 2 次 Esc 关闭浮窗
  await select.trigger('mousedown', { button: 0 })
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
  expect(close).not.toHaveBeenCalled()
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
  expect(close).toHaveBeenCalledTimes(1)

  // 键盘打开下拉菜单：第 1 次 Esc 仅收起菜单，第 2 次 Esc 关闭浮窗
  close.mockClear()
  await select.trigger('keydown', { key: 'ArrowDown' })
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
  expect(close).not.toHaveBeenCalled()
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
  expect(close).toHaveBeenCalledTimes(1)

  // macOS 原生 NSMenu 关闭通知到达后，下一次 Esc 立即关窗
  close.mockClear()
  await select.trigger('mousedown', { button: 0 })
  window.dispatchEvent(new Event('wao-native-menu-closed'))
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
  expect(close).toHaveBeenCalledTimes(1)

  hasFocusSpy.mockRestore()
  win.unmount()
})

it('LookupWindow 在输入法组词态按 Esc 不关闭浮窗，结束组词后可正常关闭', async () => {
  vi.mocked(lookup).mockResolvedValue({
    word: { ...word, term: 'Composio', meaning: 'n. Composio。' },
    answer: 'n. Composio。',
    pending: false,
  })
  const hasFocusSpy = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  const close = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
  const composeWin = mount(LookupWindow, {
    attachTo: document.body,
    props: {
      read: async () => ({ text: '', permission: true, owner: 'a' }),
      pin: vi.fn<() => Promise<void>>(),
      close,
    },
  })
  await flushPromises()
  const editor = composeWin.get('textarea[aria-label="待查文字"]')
  await editor.trigger('compositionstart')
  editor.element.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
  )
  expect(close).not.toHaveBeenCalled()
  editor.element.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', keyCode: 229, bubbles: true, cancelable: true }),
  )
  expect(close).not.toHaveBeenCalled()
  await editor.trigger('compositionend')
  editor.element.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
  )
  expect(close).toHaveBeenCalledTimes(1)
  composeWin.unmount()

  close.mockClear()
  const win = mount(LookupWindow, {
    attachTo: document.body,
    props: {
      read: async () => ({ text: 'Composio', permission: true, action: 'translate', owner: 'a' }),
      pin: vi.fn<() => Promise<void>>(),
      close,
      initialPinned: true,
    },
  })
  await flushPromises()
  const followUp = win.get('input[aria-label="继续提问"]')
  followUp.element.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'Escape',
      isComposing: true,
      bubbles: true,
      cancelable: true,
    }),
  )
  expect(close).not.toHaveBeenCalled()
  followUp.element.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', keyCode: 229, bubbles: true, cancelable: true }),
  )
  expect(close).not.toHaveBeenCalled()
  await followUp.trigger('compositionstart')
  followUp.element.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
  )
  expect(close).not.toHaveBeenCalled()
  await followUp.trigger('compositionend')
  followUp.element.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
  )
  expect(close).toHaveBeenCalledTimes(1)
  hasFocusSpy.mockRestore()
  win.unmount()
})

it('LookupHost 支持置顶划选态 Esc 关闭，并保护失焦、菜单展开与 IME 组词态', async () => {
  localStorage.setItem('wao-lookup-disclosure:a', '1')
  vi.mocked(lookup).mockResolvedValue({
    word: { ...word, term: 'Composio', meaning: 'n. Composio。\n解释：Composio 工具集成平台。' },
    answer: 'n. Composio。\n解释：Composio 工具集成平台。',
    pending: false,
  })
  const host = mount(LookupHost)
  openLookup({ text: 'Composio' })
  await flushPromises()

  // 开启置顶并划选解释文字
  const pinBtn = document.querySelector<HTMLButtonElement>('button[aria-label="固定"]')!
  pinBtn.click()
  await flushPromises()
  expect(document.querySelector('button[aria-label="取消固定"]')?.getAttribute('aria-pressed')).toBe('true')
  const explainText = document.querySelector('.explanation p')!.firstChild!
  const range = new Range()
  range.setStart(explainText, 0)
  range.setEnd(explainText, 8)
  window.getSelection()!.removeAllRanges()
  window.getSelection()!.addRange(range)

  // 失焦时不误关
  const hasFocusSpy = vi.spyOn(document, 'hasFocus').mockReturnValue(false)
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  await flushPromises()
  expect(document.querySelector('.lookup-card')).not.toBeNull()
  hasFocusSpy.mockReturnValue(true)

  // 语言菜单展开先收起再关
  const select = document.querySelector<HTMLSelectElement>('select[aria-label="翻译成"]')!
  select.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }))
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  await flushPromises()
  expect(document.querySelector('.lookup-card')).not.toBeNull()

  // 继续提问 IME 组词态不关闭浮层
  const followUp = document.querySelector<HTMLInputElement>('input[aria-label="继续提问"]')!
  followUp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true }))
  followUp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 229, bubbles: true, cancelable: true }))
  followUp.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
  followUp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  await flushPromises()
  expect(document.querySelector('.lookup-card')).not.toBeNull()
  followUp.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))

  // 结束组词后，即使仍置顶且有文字划选，按 Esc 直接关闭浮层
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  await flushPromises()
  expect(document.querySelector('.lookup-card')).toBeNull()

  window.getSelection()?.removeAllRanges()
  hasFocusSpy.mockRestore()
  host.unmount()
})

it('LookupWindow 外壳容器使用明暗自适应外描边且避免顶部双线', async () => {
  const sfc = readFileSync(
    resolve(process.cwd(), 'src/components/lookup/LookupWindow.vue'),
    'utf8',
  )
  const windowRule = sfc.match(/\.window\s*\{[^}]*\}/)?.[0] ?? ''
  expect(windowRule).toContain('border: 1px solid var(--wao-line-strong);')
  expect(windowRule).toContain('border-top: 0;')
  expect(windowRule).toContain('background: var(--wao-bg-card);')

  const win = mount(LookupWindow, {
    props: {
      read: async () => ({ text: '', permission: true, owner: 'a' }),
      pin: vi.fn<() => Promise<void>>(),
      close: vi.fn<() => Promise<void>>(),
    },
  })
  await flushPromises()
  expect(win.find('main.window').exists()).toBe(true)
  win.unmount()
})
