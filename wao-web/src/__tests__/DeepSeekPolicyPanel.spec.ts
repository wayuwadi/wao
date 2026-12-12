import { beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import DeepSeekPolicyPanel from '@/components/settings/DeepSeekPolicyPanel.vue'
const api = vi.hoisted(() => ({ fetch: vi.fn(), save: vi.fn() }))
vi.mock('@/api/deepSeekPolicy', () => ({
  fetchDeepSeekPolicy: api.fetch,
  saveDeepSeekPolicy: api.save,
}))
const render = (owner = 'demo') => mount(DeepSeekPolicyPanel, { props: { owner } })
const policy = {
  revision: 1,
  lookupEnabled: false,
  enabled: true,
  dailyTokenLimit: 10000000,
  polishEnabled: true,
  assistantEnabled: false,
  tianrenEnabled: false,
  backgroundEnabled: false,
}
beforeEach(() => {
  vi.resetAllMocks()
  sessionStorage.clear()
  api.fetch.mockResolvedValue({ policy: { ...policy }, day: '2026-09-22', usage: [] })
})
it('restores drafts before refreshing usage and never overwrites pending edits', async () => {
  sessionStorage.setItem(
    'wao:deepseek-policy-draft:demo',
    JSON.stringify({ ...policy, dailyTokenLimit: 9000000 }),
  )
  const wrapper = render()
  await flushPromises()
  expect((wrapper.get('input[type=number]').element as HTMLInputElement).value).toBe('9000000')
  await wrapper.get('input[type=number]').setValue(8000000)
  await wrapper.get('.policy-heading button').trigger('click')
  await flushPromises()
  expect((wrapper.get('input[type=number]').element as HTMLInputElement).value).toBe('8000000')
  wrapper.unmount()
})
it('preserves failed saves and retries the submitted configuration', async () => {
  const wrapper = render()
  await flushPromises()
  await wrapper.get('input[type=number]').setValue(9000000)
  api.save
    .mockRejectedValueOnce(new Error('服务暂不可用'))
    .mockResolvedValueOnce({
      policy: { ...policy, dailyTokenLimit: 9000000 },
      day: '2026-09-22',
      usage: [],
    })
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  expect(wrapper.get('[role=alert]').text()).toContain('服务暂不可用')
  expect(sessionStorage.getItem('wao:deepseek-policy-draft:demo')).toContain('9000000')
  await wrapper.get('[role=alert] button').trigger('click')
  await flushPromises()
  expect(api.save).toHaveBeenLastCalledWith({ ...policy, dailyTokenLimit: 9000000 })
  expect(wrapper.text()).toContain('已保存')
  expect(sessionStorage.getItem('wao:deepseek-policy-draft:demo')).toBeNull()
  wrapper.unmount()
})

it('keeps lookup permissions and usage separate from the assistant and other members', async () => {
  api.fetch.mockResolvedValue({
    policy,
    day: '2026-12-12',
    usage: [
      { purpose: 'LOOKUP', budgetTokens: 1200, actualTokens: 450, requestCount: 2 },
      { purpose: 'ASSISTANT', budgetTokens: 300, actualTokens: 300, requestCount: 1 },
    ],
  })
  const w = render()
  await flushPromises()
  expect(w.text()).toContain('9,998,500')
  expect(w.get('progress').attributes('value')).toBe('1500')
  const lookup = w.get('input[aria-label="查词翻译"]')
  expect(lookup.element.closest('label')?.textContent).toContain('1,200')
  await lookup.setValue(true)
  const other = render('separate')
  await flushPromises()
  expect((other.get('input[aria-label="查词翻译"]').element as HTMLInputElement).checked).toBe(
    false,
  )
  other.unmount()
  api.save.mockResolvedValue({
    policy: { ...policy, lookupEnabled: true, revision: 2 },
    day: '2026-12-12',
    usage: [],
  })
  await w.get('form').trigger('submit')
  await flushPromises()
  expect(api.save).toHaveBeenCalledWith({ ...policy, lookupEnabled: true })
  expect(w.text()).toContain('已保存')
  w.unmount()
})
it('does not silently rebase stale drafts on concurrent admin updates', async () => {
  const w = render()
  await flushPromises()
  await w.get('input[aria-label="查词翻译"]').setValue(true)
  api.save.mockRejectedValueOnce(Object.assign(new Error('冲突'), { status: 409 }))
  const newer = { ...policy, dailyTokenLimit: 5678, revision: 2 }
  api.fetch.mockResolvedValue({ policy: newer, day: '2026-12-12', usage: [] })
  await w.get('form').trigger('submit')
  await flushPromises()
  expect(w.get('[role=alert]').text()).toContain('5,678')
  expect(w.get('button[type=submit]').attributes('disabled')).toBeDefined()
  expect(JSON.parse(sessionStorage.getItem('wao:deepseek-policy-draft:demo')!).revision).toBe(1)
  await w.get('[role=alert]').findAll('button')[1]!.trigger('click')
  expect(api.save).toHaveBeenCalledTimes(1)
  api.save.mockResolvedValue({
    policy: { ...policy, lookupEnabled: true, revision: 3 },
    day: '2026-12-12',
    usage: [],
  })
  await w.get('form').trigger('submit')
  await flushPromises()
  expect(api.save).toHaveBeenLastCalledWith({ ...policy, lookupEnabled: true, revision: 2 })
  w.unmount()
})
it('keeps the form hidden until a compatible server answers', async () => {
  api.fetch.mockResolvedValueOnce({ policy: { enabled: true }, usage: [] })
  const w = render()
  await flushPromises()
  expect(w.find('form').exists()).toBe(false)
  await w.get('[role=alert] button').trigger('click')
  await flushPromises()
  expect(w.find('form').exists()).toBe(true)
  w.unmount()
})
