import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { useSessionStore } from '@/stores/session'
import {
  fetchConversationDailyArchive,
  saveConversationDailyArchive,
  type ConversationDailyArchive,
} from '@/api/system'
import ConversationArchiveEntry from '@/components/capabilities/ConversationArchiveEntry.vue'
import ConversationDailyArchiveSettings from '@/components/capabilities/ConversationDailyArchiveSettings.vue'
vi.mock('@/api/system', () => ({
  fetchConversationDailyArchive: vi.fn(),
  saveConversationDailyArchive: vi.fn(),
}))
const state: ConversationDailyArchive = {
  enabled: false,
  schedulerEnabled: true,
  configured: true,
  timezone: 'Asia/Shanghai',
  schedule: '0 0 0 * * *',
  nextRunAt: null,
  kbId: 'kb',
  latestRun: null,
}
let wrapper: VueWrapper
beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  setActivePinia(createPinia())
  useSessionStore().accept({
    accountId: 'wg',
    member: { id: 'wg', name: '娃哥', role: '管理员', initial: 'W', color: '#fff' },
    identities: [],
    createdAt: '',
  })
  vi.mocked(fetchConversationDailyArchive).mockResolvedValue(structuredClone(state))
  vi.mocked(saveConversationDailyArchive).mockResolvedValue({
    ...state,
    enabled: true,
    nextRunAt: '2026-10-08T00:00:00',
  })
})
afterEach(() => wrapper?.unmount())
async function render() {
  wrapper = mount(ConversationDailyArchiveSettings)
  await flushPromises()
}
describe('每日私聊备份', () => {
  it('仅目标知识库显示入口，切换成员后立即关闭且不再读取', async () => {
    wrapper = mount(ConversationArchiveEntry, { props: { kbId: 'other' } })
    await flushPromises()
    expect(wrapper.find('button').exists()).toBe(false)
    await wrapper.setProps({ kbId: 'kb' })
    await flushPromises()
    await wrapper.get('button').trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain('娃哥和娃弟')
    expect(document.body.textContent).toContain('已暂停私聊备份')
    useSessionStore().account = null
    await flushPromises()
    expect(document.body.querySelector('[role=dialog]')).toBeNull()
    expect(wrapper.find('button').exists()).toBe(false)
    expect(fetchConversationDailyArchive).toHaveBeenCalledTimes(3)
    expect(saveConversationDailyArchive).not.toHaveBeenCalled()
  })
  it('自动化入口复用私聊开关，使用紧凑弹窗与单层浅底块，只有保存才更新任务', async () => {
    wrapper = mount(ConversationArchiveEntry)
    await wrapper.get('button').trigger('click')
    await flushPromises()
    expect(document.querySelector('.settings-dialog-shell.compact')).not.toBeNull()
    expect(document.querySelector('.archive-info-surface')).not.toBeNull()
    document.querySelector<HTMLInputElement>('[aria-label="启用私聊备份"]')!.click()
    await flushPromises()
    expect(saveConversationDailyArchive).not.toHaveBeenCalled()
    document.querySelector<HTMLButtonElement>('.daily-archive .save')!.click()
    await flushPromises()
    expect(saveConversationDailyArchive).toHaveBeenCalledWith({ enabled: true, expectedEnabled: false })
    expect(document.body.textContent).toContain('2026-10-08 00:00')
  })
  it('读取失败不变成空配置，重试后使用娃哥和娃弟', async () => {
    vi.mocked(fetchConversationDailyArchive).mockRejectedValueOnce(new Error('读取失败'))
    await render()
    expect(wrapper.find('[role=switch]').exists()).toBe(false)
    await wrapper.get('button').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('娃哥和娃弟')
    expect(saveConversationDailyArchive).not.toHaveBeenCalled()
  })
  it('保存仅切换归档，携带旧状态，下一次午夜生效', async () => {
    await render()
    await wrapper.get('[role=switch]').trigger('click')
    await wrapper.get('.save').trigger('click')
    await flushPromises()
    expect(saveConversationDailyArchive).toHaveBeenCalledWith({ enabled: true, expectedEnabled: false })
    expect(wrapper.text()).toContain('2026-10-08 00:00')
    expect(wrapper.text()).toContain('不补扫历史、不同步表情')
  })
  it('冲突保留草稿，用户重新读取后才能基于最新状态保存', async () => {
    await render()
    await wrapper.get('[role=switch]').trigger('click')
    vi.mocked(saveConversationDailyArchive).mockRejectedValue(new Error('配置已有更新'))
    await wrapper.get('.save').trigger('click')
    await flushPromises()
    expect(wrapper.get('[role=switch]').attributes('aria-checked')).toBe('true')
    expect(localStorage.getItem('wao-conversation-daily-archive-draft-v1:wg')).toContain('true')
    expect(wrapper.text()).toContain('配置已有更新')
  })
  it('调度关闭时禁止新启用，已启用的任务仍可手动暂停', async () => {
    vi.mocked(fetchConversationDailyArchive).mockResolvedValue({ ...state, schedulerEnabled: false, enabled: true })
    await render()
    expect(wrapper.text()).toContain('未启用私聊备份调度')
    await wrapper.get('[role=switch]').trigger('click')
    expect(wrapper.get('[role=switch]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('.save').attributes('disabled')).toBeUndefined()
  })
  it('缺少归档知识库时禁止启用，失败显示当天不重试', async () => {
    vi.mocked(fetchConversationDailyArchive).mockResolvedValue({
      ...state,
      configured: false,
      kbId: '',
      latestRun: {
        archiveDate: '2026-10-06',
        status: 'FAILED',
        runAt: '2026-10-07T00:00:00',
        durationMs: 100,
        errorCode: 'ARCHIVE_FAILED',
        docId: null,
        messageCount: null,
      },
    })
    await render()
    await wrapper.get('[role=switch]').trigger('click')
    expect(wrapper.get('.save').attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain('失败，当天不自动重试')
  })
})
