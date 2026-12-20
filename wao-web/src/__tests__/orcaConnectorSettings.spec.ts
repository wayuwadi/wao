import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { http } from '@/api/http'
import {
  createConnectorToken,
  deleteConnectorWebhook,
  listConnectorTokens,
  listConnectorWebhooks,
  revokeConnectorToken,
  upsertConnectorWebhook,
  type ConnectorTokenDto,
  type ConnectorWebhookDto,
} from '@/api/orcaConnector'
import OrcaConnectorPanel from '@/components/settings/OrcaConnectorPanel.vue'
import { searchSettings, SETTINGS_ENTRIES } from '@/utils/settingsNavigation'

function makeToken(overrides: Partial<ConnectorTokenDto> = {}): ConnectorTokenDto {
  return {
    id: 'tok-1',
    name: 'MacBook Pro',
    tokenPrefix: 'wao_orca_abcd',
    scopes: ['topic:read', 'topic:reply', 'topic:status', 'attachment:read'],
    createdAt: '2026-12-20T09:00:00',
    lastUsedAt: '2026-12-20T10:00:00',
    lastVerifiedAt: '2026-12-20T10:00:00',
    ...overrides,
  }
}

function makeWebhook(overrides: Partial<ConnectorWebhookDto> = {}): ConnectorWebhookDto {
  return {
    id: 'wh-1',
    botId: 'bot-wao',
    botName: 'WAO负责人',
    urlHint: 'https://hooks.orca.example/***/a1b2',
    enabled: true,
    lastDeliveredAt: '2026-12-20T10:00:00',
    lastError: null,
    updatedAt: '2026-12-20T10:00:00',
    ...overrides,
  }
}

describe('orcaConnector API 封装', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('正确调用令牌与 Webhook 的 CRUD 接口', async () => {
    const getSpy = vi
      .spyOn(http, 'get')
      .mockResolvedValueOnce({ data: { code: 0, data: [makeToken()] } })
      .mockResolvedValueOnce({ data: { code: 0, data: [makeWebhook()] } })
    const postSpy = vi.spyOn(http, 'post').mockResolvedValueOnce({
      data: { code: 0, data: { token: makeToken(), secret: 'wao_orca_secret_once' } },
    })
    const putSpy = vi.spyOn(http, 'put').mockResolvedValueOnce({
      data: { code: 0, data: makeWebhook() },
    })
    const deleteSpy = vi
      .spyOn(http, 'delete')
      .mockResolvedValueOnce({ data: { code: 0, data: null } })
      .mockResolvedValueOnce({ data: { code: 0, data: null } })

    const tokens = await listConnectorTokens()
    expect(getSpy).toHaveBeenNthCalledWith(1, '/api/orca/connector/tokens')
    expect(tokens).toHaveLength(1)

    const webhooks = await listConnectorWebhooks()
    expect(getSpy).toHaveBeenNthCalledWith(2, '/api/orca/connector/webhooks')
    expect(webhooks[0]?.urlHint).toContain('***')

    const created = await createConnectorToken({ name: 'MacBook Pro' })
    expect(postSpy).toHaveBeenCalledWith('/api/orca/connector/tokens', { name: 'MacBook Pro' })
    expect(created.secret).toBe('wao_orca_secret_once')

    await revokeConnectorToken('tok-1')
    expect(deleteSpy).toHaveBeenNthCalledWith(1, '/api/orca/connector/tokens/tok-1')

    await upsertConnectorWebhook('bot-wao', {
      botName: 'WAO负责人',
      webhookUrl: 'https://hooks.orca.example/secret-token',
      enabled: true,
    })
    expect(putSpy).toHaveBeenCalledWith('/api/orca/connector/webhooks/bot-wao', {
      botName: 'WAO负责人',
      webhookUrl: 'https://hooks.orca.example/secret-token',
      enabled: true,
    })

    await deleteConnectorWebhook('bot-wao')
    expect(deleteSpy).toHaveBeenNthCalledWith(2, '/api/orca/connector/webhooks/bot-wao')
  })
})

describe('OrcaConnectorPanel 设置面板', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('签发令牌仅展示一次明文、关闭后清除且绝不写入 localStorage；Webhook 仅展示脱敏 urlHint', async () => {
    vi.spyOn(http, 'get').mockImplementation(async (url) => {
      if (url === '/api/orca/connector/tokens') {
        return { data: { code: 0, data: [makeToken()] } }
      }
      return { data: { code: 0, data: [makeWebhook()] } }
    })
    vi.spyOn(http, 'post').mockResolvedValueOnce({
      data: {
        code: 0,
        data: {
          token: makeToken({ id: 'tok-2', name: '客厅 Mac', tokenPrefix: 'wao_orca_9999' }),
          secret: 'wao_orca_one_time_plaintext_secret_value',
        },
      },
    })
    const deleteSpy = vi
      .spyOn(http, 'delete')
      .mockResolvedValue({ data: { code: 0, data: null } })
    const putSpy = vi.spyOn(http, 'put').mockResolvedValueOnce({
      data: {
        code: 0,
        data: makeWebhook({
          botId: 'bot-wadi',
          botName: '娃弟',
          urlHint: 'https://hooks.orca.example/***/z9y8',
        }),
      },
    })

    const wrapper = mount(OrcaConnectorPanel)
    await flushPromises()

    // 验证接入命令区块存在且不包含真实令牌
    const text = wrapper.text()
    expect(text).toContain('wao connector login --url https://wao.wayuwa.cn')
    expect(text).toContain('orca bot tools add "wao connector mcp --bot-name WAO负责人" --name wao-connector --bot WAO负责人')
    expect(text).toContain('wao connector status')
    expect(text).toContain('https://hooks.orca.example/***/a1b2')

    // 签发新令牌
    await wrapper.find('input[aria-label="连接器令牌名称"]').setValue('客厅 Mac')
    await wrapper.find('form.orca-conn-inline-form').trigger('submit.prevent')
    await flushPromises()

    // 展示一次性明文
    expect(wrapper.find('.orca-secret-code').text()).toBe('wao_orca_one_time_plaintext_secret_value')
    // 绝不写入 localStorage
    expect(localStorage.length).toBe(0)

    // 关闭后明文从界面清除
    const closeBtn = wrapper.findAll('.orca-secret-actions button').find((b) => b.text().includes('关闭'))!
    await closeBtn.trigger('click')
    expect(wrapper.find('.orca-secret-banner').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('wao_orca_one_time_plaintext_secret_value')

    // 吊销令牌
    const revokeBtn = wrapper.findAll('button').find((b) => b.text().includes('立即吊销'))!
    await revokeBtn.trigger('click')
    await flushPromises()
    expect(deleteSpy).toHaveBeenCalledWith('/api/orca/connector/tokens/tok-2')

    // 保存 Webhook 后输入清空，仅展示脱敏 urlHint，不回显完整明文 URL
    const secretWebhookUrl = 'https://hooks.orca.example/private/orcawh_super_secret_12345'
    await wrapper.find('input[aria-label="Webhook Bot ID"]').setValue('bot-wadi')
    await wrapper.find('input[aria-label="Webhook Bot 名称"]').setValue('娃弟')
    await wrapper.find('input[aria-label="Webhook URL"]').setValue(secretWebhookUrl)
    await wrapper.find('form.orca-webhook-form').trigger('submit.prevent')
    await flushPromises()

    expect(putSpy).toHaveBeenCalledWith('/api/orca/connector/webhooks/bot-wadi', {
      botName: '娃弟',
      webhookUrl: secretWebhookUrl,
      enabled: true,
    })
    expect((wrapper.find('input[aria-label="Webhook URL"]').element as HTMLInputElement).value).toBe('')
    expect(wrapper.text()).toContain('https://hooks.orca.example/***/z9y8')
    expect(wrapper.text()).not.toContain('orcawh_super_secret_12345')
    expect(localStorage.length).toBe(0)
  })
})

describe('settingsNavigation 登记 Orca 连接器', () => {
  it('管理与连接分组包含 Orca 连接器且可被搜索定位', () => {
    expect(SETTINGS_ENTRIES.management?.some(([id]) => id === 'orca-connector')).toBe(true)
    const results = searchSettings('Orca 连接器')
    expect(results.some((item) => item.id === 'orca-connector')).toBe(true)
  })
})
