import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import GroupBots from '@/components/chat/GroupBots.vue'
import OrcaTwinMessageView from '@/components/chat/OrcaTwinMessageView.vue'
import { useSessionStore } from '@/stores/session'
import * as imApi from '@/api/conversations'
import * as orcaApi from '@/api/orcaRelay'

let wrapper: VueWrapper

describe('WAO 群聊原生接入 Orca 数字分身 UI', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    const session = useSessionStore()
    session.account = {
      accountId: 'acc-a',
      displayName: '娃哥',
      member: { id: 'a', name: '娃哥', initial: '哥', color: '#4358d6', role: '成员' },
    } as never
  })

  afterEach(() => {
    wrapper?.unmount()
    vi.restoreAllMocks()
  })

  it('GroupBots 支持添加本人 Orca 分身（默认仅自己，全群需显式二次确认）', async () => {
    vi.spyOn(imApi, 'groupBots').mockResolvedValue([])
    vi.spyOn(orcaApi, 'fetchOrcaNodes').mockResolvedValue({
      serverNow: '2026-12-24T08:00:00',
      nodes: [
        {
          deviceId: 'win_home_01',
          deviceLabel: 'Home-Win32G',
          platform: 'windows',
          appVersion: '0.10.0',
          orcaInstalled: true,
          orcaRunning: true,
          onlineState: 'online',
          lastSeenAt: '2026-12-24T08:00:00',
          bots: [
            {
              id: 'bot_wage_01',
              name: '娃哥·分身',
              agent: 'codex',
              paused: false,
              specialty: '科研检索',
              hasHomeChat: true,
            },
          ],
        },
      ],
    })
    const addSpy = vi.spyOn(imApi, 'addGroupBot').mockResolvedValue({
      id: 'gbot_1',
      token: '',
      profile: {
        id: 'gbot_1',
        name: '娃哥·分身',
        description: 'Orca 数字分身 · 群内 @ 召唤',
        avatarColor: '#4358d6',
        avatarVersion: 0,
        botKind: 'orca_twin',
        ownerMemberId: 'a',
        ownerName: '娃哥',
        orcaBotId: 'bot_wage_01',
        invokePolicy: 'all_members',
        paused: false,
        online: true,
        onlineState: 'online',
        canInvoke: true,
      },
    })

    wrapper = mount(GroupBots, {
      props: {
        roomId: 'g1',
        canManage: false,
        people: [
          { roomId: 'g1', memberId: 'a', name: '娃哥', joinedSeq: 0, readSeq: 0 },
          { roomId: 'g1', memberId: 'b', name: '娃弟', joinedSeq: 0, readSeq: 0 },
        ],
      },
      global: { stubs: { Teleport: true } },
    })
    await flushPromises()

    // 非群主也可以看到「添加我的 Orca 数字分身」入口，看不到 Webhook 入口
    expect(wrapper.find('[aria-label="添加机器人"]').exists()).toBe(false)
    await wrapper.get('[aria-label="添加我的 Orca 数字分身"]').trigger('click')
    await flushPromises()

    // 默认选中 owner_only
    const checkedRadio = wrapper.get<HTMLInputElement>('input[type="radio"]:checked')
    expect(checkedRadio.element.value).toBe('owner_only')

    // 切到 all_members 后点击添加进群 → 必须弹出二次确认弹窗，未确认前绝不提交
    await wrapper.get('input[type="radio"][value="all_members"]').setValue(true)
    const submitBtn = wrapper.findAll('button').find((b) => b.text().includes('添加进群'))!
    await submitBtn.trigger('click')
    await flushPromises()
    expect(addSpy).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('确认对全群开放分身唤醒')

    // 点击确认开放全群 → 提交创建
    const confirmBtn = wrapper.findAll('button').find((b) => b.text().includes('确认开放全群'))!
    await confirmBtn.trigger('click')
    await flushPromises()
    expect(addSpy).toHaveBeenCalledTimes(1)
    expect(addSpy.mock.calls[0]![1].botKind).toBe('orca_twin')
    expect(addSpy.mock.calls[0]![1].invokePolicy).toBe('all_members')
    expect(wrapper.text()).toContain('娃哥·分身')
  })

  it('非分身主人的群主仅可移出该分身，绝无权修改白名单或暂停状态', async () => {
    vi.spyOn(imApi, 'groupBots').mockResolvedValue([
      {
        id: 'gbot_other',
        name: '娃弟·分身',
        description: 'Orca 数字分身',
        avatarColor: '#2c8a5b',
        avatarVersion: 0,
        botKind: 'orca_twin',
        ownerMemberId: 'b',
        ownerName: '娃弟',
        orcaBotId: 'bot_wadi_01',
        invokePolicy: 'owner_only',
        paused: false,
        online: true,
        onlineState: 'online',
        canInvoke: false,
      },
    ])

    wrapper = mount(GroupBots, {
      props: { roomId: 'g1', canManage: true, people: [] },
      global: { stubs: { Teleport: true } },
    })
    await flushPromises()

    await wrapper.get('.im-bot-row').trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('仅分身主人本人可修改白名单')
    expect(wrapper.find('input[aria-label="暂停本群响应"]').exists()).toBe(false)
    expect(wrapper.find('input[type="radio"][value="whitelist"]').exists()).toBe(false)
    expect(wrapper.findAll('button').some((b) => b.text().includes('保存授权'))).toBe(false)
    expect(wrapper.findAll('button').some((b) => b.text().includes('从群组中移除'))).toBe(true)
  })

  it('OrcaTwinMessageView 完整覆盖状态气泡取消/重试与 >300 字折叠成果卡展开收起', async () => {
    // 1. 执行中状态气泡（含取消按钮）
    wrapper = mount(OrcaTwinMessageView, {
      props: {
        body: '正在调研整理中…',
        canOperate: true,
        meta: {
          kind: 'orca_twin',
          state: 'running',
          dispatchId: 'disp_01',
          botName: '娃哥·分身',
          cancellable: true,
          retryable: false,
        },
      },
    })
    expect(wrapper.text()).toContain('正在调研整理中…')
    await wrapper.findAll('button').find((b) => b.text() === '取消')!.trigger('click')
    expect(wrapper.emitted('cancel')?.[0]).toEqual(['disp_01'])
    wrapper.unmount()

    // 2. 失败态显示简洁中文原因 + 重试
    wrapper = mount(OrcaTwinMessageView, {
      props: {
        body: '节点超时未响应，本次已自动结束',
        canOperate: true,
        meta: {
          kind: 'orca_twin',
          state: 'timeout',
          dispatchId: 'disp_02',
          botName: '娃哥·分身',
          cancellable: false,
          retryable: true,
        },
      },
    })
    await wrapper.findAll('button').find((b) => b.text().includes('重试'))!.trigger('click')
    expect(wrapper.emitted('retry')?.[0]).toEqual(['disp_02'])
    wrapper.unmount()

    // 3. >300 字结构化折叠成果卡（默认折叠，可原地展开与收起，含复制/转小记/引用追问）
    const longBody =
      '# AI 四巨头核心传记与可读书单对比\n\n' +
      '- **李飞飞《我看见的世界》**：亲笔自传，完整呈现 ImageNet 与空间智能演进。\n' +
      '- **艾萨克森《埃隆·马斯克传》**：贴身跟拍两年，第一性原理与硬核制造决策。\n' +
      '- **山姆·奥特曼《The Optimist》**：WSJ 记者深度传记，串联 YC 到 OpenAI 关键转折。\n' +
      '- **吴恩达**：暂无单行本传记，推荐斯坦福 CS229 公开访谈与《The Batch》专栏。\n\n' +
      '补充建议：'.padEnd(220, '延伸阅读与对比细节整理。')
    wrapper = mount(OrcaTwinMessageView, {
      props: {
        body: longBody,
        canOperate: true,
        meta: {
          kind: 'orca_twin',
          state: 'succeeded',
          dispatchId: 'disp_03',
          botName: '娃哥·分身',
          charCount: 360,
          collapsible: true,
          cardTitle: 'AI 四巨头核心传记与可读书单对比',
          cardSummary: '4 位人物代表传记与周末首选阅读顺序',
        },
      },
    })
    expect(wrapper.find('.im-twin-card').exists()).toBe(true)
    const toggleBtn = wrapper.get('.im-twin-expand-btn')
    expect(toggleBtn.text()).toContain('展开全文（共 360 字）')
    expect(toggleBtn.attributes('aria-expanded')).toBe('false')

    await toggleBtn.trigger('click')
    expect(toggleBtn.text()).toContain('收起全文')
    expect(toggleBtn.attributes('aria-expanded')).toBe('true')

    await wrapper.findAll('button').find((b) => b.text().includes('转小记'))!.trigger('click')
    await wrapper.findAll('button').find((b) => b.text().includes('引用追问'))!.trigger('click')
    expect(wrapper.emitted('saveNote')).toHaveLength(1)
    expect(wrapper.emitted('followup')).toHaveLength(1)
  })
})
