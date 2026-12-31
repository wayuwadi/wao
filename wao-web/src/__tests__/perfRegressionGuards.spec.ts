import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fetchProjectsMock = vi.fn(async () => [])
const fetchTasksMock = vi.fn(async () => [])
const inboxMock = vi.fn()
const messagesMock = vi.fn()
let fakeConversationCache = false

vi.mock('@/utils/conversationCache', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/utils/conversationCache')>()
  return {
    ...actual,
    isConversationCacheAvailable: () => (fakeConversationCache ? true : actual.isConversationCacheAvailable()),
    saveChatImageCache: (...args: Parameters<typeof actual.saveChatImageCache>) =>
      fakeConversationCache ? Promise.resolve() : actual.saveChatImageCache(...args),
    loadChatImageCache: (...args: Parameters<typeof actual.loadChatImageCache>) =>
      fakeConversationCache ? Promise.resolve(undefined) : actual.loadChatImageCache(...args),
    touchChatImageCache: (...args: Parameters<typeof actual.touchChatImageCache>) =>
      fakeConversationCache ? Promise.resolve() : actual.touchChatImageCache(...args),
  }
})

vi.mock('@/api/board', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/board')>()
  return {
    ...actual,
    fetchProjects: () => fetchProjectsMock(),
    fetchTasks: () => fetchTasksMock(),
  }
})

vi.mock('@/api/conversations', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/conversations')>()
  return {
    ...actual,
    inbox: () => inboxMock(),
    messages: (...args: Parameters<typeof actual.messages>) => messagesMock(...args),
  }
})

import HomeWaoTimeStage from '@/components/home/HomeWaoTimeStage.vue'
import ChatImage from '@/components/chat/ChatImage.vue'
import WaterRestReminderHost from '@/components/overlays/WaterRestReminderHost.vue'
import { fileUrl } from '@/api/conversations'
import { useDataStore } from '@/stores/data'
import { useConversations } from '@/stores/conversations'
import { useSessionStore } from '@/stores/session'
import { useWaterRestReminder } from '@/stores/waterRestReminder'

const readSrc = (rel: string) => readFileSync(resolve(__dirname, '..', rel), 'utf8')

function extractCssRuleBody(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`, 'gm')
  let out = ''
  let match: RegExpExecArray | null
  while ((match = re.exec(css)) !== null) {
    out += `${match[1] ?? ''}\n`
  }
  return out
}

function setDocumentHidden(hidden: boolean) {
  Object.defineProperty(document, 'hidden', { configurable: true, value: hidden })
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: hidden ? 'hidden' : 'visible',
  })
  document.dispatchEvent(new Event('visibilitychange'))
}

describe('永久性能防回归门禁（4 条铁律）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    setDocumentHidden(false)
  })

  afterEach(() => {
    setDocumentHidden(false)
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('铁律 1：大集合/文档正文 store 保持 shallowReactive + markRaw，编辑器禁深层 document 监听', () => {
    const dataSrc = readSrc('stores/data.ts')
    expect(dataSrc).toContain('const docs = shallowReactive<Record<string, Doc>>({})')
    expect(dataSrc).not.toMatch(/const docs\s*=\s*reactive<Record<string,\s*Doc>>/)
    expect(dataSrc).toContain('function markRawRichContent')
    expect(dataSrc).toContain('function prepareDocForStore')

    const editorSrc = readSrc('components/ui/MarkdownEditor.vue')
    expect(editorSrc).toContain('watch(() => props.document, applyExternalDocument)')
    expect(editorSrc).not.toMatch(/watch\(\(\) => props\.document,\s*applyExternalDocument,\s*\{\s*deep:\s*true/)
  })

  it('铁律 2：常驻壳层与导航动画禁止 box-shadow 及触发布局属性，全局保留失焦/隐藏暂停', () => {
    const layoutProps = /\b(?:box-shadow|width|height|top|left|right|bottom|margin(?:-[a-z]+)?|padding(?:-[a-z]+)?)\s*:/i
    for (const file of [
      'layouts/AppLayout.vue',
      'components/nav/SideNav.vue',
      'components/nav/GlobalToolsMenu.vue',
      'components/notifications/NotificationCenter.vue',
      'components/notifications/OrcaHubBucket.vue',
      'components/autoEvolve/AutoEvolveModal.vue',
      'components/home/HomeWaoTimeStage.vue',
      'components/home/HomeOverviewCard.vue',
    ]) {
      const src = readSrc(file)
      const blocks = src.match(/@keyframes\s+[\w-]+\s*\{[\s\S]*?\}\s*\}/g) ?? []
      for (const block of blocks) {
        expect(block, `${file} @keyframes 不得动画化 box-shadow 或布局属性`).not.toMatch(layoutProps)
      }
    }

    const baseCss = readSrc('assets/base.css')
    expect(baseCss).toContain('html.wao-bg-paused')
    expect(baseCss).toContain('html.wao-window-inactive')
    expect(baseCss).toContain('animation-play-state: paused !important')
  })

  it('铁律 3：高基数列表项与常驻壳层禁 backdrop-filter / 空闲 will-change / 缺失 lazy 解码，保持缓存上限与容器隔离', () => {
    const commCss = readSrc('styles/communication.css')
    expect(extractCssRuleBody(commCss, '.im-bubble')).not.toContain('backdrop-filter')
    expect(commCss).not.toMatch(/\.im-bubble[^{]*\{[^}]*backdrop-filter/i)
    expect(extractCssRuleBody(commCss, '.im-inbox,\n.im-drawer')).not.toContain('backdrop-filter')
    expect(extractCssRuleBody(commCss, '.im-stream')).toContain('contain: layout style')
    expect(extractCssRuleBody(commCss, '.im-inbox-list')).toContain('contain: layout style')
    expect(extractCssRuleBody(commCss, '.im .im-contact')).toContain('contain: layout style')
    expect(commCss).not.toContain('content-visibility')
    expect(commCss).not.toContain('contain-intrinsic-size')
    expect(extractCssRuleBody(commCss, '.im-message')).not.toContain('content-visibility')
    expect(extractCssRuleBody(commCss, '.im-message')).toContain('contain: style')
    expect(extractCssRuleBody(commCss, '.im-message')).not.toContain('contain: layout')
    expect(extractCssRuleBody(commCss, '.im-compose')).toContain('contain: style')

    const notesSrc = readSrc('views/NotesView.vue')
    expect(extractCssRuleBody(notesSrc, '.notes-list')).toContain('contain: layout style')
    expect(extractCssRuleBody(notesSrc, '.note-card')).toContain('contain:layout style')
    expect(extractCssRuleBody(notesSrc, '.note-card')).not.toContain('backdrop-filter')
    expect(extractCssRuleBody(notesSrc, '.note-card')).not.toContain('will-change')
    expect(extractCssRuleBody(notesSrc, '.notes-back-top')).not.toContain('backdrop-filter')
    expect(notesSrc).toContain('loading="lazy" decoding="async"')
    expect(notesSrc).toContain('function applyNotePreviewMeasurements')
    expect(extractCssRuleBody(readSrc('components/nav/SideNav.vue'), '.menu')).toContain('contain: layout style')

    const hoverToolbarSrc = readSrc('components/chat/MessageHoverToolbar.vue')
    expect(extractCssRuleBody(hoverToolbarSrc, '.im-ht-tip')).toContain('display: none')

    const checklistSrc = readSrc('components/task/ProjectChecklistView.vue')
    expect(extractCssRuleBody(checklistSrc, '.checklist-row')).toContain('contain:layout style')

    for (const file of [
      'components/nav/GlobalToolsMenu.vue',
      'components/nav/SideNav.vue',
      'components/notifications/NotificationCenter.vue',
      'components/notifications/OrcaHubBucket.vue',
      'components/autoEvolve/AutoEvolveModal.vue',
      'components/home/HomeWaoTimeStage.vue',
    ]) {
      expect(readSrc(file), `${file} 不应保留空闲常驻 will-change`).not.toContain('will-change:')
    }

    for (const file of [
      'views/HomeView.vue',
      'components/home/HomeOverviewCard.vue',
      'components/home/HomeTianrenGlance.vue',
      'components/calendar/WeatherPanel.vue',
      'components/home/HomeTwinStage.vue',
    ]) {
      expect(readSrc(file), `${file} 不应保留常驻 backdrop-filter`).not.toMatch(/backdrop-filter:(?!\s*none\b)/i)
    }

    const editorSrc = readSrc('components/ui/MarkdownEditor.vue')
    expect(editorSrc).not.toMatch(/\.note-image-(?:upload-badge|overlay-actions)[^}]*backdrop-filter/)
    expect(editorSrc).toMatch(/\.note-image-overlay-actions[^}]*visibility:\s*hidden/)
    expect(editorSrc).toContain('if (props.readonly || !shell.value')

    const kbSrc = readSrc('views/KbDetailView.vue')
    expect(kbSrc).toContain('lastTitleWidth')

    const calSrc = readSrc('views/CalendarView.vue')
    expect(calSrc).toContain('hourPxRaf')
    expect(calSrc).toContain('Math.abs(nextHeight - lastCalCardHeight) < 1')

    // ChatImage 按既有契约不使用 loading="lazy"（避免塌缩蓝块），仍须保持 decoding="async" 异步解码。
    expect(readSrc('components/chat/ChatImage.vue')).toContain('decoding="async"')
    expect(readSrc('components/chat/ChatAvatarImage.vue')).toContain('width="35" height="35" loading="lazy" decoding="async"')
    expect(readSrc('components/chat/PersonalAvatar.vue')).toContain('decoding="async"')
    expect(readSrc('components/chat/RoomThread.vue')).toMatch(/class="im-quote-thumb"[\s\S]*?loading="lazy"[\s\S]*?decoding="async"/)
    expect(readSrc('components/chat/ChatMessageStream.vue')).toMatch(/class="im-quote-thumb"[\s\S]*?loading="lazy"[\s\S]*?decoding="async"/)

    expect(readSrc('components/tabs/TabWorkspace.vue')).toContain('MAX_RETAINED_INACTIVE_TABS = 1')
    const convSrc = readSrc('stores/conversations.ts')
    expect(convSrc).toContain('MAX_MEMORY_IMAGE_URLS = 24')
    expect(convSrc).toContain('ACTIVE_ROOM_WARM_LIMIT = 20')
    expect(convSrc).toContain('pinnedImageUrls')
    expect(convSrc).toContain('function pinChatImage')
    expect(convSrc).toContain('function unpinChatImage')
    const chatImageSrc = readSrc('components/chat/ChatImage.vue')
    expect(chatImageSrc).toContain('store.pinChatImage(')
    expect(chatImageSrc).toContain('store.unpinChatImage(')
    const waterHostSrc = readSrc('components/overlays/WaterRestReminderHost.vue')
    expect(waterHostSrc).toContain('shouldRemeasureForMutations')
    expect(waterHostSrc).toContain(".im-stream, .im-inbox-list, .water-rest-host")
    expect(waterHostSrc).not.toMatch(/backdrop-filter:(?!\s*none\b)/i)
    const roomGuardSrc = readSrc('components/chat/RoomThread.vue')
    expect(roomGuardSrc).toContain('schedulePlaceTools')
    expect(roomGuardSrc).toContain('streamScrolling')
    expect(readSrc('utils/resourceThumbCache.ts')).toContain('MAX_MEMORY_THUMBS = 64')
    expect(readSrc('components/home/HomeParticleBackdrop.vue')).toContain('windowBlurred')
    expect(readSrc('components/home/HomeParticleBackdrop.vue')).toContain('element.width = 0')
  })

  it('铁律 4：后台轮询必须具备单飞/失焦退避或暂停守卫，且无零变化递归重建', () => {
    expect(readSrc('layouts/AppLayout.vue')).toMatch(/createVisibilityPoller\([\s\S]*?\(\) => 60_000/)
    expect(readSrc('views/CommunicationView.vue')).toMatch(/createVisibilityPoller\([\s\S]*?\(\) => 60_000/)
    expect(readSrc('stores/data.ts')).toContain('syncWindowBlurred')
    expect(readSrc('stores/data.ts')).toContain('taskSubBaseVersions')
    expect(readSrc('stores/directMedia.ts')).toContain('pollWindowBlurred')
    expect(readSrc('stores/presence.ts')).toContain('windowBlurred ? 60_000 : 20_000')
    expect(readSrc('components/focus/FocusDock.vue')).toContain('windowBlurred')
    expect(readSrc('composables/useNotificationCenter.ts')).toContain('() => 180_000')
    expect(readSrc('composables/useOrcaHub.ts')).toContain('() => 180_000')
    expect(readSrc('components/home/HomeTianrenGlance.vue')).toContain('() => null')
    expect(readSrc('components/home/HomeOverviewCard.vue')).toContain('() => null')
    expect(readSrc('components/calendar/WeatherPanel.vue')).toContain('weatherWindowBlurred')
    expect(readSrc('composables/useNoteDiscoveries.ts')).toContain('windowBlurred')
    expect(readSrc('composables/aiModelCatalog.ts')).toContain('windowBlurred')
    expect(readSrc('components/home/HomeDateReminders.vue')).toContain('windowBlurred')
    expect(readSrc('views/NotesView.vue')).toContain('workflowWindowBlurred')
    expect(readSrc('views/DesktopPetView.vue')).toContain('() => null')

    const roomSrc = readSrc('components/chat/RoomThread.vue')
    const streamSrc = readSrc('components/chat/ChatMessageStream.vue')
    expect(roomSrc).toContain('needsAutoMeasure')
    expect(roomSrc).toContain('if (!visible) {\n      poll.stop()')
    expect(roomSrc).toContain('streamResizeRaf')
    expect(streamSrc).toContain('v-if="shouldMountHoverToolbar(key, m, pending)"')
    expect(streamSrc).toContain('props.hoveredRowKey === key')
    expect(streamSrc).toContain('props.focusedRowKey === key')
    expect(streamSrc).toContain('props.toolbarAnchorRowKey === key')
    expect(streamSrc).toContain('props.reactionOpenKey === key')
    expect(roomSrc).toContain('cachedHoverRowRect')
    expect(roomSrc).toContain('hoverMoveRaf')
    expect(roomSrc).toContain('scheduleSaveCurrentViewport')
    const guardWatchMatch = roomSrc.match(/watch\(\s*\[([^\]]+)\],\s*\(\) => \{\s*armLayoutBottomGuard\(\)/)
    expect(guardWatchMatch?.[1] ?? '').not.toMatch(/\b(?:draft|richBody)\b/)
    expect(roomSrc).toContain('let lo = 0')
  })

  it('行为守卫：HomeWaoTimeStage 在 window blur 与 document.hidden 时将 Canvas 后备缓冲归零，focus 后重建', async () => {
    const origRaf = globalThis.requestAnimationFrame
    const origCaf = globalThis.cancelAnimationFrame
    globalThis.requestAnimationFrame = vi.fn(() => 1)
    globalThis.cancelAnimationFrame = vi.fn()
    const origGetRect = HTMLElement.prototype.getBoundingClientRect
    HTMLElement.prototype.getBoundingClientRect = () =>
      ({ width: 640, height: 480, top: 0, left: 0, right: 640, bottom: 480, x: 0, y: 0, toJSON: () => {} }) as DOMRect
    try {
      const wrapper = mount(HomeWaoTimeStage, {
        props: { active: true, darkSurface: true },
        attachTo: document.body,
      })
      await flushPromises()
      const canvas = wrapper.get('canvas.wao-time-canvas').element as HTMLCanvasElement
      expect(canvas.width).toBeGreaterThan(0)
      expect(canvas.height).toBeGreaterThan(0)

      window.dispatchEvent(new Event('blur'))
      await flushPromises()
      expect(canvas.width).toBe(0)
      expect(canvas.height).toBe(0)

      window.dispatchEvent(new Event('focus'))
      await flushPromises()
      expect(canvas.width).toBeGreaterThan(0)
      expect(canvas.height).toBeGreaterThan(0)

      setDocumentHidden(true)
      await flushPromises()
      expect(canvas.width).toBe(0)
      expect(canvas.height).toBe(0)

      wrapper.unmount()
    } finally {
      globalThis.requestAnimationFrame = origRaf
      globalThis.cancelAnimationFrame = origCaf
      HTMLElement.prototype.getBoundingClientRect = origGetRect
    }
  })

  it('行为守卫：data.ts syncFromServer 在窗口失焦时不发送全量 XHR，focus 后立即恢复', async () => {
    vi.useFakeTimers()
    setActivePinia(createPinia())
    const session = useSessionStore()
    session.accept({
      accountId: 'acc-r2',
      member: { id: 'wg', name: '娃哥', initial: '娃', color: '#4358d6', role: '' },
      identities: [],
      createdAt: '2026-12-31T00:00:00Z',
    })
    const data = useDataStore()
    await data.hydrate(['projects', 'tasks'])
    await flushPromises()
    fetchProjectsMock.mockClear()
    fetchTasksMock.mockClear()

    window.dispatchEvent(new Event('blur'))
    await vi.advanceTimersByTimeAsync(180_000)
    expect(fetchProjectsMock).not.toHaveBeenCalled()
    expect(fetchTasksMock).not.toHaveBeenCalled()

    window.dispatchEvent(new Event('focus'))
    await flushPromises()
    expect(fetchProjectsMock).toHaveBeenCalledTimes(1)
    expect(fetchTasksMock).toHaveBeenCalledTimes(1)
  })

  it('行为守卫：conversations.refresh 在房间与成员未变时不再重复触发 prefetchRecent/warmAvatars，且 pruneChatImagesExcept 可安全调用', async () => {
    setActivePinia(createPinia())
    const session = useSessionStore()
    session.accept({
      accountId: 'acc-conv-r2',
      member: { id: 'wg', name: '娃哥', initial: '娃', color: '#4358d6', role: '' },
      identities: [],
      createdAt: '2026-12-31T00:00:00Z',
    })
    const store = useConversations()
    await flushPromises()

    const baseInbox = {
      rooms: [
        {
          id: 'r1',
          direct: false,
          title: '研发群',
          ownerId: 'wg',
          lastSeq: 5,
          updatedAt: '2026-12-31T07:00:00Z',
          joinedSeq: 0,
          readSeq: 5,
          pinned: false,
          muted: false,
          preview: '你好',
          unread: 0,
        },
      ],
      people: [
        {
          roomId: 'r1',
          memberId: 'wg',
          name: '娃哥',
          joinedSeq: 0,
          readSeq: 5,
          avatarVersion: 0,
        },
      ],
      calls: [],
      presenceByMember: {
        wg: { state: 'WAO', activity: 'WAO', updatedAt: 1 },
      },
    }
    inboxMock.mockResolvedValueOnce(baseInbox)
    messagesMock.mockResolvedValue({ messages: [], reactions: [] })

    await store.refresh()
    await flushPromises()
    const callsAfterFirst = messagesMock.mock.calls.length

    // 仅 online/presence 状态字段变化，rooms/people 签名不变 -> 不应再重复预取消息或预热头像
    inboxMock.mockResolvedValueOnce({
      ...baseInbox,
      presenceByMember: {
        wg: { state: 'ONLINE', activity: 'ONLINE', updatedAt: 2 },
      },
    })
    await store.refresh()
    await flushPromises()
    expect(messagesMock.mock.calls.length).toBe(callsAfterFirst)
    expect(() => store.pruneChatImagesExcept('r1')).not.toThrow()
  })

  it('行为守卫：挂载 30 张 ChatImage 期间禁止 LRU 驱逐抖动与白块回退，卸载后立即回收超额缓存', async () => {
    fakeConversationCache = true
    let blobSeq = 0
    const revokedUrls: string[] = []
    const OriginalURL = URL
    class TestURL extends OriginalURL {}
    TestURL.createObjectURL = vi.fn(() => `blob:pin-guard-${++blobSeq}`)
    TestURL.revokeObjectURL = vi.fn((url: string) => {
      revokedUrls.push(url)
    })
    vi.stubGlobal('URL', TestURL)
    try {
      setActivePinia(createPinia())
      const session = useSessionStore()
      session.accept({
        accountId: 'acc-pin-guard',
        member: { id: 'wg', name: '娃哥', initial: '娃', color: '#4358d6', role: '' },
        identities: [],
        createdAt: '2026-12-31T00:00:00Z',
      })
      const store = useConversations()
      await flushPromises()

      const urls = Array.from({ length: 30 }, (_, idx) => fileUrl('room-thrash', idx + 1, 0))
      const wrappers = urls.map((url, idx) =>
        mount(ChatImage, {
          props: { source: url, name: `shot-${idx + 1}.png` },
        }),
      )
      await flushPromises()

      const pngBlob = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' })
      for (const url of urls) {
        store.seedChatImage(url, pngBlob)
      }
      await flushPromises()

      expect(revokedUrls).toHaveLength(0)
      for (let i = 0; i < wrappers.length; i++) {
        const img = wrappers[i]!.find('img')
        expect(img.exists(), `第 ${i + 1} 张挂载中图片不得退回 loading 占位`).toBe(true)
        expect(img.attributes('src')).toMatch(/^blob:pin-guard-/)
        expect(store.resolveChatImage(urls[i]!)).toMatch(/^blob:pin-guard-/)
      }
      expect(revokedUrls).toHaveLength(0)

      for (const w of wrappers) w.unmount()
      await flushPromises()
      expect(revokedUrls.length).toBeGreaterThanOrEqual(6)
    } finally {
      fakeConversationCache = false
      vi.unstubAllGlobals()
    }
  })

  it('行为守卫：喝水提醒弹出后 .im-stream 变更不触发输入栏重测，且滚动位置保持 0px 跳变', async () => {
    const origRaf = globalThis.requestAnimationFrame
    const origCaf = globalThis.cancelAnimationFrame
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      cb(0)
      return 1
    }) as typeof requestAnimationFrame
    globalThis.cancelAnimationFrame = vi.fn()

    const compose = document.createElement('div')
    compose.className = 'im-compose-wrap'
    const getRectSpy = vi.fn(
      () =>
        ({
          top: 808,
          bottom: 900,
          left: 320,
          right: 1440,
          width: 1120,
          height: 92,
          x: 320,
          y: 808,
          toJSON: () => {},
        }) as DOMRect,
    )
    compose.getBoundingClientRect = getRectSpy
    document.body.appendChild(compose)

    const stream = document.createElement('div')
    stream.className = 'im-stream'
    Object.defineProperty(stream, 'scrollTop', { configurable: true, writable: true, value: 420 })
    document.body.appendChild(stream)

    const origInnerHeight = window.innerHeight
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 })

    try {
      const pinia = createPinia()
      setActivePinia(pinia)
      const reminder = useWaterRestReminder()
      reminder.mode = 'hidden'
      const wrapper = mount(WaterRestReminderHost, {
        global: {
          plugins: [pinia],
          stubs: {
            Teleport: { template: '<div data-teleport-stub><slot /></div>' },
          },
        },
      })
      await flushPromises()

      reminder.mode = 'prompt'
      await flushPromises()
      expect(wrapper.find('[data-testid="water-rest-reminder-card"]').exists()).toBe(true)

      getRectSpy.mockClear()
      const toolbarNode = document.createElement('div')
      toolbarNode.className = 'im-hover-tools'
      stream.appendChild(toolbarNode)
      await flushPromises()
      stream.removeChild(toolbarNode)
      await flushPromises()

      expect(getRectSpy).not.toHaveBeenCalled()
      expect(stream.scrollTop).toBe(420)

      wrapper.unmount()
    } finally {
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origInnerHeight })
      compose.remove()
      stream.remove()
      globalThis.requestAnimationFrame = origRaf
      globalThis.cancelAnimationFrame = origCaf
    }
  })
})
