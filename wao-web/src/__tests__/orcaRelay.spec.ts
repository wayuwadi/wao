import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { http } from '@/api/http'
import {
  cancelOrcaDispatch,
  createOrcaDispatch,
  fetchOrcaNodes,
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
    deviceLabel: '家中 MacBook Pro',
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
    expect(document.body.textContent).toContain('尚未检测到已登录的家中 Mac 节点')
    expect(document.body.textContent).toContain('复制提示词')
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

    // 切换回单向远程派发模式以验证单向排队与重试链路
    const topicCheck = document.body.querySelector<HTMLInputElement>('.orca-topic-check input[type="checkbox"]')!
    topicCheck.checked = false
    topicCheck.dispatchEvent(new Event('change'))
    await flushPromises()

    // 默认优先选中 sleeping_or_stale 节点
    expect(document.body.textContent).toContain('「书房 Mac」可能休眠')
    const nodeSelect = document.body.querySelector<HTMLSelectElement>('#orca-node-select')!
    expect(nodeSelect.value).toBe('mac_slp_2222')

    // 切换至离线节点
    nodeSelect.value = 'mac_off_1111'
    nodeSelect.dispatchEvent(new Event('change'))
    await flushPromises()
    expect(document.body.textContent).toContain('「卧室 Mac」当前离线')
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
})
