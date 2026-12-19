import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { http } from '@/api/http'
import * as im from '@/api/conversations'
import * as cache from '@/utils/conversationCache'
import { fetchNotificationCenter, resetNotificationCenterEtag } from '@/api/notificationCenter'
import { connectTaskChanges, type TaskChangeHint } from '@/api/taskChanges'
import { useConversations } from '@/stores/conversations'
import { useSessionStore } from '@/stores/session'
import { useDataStore } from '@/stores/data'
import { seedDataStore } from './helpers/seedDataStore'
import * as boardApi from '@/api/board'
import type { Task } from '@/types'

describe('Batch 4 轮询瘦身：ETag/304 零抖动、不写 IDB 与任务增量 SSE', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
    im.clearConversationEtags()
    resetNotificationCenterEtag()
    useSessionStore().accept({
      accountId: 'acc-1',
      member: { id: 'wg', name: '娃哥', initial: '哥', role: '管理员', color: '#4358d6' },
      identities: [],
      createdAt: '',
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('会话列表 refresh() 携带 ETag 并在 304 时不替换响应式状态、不写 IndexedDB', async () => {
    const sampleInbox: im.Inbox = {
      rooms: [
        {
          id: 'r1',
          direct: true,
          title: '',
          ownerId: 'wg',
          lastSeq: 5,
          updatedAt: '2026-12-19T10:00:00',
          joinedSeq: 0,
          readSeq: 5,
          pinned: false,
          muted: false,
          preview: '早安',
          unread: 0,
        },
      ],
      people: [
        { roomId: 'r1', memberId: 'wg', name: '娃哥', joinedSeq: 0, readSeq: 5 },
        { roomId: 'r1', memberId: 'wd', name: '娃弟', joinedSeq: 0, readSeq: 5 },
      ],
      calls: [],
    }

    const saveInboxSpy = vi.spyOn(cache, 'saveInboxCache').mockResolvedValue()
    const pruneSpy = vi.spyOn(cache, 'pruneRoomPages').mockResolvedValue()
    const inboxCalls: Array<{ headers?: Record<string, string> }> = []
    vi.spyOn(http, 'get').mockImplementation(async (url, config) => {
      const headers = config?.headers as Record<string, string> | undefined
      if (url === '/api/conversations') {
        inboxCalls.push({ headers })
        if (headers?.['If-None-Match'] === '"inbox-v1"') {
          return {
            status: 304,
            headers: { etag: '"inbox-v1"' },
            data: '',
          } as never
        }
        return {
          status: 200,
          headers: { etag: '"inbox-v1"' },
          data: { code: 0, message: 'ok', data: sampleInbox, timestamp: 1 },
        } as never
      }
      return {
        status: 200,
        headers: { etag: '"page-v1"' },
        data: { code: 0, message: 'ok', data: { messages: [], reactions: [] }, timestamp: 1 },
      } as never
    })

    const store = useConversations()
    await store.refresh()
    expect(store.ready).toBe(true)
    const firstStateRef = store.state
    expect(saveInboxSpy).toHaveBeenCalledTimes(1)
    expect(pruneSpy).toHaveBeenCalledTimes(1)

    // 第二次刷新应自动携带 If-None-Match，命中 304 后保持 state 引用不变且不触发任何 IDB 写入。
    await store.refresh()
    expect(inboxCalls).toHaveLength(2)
    expect(inboxCalls[1]?.headers).toEqual({ 'If-None-Match': '"inbox-v1"' })
    expect(store.state).toBe(firstStateRef)
    expect(saveInboxSpy).toHaveBeenCalledTimes(1)
    expect(pruneSpy).toHaveBeenCalledTimes(1)
  })

  it('会话消息与通知中心接口支持 ETag/304 跳过正文更新', async () => {
    const scope = JSON.stringify(['acc-1', 'wg'])
    const page: im.Page = {
      messages: [
        {
          seq: 1,
          senderId: 'wd',
          author: '娃弟',
          body: '测试消息',
          replySeq: null,
          quote: null,
          fileName: null,
          mediaType: null,
          createdAt: '2026-12-19T10:00:00',
          revision: 0,
          recalled: false,
        },
      ],
      reactions: [],
    }
    const getSpy = vi.spyOn(http, 'get')
      .mockResolvedValueOnce({
        status: 200,
        headers: { etag: '"msg-v1"' },
        data: { code: 0, message: 'ok', data: page, timestamp: 1 },
      } as never)
      .mockResolvedValueOnce({
        status: 304,
        headers: { etag: '"msg-v1"' },
        data: '',
      } as never)
      .mockResolvedValueOnce({
        status: 200,
        headers: { etag: '"nc-v1"' },
        data: { code: 0, message: 'ok', data: { events: [], loginUsage: [], unreadCount: 0, readAt: null }, timestamp: 1 },
      } as never)
      .mockResolvedValueOnce({
        status: 304,
        headers: { etag: '"nc-v1"' },
        data: '',
      } as never)

    const loaded = await im.withConversationEtag(scope, 'capture', () => im.messages('r1'))
    expect(loaded.messages).toHaveLength(1)
    const second = await im.withConversationEtag(scope, 'conditional', () => im.messages('r1'))
    expect(second as unknown).toBe(im.NOT_MODIFIED)
    expect(getSpy).toHaveBeenNthCalledWith(
      2,
      '/api/conversations/r1/messages',
      expect.objectContaining({ headers: { 'If-None-Match': '"msg-v1"' } }),
    )

    const nc1 = await fetchNotificationCenter(false)
    expect(nc1?.unreadCount).toBe(0)
    const nc2 = await fetchNotificationCenter(true)
    expect(nc2).toBeNull()
    expect(getSpy).toHaveBeenNthCalledWith(
      4,
      '/api/notification-center',
      expect.objectContaining({ headers: { 'If-None-Match': '"nc-v1"' } }),
    )
  })

  it('connectTaskChanges 解析单任务增量提示，重连或批量变更回退全量刷新', async () => {
    vi.useFakeTimers()
    const listeners = new Map<string, (e?: Event) => void>()
    const close = vi.fn()
    const hints: TaskChangeHint[] = []
    vi.stubGlobal(
      'EventSource',
      class {
        addEventListener(name: string, handler: (e?: Event) => void) {
          listeners.set(name, handler)
        }
        close = close
      },
    )

    const stop = connectTaskChanges((hint) => {
      if (hint) hints.push(hint)
    })

    // 单任务 upsert 走增量提示
    listeners.get('changed')!({ data: '{"taskId":"t1","action":"upsert"}' } as MessageEvent)
    await vi.advanceTimersByTimeAsync(160)
    expect(hints).toEqual([{ changes: [{ taskId: 't1', action: 'upsert' }] }])

    // 同一窗口内对不同任务的变更合并为一个增量批
    listeners.get('changed')!({ data: '{"taskId":"t1","action":"upsert"}' } as MessageEvent)
    listeners.get('changed')!({ data: '{"taskId":"t2","action":"delete"}' } as MessageEvent)
    await vi.advanceTimersByTimeAsync(160)
    expect(hints[1]).toEqual({
      changes: [
        { taskId: 't1', action: 'upsert' },
        { taskId: 't2', action: 'delete' },
      ],
    })

    // 断线重连 ready 或 refresh 回退全量
    listeners.get('changed')!({ data: '{"taskId":"t1","action":"upsert"}' } as MessageEvent)
    listeners.get('ready')!()
    await vi.advanceTimersByTimeAsync(160)
    expect(hints[2]).toEqual({ full: true })

    stop()
    expect(close).toHaveBeenCalledOnce()
  })

  it('stores/data.ts 消费增量 taskId 仅拉单任务并合并，不触发整库全量拉取', async () => {
    const data = seedDataStore()
    data.apiLive = true
    const target = data.tasks[0]!
    const originalTitle = target.title
    const updated: Task = { ...JSON.parse(JSON.stringify(target)), title: '增量更新后的标题' }

    const getTaskSpy = vi.spyOn(boardApi, 'apiGetTask').mockResolvedValueOnce(updated)
    const fetchTasksSpy = vi.spyOn(boardApi, 'fetchTasks').mockResolvedValue([])
    const fetchProjectsSpy = vi.spyOn(boardApi, 'fetchProjects').mockResolvedValue([])

    await data.syncTasksIncremental([{ taskId: target.id, action: 'upsert' }])
    expect(getTaskSpy).toHaveBeenCalledExactlyOnceWith(target.id)
    expect(fetchTasksSpy).not.toHaveBeenCalled()
    expect(fetchProjectsSpy).not.toHaveBeenCalled()
    expect(data.taskById(target.id)?.title).toBe('增量更新后的标题')
    expect(data.taskById(target.id)?.title).not.toBe(originalTitle)

    // delete 事件直接移除任务，无需请求全量任务列表
    await data.syncTasksIncremental([{ taskId: target.id, action: 'delete' }])
    expect(data.taskById(target.id)).toBeUndefined()
    expect(fetchTasksSpy).not.toHaveBeenCalled()
  })
})
