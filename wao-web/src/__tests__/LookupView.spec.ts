import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { searchWords, updateWord, type Word } from '@/api/lookup'
import LookupView from '@/views/LookupView.vue'

vi.mock('@/stores/session', () => ({ useSessionStore: () => ({ readOwner: 'demo' }) }))
vi.mock('@/api/lookup', () => ({ searchWords: vi.fn(), updateWord: vi.fn() }))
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
  window.addEventListener('wao-lookup', opened)
  vi.mocked(searchWords).mockResolvedValue([word])
})
afterEach(() => {
  page?.unmount()
  window.removeEventListener('wao-lookup', opened)
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
it('保留输入法与换行，校验长度，清空后仍能选择目标语言', async () => {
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
  expect(opened).not.toHaveBeenCalled()
  await page.get('[aria-label="目标语言"]').setValue('EN')
  await input.trigger('keydown', { key: 'Enter' })
  expect(opened.mock.calls[0]?.[0].detail).toEqual({ text: '语言', target: 'EN' })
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
  expect(opened.mock.calls[0]?.[0].detail).toEqual({ text: word.term, word })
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
