import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import RoomThread from '@/components/chat/RoomThread.vue'
import MessageHoverToolbar from '@/components/chat/MessageHoverToolbar.vue'
import * as api from '@/api/conversations'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { useToastHost } from '@/composables/toast'
import {
  clampHoverToolbarLeft,
  computeHoverToolbarLeft,
  HOVER_TOOLBAR_EDGE_PADDING,
} from '@/utils/chatHoverToolbar'
import {
  clearQuickReactionCache,
  DEFAULT_QUICK_REACTIONS,
  getQuickReactions,
  QUICK_REACTION_HALF_LIFE_MS,
  rememberQuickReaction,
  resolveQuickReactions,
  useQuickReactions,
} from '@/utils/chatQuickReactions'

const room: api.Room = {
  id: 'room-hover-polish',
  direct: true,
  title: '双人私聊',
  ownerId: 'wg',
  lastSeq: 4,
  updatedAt: '2026-12-29T16:00:00+08:00',
  joinedSeq: 0,
  readSeq: 4,
  pinned: false,
  muted: false,
  preview: null,
  unread: 0,
}

const people: api.Participant[] = [
  { roomId: room.id, memberId: 'wg', name: '娃哥', joinedSeq: 0, readSeq: 4, groupAdmin: true },
  { roomId: room.id, memberId: 'wd', name: '娃弟', joinedSeq: 0, readSeq: 4, groupAdmin: false },
]

function makeMessages(): api.Message[] {
  return [
    {
      seq: 1,
      senderId: 'wd',
      author: '娃弟',
      body: '他人发送的一条消息，用于验证悬浮位置、添加小记、转到 Orca 及不显示编辑按钮',
      richBody: null,
      replySeq: null,
      quote: null,
      fileName: null,
      mediaType: null,
      createdAt: '2026-12-29T16:00:00+08:00',
      revision: 0,
      recalled: false,
    },
    {
      seq: 2,
      senderId: 'wg',
      author: '娃哥',
      body: '本人发送的可编辑消息',
      richBody: null,
      replySeq: null,
      quote: null,
      fileName: null,
      mediaType: null,
      createdAt: '2026-12-29T16:01:00+08:00',
      revision: 0,
      recalled: false,
    },
    {
      seq: 3,
      senderId: 'wg',
      author: '娃哥',
      body: '已撤回消息',
      richBody: null,
      replySeq: null,
      quote: null,
      fileName: null,
      mediaType: null,
      createdAt: '2026-12-29T16:02:00+08:00',
      revision: 0,
      recalled: true,
    },
    {
      seq: 4,
      senderId: 'wg',
      author: '娃哥',
      body: '任务评论提及消息（不可编辑）',
      richBody: null,
      replySeq: null,
      quote: null,
      fileName: null,
      mediaType: null,
      createdAt: '2026-12-29T16:03:00+08:00',
      revision: 0,
      recalled: false,
      taskCommentMention: true,
    },
  ]
}

async function mountThread(messages: api.Message[] = makeMessages()) {
  vi.spyOn(api, 'messages').mockResolvedValue({
    messages,
    reactions: [],
    attachments: [],
    conversions: [],
    aiAsks: [],
  })
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/communication', name: 'communication', component: { template: '<div />' } }],
  })
  await router.push('/communication')
  await router.isReady()

  const wrapper = mount(RoomThread, {
    props: {
      room: { ...room, lastSeq: messages.length, readSeq: messages.length },
      people,
      title: room.title,
      contacts: [],
      visible: true,
    },
    global: { plugins: [router] },
    attachTo: document.body,
  })
  await flushPromises()
  return wrapper
}

describe('动态前 3 最近常用表情 (chatQuickReactions)', () => {
  beforeEach(() => {
    localStorage.clear()
    clearQuickReactionCache()
  })

  it('无记录时返回默认 3 表情（OK / 👍 / 👀），严格去重且语义对齐兜底', () => {
    expect(DEFAULT_QUICK_REACTIONS.map((item) => item.value)).toEqual(['fs|OK|OK', '👍', '👀'])
    expect(resolveQuickReactions([]).map((item) => item.value)).toEqual(['fs|OK|OK', '👍', '👀'])
    expect(resolveQuickReactions(['fs|HEART|爱心', 'fs|HEART|爱心', '  ']).map((item) => item.value)).toEqual([
      'fs|HEART|爱心',
      'fs|OK|OK',
      '👍',
    ])
    // 若用户已使用贴图赞 fs|THUMBSUP|赞，兜底跳过重复的 👍 而补齐 👀
    expect(resolveQuickReactions(['fs|THUMBSUP|赞']).map((item) => item.value)).toEqual([
      'fs|THUMBSUP|赞',
      'fs|OK|OK',
      '👀',
    ])
  })

  it('按用户/成员维度隔离持久化，兼顾频率与时间衰减避免长期固化', () => {
    const scopeA = '["acc-1","wg"]'
    const scopeB = '["acc-1","wd"]'
    const t0 = 1_700_000_000_000

    // 用户 A 早期高频点击「大笑」6 次
    for (let i = 0; i < 6; i++) {
      rememberQuickReaction(scopeA, 'fs|LAUGH|大笑', { now: t0 + i * 1000 })
    }
    rememberQuickReaction(scopeA, 'fs|HEART|爱心', { now: t0 + 10_000 })
    expect(getQuickReactions(scopeA).map((item) => item.value)).toEqual([
      'fs|LAUGH|大笑',
      'fs|HEART|爱心',
      'fs|OK|OK',
    ])

    // 用户 B 独立隔离，仍看到默认 3 表情
    expect(getQuickReactions(scopeB).map((item) => item.value)).toEqual([
      'fs|OK|OK',
      '👍',
      '👀',
    ])

    // 经过 3 个半衰期（21 天）后，旧高频「大笑」衰减到 6 / 8 = 0.75，用户新点 2 次「撒花」与 1 次「思考」即可动态超越
    const tLater = t0 + QUICK_REACTION_HALF_LIFE_MS * 3
    rememberQuickReaction(scopeA, 'fs|PARTY|撒花', { now: tLater })
    rememberQuickReaction(scopeA, 'fs|PARTY|撒花', { now: tLater + 1000 })
    rememberQuickReaction(scopeA, 'fs|THINKING|思考', { now: tLater + 2000 })
    expect(getQuickReactions(scopeA).map((item) => item.value)).toEqual([
      'fs|PARTY|撒花',
      'fs|THINKING|思考',
      'fs|LAUGH|大笑',
    ])

    // 清空内存缓存重新挂载后仍能从 localStorage 恢复同一排序
    clearQuickReactionCache()
    const restored = useQuickReactions(scopeA)
    expect(restored.quickReactions.value.map((item) => item.value)).toEqual([
      'fs|PARTY|撒花',
      'fs|THINKING|思考',
      'fs|LAUGH|大笑',
    ])
  })

  it('无快捷栏新数据时自动承接既有 ReactionPalette 常用记录 (wao.im.reactions.v2.*)', () => {
    const scope = '["acc-legacy","wg"]'
    localStorage.setItem(
      'wao.im.reactions.v2.' + scope,
      JSON.stringify([
        ['HEART', 9],
        ['PARTY', 4],
      ]),
    )
    const { quickReactions } = useQuickReactions(scope)
    expect(quickReactions.value.map((item) => item.value)).toEqual([
      'fs|HEART|爱心',
      'fs|PARTY|撒花',
      'fs|OK|OK',
    ])
  })
})

describe('悬浮快捷栏横向跟随与夹紧纯逻辑 (chatHoverToolbar)', () => {
  it('居中对齐鼠标 X 并严格夹紧在 [padding, Math.max(padding, rowWidth - barWidth - padding)]', () => {
    // 常规桌面宽行：rowLeft=100, rowWidth=800, barWidth=300, padding=8 -> maxLeft=492
    expect(
      computeHoverToolbarLeft({ clientX: 110, rowLeft: 100, rowWidth: 800, toolbarWidth: 300 }),
    ).toBe(HOVER_TOOLBAR_EDGE_PADDING)

    expect(
      computeHoverToolbarLeft({ clientX: 500, rowLeft: 100, rowWidth: 800, toolbarWidth: 300 }),
    ).toBe(250)

    expect(
      computeHoverToolbarLeft({ clientX: 890, rowLeft: 100, rowWidth: 800, toolbarWidth: 300 }),
    ).toBe(492)

    // 窄视口：rowWidth < barWidth 时安全落在左 padding，不产生负坐标
    expect(
      computeHoverToolbarLeft({ clientX: 280, rowLeft: 0, rowWidth: 260, toolbarWidth: 300 }),
    ).toBe(8)

    expect(clampHoverToolbarLeft({ left: 600, rowWidth: 500, toolbarWidth: 280 })).toBe(212)
  })
})

describe('RoomThread 悬浮快捷栏集成：动态前 3、跟随鼠标与防追逐锁定、按钮增删与权限守卫', () => {
  let wrapper: VueWrapper | undefined

  beforeEach(() => {
    localStorage.clear()
    clearQuickReactionCache()
    setActivePinia(createPinia())
    const session = useSessionStore()
    session.account = {
      accountId: 'acc-polish',
      member: { id: 'wg', name: '娃哥', initial: '娃', color: '#4358d6', role: 'OWNER' },
      identities: [],
      createdAt: '2026-01-01T00:00:00Z',
    }
    vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue({
      length: 1,
      item: () => new DOMRect(0, 0, 800, 600),
      0: new DOMRect(0, 0, 800, 600),
      [Symbol.iterator]: function* () {
        yield new DOMRect(0, 0, 800, 600)
      },
    } as unknown as DOMRectList)
    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
    )
    Element.prototype.scrollIntoView = vi.fn()
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = undefined
    document.body.innerHTML = ''
    useToastHost().items.splice(0)
    vi.restoreAllMocks()
  })

  it('快捷栏删除转发按钮，新增添加小记 / 转到 Orca / 编辑消息并严格遵守显隐权限与事件触发', async () => {
    const dataStore = useDataStore()
    const addNoteSpy = vi.spyOn(dataStore, 'addNote').mockResolvedValue('note-1')
    wrapper = await mountThread()

    const otherRow = wrapper.get('article[data-seq="1"]')
    const ownRow = wrapper.get('article[data-seq="2"]')
    const recalledRow = wrapper.get('article[data-seq="3"]')
    const nonEditableOwnRow = wrapper.get('article[data-seq="4"]')

    // 1. 懒挂载：未悬停前全房间 0 个悬浮工具栏；转发图标在所有消息行均已彻底删除
    expect(wrapper.findAll('.im-hover-tools')).toHaveLength(0)

    // 2. 悬停他人消息：懒挂载 1 个悬浮栏，显示转待办 / 转小记 / 转到 Orca，自动隐藏编辑消息，无转发图标
    await otherRow.trigger('pointerenter')
    await flushPromises()
    expect(wrapper.findAll('.im-hover-tools')).toHaveLength(1)
    expect(otherRow.find('.im-hover-tools button[aria-label="转发文字"]').exists()).toBe(false)
    expect(otherRow.find('.im-hover-tools .ri-share-forward-line').exists()).toBe(false)
    expect(otherRow.find('.im-hover-tools button[aria-label="转待办"]').exists()).toBe(true)
    expect(otherRow.find('.im-hover-tools button[aria-label="转小记"]').exists()).toBe(true)
    expect(otherRow.find('.im-hover-tools button[aria-label="转到 Orca"]').exists()).toBe(true)
    expect(otherRow.find('.im-hover-tools button[aria-label="编辑消息"]').exists()).toBe(false)

    // 5. 点击「转小记」复用既有 toNote 处理器
    await otherRow.get('.im-hover-tools button[aria-label="转小记"]').trigger('click')
    await flushPromises()
    expect(addNoteSpy).toHaveBeenCalledTimes(1)

    // 6. 点击「转到 Orca」复用既有 openOrcaHandoff 处理器，打开 Orca 转交弹窗
    await otherRow.get('.im-hover-tools button[aria-label="转到 Orca"]').trigger('click')
    await flushPromises()
    expect((wrapper.vm as unknown as { orcaPayload?: { seqs?: number[] } }).orcaPayload?.seqs).toEqual([1])
    ;(wrapper.vm as unknown as { orcaPayload?: unknown }).orcaPayload = undefined
    await flushPromises()

    // 3. 悬停本人可编辑消息：显示转小记 / 转到 Orca / 编辑消息
    await ownRow.trigger('pointerenter')
    await flushPromises()
    expect(wrapper.findAll('.im-hover-tools')).toHaveLength(1)
    expect(ownRow.find('.im-hover-tools button[aria-label="转小记"]').exists()).toBe(true)
    expect(ownRow.find('.im-hover-tools button[aria-label="转到 Orca"]').exists()).toBe(true)
    expect(ownRow.find('.im-hover-tools button[aria-label="编辑消息"]').exists()).toBe(true)

    // 4. 已撤回消息无悬浮快捷栏；本人不可编辑的 taskCommentMention 消息隐藏编辑按钮
    await recalledRow.trigger('pointerenter')
    await flushPromises()
    expect(recalledRow.find('.im-hover-tools').exists()).toBe(false)
    await nonEditableOwnRow.trigger('pointerenter')
    await flushPromises()
    expect(nonEditableOwnRow.find('.im-hover-tools button[aria-label="编辑消息"]').exists()).toBe(false)

    // 7. 悬停本人可编辑消息并点击「编辑消息」复用既有 beginMessageEdit 处理器，进入行内编辑态
    await ownRow.trigger('pointerenter')
    await flushPromises()
    await ownRow.get('.im-hover-tools button[aria-label="编辑消息"]').trigger('click')
    await flushPromises()
    expect(ownRow.classes()).toContain('im-message-editing')
  })

  it('从快捷栏和完整表情面板双入口点选反应均动态更新前 3 排序', async () => {
    vi.spyOn(api, 'react').mockResolvedValue()
    wrapper = await mountThread()

    const row1 = wrapper.get('article[data-seq="1"]')
    const row2 = wrapper.get('article[data-seq="2"]')
    await row1.trigger('pointerenter')
    await flushPromises()
    expect(row1.findAll('.im-hover-tools .im-ht-emoji').map((b) => b.attributes('aria-label'))).toEqual([
      'OK',
      '点赞',
      '在看',
    ])

    // 从快捷栏点选第 3 枚「在看」，动态提升到第 1 位
    await row1.get('.im-hover-tools .im-ht-emoji[aria-label="在看"]').trigger('click')
    await flushPromises()
    expect(row1.findAll('.im-hover-tools .im-ht-emoji').map((b) => b.attributes('aria-label'))).toEqual([
      '在看',
      'OK',
      '点赞',
    ])

    // 从完整表情面板点选「爱心」2 次（跨消息），动态升至第 1 位
    await row1.get('.im-hover-tools button[aria-label="更多表情"]').trigger('click')
    await flushPromises()
    document.body.querySelector<HTMLButtonElement>('.im-reaction-palette button[aria-label="爱心"]')!.click()
    await flushPromises()

    await row2.trigger('pointerenter')
    await flushPromises()
    await row2.get('.im-hover-tools button[aria-label="更多表情"]').trigger('click')
    await flushPromises()
    document.body.querySelector<HTMLButtonElement>('.im-reaction-palette button[aria-label="爱心"]')!.click()
    await flushPromises()

    await row1.trigger('pointerenter')
    await flushPromises()
    expect(row1.findAll('.im-hover-tools .im-ht-emoji').map((b) => b.attributes('aria-label'))).toEqual([
      '爱心',
      '在看',
      'OK',
    ])
  })

  it('悬浮条横向跟随鼠标 X 并夹紧边界；移入快捷栏或打开子菜单锁定不追逐，换行后重置锚点', async () => {
    const rafQueue: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafQueue.push(cb)
      return rafQueue.length
    })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => {
      if (id > 0 && id <= rafQueue.length) rafQueue[id - 1] = () => {}
    })
    const flushRaf = async () => {
      while (rafQueue.length) {
        const cb = rafQueue.shift()!
        cb(performance.now())
      }
      await flushPromises()
    }
    try {
      wrapper = await mountThread()
      const row1 = wrapper.get('article[data-seq="1"]')
      const row2 = wrapper.get('article[data-seq="2"]')
      const row1El = row1.element as HTMLElement
      const row2El = row2.element as HTMLElement

      const origGetRect = Element.prototype.getBoundingClientRect
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        if (this === row1El) return new DOMRect(100, 120, 800, 64)
        if (this === row2El) return new DOMRect(100, 200, 800, 64)
        if (this.classList.contains('im-hover-tools')) {
          return this.parentElement === row1El ? new DOMRect(0, 0, 280, 32) : new DOMRect(0, 0, 308, 32)
        }
        return origGetRect.call(this)
      })

      const dispatchPointer = async (el: Element, type: string, clientX: number) => {
        el.dispatchEvent(new MouseEvent(type, { bubbles: type === 'pointermove', clientX }))
        await flushPromises()
        await flushRaf()
      }

      // 1. 悬停消息 1 左侧 -> 懒挂载快捷栏并夹紧到左 padding 8px
      await dispatchPointer(row1El, 'pointerenter', 120)
      const tools1 = row1.get('.im-hover-tools')
      expect(row1El.style.getPropertyValue('--im-hover-left')).toBe('8px')

      // 2. 在消息行中部横向移动 -> 居中跟随到 500 - 100 - 140 = 260px
      await dispatchPointer(row1El, 'pointermove', 500)
      expect(row1El.style.getPropertyValue('--im-hover-left')).toBe('260px')

      // 3. 在消息行右侧横向移动 -> 夹紧到 800 - 280 - 8 = 512px
      await dispatchPointer(row1El, 'pointermove', 890)
      expect(row1El.style.getPropertyValue('--im-hover-left')).toBe('512px')

      // 4. 先移到中部 260px，再移入快捷栏内部触发防追逐锁定
      await dispatchPointer(row1El, 'pointermove', 500)
      expect(row1El.style.getPropertyValue('--im-hover-left')).toBe('260px')
      await dispatchPointer(tools1.element, 'pointerenter', 500)
      // 在快捷栏和行上继续横向移动，left 必须严格锁死在 260px 不乱跑
      await dispatchPointer(row1El, 'pointermove', 780)
      await dispatchPointer(row1El, 'pointermove', 140)
      expect(row1El.style.getPropertyValue('--im-hover-left')).toBe('260px')

      // 5. 打开 ☺ 表情面板后即使鼠标移出消息行进入弹层，横向锚点也保持锁定不回跳
      await row1.get('.im-hover-tools button[aria-label="更多表情"]').trigger('click')
      await flushPromises()
      await dispatchPointer(row1El, 'pointerleave', 200)
      expect(row1El.style.getPropertyValue('--im-hover-left')).toBe('260px')
      // 点击外部关闭表情面板后清理原行锚点并卸载快捷栏
      document.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
      await flushPromises()
      expect(row1El.style.getPropertyValue('--im-hover-left')).toBe('')
      expect(row1.find('.im-hover-tools').exists()).toBe(false)

      // 6. 切换到新消息行（row2）左侧/中部，重新按鼠标 X 计算锚点并解除上一行锁定
      await dispatchPointer(row2El, 'pointerenter', 600)
      expect(row2.find('.im-hover-tools').exists()).toBe(true)
      expect(row2El.style.getPropertyValue('--im-hover-left')).toBe('346px')
      await dispatchPointer(row2El, 'pointermove', 400)
      expect(row2El.style.getPropertyValue('--im-hover-left')).toBe('146px')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('MessageHoverToolbar 组件直测：无 anchorLeft 时保留默认样式，有 anchorLeft 时应用 left 且禁用 right', () => {
    const toolbar = mount(MessageHoverToolbar, {
      props: {
        quickReactions: DEFAULT_QUICK_REACTIONS,
        anchorLeft: 184,
        canQuote: true,
        canConvertTodo: true,
        canConvertNote: true,
        canConvertOrca: false,
        canEdit: false,
      },
    })
    const el = toolbar.element as HTMLElement
    expect(el.style.left).toBe('184px')
    expect(el.style.right).toBe('auto')
    expect(toolbar.find('button[aria-label="转小记"]').exists()).toBe(true)
    expect(toolbar.find('button[aria-label="转到 Orca"]').exists()).toBe(false)
    expect(toolbar.find('button[aria-label="编辑消息"]').exists()).toBe(false)
    expect(toolbar.find('button[aria-label="转发文字"]').exists()).toBe(false)
    toolbar.unmount()
  })

  it('communication.css 不再为普通聊天消息行悬停/聚焦添加灰色整行背景框，同时保留悬浮工具栏、多选与定位高亮', () => {
    const communicationCss = readFileSync(resolve(import.meta.dirname, '../styles/communication.css'), 'utf8')
    const blocks = [...communicationCss.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    const offendingHoverBlocks = blocks.filter(([_, rawSelector, rawBody]) => {
      const selector = rawSelector!.trim()
      const selectorWithoutNot = selector.replace(/:not\([^)]*\)/g, '')
      const body = rawBody!
      const targetsNormalMessageRow =
        /\.im-message(?![\w-])/.test(selectorWithoutNot) &&
        !selectorWithoutNot.includes('.im-hover-tools') &&
        !selectorWithoutNot.includes('.im-message-choosing') &&
        !selectorWithoutNot.includes('.im-message-editing') &&
        !selectorWithoutNot.includes('.im-message-located') &&
        !selectorWithoutNot.includes('.im-bubble') &&
        /(?::hover|:focus-within|:has\(\.im-hover-tools)/.test(selector)
      const paintsRowBox = /\b(?:background(?:-color)?|border(?:-color)?|box-shadow|outline)\s*:/i.test(body)
      return targetsNormalMessageRow && paintsRowBox
    })
    expect(offendingHoverBlocks).toHaveLength(0)

    // 保留悬浮层级抬升、悬浮工具栏显隐、透明占位边框（防多选 1px 抖动）、多选选中态及定位高亮
    expect(communicationCss).toContain(
      ".im-message:is(:hover, :focus-within, :has(.im-hover-tools [aria-expanded='true'])) { position: relative; z-index: 4; }",
    )
    expect(communicationCss).toContain(
      ".im-message:is(:hover, :focus-within, :has(.im-hover-tools [aria-expanded='true'])) .im-hover-tools {",
    )
    expect(communicationCss).toMatch(/\.im-message\s*\{[^}]*border:\s*1px solid transparent;/)
    expect(communicationCss).toContain('.im-message-choosing.im-message-selected {')
    expect(communicationCss).toContain('.im-message-located .im-bubble {')
  })
})
