import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { reactive } from 'vue'
import { lookup, searchWords, updateWord, type Word } from '@/api/lookup'
import { openLookup } from '@/composables/lookup'
import LookupHost from '@/components/lookup/LookupHost.vue'
import LookupView from '@/views/LookupView.vue'

const mockRoute = reactive<{ path: string; fullPath: string; query: Record<string, string> }>({
  path: '/lookup',
  fullPath: '/lookup',
  query: {},
})
vi.mock('vue-router', () => ({
  useRoute: () => mockRoute,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}))
vi.mock('@/stores/session', () => ({ useSessionStore: () => ({ readOwner: 'demo' }) }))
vi.mock('@/api/lookup', () => ({
  lookup: vi.fn(),
  bookmarkWord: vi.fn(),
  retryWord: vi.fn(),
  searchWords: vi.fn(),
  updateWord: vi.fn(),
}))
const word: Word = {
  id: 'demo',
  term: 'curious',
  meaning: 'adj. 好奇的。搭配：curious about 对……好奇',
  hits: 2,
  mastered: false,
  lastSeen: '2026-11-23T08:09:56',
  firstSeen: '2026-11-21',
  revision: 3,
}
let page: VueWrapper
const opened = vi.fn()
beforeEach(() => {
  vi.resetAllMocks()
  mockRoute.path = '/lookup'
  mockRoute.fullPath = '/lookup'
  mockRoute.query = {}
  localStorage.clear()
  window.addEventListener('wao-lookup', opened)
  vi.mocked(searchWords).mockResolvedValue([word])
  vi.mocked(lookup).mockResolvedValue({
    word: {
      ...word,
      term: 'language',
      meaning: 'n. 语言。\n解释：用于交流的语言系统。\n搭配：natural language 自然语言\n音标：/ˈlæŋɡwɪdʒ/',
    },
    ipa: '/ˈlæŋɡwɪdʒ/',
    answer: 'n. 语言。\n解释：用于交流的语言系统。\n搭配：natural language 自然语言\n音标：/ˈlæŋɡwɪdʒ/',
    pending: false,
  })
})
afterEach(() => {
  page?.unmount()
  window.removeEventListener('wao-lookup', opened)
  document.body.replaceChildren()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
it('保留输入法与换行，校验长度，清空后仍能选择目标语言并在页内内联展开结果', async () => {
  page = mount(LookupView)
  const input = page.get('textarea')
  await input.setValue('a'.repeat(4001))
  await input.trigger('keydown', { key: 'Enter' })
  expect(page.get('[role=alert]').text()).toContain('超出 1 字')
  await page.get('[aria-label="清空输入"]').trigger('click')
  expect(input.element.value).toBe('')
  await input.setValue('语言')
  await input.trigger('keydown', { key: 'Enter', isComposing: true })
  await input.trigger('keydown', { key: 'Enter', shiftKey: true })
  expect(lookup).not.toHaveBeenCalled()
  expect(page.find('.inline-result').exists()).toBe(false)
  await page.get('[aria-label="目标语言"]').setValue('EN')
  await input.trigger('keydown', { key: 'Enter' })
  await flushPromises()
  expect(opened).not.toHaveBeenCalled()
  expect(lookup).toHaveBeenCalledWith(expect.objectContaining({ text: '语言', target: 'EN' }))
  expect(page.find('.inline-result .lookup-card.inline').exists()).toBe(true)
})
it('已掌握筛选、搜索、查询最多排序组合生效，清空筛选可回到全部', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  page = mount(LookupView)
  await flushPromises()
  vi.mocked(searchWords).mockResolvedValueOnce([])
  await page.get('input[type=search]').setValue(' curiosity ')
  await page.get('[aria-label="排序"]').setValue('frequent')
  await page.findAll('.states button')[2]!.trigger('click')
  await vi.advanceTimersByTimeAsync(230)
  await flushPromises()
  expect(searchWords).toHaveBeenLastCalledWith({
    search: 'curiosity',
    mastered: true,
    frequent: true,
    page: 0,
  })
  expect(page.text()).toContain('没有匹配的词条')
  await page.get('.empty button').trigger('click')
  await vi.advanceTimersByTimeAsync(230)
  expect(searchWords).toHaveBeenLastCalledWith({
    search: '',
    mastered: undefined,
    frequent: true,
    page: 0,
  })
})
it('分开显示词性、释义和搭配，打开原词条无需再次查询', async () => {
  vi.mocked(searchWords).mockResolvedValue([
    word,
    { ...word, id: 'other', term: 'take off', meaning: '起飞；脱下' },
  ])
  page = mount(LookupView)
  await flushPromises()
  expect(page.get('.part').text()).toBe('adj.')
  expect(page.get('.example').text()).toBe('搭配：curious about 对……好奇')
  expect(page.findAll('.definition')[1]!.text()).toBe('起飞；脱下')
  await page.get('.term').trigger('click')
  await flushPromises()
  expect(opened).not.toHaveBeenCalled()
  expect(lookup).not.toHaveBeenCalled()
  expect(page.get('.inline-result .lookup-card.inline .source.term').text()).toBe(word.term)
  expect(page.find('.audio').exists()).toBe(false)
})
it('仅用本地英文语音朗读，不请求模型', async () => {
  const speak = vi.fn()
  const local = { lang: 'en-US', localService: true }
  vi.stubGlobal('speechSynthesis', {
    speak,
    getVoices: () => [{ lang: 'en-US', localService: false }, local],
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })
  vi.stubGlobal(
    'SpeechSynthesisUtterance',
    class {
      constructor(public text: string) {}
    },
  )
  page = mount(LookupView)
  await flushPromises()
  await page.get('.audio').trigger('click')
  expect(speak).toHaveBeenCalledWith(expect.objectContaining({ text: 'curious', voice: local }))
  expect(opened).not.toHaveBeenCalled()
})
it('刷新时词条有新版本就撤销旧移除确认，掌握状态保存失败保留原词条', async () => {
  page = mount(LookupView)
  await flushPromises()
  await page.get('.remove').trigger('click')
  expect(page.text()).toContain('确认移除')
  vi.mocked(searchWords).mockResolvedValue([{ ...word, revision: 4 }])
  await page.get('.refresh').trigger('click')
  await flushPromises()
  expect(page.text()).not.toContain('确认移除')
  expect(updateWord).not.toHaveBeenCalled()
  vi.mocked(updateWord).mockRejectedValueOnce(new Error('词条已更新'))
  await page.get('.mastery').trigger('click')
  await flushPromises()
  expect(page.get('[role=alert]').text()).toContain('词条已更新')
  expect(page.get('.mastery').attributes('aria-pressed')).toBe('false')
  await page.get('.remove').trigger('click')
  await page.get('.wao-button--danger').trigger('click')
  expect(updateWord).toHaveBeenLastCalledWith({ ...word, revision: 4 }, undefined)
})

it('再次进入同步显示上一页，网络慢或刷新失败保留缓存，恢复后替换', async () => {
  page = mount(LookupView)
  await flushPromises()
  page.unmount()
  vi.mocked(searchWords).mockRejectedValueOnce(new Error('网络中断'))
  page = mount(LookupView)
  await page.vm.$nextTick()
  expect(page.text()).toContain('curious')
  expect(page.text()).not.toContain('正在读取单词本')
  await flushPromises()
  expect(page.text()).toContain('网络中断')
  expect(page.text()).toContain('curious')
  vi.mocked(searchWords).mockResolvedValueOnce([{ ...word, term: 'goal', meaning: '目标' }])
  await page.get('.refresh').trigger('click')
  await flushPromises()
  expect(page.text()).toContain('goal')
  expect(page.text()).not.toContain('curious')
})

it('内联结果卡片位于顶部搜索框正下方与单词本正上方，支持按钮与 Esc 收起，并完整保留全部查词能力', async () => {
  const speak = vi.fn()
  const localVoice = { lang: 'en-US', localService: true }
  vi.stubGlobal('speechSynthesis', {
    speak,
    getVoices: () => [localVoice],
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })
  vi.stubGlobal(
    'SpeechSynthesisUtterance',
    class {
      constructor(public text: string) {}
    },
  )
  const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })

  const fullAnswer =
    'n. 迭代；反复。\n解释：在软件工程中指通过多轮小步快跑持续改进产品。\n搭配：rapid iteration 快速迭代\n音标：/ˌɪtəˈreɪʃn/'
  vi.mocked(lookup).mockResolvedValueOnce({
    word: { ...word, id: 'iter', term: 'iteration', meaning: fullAnswer, hits: 5 },
    ipa: '/ˌɪtəˈreɪʃn/',
    answer: fullAnswer,
    pending: false,
  })

  page = mount(LookupView)
  await flushPromises()
  await page.get('textarea').setValue('iteration')
  await page.get('form.query').trigger('submit')
  await flushPromises()

  // 1. DOM 顺序：顶部搜索框 -> 内联结果卡片 -> 我的单词本
  const contentChildren = Array.from(page.get('.content').element.children)
  const queryIdx = contentChildren.findIndex((el) => el.classList.contains('query'))
  const inlineIdx = contentChildren.findIndex((el) => el.classList.contains('inline-result'))
  const bookIdx = contentChildren.findIndex((el) => el.classList.contains('book'))
  expect(queryIdx).toBeGreaterThan(-1)
  expect(inlineIdx).toBe(queryIdx + 1)
  expect(bookIdx).toBe(inlineIdx + 1)

  const inlineCard = page.get('.inline-result .lookup-card.inline')
  expect(inlineCard.attributes('role')).toBe('region')
  // 隐藏浮层专属按钮，保留清晰收起按钮
  expect(inlineCard.find('[aria-label="固定"]').exists()).toBe(false)
  expect(inlineCard.find('[aria-label="在主窗口打开查词面板"]').exists()).toBe(false)
  expect(inlineCard.get('[aria-label="收起查词结果"]').text()).toContain('收起')

  // 2. 完整保留音标、发音、释义、解释块、搭配、已收录次数
  expect(inlineCard.get('.ipa').text()).toBe('/ˌɪtəˈreɪʃn/')
  await inlineCard.get('.audio-btn').trigger('click')
  expect(speak).toHaveBeenCalledWith(expect.objectContaining({ text: 'iteration' }))
  expect(inlineCard.get('.part').text()).toBe('n.')
  expect(inlineCard.get('.meaning').text()).toContain('迭代；反复。')
  expect(inlineCard.get('.explanation').text()).toContain('多轮小步快跑')
  expect(inlineCard.get('.collocation').text()).toContain('rapid iteration')
  expect(inlineCard.get('.saved').text()).toContain('已收录 · 查过 5 次')

  // 3. 保留举个例子、重新解读、继续提问、复制、语种切换
  vi.mocked(lookup).mockResolvedValueOnce({
    word: null,
    answer: 'We improved the design after each iteration.',
    pending: false,
  })
  await inlineCard.findAll('.actions button').find((b) => b.text().includes('举个例子'))!.trigger('click')
  await flushPromises()
  expect(inlineCard.get('.reply').text()).toContain('We improved the design')

  vi.mocked(lookup).mockResolvedValueOnce({
    word: { ...word, id: 'iter', term: 'iteration', meaning: fullAnswer, hits: 6 },
    ipa: '/ˌɪtəˈreɪʃn/',
    answer: fullAnswer,
    pending: false,
  })
  await inlineCard.findAll('.actions button').find((b) => b.text().includes('重新解读'))!.trigger('click')
  await flushPromises()
  expect(lookup).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'iteration', refresh: true }))

  vi.mocked(lookup).mockResolvedValueOnce({
    word: null,
    answer: '常见于敏捷开发语境。',
    pending: false,
  })
  await inlineCard.get('input[aria-label="继续提问"]').setValue('常用在什么场景？')
  await inlineCard.get('.card-footer form').trigger('submit')
  await flushPromises()
  expect(inlineCard.get('.reply').text()).toContain('敏捷开发语境')

  await inlineCard.get('.copy-btn').trigger('click')
  expect(writeText).toHaveBeenCalledWith(fullAnswer)

  vi.mocked(lookup).mockResolvedValueOnce({
    word: null,
    answer: 'iteration (English definition)',
    pending: false,
  })
  await inlineCard.get('select[aria-label="翻译成"]').setValue('EN')
  await flushPromises()
  expect(lookup).toHaveBeenLastCalledWith(expect.objectContaining({ target: 'EN', translateOnly: true }))

  // 4. 点击收起按钮关闭内联卡片
  await inlineCard.get('[aria-label="收起查词结果"]').trigger('click')
  await flushPromises()
  expect(page.find('.inline-result').exists()).toBe(false)

  // 5. 再次展开后按 Esc 也可收起
  await page.get('.term').trigger('click')
  await flushPromises()
  expect(page.find('.inline-result').exists()).toBe(true)
  await page.get('.inline-result .lookup-card.inline').trigger('keydown', { key: 'Escape' })
  await flushPromises()
  expect(page.find('.inline-result').exists()).toBe(false)
})

it('独立查词页查询绝不弹出居中全局浮层，非查词页仍完整保留全局浮层能力', async () => {
  localStorage.setItem('wao-lookup-disclosure:demo', '1')
  mockRoute.path = '/lookup'
  mockRoute.fullPath = '/lookup'

  const host = mount(LookupHost)
  page = mount(LookupView)
  await flushPromises()

  // 在 /lookup 页发起查询：仅展示内联卡片，不弹出 LookupHost 居中浮层
  await page.get('textarea').setValue('curious')
  await page.get('form.query').trigger('submit')
  await flushPromises()
  expect(page.find('.inline-result .lookup-card.inline').exists()).toBe(true)
  expect(document.querySelector('.lookup-host')).toBeNull()

  // 即使在 /lookup 页收到全局 wao-lookup 事件，LookupHost 也不弹出居中浮层
  openLookup({ text: 'curious' })
  await flushPromises()
  expect(document.querySelector('.lookup-host')).toBeNull()

  // 切换到非查词页（如 /notes），全局 LookupHost 浮层能力完整保留
  mockRoute.path = '/notes'
  mockRoute.fullPath = '/notes'
  await flushPromises()
  openLookup({ text: 'curious' })
  await flushPromises()
  expect(document.querySelector('.lookup-host .lookup-card')).not.toBeNull()
  host.unmount()
})

it('闪卡复习闭环：入口计数徽标、全键盘 Space/R/1/2/3/Esc、生疏重现、模糊记间隔、已掌握同步服务端与结算卡', async () => {
  const speak = vi.fn()
  const localVoice = { lang: 'en-US', localService: true }
  vi.stubGlobal('speechSynthesis', {
    speak,
    getVoices: () => [localVoice],
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })
  vi.stubGlobal(
    'SpeechSynthesisUtterance',
    class {
      constructor(public text: string) {}
    },
  )

  const w1: Word = {
    ...word,
    id: 'w-1',
    term: 'curious',
    meaning: 'adj. 好奇的。\n解释：对未知事物抱有强烈探索欲。\n搭配：curious about 对……好奇\n音标：/ˈkjʊriəs/',
    mastered: false,
    revision: 1,
  }
  const w2: Word = {
    ...word,
    id: 'w-2',
    term: 'resilient',
    meaning: 'adj. 有韧性的。\n搭配：resilient system 弹性系统\n音标：/rɪˈzɪliənt/',
    mastered: false,
    revision: 2,
  }
  vi.mocked(searchWords).mockResolvedValue([w1, w2])
  vi.mocked(updateWord).mockResolvedValue(undefined)

  page = mount(LookupView)
  await flushPromises()

  // 顶部入口徽标显示 2 个待复习词条
  expect(page.get('.flashcard-trigger').text()).toContain('闪卡复习')
  expect(page.get('.flashcard-badge').text()).toBe('2')

  // 点击进入闪卡正面
  await page.get('.flashcard-trigger').trigger('click')
  await flushPromises()
  expect(page.get('.flashcard-front .headword-text').text()).toBe('curious')
  expect(page.get('.counter').text()).toBe('1 / 2')

  // R 键触发发音
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r' }))
  expect(speak).toHaveBeenCalledWith(expect.objectContaining({ text: 'curious' }))

  // Space 翻面展示背面释义、解释与例句（纯文本安全渲染）
  window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space' }))
  await flushPromises()
  expect(page.find('.flashcard-back').exists()).toBe(true)
  expect(page.get('.meaning-text').text()).toContain('好奇的')
  expect(page.get('.explain-block').text()).toContain('强烈探索欲')
  expect(page.get('.example-block').text()).toContain('curious about')

  // 1 键（生疏）：追加到本轮末尾重现并切到下一张 w2
  window.dispatchEvent(new KeyboardEvent('keydown', { key: '1' }))
  await flushPromises()
  expect(page.get('.flashcard-front .headword-text').text()).toBe('resilient')
  expect(page.get('.counter').text()).toBe('2 / 3')

  // 翻面后按 3 键（已掌握）：真实调用 updateWord(w2, true)
  window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space' }))
  await flushPromises()
  window.dispatchEvent(new KeyboardEvent('keydown', { key: '3' }))
  await flushPromises()
  expect(updateWord).toHaveBeenCalledWith(w2, true)

  // 本轮末尾重现 curious
  expect(page.get('.flashcard-front .headword-text').text()).toBe('curious')
  expect(page.get('.counter').text()).toBe('3 / 3')

  // 翻面后按 2 键（模糊）：记录本地 1 天间隔，结束本轮进入结算卡
  window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space' }))
  await flushPromises()
  window.dispatchEvent(new KeyboardEvent('keydown', { key: '2' }))
  await flushPromises()

  expect(page.find('.summary-card').exists()).toBe(true)
  expect(page.get('.summary-card').text()).toContain('本轮复习完成')
  const statValues = page.findAll('.stat-value').map((el) => el.text())
  expect(statValues).toEqual(['2', '1', '1'])
  expect(page.find('.flashcard-badge').exists()).toBe(false)

  // Esc 退出回到生词本
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  await flushPromises()
  expect(page.find('.flashcard-stage').exists()).toBe(false)
  expect(page.find('.book').exists()).toBe(true)
})

it('闪卡复习：0 生词温和空态、全部已掌握可切换随机重温，且输入框聚焦不劫持快捷键', async () => {
  vi.mocked(searchWords).mockResolvedValue([])
  page = mount(LookupView)
  await flushPromises()

  await page.get('.flashcard-trigger').trigger('click')
  await flushPromises()
  expect(page.get('.flashcard-stage').text()).toContain('查词自动收录或星标收藏后，即可开启闪卡复习')
  page.unmount()

  // 全部已掌握时支持切换随机重温已掌握
  const masteredWord: Word = { ...word, id: 'm-1', term: 'serene', mastered: true }
  vi.mocked(searchWords).mockResolvedValue([masteredWord])
  page = mount(LookupView)
  await flushPromises()

  await page.get('.flashcard-trigger').trigger('click')
  await flushPromises()
  expect(page.get('.flashcard-stage').text()).toContain('全部生词均已掌握')

  const revisitBtn = page
    .findAll('.flashcard-stage button')
    .find((b) => b.text().includes('随机重温已掌握'))!
  await revisitBtn.trigger('click')
  await flushPromises()
  expect(page.get('.flashcard-front .headword-text').text()).toBe('serene')

  // 输入框聚焦时不劫持 Space 快捷键
  const fakeInput = document.createElement('input')
  document.body.appendChild(fakeInput)
  fakeInput.focus()
  fakeInput.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true }))
  await flushPromises()
  expect(page.find('.flashcard-front').exists()).toBe(true)
  fakeInput.remove()
})

it('Wave 7C 视觉抛光：顶栏激活态柔和选中、移除词条正面徽标、首张最小进度高亮段与翻面快捷键亮度切换', async () => {
  const w1: Word = { ...word, id: 'p-1', term: 'coherent', meaning: 'adj. 连贯的', mastered: false }
  const w2: Word = { ...word, id: 'p-2', term: 'nuance', meaning: 'n. 细微差别', mastered: false }
  vi.mocked(searchWords).mockResolvedValue([w1, w2])

  page = mount(LookupView)
  await flushPromises()

  const trigger = page.get('.flashcard-trigger')
  expect(trigger.classes()).not.toContain('is-active')
  await trigger.trigger('click')
  await flushPromises()

  // #W7A-P1-1: 顶栏胶囊切换为柔和选中态（is-active 且非 WaoButton--primary），保证单实心主钮
  expect(trigger.classes()).toContain('is-active')
  expect(trigger.attributes('aria-pressed')).toBe('true')
  expect(trigger.classes()).not.toContain('wao-button--primary')

  // #W7A-P2-1: 移除自解释「词条正面」徽标；首张未评分具备最小高亮进度段与明确语义
  expect(page.find('.face-tag').exists()).toBe(false)
  expect(page.get('.flashcard-front').text()).not.toContain('词条正面')
  const track = page.get('.progress-track')
  expect(track.attributes('aria-valuetext')).toBe('已完成 0 / 2')
  const fill = page.get('.progress-fill')
  expect(fill.classes()).toContain('is-starting')
  expect(fill.attributes('style')).toContain('width: 8%')

  // #W7A-P2-1: 正面未翻面时 1/2/3 快捷键提示降弱透明度，翻面后恢复高亮
  const frontRatings = page.findAll('.keyboard-legend .legend-rating')
  expect(frontRatings).toHaveLength(3)
  expect(frontRatings.every((el) => el.classes().includes('is-muted'))).toBe(true)

  await page.get('.flashcard-front').trigger('click')
  await flushPromises()
  const backRatings = page.findAll('.keyboard-legend .legend-rating')
  expect(backRatings.every((el) => el.classes().includes('is-active') && !el.classes().includes('is-muted'))).toBe(true)
})
