import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'
import OrcaRelayTokenPanel from '@/components/capabilities/OrcaRelayTokenPanel.vue'
import CapabilityCenterView from '@/views/CapabilityCenterView.vue'
import { useSessionStore } from '@/stores/session'
import * as orcaRelayApi from '@/api/orcaRelay'
import * as workspaceMcpApi from '@/api/workspaceMcp'
import * as skillsApi from '@/api/skills'
import * as petsApi from '@/api/pets'

vi.mock('@/utils/clipboard', () => ({
  copyText: vi.fn().mockResolvedValue(true),
}))

describe('OrcaRelayTokenPanel', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('加载接力令牌与已注册节点，支持签发一次性明文令牌与二次确认吊销', async () => {
    vi.spyOn(orcaRelayApi, 'fetchOrcaRelayTokens').mockResolvedValue([
      {
        id: 'tok_old_1',
        name: '旧节点',
        tokenPrefix: 'wao_orca_relay_old1',
        scopes: ['relay:node'],
        createdAt: '2026-12-20T10:00:00',
        lastUsedAt: null,
      },
    ])
    vi.spyOn(orcaRelayApi, 'fetchOrcaNodes').mockResolvedValue({
      serverNow: '2026-12-21T08:00:00',
      nodes: [
        {
          deviceId: 'win_home_24h',
          deviceLabel: 'Home-Win32G',
          platform: 'windows',
          appVersion: 'wao-cli/0.10.0',
          orcaInstalled: true,
          orcaRunning: true,
          onlineState: 'online',
          lastSeenAt: '2026-12-21T08:00:00',
          bots: [
            {
              id: 'bot_1',
              name: 'WAO-研发负责人（24h）',
              agent: 'antigravity',
              paused: false,
              specialty: 'Home-Win32G',
              hasHomeChat: true,
            },
          ],
        },
      ],
    })
    const createSpy = vi.spyOn(orcaRelayApi, 'createOrcaRelayToken').mockResolvedValue({
      token: {
        id: 'tok_new_2',
        name: 'Home-Win32G 24h',
        tokenPrefix: 'wao_orca_relay_new2',
        scopes: ['relay:node'],
        createdAt: '2026-12-21T08:05:00',
        lastUsedAt: null,
      },
      secret: 'wao_orca_relay_' + 'A'.repeat(43),
    })
    const revokeSpy = vi.spyOn(orcaRelayApi, 'revokeOrcaRelayToken').mockResolvedValue(null)

    const deleteNodeSpy = vi.spyOn(orcaRelayApi, 'deleteOrcaRelayNode').mockResolvedValue(null)

    const wrapper = mount(OrcaRelayTokenPanel)
    await flushPromises()

    expect(wrapper.text()).toContain('Home-Win32G')
    expect(wrapper.text()).toContain('Windows · 1 个 Bot')
    expect(wrapper.text()).toContain('旧节点')

    await wrapper.get('#orca-relay-token-name').setValue('Home-Win32G 24h')
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(createSpy).toHaveBeenCalledWith('Home-Win32G 24h')
    expect(wrapper.text()).toContain('wao_orca_relay_' + 'A'.repeat(43))
    expect(wrapper.text()).toContain('wao relay login --url')
    expect(wrapper.text()).toContain('wao relay start --label "Home-Win32G 24h"')

    // 吊销旧令牌需要二次确认
    const oldItem = wrapper.findAll('.relay-item').find((item) => item.text().includes('旧节点'))!
    await oldItem.find('button').trigger('click')
    expect(revokeSpy).not.toHaveBeenCalled()
    await oldItem.findAll('button').find((b) => b.text() === '确认吊销')!.trigger('click')
    await flushPromises()

    expect(revokeSpy).toHaveBeenCalledWith('tok_old_1')
    expect(wrapper.text()).not.toContain('wao_orca_relay_old1')

    // 移除已注册节点需要二次确认并展示平台标识
    const nodesSection = wrapper.get('section[aria-labelledby="relay-nodes-heading"]')
    const nodeItem = nodesSection
      .findAll('.relay-item')
      .find((item) => item.text().includes('Home-Win32G'))!
    expect(nodeItem.text()).toContain('Windows')
    expect(nodeItem.text()).toContain('在线')
    await nodeItem.findAll('button').find((b) => b.text() === '移除节点')!.trigger('click')
    expect(deleteNodeSpy).not.toHaveBeenCalled()
    await nodeItem.findAll('button').find((b) => b.text() === '确认移除')!.trigger('click')
    await flushPromises()

    expect(deleteNodeSpy).toHaveBeenCalledWith('win_home_24h')
    expect(wrapper.text()).toContain('尚未检测到已上报心跳的 Orca 节点')
    wrapper.unmount()
  })

  it('能力中心「我的连接」区域可切换到 Orca 远程接力节点管理面板', async () => {
    vi.spyOn(workspaceMcpApi, 'fetchWorkspaceCapabilities').mockResolvedValue({ capabilities: [] })
    vi.spyOn(workspaceMcpApi, 'fetchWorkspaceMcpTokens').mockResolvedValue([])
    vi.spyOn(workspaceMcpApi, 'fetchWorkspaceResources').mockResolvedValue({
      projects: [],
      knowledgeBases: [],
    })
    vi.spyOn(skillsApi, 'fetchSkills').mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 })
    vi.spyOn(skillsApi, 'fetchMySkills').mockResolvedValue([])
    vi.spyOn(skillsApi, 'fetchSkillCategories').mockResolvedValue([])
    vi.spyOn(petsApi, 'fetchPets').mockResolvedValue({ items: [], page: 1, hasMore: false })
    vi.spyOn(petsApi, 'fetchMyPets').mockResolvedValue([])
    vi.spyOn(orcaRelayApi, 'fetchOrcaRelayTokens').mockResolvedValue([])
    vi.spyOn(orcaRelayApi, 'fetchOrcaNodes').mockResolvedValue({
      serverNow: '2026-12-21T08:30:00',
      nodes: [],
    })

    const pinia = createPinia()
    setActivePinia(pinia)
    useSessionStore().accept({
      accountId: 'wg',
      member: { id: 'wg', name: '娃哥', initial: '哥', color: '#4358d6', role: '管理员' },
      identities: [],
      createdAt: '',
    })
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/capabilities', component: CapabilityCenterView }],
    })
    await router.push('/capabilities?area=connections')
    await router.isReady()

    const wrapper = mount(CapabilityCenterView, { global: { plugins: [pinia, router] } })
    await flushPromises()

    const relayEntry = wrapper
      .findAll('.cap-entry')
      .find((btn) => btn.text().includes('Orca 远程接力节点'))
    expect(relayEntry).toBeDefined()
    await relayEntry!.trigger('click')
    await flushPromises()

    expect(wrapper.find('.orca-relay-panel').exists()).toBe(true)
    expect(wrapper.text()).toContain('签发专用接力令牌')
    wrapper.unmount()
  })
})
