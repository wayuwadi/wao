import { readFileSync } from 'node:fs'
import { mount, flushPromises } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { loadLookupIpa, lookupIpa } from '@/composables/lookupIpa'
import LookupCard from '@/components/lookup/LookupCard.vue'
import LookupView from '@/views/LookupView.vue'
import { lookup, searchWords } from '@/api/lookup'

vi.mock('@/stores/session', () => ({ useSessionStore: () => ({ readOwner: 'demo' }) }))
vi.mock('@/api/lookup', () => ({ searchWords: vi.fn(), lookup: vi.fn() }))
afterEach(() => vi.unstubAllGlobals())

it('词典暂不可用时可重试；旧词条和查词卡共享同一份本地 IPA，不触发模型请求', async () => {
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
  expect(lookupIpa('follow up')).toEqual({ phrase: true, readings: ['/ˈfɑɫoʊ/ /ˈəp/'] })
  expect(lookupIpa('read up')).toBeUndefined()
  expect(lookupIpa('zz_nonword')).toBeUndefined()
  expect(request).toHaveBeenCalledTimes(2)
  expect(request.mock.calls[1]?.[0]).toMatch(/en-US-ipa\.txt\.gz/)
  expect(lookup).not.toHaveBeenCalled()
  card.unmount()
  page.unmount()
})
