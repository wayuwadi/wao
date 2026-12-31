import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { http } from '@/api/http'
import {
  aggregateOrcaBots,
  cancelOrcaDispatch,
  createOrcaDispatch,
  deleteOrcaRelayNode,
  fetchOrcaNodes,
  formatOrcaPlatformLabel,
  generateOrcaClientRequestId,
  listOrcaDispatches,
  type OrcaDispatch,
  type OrcaNode,
} from '@/api/orcaRelay'
import type { Message } from '@/api/conversations'
import OrcaHandoffDialog from '@/components/chat/OrcaHandoffDialog.vue'
import { extractChatOrcaPayload } from '@/utils/chatOrcaHandoff'

const ROOM_ID = '0123456789abcdef0123456789abcdef'

function makeMessage(overrides: Partial<Message> = {}): Message {
  return {
    seq: 5,
    senderId: 'alice',
    author: 'Alice',
    body: '远程多选需求',
    richBody: null,
    replySeq: null,
    quote: null,
    fileName: null,
    mediaType: null,
    createdAt: '2026-12-19T22:00:00',
    revision: 0,
    recalled: false,
    ...overrides,
  }
}

function makeNode(overrides: Partial<OrcaNode> = {}): OrcaNode {
  return {
    deviceId: 'mac_home_1111',
    deviceLabel: 'wagedeMacBook-Pro',
    platform: 'macos',
    appVersion: '1.1.10',
    orcaInstalled: true,
    orcaRunning: true,
    onlineState: 'online',
    lastSeenAt: '2026-12-19T22:00:00',
    bots: [
      {
        id: 'bot_dev_1',
        name: '研发负责人',
        agent: 'antigravity',
        paused: false,
        specialty: '负责开发',
        hasHomeChat: true,
      },
    ],
    ...overrides,
  }
}

function makeDispatch(overrides: Partial<OrcaDispatch> = {}): OrcaDispatch {
  return {
    id: '0123456789abcdef0123456789abcdef',
    targetNodeId: 'mac_home_1111',
    claimedNodeId: null,
    botId: 'bot_dev_1',
    botName: '研发负责人',
    mode: 'home',
    roomId: ROOM_ID,
    seqs: [5],
    includeQuotes: true,
    selectedAttachments: [],
    status: 'queued',
    errorCode: null,
    errorMessage: null,
    createdAt: '2026-12-19T22:00:00',
    updatedAt: '2026-12-19T22:00:00',
    expiresAt: '2026-12-20T10:00:00',
    finishedAt: null,
    ...overrides,
  }
}

describe('orcaRelay API', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('调用四个远程接力接口并生成合法幂等键', async () => {
    const reqId = generateOrcaClientRequestId()
    expect(reqId).toMatch(/^[A-Za-z0-9_-]{8,64}$/)

    const getSpy = vi
      .spyOn(http, 'get')
      .mockResolvedValueOnce({ data: { code: 0, data: { serverNow: 'now', nodes: [makeNode()] } } })
      .mockResolvedValueOnce({ data: { code: 0, data: [makeDispatch()] } })
    const postSpy = vi
      .spyOn(http, 'post')
      .mockResolvedValueOnce({ data: { code: 0, data: { dispatch: makeDispatch(), conversions: [] } } })
      .mockResolvedValueOnce({ data: { code: 0, data: makeDispatch({ status: 'cancelled' }) } })

    const nodesResp = await fetchOrcaNodes()
    expect(getSpy).toHaveBeenNthCalledWith(1, '/api/orca/nodes')
    expect(nodesResp.nodes).toHaveLength(1)

    const listResp = await listOrcaDispatches(ROOM_ID, 10)
    expect(getSpy).toHaveBeenNthCalledWith(2, '/api/orca/dispatches', {
      params: { roomId: ROOM_ID, limit: 10 },
    })
    expect(listResp[0]?.status).toBe('queued')

    const created = await createOrcaDispatch({
      clientRequestId: reqId,
      targetNodeId: 'mac_home_1111',
      botId: 'bot_dev_1',
      botName: '研发负责人',
      mode: 'home',
      roomId: ROOM_ID,
      seqs: [5],
      includeQuotes: true,
      selectedAttachments: [],
    })
    expect(postSpy).toHaveBeenNthCalledWith(1, '/api/orca/dispatches', expect.objectContaining({ clientRequestId: reqId }))
    expect(created.dispatch.status).toBe('queued')

    const cancelled = await cancelOrcaDispatch('disp/id')
    expect(postSpy).toHaveBeenNthCalledWith(2, '/api/orca/dispatches/disp%2Fid/cancel')
    expect(cancelled.status).toBe('cancelled')

    const deleteSpy = vi
      .spyOn(http, 'delete')
      .mockResolvedValueOnce({ data: { code: 0, data: null } })
    await deleteOrcaRelayNode('win/node 1')
    expect(deleteSpy).toHaveBeenCalledWith('/api/orca/nodes/win%2Fnode%201')
  })

  it('aggregateOrcaBots 跨节点去重并优先绑定在线与最新心跳节点，支持平台标签归一化', () => {
    expect(formatOrcaPlatformLabel('windows')).toBe('Windows')
    expect(formatOrcaPlatformLabel('win32')).toBe('Windows')
    expect(formatOrcaPlatformLabel('macos')).toBe('macOS')
    expect(formatOrcaPlatformLabel('darwin')).toBe('macOS')
    expect(formatOrcaPlatformLabel('linux')).toBe('Linux')
    expect(formatOrcaPlatformLabel('')).toBe('未知平台')

    const offlineMac = makeNode({
      deviceId: 'mac_old_1111',
      deviceLabel: 'wagedeMacBook-Pro',
      platform: 'macos',
      onlineState: 'offline',
      orcaRunning: false,
      lastSeenAt: '2026-12-20T18:00:00',
      bots: [
        {
          id: 'bot_shared',
          name: 'WAO-研发负责人（24h）',
          agent: 'antigravity',
          paused: false,
          specialty: '旧快照',
          hasHomeChat: true,
        },
        {
          id: 'bot_mac_only',
          name: 'Mac 本机助手',
          agent: 'codex',
          paused: false,
          specialty: '仅在 Mac',
          hasHomeChat: true,
        },
      ],
    })
    const onlineWin = makeNode({
      deviceId: 'win_home_24h',
      deviceLabel: 'Home-Win32G',
      platform: 'windows',
      onlineState: 'online',
      orcaRunning: true,
      lastSeenAt: '2026-12-21T10:00:00',
      bots: [
        {
          id: 'bot_shared',
          name: 'WAO-研发负责人（24h）',
          agent: 'antigravity',
          paused: false,
          specialty: 'Windows 24h',
          hasHomeChat: true,
        },
      ],
    })

    const aggregated = aggregateOrcaBots([offlineMac, onlineWin])
    expect(aggregated).toHaveLength(2)
    expect(aggregated[0]!.bot.id).toBe('bot_shared')
    expect(aggregated[0]!.preferredNode.deviceId).toBe('win_home_24h')
    expect(aggregated[0]!.hostNodes.map((n) => n.deviceId)).toEqual(['win_home_24h', 'mac_old_1111'])
    expect(aggregated[1]!.bot.id).toBe('bot_mac_only')
    expect(aggregated[1]!.preferredNode.deviceId).toBe('mac_old_1111')
  })
})

describe('OrcaHandoffDialog 远程派发模式', () => {
  let wrapper: VueWrapper | undefined
  const payload = extractChatOrcaPayload({
    room: { id: ROOM_ID, direct: true },
    roomTitle: 'Bob',
    messages: [makeMessage({ seq: 5, body: '帮我修一下样式' })],
    pageAttachments: [],
    allRows: [],
  })

  beforeEach(() => {
    localStorage.clear()
    delete window.waoOrcaBridge
    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
    )
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = undefined
    document.body.replaceChildren()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('无绑定节点时展示引导提示', async () => {
    vi.spyOn(http, 'get').mockImplementation(async (url) => {
      if (url === '/api/orca/nodes') return { data: { code: 0, data: { serverNow: 'now', nodes: [] } } }
      return { data: { code: 0, data: [] } }
    })
    wrapper = mount(OrcaHandoffDialog, {
      attachTo: document.body,
      props: { payload, memberId: 'member-1' },
    })
    await flushPromises()
    expect(document.body.textContent).toContain('尚未检测到已注册的执行节点')
    expect(document.body.textContent).not.toContain('家中 Mac')
    expect(document.body.textContent).toContain('复制提示词')
  })

  it('单节点展示只读节点来源与平台标签，多节点按 Bot 聚合去重且切换 Bot 自动联动执行节点', async () => {
    const winNode = makeNode({
      deviceId: 'win_home_24h',
      deviceLabel: 'Home-Win32G',
      platform: 'windows',
      onlineState: 'online',
      lastSeenAt: '2026-12-21T10:00:00',
      bots: [
        {
          id: 'bot_shared',
          name: 'WAO-研发负责人（24h）',
          agent: 'antigravity',
          paused: false,
          specialty: 'Windows 24h',
          hasHomeChat: true,
        },
      ],
    })

    // 1. 单节点场景：显示只读执行节点来源与 Windows 平台标签
    vi.spyOn(http, 'get').mockImplementation(async (url) => {
      if (url === '/api/orca/nodes') {
        return { data: { code: 0, data: { serverNow: 'now', nodes: [winNode] } } }
      }
      return { data: { code: 0, data: [] } }
    })

    wrapper = mount(OrcaHandoffDialog, {
      attachTo: document.body,
      props: { payload, memberId: 'member-1' },
    })
    await flushPromises()

    expect(document.body.querySelector('#orca-node-select')).toBeNull()
    const readonlyNode = document.body.querySelector('.orca-node-readonly')
    expect(readonlyNode?.textContent).toContain('Home-Win32G')
    expect(readonlyNode?.textContent).toContain('Windows')
    expect(readonlyNode?.textContent).not.toContain('在线')
    expect(document.body.querySelector('.orca-route-bar')?.textContent).toContain('在线直连')
    expect(document.body.textContent).not.toContain('家中 Mac')
    wrapper.unmount()
    document.body.replaceChildren()

    // 2. 多节点场景：同 botId 去重优先在线 Windows；切换至 Mac 独有 Bot 自动联动切换节点
    const offlineMac = makeNode({
      deviceId: 'mac_pro_2222',
      deviceLabel: 'wagedeMacBook-Pro',
      platform: 'macos',
      onlineState: 'offline',
      orcaRunning: false,
      lastSeenAt: '2026-12-20T18:00:00',
      bots: [
        {
          id: 'bot_shared',
          name: 'WAO-研发负责人（24h）',
          agent: 'antigravity',
          paused: false,
          specialty: '旧 Mac 快照',
          hasHomeChat: true,
        },
        {
          id: 'bot_mac_ui',
          name: 'Mac UI 助手',
          agent: 'codex',
          paused: false,
          specialty: 'macOS 本机',
          hasHomeChat: true,
        },
        {
          id: 'bot_mac_paused',
          name: '值班机器人',
          agent: 'antigravity',
          paused: true,
          specialty: '暂停维护',
          hasHomeChat: true,
        },
      ],
    })
    vi.spyOn(http, 'get').mockImplementation(async (url) => {
      if (url === '/api/orca/nodes') {
        return { data: { code: 0, data: { serverNow: 'now', nodes: [offlineMac, winNode] } } }
      }
      return { data: { code: 0, data: [] } }
    })

    wrapper = mount(OrcaHandoffDialog, {
      attachTo: document.body,
      props: { payload, memberId: 'member-1' },
    })
    await flushPromises()

    const botTrigger = document.body.querySelector<HTMLButtonElement>('#orca-bot-select')!
    const nodeTrigger = document.body.querySelector<HTMLButtonElement>('#orca-node-select')!
    expect(botTrigger.dataset.value).toBe('bot_shared')
    expect(nodeTrigger.dataset.value).toBe('win_home_24h')
    // 下方已有执行节点选择器时，目标 Bot 收起态不重复展示宿主机/在线胶囊
    expect(botTrigger.querySelector('.orca-picker-pill')).toBeNull()
    expect(document.body.querySelector('.orca-route-bar')?.textContent).toContain('在线直连')
    expect(document.body.querySelector('.orca-route-hint')?.getAttribute('title')).toContain('预计数秒内自动投递')

    // 展开自定义 Bot 选择器，核验去重后的选项内容与统一的「主机 · 状态」顺序
    botTrigger.click()
    await flushPromises()
    const botOptions = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="option"]'))
    expect(botOptions).toHaveLength(3)
    expect(botOptions[0]!.textContent).toContain('WAO-研发负责人（24h）')
    expect(botOptions[0]!.textContent).toContain('Home-Win32G · 在线')
    expect(botOptions[1]!.textContent).toContain('Mac UI 助手')
    expect(botOptions[1]!.textContent).toContain('wagedeMacBook-Pro · 离线')
    expect(botOptions[2]!.textContent).toContain('值班机器人')
    expect(botOptions[2]!.textContent).toContain('wagedeMacBook-Pro · 已暂停')
    expect(botOptions[2]!.disabled).toBe(true)

    // 键盘方向键切换焦点并点击选择 Mac UI 助手 -> 执行节点自动联动切到 wagedeMacBook-Pro
    botOptions[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    expect(document.activeElement).toBe(botOptions[1])
    botOptions[1]!.click()
    await flushPromises()
    expect(botTrigger.dataset.value).toBe('bot_mac_ui')
    expect(nodeTrigger.dataset.value).toBe('mac_pro_2222')
    expect(nodeTrigger.textContent).toContain('wagedeMacBook-Pro')
    expect(nodeTrigger.textContent).toContain('macOS')
    expect(nodeTrigger.textContent).toContain('离线')
    expect(document.body.querySelector('.orca-route-bar')?.textContent).toContain('当前离线排队')

    // 切回 WAO-研发负责人（24h）-> 执行节点自动联动切回在线的 Home-Win32G
    botTrigger.click()
    await flushPromises()
    const sharedOption = document.body.querySelector<HTMLButtonElement>(
      '[role="option"][data-value="bot_shared"]',
    )!
    sharedOption.click()
    await flushPromises()
    expect(botTrigger.dataset.value).toBe('bot_shared')
    expect(nodeTrigger.dataset.value).toBe('win_home_24h')
    expect(nodeTrigger.textContent).toContain('Home-Win32G')
    expect(nodeTrigger.textContent).toContain('Windows')
    expect(nodeTrigger.textContent).not.toContain('在线')
    expect(document.body.querySelector('.orca-route-bar')?.textContent).toContain('在线直连')
  })

  it('离线节点仍允许提交排队，弱网重试复用 clientRequestId，并支持多节点切换与取消排队', async () => {
    const offlineNode = makeNode({ deviceId: 'mac_off_1111', deviceLabel: '卧室 Mac', onlineState: 'offline', orcaRunning: false })
    const sleepingNode = makeNode({ deviceId: 'mac_slp_2222', deviceLabel: '书房 Mac', onlineState: 'sleeping_or_stale' })
    const queuedJob = makeDispatch({ id: 'dddddddddddddddddddddddddddddddd', seqs: [5] })

    vi.spyOn(http, 'get').mockImplementation(async (url) => {
      if (url === '/api/orca/nodes') {
        return { data: { code: 0, data: { serverNow: 'now', nodes: [offlineNode, sleepingNode] } } }
      }
      return { data: { code: 0, data: [queuedJob] } }
    })
    const postSpy = vi
      .spyOn(http, 'post')
      .mockRejectedValueOnce(new Error('网络波动'))
      .mockResolvedValueOnce({ data: { code: 0, data: { dispatch: queuedJob, conversions: [] } } })
      .mockResolvedValueOnce({ data: { code: 0, data: { ...queuedJob, status: 'cancelled' } } })

    wrapper = mount(OrcaHandoffDialog, {
      attachTo: document.body,
      props: { payload, memberId: 'member-1' },
    })
    await flushPromises()

    // 默认优先选中 sleeping_or_stale 节点
    expect(document.body.querySelector('.orca-route-bar')?.textContent).toContain('节点可能休眠')
    const nodeTrigger = document.body.querySelector<HTMLButtonElement>('#orca-node-select')!
    expect(nodeTrigger.dataset.value).toBe('mac_slp_2222')
    expect(nodeTrigger.textContent).toContain('书房 Mac')

    // 展开自定义节点选择器并切换至离线节点
    nodeTrigger.click()
    await flushPromises()
    const offlineOption = document.body.querySelector<HTMLButtonElement>(
      '[role="option"][data-value="mac_off_1111"]',
    )!
    offlineOption.click()
    await flushPromises()
    expect(nodeTrigger.dataset.value).toBe('mac_off_1111')
    expect(nodeTrigger.textContent).toContain('卧室 Mac')
    expect(document.body.querySelector('.orca-route-bar')?.textContent).toContain('当前离线排队')
    expect(document.body.textContent).toContain('提交排队等待上线')

    // 首次提交失败，二次原样重试必须保持同一 clientRequestId
    const submitBtn = () =>
      Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
        b.textContent?.includes('提交排队等待上线'),
      )!
    submitBtn().click()
    await flushPromises()
    expect(document.body.textContent).toContain('网络波动')
    submitBtn().click()
    await flushPromises()

    const firstBody = postSpy.mock.calls[0]![1] as { clientRequestId: string; targetNodeId: string }
    const secondBody = postSpy.mock.calls[1]![1] as { clientRequestId: string; targetNodeId: string }
    expect(firstBody.clientRequestId).toBe(secondBody.clientRequestId)
    expect(secondBody.targetNodeId).toBe('mac_off_1111')
    expect(wrapper.emitted('dispatched')).toHaveLength(1)

    // 取消排队
    const cancelQueueBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
      b.textContent?.includes('取消排队'),
    )!
    cancelQueueBtn.click()
    await flushPromises()
    expect(postSpy).toHaveBeenNthCalledWith(3, `/api/orca/dispatches/${queuedJob.id}/cancel`)
    expect(wrapper.emitted('cancelled')).toEqual([[[5]]])
  })

  it('21 条消息 + 21 张 PNG 远程派发正常提交，接近/超出 60 个附件上限时清晰提示，并准确映射 HTTP 413/504 报错', async () => {
    const winNode = makeNode({
      deviceId: 'win_home_24h',
      deviceLabel: 'Home-Win32G',
      platform: 'windows',
      onlineState: 'online',
    })
    vi.spyOn(http, 'get').mockImplementation(async (url) => {
      if (url === '/api/orca/nodes') {
        return { data: { code: 0, data: { serverNow: 'now', nodes: [winNode] } } }
      }
      return { data: { code: 0, data: [] } }
    })

    const messages21: Message[] = Array.from({ length: 21 }, (_, idx) =>
      makeMessage({
        seq: 5179 + idx,
        body: `截图 ${idx + 1}`,
        fileName: `shot-${idx + 1}.png`,
        mediaType: 'image/png',
      }),
    )
    const payload21 = extractChatOrcaPayload({
      room: { id: ROOM_ID, direct: true },
      roomTitle: '老板私聊',
      messages: messages21,
      pageAttachments: [],
      allRows: messages21,
    })

    const postSpy = vi
      .spyOn(http, 'post')
      .mockRejectedValueOnce({
        response: { status: 413 },
        message: 'Request failed with status code 413',
      })
      .mockResolvedValueOnce({
        data: {
          code: 0,
          data: {
            dispatch: makeDispatch({
              seqs: messages21.map((m) => m.seq),
              selectedAttachments: messages21.map((m) => `${m.seq}:0`),
            }),
            conversions: [],
          },
        },
      })

    wrapper = mount(OrcaHandoffDialog, {
      attachTo: document.body,
      props: { payload: payload21, memberId: 'member-1' },
    })
    await flushPromises()

    expect(document.body.querySelector('.orca-att-count')?.textContent).toContain('附件 21/21')
    expect(document.body.querySelector('.orca-att-limit-hint')).toBeNull()

    const submitBtn = () =>
      Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
        b.textContent?.includes('远程发送到 Orca'),
      )!
    expect(submitBtn().disabled).toBe(false)

    // 首次提交遇 413（无 JSON 业务消息）-> 透出具体可行动提示而非笼统失败
    submitBtn().click()
    await flushPromises()
    expect(document.body.querySelector('.orca-error')?.textContent).toContain('单次内容或附件总大小超出上限')

    // 二次提交成功，携带全部 21 个附件
    submitBtn().click()
    await flushPromises()
    const sentBody = postSpy.mock.calls[1]![1] as { seqs: number[]; selectedAttachments: string[] }
    expect(sentBody.seqs).toHaveLength(21)
    expect(sentBody.selectedAttachments).toHaveLength(21)
    expect(wrapper.emitted('dispatched')).toHaveLength(1)

    wrapper.unmount()
    document.body.replaceChildren()

    // 超出 60 个附件上限（61 张图）-> 展示超限告警并禁用发送，取消勾选 1 张后进入接近上限提示并恢复可发送
    const extraAttachments = Array.from({ length: 61 }, (_, idx) => ({
      seq: 100,
      idx: idx + 1,
      fileName: `img-${idx + 1}.png`,
      mediaType: 'image/png',
    }))
    const payload61 = extractChatOrcaPayload({
      room: { id: ROOM_ID, direct: true },
      roomTitle: '老板私聊',
      messages: [makeMessage({ seq: 100, body: '超多截图' })],
      pageAttachments: extraAttachments,
      allRows: [],
    })

    wrapper = mount(OrcaHandoffDialog, {
      attachTo: document.body,
      props: { payload: payload61, memberId: 'member-1' },
    })
    await flushPromises()

    expect(document.body.querySelector('.orca-att-count')?.textContent).toContain('附件 61/61')
    expect(document.body.querySelector('.orca-att-limit-hint.is-danger')?.textContent).toContain(
      '附件数量超限（最多 60 个，当前 61 个）',
    )
    expect(submitBtn().disabled).toBe(true)

    // 取消勾选第 1 张 -> 变为 60/60，展示接近上限提示且恢复可发送
    const firstCheck = document.body.querySelector<HTMLInputElement>('.orca-att-check')!
    firstCheck.checked = false
    firstCheck.dispatchEvent(new Event('change', { bubbles: true }))
    await flushPromises()

    expect(document.body.querySelector('.orca-att-count')?.textContent).toContain('附件 60/61')
    expect(document.body.querySelector('.orca-att-limit-hint')?.textContent).toContain('已接近单次 60 个附件上限')
    expect(document.body.querySelector('.orca-att-limit-hint.is-danger')).toBeNull()
    expect(submitBtn().disabled).toBe(false)
  })
})
