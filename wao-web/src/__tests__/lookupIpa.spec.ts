import { readFileSync } from 'node:fs'
import { mount, flushPromises } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { loadLookupIpa, lookupIpa } from '@/composables/lookupIpa'
import LookupCard from '@/components/lookup/LookupCard.vue'
import LookupIpa from '@/components/lookup/LookupIpa.vue'
import LookupView from '@/views/LookupView.vue'
import { lookup, searchWords } from '@/api/lookup'

vi.mock('@/stores/session', () => ({ useSessionStore: () => ({ readOwner: 'demo' }) }))
vi.mock('@/api/lookup', () => ({ searchWords: vi.fn(), lookup: vi.fn() }))
afterEach(() => vi.unstubAllGlobals())

it('词典暂不可用时可重试；支持复合词/连字符/短语拆词与 AI 兜底优先级，不触发模型请求', async () => {
  const data = readFileSync('src/assets/en-US-ipa.txt.gz')
  const request = vi
    .fn()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue({ ok: true, arrayBuffer: async () => data })
  vi.stubGlobal('fetch', request)
  await loadLookupIpa()
  expect(lookupIpa('curious')).toBeUndefined()
  const word = {
    id: 'test',
    term: 'Curious',
    meaning: '好奇的',
    hits: 2,
    revision: 1,
    mastered: false,
    firstSeen: '2026-11-01',
    lastSeen: '2026-11-01',
  }
  vi.mocked(searchWords).mockResolvedValue([word, { ...word, id: 'other', term: 'read' }])
  const page = mount(LookupView)
  await flushPromises()
  await loadLookupIpa()
  await flushPromises()
  expect(page.get('.headword .ipa').text()).toBe('/ˈkjʊɹiəs/')
  const variant = page.findAll('.headword .ipa')[1]!
  expect(variant.text()).toBe('/ˈɹɛd/')
  expect(variant.attributes('title')).toContain('/ˈɹid/')
  const card = mount(LookupCard, {
    props: { pinned: false, input: { text: 'read', word: { ...word, term: 'read' } } },
  })
  await flushPromises()
  expect(card.get('.ipa').text()).toBe('/ˈɹɛd/ · /ˈɹid/')
  expect(lookupIpa('can’t')).toEqual(lookupIpa("can't"))
  expect(lookupIpa('follow up')).toEqual({
    phrase: true,
    inferred: false,
    readings: ['/ˈfɑɫoʊ/ /ˈəp/'],
  })
  expect(lookupIpa('antigravity')).toEqual({
    phrase: false,
    inferred: true,
    readings: ['/ˈænˌtaɪˈɡɹævəti/'],
  })
  expect(lookupIpa('anti-gravity')).toEqual({
    phrase: true,
    inferred: true,
    readings: ['/ˈænˌtaɪ/ /ˈɡɹævəti/'],
  })
  expect(lookupIpa('read up')).toEqual({
    phrase: true,
    inferred: true,
    readings: ['/ˈɹɛd/ /ˈəp/'],
  })
  expect(lookupIpa('zz_nonword')).toBeUndefined()

  // 优先级：本地精确 > AI 补充 > 本地拆词参考
  const exactWithAi = mount(LookupIpa, {
    props: { term: 'read', fallback: '/fake/' },
  })
  expect(exactWithAi.get('.ipa').text()).toBe('/ˈɹɛd/ · /ˈɹid/')
  expect(exactWithAi.get('.ipa').attributes('title')).toContain('美式音标')

  const compoundWithAi = mount(LookupIpa, {
    props: { term: 'antigravity', fallback: 'ˌæntiˈɡrævəti' },
  })
  expect(compoundWithAi.get('.ipa').text()).toBe('/ˌæntiˈɡrævəti/')
  expect(compoundWithAi.get('.ipa').attributes('title')).toContain('AI 补充')

  const compoundLocalOnly = mount(LookupIpa, {
    props: { term: 'antigravity' },
  })
  expect(compoundLocalOnly.get('.ipa').text()).toBe('/ˈænˌtaɪˈɡɹævəti/')
  expect(compoundLocalOnly.get('.ipa').attributes('title')).toContain('拆词参考')

  expect(request).toHaveBeenCalledTimes(2)
  expect(request.mock.calls[1]?.[0]).toMatch(/en-US-ipa\.txt\.gz/)
  expect(lookup).not.toHaveBeenCalled()
  exactWithAi.unmount()
  compoundWithAi.unmount()
  compoundLocalOnly.unmount()
  card.unmount()
  page.unmount()
})
