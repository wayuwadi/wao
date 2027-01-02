import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import * as imApi from '@/api/conversations'
import { useConversations } from '@/stores/conversations'
import { useSessionStore } from '@/stores/session'
import {
  CHAT_MEDIA_MAX_FILES,
  CHAT_MEDIA_MAX_FILE_BYTES,
  CHAT_MEDIA_MAX_TOTAL_BYTES,
  useChatMediaDraft,
} from '@/composables/useChatMediaDraft'
import ChatBranchDrawer from '@/components/chat/ChatBranchDrawer.vue'

function makeFile(name: string, size: number, type: string): File {
  const f = new File(['x'], name, { type })
  Object.defineProperty(f, 'size', { value: size })
  return f
}

describe('chat-branch-v2 PR 2：分支抽屉富媒体、表情、引用、草稿、已读回执与三零守卫', () => {
  let wrapper: VueWrapper | null = null
  const createdUrls: string[] = []
  const revokedUrls: string[] = []

  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
    vi.restoreAllMocks()
    createdUrls.length = 0
    revokedUrls.length = 0
    Element.prototype.scrollIntoView = vi.fn()
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      const next = `blob:mock-${createdUrls.length + 1}`
      createdUrls.push(next)
      return next
    })
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url) => {
      revokedUrls.push(url)
    })
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
    document.body.replaceChildren()
  })

  it('useChatMediaDraft 校验 20 个上限 / 单文件 20MB / 总量 60MB、排序、删除与卸载回收 objectURL', () => {
    const draft = useChatMediaDraft()
    const tooBig = makeFile('big.png', CHAT_MEDIA_MAX_FILE_BYTES + 1, 'image/png')
    expect(draft.addFiles([tooBig]).error).toContain('20 MB')
    expect(draft.items.value).toHaveLength(0)

    const empty = makeFile('empty.png', 0, 'image/png')
    expect(draft.addFiles([empty]).error).toContain('非空')

    const img1 = makeFile('a.png', 10 * 1024 * 1024, 'image/png')
    const img2 = makeFile('b.png', 10 * 1024 * 1024, 'image/png')
    const doc1 = makeFile('spec.pdf', 5 * 1024 * 1024, 'application/pdf')
    const res = draft.addFiles([img1, img2, doc1])
    expect(res.error).toBe('')
    expect(draft.items.value).toHaveLength(3)
    expect(draft.imageItems.value).toHaveLength(2)
    expect(draft.fileItems.value).toHaveLength(1)
    expect(createdUrls).toHaveLength(2)

    // 排序：将 img2 移到 img1 前
    const id1 = draft.imageItems.value[0]!.id
    const id2 = draft.imageItems.value[1]!.id
    draft.reorderItems(id2, id1, 'before')
    expect(draft.imageItems.value.map((i) => i.name)).toEqual(['b.png', 'a.png'])

    // 总量超 60MB 被拦截
    const heavy1 = makeFile('h1.bin', 18 * 1024 * 1024, 'application/octet-stream')
    const heavy2 = makeFile('h2.bin', 18 * 1024 * 1024, 'application/octet-stream')
    const heavyRes = draft.addFiles([heavy1, heavy2])
    expect(draft.totalBytes.value).toBeLessThanOrEqual(CHAT_MEDIA_MAX_TOTAL_BYTES)
    expect(heavyRes.error).toContain('60 MB')

    // 删除单张图片立刻回收 objectURL
    draft.removeItem(id2)
    expect(revokedUrls).toHaveLength(1)

    // 超过 20 个上限被拦截
    draft.clear()
    const batch21 = Array.from({ length: CHAT_MEDIA_MAX_FILES + 1 }, (_, i) =>
      makeFile(`f${i}.txt`, 1024, 'text/plain'),
    )
    const batchRes = draft.addFiles(batch21)
    expect(draft.items.value).toHaveLength(CHAT_MEDIA_MAX_FILES)
    expect(batchRes.error).toContain('20')

    draft.dispose()
    expect(draft.items.value).toHaveLength(0)
  })

  it('分支抽屉支持表情选择与渲染、图片/文件气泡、引用回复与 1.5s 回跳、草稿 LRU 持久化', async () => {
    vi.spyOn(imApi, 'markThreadRead').mockResolvedValue(undefined)
    vi.spyOn(imApi, 'threadMessages').mockResolvedValue({
      rootMessage: {
        seq: 100,
        senderId: 'wg',
        author: '娃哥',
        body: '请大家核对发布清单与截图',
        replySeq: null,
        quote: null,
        fileName: null,
        mediaType: null,
        createdAt: '2027-01-02T10:00:00+08:00',
        revision: 0,
        recalled: false,
      },
      originQuestion: null,
      title: '发布清单核对',
      completed: false,
      archived: false,
      participants: [
        { memberId: 'wg', name: '娃哥', joinedSeq: 0, readSeq: 102 },
        { memberId: 'wd', name: '娃弟', joinedSeq: 0, readSeq: 102 },
        { memberId: 'xm', name: '小明', joinedSeq: 0, readSeq: 101 },
      ],
      messages: [
        {
          seq: 101,
          senderId: 'wg',
          author: '娃哥',
          body: '先看这张截图和说明 [微笑]',
          replySeq: null,
          quote: null,
          fileName: 'shot.png',
          mediaType: 'image/png',
          createdAt: '2027-01-02T10:01:00+08:00',
          revision: 0,
          recalled: false,
          threadRootSeq: 100,
        },
        {
          seq: 102,
          senderId: 'wd',
          author: '娃弟',
          body: '收到，已核对附件',
          replySeq: 101,
          quote: '先看这张截图和说明 [微笑]',
          quoteAuthor: '娃哥',
          fileName: 'checklist.pdf',
          mediaType: 'application/pdf',
          createdAt: '2027-01-02T10:02:00+08:00',
          revision: 0,
          recalled: false,
          threadRootSeq: 100,
        },
      ],
      hasMore: false,
      threadSummary: {
        rootSeq: 100,
        replyCount: 2,
        participantNames: ['娃哥', '娃弟'],
        boundTwinBotId: null,
        boundTwinName: null,
        boundAi: false,
        generating: false,
      },
      aiAsks: [],
    })

    // 预置持久化草稿，验证打开时自动恢复
    localStorage.setItem('wao.im.branchDraft.wd.room-1.100', '上次未发完的草稿 ')

    wrapper = mount(ChatBranchDrawer, {
      attachTo: document.body,
      props: {
        roomId: 'room-1',
        roomTitle: '产品评审群',
        roomDirect: false,
        rootSeq: 100,
        me: 'wd',
        people: [
          { roomId: 'room-1', memberId: 'wg', name: '娃哥', joinedSeq: 0, readSeq: 102 },
          { roomId: 'room-1', memberId: 'wd', name: '娃弟', joinedSeq: 0, readSeq: 102 },
          { roomId: 'room-1', memberId: 'xm', name: '小明', joinedSeq: 0, readSeq: 101 },
        ],
      },
    })
    await flushPromises()

    // 1. 顶栏显示自定义标题与所属会话副行
    expect(wrapper.get('[data-testid="branch-title-btn"]').text()).toContain('发布清单核对')
    expect(wrapper.get('[data-testid="branch-room-sub"]').text()).toBe('产品评审群')

    // 2. 自动推进已读游标至 102
    expect(imApi.markThreadRead).toHaveBeenCalledWith('room-1', 100, 102)

    // 3. 恢复了持久化草稿
    expect((wrapper.get('textarea.im-branch-input').element as HTMLTextAreaElement).value).toBe('上次未发完的草稿 ')

    // 4. 气泡内渲染自定义表情（ChatMessageText data-chat-emoji）、图片（ChatImage）与文件卡（ChatFileCard）
    const msg101 = wrapper.get('[data-branch-seq="101"]')
    expect(msg101.find('[data-chat-emoji="SMILE"]').exists()).toBe(true)
    expect(msg101.find('.im-branch-media-grid img').exists()).toBe(true)
    const msg102 = wrapper.get('[data-branch-seq="102"]')
    expect(msg102.find('.chat-file').exists()).toBe(true)

    // 5. 点击分支内引用块回跳并高亮被引用消息 101
    await msg102.get('[data-testid="branch-msg-quote-ref"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-branch-seq="101"]').classes()).toContain('is-located')

    // 6. 悬停消息 101 点击「引用」打开底部引用条，再选表情并发送
    await msg101.trigger('mouseenter')
    await flushPromises()
    await wrapper.get('[data-testid="branch-msg-quote-btn"]').trigger('click')
    expect(wrapper.find('[data-testid="branch-quote-bar"]').text()).toContain('回复 娃哥')

    await wrapper.get('[data-testid="branch-emoji-btn"]').trigger('click')
    await flushPromises()
    const smileBtn = wrapper.find('.im-emoji-picker button[title="微笑"]')
    expect(smileBtn.exists()).toBe(true)
    await smileBtn.trigger('click')
    expect((wrapper.get('textarea.im-branch-input').element as HTMLTextAreaElement).value).toContain('[微笑]')

    const sendSpy = vi.spyOn(imApi, 'send').mockResolvedValue(103)
    await wrapper.get('[data-testid="branch-send-btn"]').trigger('click')
    await flushPromises()

    expect(sendSpy).toHaveBeenCalledTimes(1)
    const [, sentDraft] = sendSpy.mock.calls[0]!
    expect(sentDraft.threadRootSeq).toBe(100)
    expect(sentDraft.reply).toBe(101)
    expect(sentDraft.body).toContain('[微笑]')
    expect(sentDraft.richBody).toContain('data-chat-emoji="SMILE"')
    expect(localStorage.getItem('wao.im.branchDraft.wd.room-1.100')).toBeNull()
  })

  it('已读回执（群聊 N 人已读 + 紧凑名单弹层）与顶栏重命名、完成/恢复闭环', async () => {
    const session = useSessionStore()
    session.account = {
      accountId: 'acc-1',
      member: { id: 'wd', name: '娃弟', initial: '弟', color: '#4358d6', role: '' },
      identities: [],
      createdAt: '2027-01-02T00:00:00Z',
    }
    const store = useConversations()
    store.state = {
      rooms: [],
      threads: [
        {
          roomId: 'room-g',
          roomTitle: '架构组',
          roomDirect: false,
          rootSeq: 200,
          rootAuthor: '娃哥',
          rootPreview: '讨论分支方案',
          title: null,
          lastSeq: 202,
          replyCount: 2,
          latestPreview: '最新回复',
          latestSenderName: '娃弟',
          updatedAt: '2027-01-02T10:05:00+08:00',
          readSeq: 201,
          unread: 1,
          manualUnread: false,
          pinned: false,
          muted: false,
          flagged: false,
          completed: false,
          archived: false,
          relatedToMe: true,
          boundTwinName: null,
          boundAi: false,
          generating: false,
        },
      ],
      people: [],
      calls: [],
    }

    vi.spyOn(imApi, 'markThreadRead').mockResolvedValue(undefined)
    const metaSpy = vi.spyOn(imApi, 'updateThreadMeta').mockResolvedValue(undefined)
    const orgSpy = vi.spyOn(imApi, 'organizeThread').mockResolvedValue(undefined)
    vi.spyOn(imApi, 'threadMessages').mockResolvedValue({
      rootMessage: {
        seq: 200,
        senderId: 'wg',
        author: '娃哥',
        body: '讨论分支方案',
        replySeq: null,
        quote: null,
        fileName: null,
        mediaType: null,
        createdAt: '2027-01-02T10:00:00+08:00',
        revision: 0,
        recalled: false,
      },
      originQuestion: null,
      title: null,
      completed: false,
      archived: false,
      participants: [
        { memberId: 'wg', name: '娃哥', joinedSeq: 0, readSeq: 202 },
        { memberId: 'wd', name: '娃弟', joinedSeq: 0, readSeq: 202 },
        { memberId: 'xm', name: '小明', joinedSeq: 0, readSeq: 200 },
      ],
      messages: [
        {
          seq: 202,
          senderId: 'wd',
          author: '娃弟',
          body: '请大家确认这个已读名单',
          replySeq: null,
          quote: null,
          fileName: null,
          mediaType: null,
          createdAt: '2027-01-02T10:02:00+08:00',
          revision: 0,
          recalled: false,
          threadRootSeq: 200,
        },
      ],
      hasMore: false,
      threadSummary: {
        rootSeq: 200,
        replyCount: 1,
        participantNames: ['娃弟'],
        boundTwinBotId: null,
        boundTwinName: null,
        boundAi: false,
        generating: false,
      },
      aiAsks: [],
    })

    wrapper = mount(ChatBranchDrawer, {
      attachTo: document.body,
      props: {
        roomId: 'room-g',
        roomTitle: '架构组',
        roomDirect: false,
        rootSeq: 200,
        me: 'wd',
        people: [
          { roomId: 'room-g', memberId: 'wg', name: '娃哥', joinedSeq: 0, readSeq: 202 },
          { roomId: 'room-g', memberId: 'wd', name: '娃弟', joinedSeq: 0, readSeq: 202 },
          { roomId: 'room-g', memberId: 'xm', name: '小明', joinedSeq: 0, readSeq: 200 },
        ],
      },
    })
    await flushPromises()

    // 1. 本人消息旁显示「1 人已读」，点击弹出实底紧凑名单 Popover
    const receiptBtn = wrapper.get('[data-branch-seq="202"] .im-receipt')
    expect(receiptBtn.text()).toContain('1 人已读')
    await receiptBtn.trigger('click')
    await flushPromises()
    const popover = document.body.querySelector('.im-receipt-members.is-compact')
    expect(popover).toBeTruthy()
    expect(popover?.textContent).toContain('娃哥')
    expect(popover?.textContent).toContain('小明')

    // 2. 顶栏点击标题重命名，Enter 保存调用 updateThreadMeta
    await wrapper.get('[data-testid="branch-title-btn"]').trigger('click')
    const titleInput = wrapper.get('[data-testid="branch-title-input"]')
    await titleInput.setValue('Q1 架构定稿')
    await wrapper.get('.im-branch-title-form').trigger('submit')
    await flushPromises()
    expect(metaSpy).toHaveBeenCalledWith('room-g', 200, { title: 'Q1 架构定稿' })
    expect(wrapper.get('[data-testid="branch-title-btn"]').text()).toContain('Q1 架构定稿')
    expect(store.threads[0]?.title).toBe('Q1 架构定稿')

    // 3. 点击「完成」调用 organizeThread 并切换按钮文案为「恢复」
    const completeBtn = wrapper.get('[data-testid="branch-complete-btn"]')
    expect(completeBtn.text()).toContain('完成')
    await completeBtn.trigger('click')
    await flushPromises()
    expect(orgSpy).toHaveBeenCalledWith('room-g', 200, { completed: true })
    expect(wrapper.get('[data-testid="branch-complete-btn"]').text()).toContain('恢复')
    expect(store.threads[0]?.completed).toBe(true)
  })

  it('三零硬红线守卫：ChatBranchDrawer.vue 与 useChatMediaDraft.ts 保持 0 backdrop-filter / 0 will-change / 0 infinite', () => {
    const drawerSrc = readFileSync(
      resolve(__dirname, '../components/chat/ChatBranchDrawer.vue'),
      'utf8',
    )
    const draftSrc = readFileSync(
      resolve(__dirname, '../composables/useChatMediaDraft.ts'),
      'utf8',
    )
    for (const [name, src] of [
      ['ChatBranchDrawer.vue', drawerSrc],
      ['useChatMediaDraft.ts', draftSrc],
    ] as const) {
      expect(src, `${name} 禁止 backdrop-filter`).not.toMatch(/backdrop-filter\s*:/i)
      expect(src, `${name} 禁止 will-change`).not.toMatch(/will-change\s*:/i)
      expect(src, `${name} 禁止 infinite 动画`).not.toMatch(/animation(?:-iteration-count)?\s*:[^;{}]*\binfinite\b/i)
    }
  })
})
