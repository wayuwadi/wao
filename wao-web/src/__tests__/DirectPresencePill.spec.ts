import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { flushPromises, mount } from '@vue/test-utils'
import DirectPresencePill from '@/components/chat/DirectPresencePill.vue'
import type { MemberPresence } from '@/api/presence'
import {
  clearWeReadPeerReadingCache,
  formatWeReadRelativeUpdatedAt,
  getCachedWeReadPeerReading,
  getWeReadPeerReadingCacheSize,
  PEER_READING_CACHE_MAX_ENTRIES,
  PEER_READING_CACHE_TTL_MS,
  setCachedWeReadPeerReading,
  type WeReadPeerReading,
} from '@/api/weread'
import {
  formatPresenceHeaderSummary,
  normalizeMemberPresence,
  platformFullLabel,
  platformIcon,
  platformShortLabel,
  presenceRequestHeaders,
  summarizeOnlineDevices,
} from '@/utils/presenceClient'

describe('presenceClient formatting', () => {
  const now = new Date('2026-12-26T18:00:00+08:00')

  it('聚合并去重多设备简短展示标题', () => {
    expect(
      summarizeOnlineDevices([
        {
          deviceId: 'ios-1',
          platform: 'ios',
          label: 'iOS 手机',
          activity: 'MOBILE',
          onlineSince: '2026-12-26T17:30:00+08:00',
          lastSeenAt: '2026-12-26T17:59:50+08:00',
        },
        {
          deviceId: 'mac-1',
          platform: 'mac',
          label: 'Mac 电脑',
          activity: 'COMPUTER',
          onlineSince: '2026-12-26T16:15:00+08:00',
          lastSeenAt: '2026-12-26T17:59:55+08:00',
        },
      ]),
    ).toBe('手机 · 电脑在线')

    expect(
      summarizeOnlineDevices([
        {
          deviceId: 'mac-1',
          platform: 'mac',
          label: 'Mac 电脑',
          activity: 'COMPUTER',
          onlineSince: null,
          lastSeenAt: null,
        },
        {
          deviceId: 'win-1',
          platform: 'windows',
          label: 'Windows 电脑',
          activity: 'ONLINE',
          onlineSince: null,
          lastSeenAt: null,
        },
      ]),
    ).toBe('电脑在线')
  })

  it('在线态与离线态顶栏文案准确清晰', () => {
    const onlinePresence: MemberPresence = {
      memberId: 'wd',
      online: true,
      activity: 'WAO',
      devices: [
        {
          deviceId: 'ios-1',
          platform: 'ios',
          label: 'iOS 手机',
          activity: 'MOBILE',
          onlineSince: '2026-12-26T17:42:00+08:00',
          lastSeenAt: '2026-12-26T17:59:50+08:00',
        },
        {
          deviceId: 'mac-1',
          platform: 'mac',
          label: 'Mac 电脑',
          activity: 'WAO',
          onlineSince: '2026-12-26T16:15:00+08:00',
          lastSeenAt: '2026-12-26T17:59:55+08:00',
        },
      ],
      onlineSince: '2026-12-26T16:15:00+08:00',
      previousOnlineAt: '2026-12-26T12:30:00+08:00',
      lastOnlineAt: '2026-12-26T12:30:00+08:00',
      lastPlatform: 'ios',
    }
    const onlineSummary = formatPresenceHeaderSummary(onlinePresence, 'WAO', now)
    expect(onlineSummary.status).toBe('online')
    expect(onlineSummary.primaryText).toBe('手机 · 电脑在线')
    expect(onlineSummary.secondaryText).toBe('16:15 上线')

    const offlinePresence: MemberPresence = {
      memberId: 'wd',
      online: false,
      activity: 'OFFLINE',
      devices: [],
      onlineSince: null,
      previousOnlineAt: '2026-12-26T12:30:00+08:00',
      lastOnlineAt: '2026-12-26T17:48:00+08:00',
      lastPlatform: 'mac',
    }
    const offlineSummary = formatPresenceHeaderSummary(offlinePresence, 'OFFLINE', now)
    expect(offlineSummary.status).toBe('offline')
    expect(offlineSummary.primaryText).toBe('离线')
    expect(offlineSummary.secondaryText).toBe('上次在线 12 分钟前')
  })

  it('防御性过滤旧服务端返回的 web 设备：混合设备重算台数与上线时间，仅剩 web 时视作离线', () => {
    expect(platformShortLabel('web')).toBe('')
    expect(platformFullLabel('web')).toBe('未知设备')
    expect(platformIcon('web')).toBe('ri-device-line')
    expect(presenceRequestHeaders()).toEqual({})

    // 场景 1：Mac(09:11) + Web(08:58)，服务端 onlineSince 被网页拉早到 08:58
    const mixed: MemberPresence = {
      memberId: 'wg',
      online: true,
      activity: 'WAO',
      devices: [
        {
          deviceId: 'mac-1',
          platform: 'mac',
          label: 'Mac 电脑',
          activity: 'COMPUTER',
          onlineSince: '2026-12-26T09:11:00+08:00',
          lastSeenAt: '2026-12-26T09:20:00+08:00',
        },
        {
          deviceId: 'web-1',
          platform: 'web',
          label: '网页',
          activity: 'ONLINE',
          onlineSince: '2026-12-26T08:58:00+08:00',
          lastSeenAt: '2026-12-26T09:20:00+08:00',
        },
      ],
      onlineSince: '2026-12-26T08:58:00+08:00',
      previousOnlineAt: '2026-12-26T08:43:00+08:00',
      lastOnlineAt: '2026-12-26T08:43:00+08:00',
      lastPlatform: 'web',
    }
    const normalizedMixed = normalizeMemberPresence(mixed)!
    expect(normalizedMixed.online).toBe(true)
    expect(normalizedMixed.activity).toBe('COMPUTER')
    expect(normalizedMixed.devices).toHaveLength(1)
    expect(normalizedMixed.devices[0]?.platform).toBe('mac')
    expect(normalizedMixed.onlineSince).toBe('2026-12-26T09:11:00+08:00')
    expect(normalizedMixed.lastPlatform).toBeNull()

    const mixedSummary = formatPresenceHeaderSummary(mixed, 'WAO', now)
    expect(mixedSummary.status).toBe('online')
    expect(mixedSummary.primaryText).toBe('电脑在线')
    expect(mixedSummary.secondaryText).toBe('09:11 上线')

    // 场景 2：仅剩 web 设备在线时视作离线
    const webOnly: MemberPresence = {
      memberId: 'wg',
      online: true,
      activity: 'ONLINE',
      devices: [
        {
          deviceId: 'web-1',
          platform: 'web',
          label: '网页',
          activity: 'ONLINE',
          onlineSince: '2026-12-26T08:58:00+08:00',
          lastSeenAt: '2026-12-26T09:20:00+08:00',
        },
      ],
      onlineSince: '2026-12-26T08:58:00+08:00',
      previousOnlineAt: '2026-12-26T08:43:00+08:00',
      lastOnlineAt: '2026-12-26T17:48:00+08:00',
      lastPlatform: 'web',
    }
    const normalizedWebOnly = normalizeMemberPresence(webOnly)!
    expect(normalizedWebOnly.online).toBe(false)
    expect(normalizedWebOnly.activity).toBe('OFFLINE')
    expect(normalizedWebOnly.devices).toEqual([])
    expect(normalizedWebOnly.onlineSince).toBeNull()
    expect(normalizedWebOnly.lastPlatform).toBeNull()

    const webOnlySummary = formatPresenceHeaderSummary(webOnly, 'ONLINE', now)
    expect(webOnlySummary.status).toBe('offline')
    expect(webOnlySummary.primaryText).toBe('离线')
    expect(webOnlySummary.secondaryText).toBe('上次在线 12 分钟前')
    expect(webOnlySummary.tooltip).not.toContain('网页')
  })
})

describe('DirectPresencePill.vue', () => {
  it('展示多设备在线顶栏并点击展开 WaoPopover 显示设备列表与双时间', async () => {
    const presence: MemberPresence = {
      memberId: 'wd',
      online: true,
      activity: 'WAO',
      devices: [
        {
          deviceId: 'ios-a1b2',
          platform: 'ios',
          label: 'iOS 手机',
          activity: 'MOBILE',
          onlineSince: '2026-12-26T17:42:00+08:00',
          lastSeenAt: '2026-12-26T17:59:50+08:00',
        },
        {
          deviceId: 'mac-c3d4',
          platform: 'mac',
          label: 'Mac 电脑',
          activity: 'WAO',
          onlineSince: '2026-12-26T16:15:00+08:00',
          lastSeenAt: '2026-12-26T17:59:55+08:00',
        },
      ],
      onlineSince: '2026-12-26T16:15:00+08:00',
      previousOnlineAt: '2026-12-26T12:30:00+08:00',
      lastOnlineAt: '2026-12-26T12:30:00+08:00',
      lastPlatform: 'ios',
    }

    const wrapper = mount(DirectPresencePill, {
      props: {
        roomId: 'room-1',
        title: '娃弟',
        presence,
        activity: 'WAO',
        peer: {
          roomId: 'room-1',
          memberId: 'wd',
          name: '娃弟',
          joinedSeq: 0,
          readSeq: 10,
          clientVersion: '1.2.0',
          clientOutdated: true,
        },
        ownVersion: { label: '我 v1.3.0', title: '本机版本' },
      },
      attachTo: document.body,
    })

    const pill = wrapper.get('[data-testid="direct-presence-pill"]')
    expect(pill.text()).toContain('手机 · 电脑在线')

    await pill.trigger('click')
    const pop = document.body.querySelector('.im-presence-popover')
    expect(pop).not.toBeNull()
    expect(pop?.textContent).toContain('iOS 手机')
    expect(pop?.textContent).toContain('Mac 电脑')
    expect(pop?.textContent).toContain('本次上线时间')
    expect(pop?.textContent).toContain('上一次在线时间')
    expect(pop?.textContent).toContain('未升级 · 填入升级提醒')

    const upgradeBtn = pop?.querySelector('.im-presence-upgrade-btn') as HTMLButtonElement | null
    upgradeBtn?.click()
    await wrapper.vm.$nextTick()
    expect(wrapper.emitted('prefill-upgrade')).toHaveLength(1)

    wrapper.unmount()
  })

  it('离线态展示上次在线时间与最后在线设备，切换房间自动收起浮层', async () => {
    const presence: MemberPresence = {
      memberId: 'wd',
      online: false,
      activity: 'OFFLINE',
      devices: [],
      onlineSince: null,
      previousOnlineAt: null,
      lastOnlineAt: '2026-12-26T17:48:00+08:00',
      lastPlatform: 'mac',
    }
    const wrapper = mount(DirectPresencePill, {
      props: {
        roomId: 'room-1',
        title: '娃弟',
        presence,
        activity: 'OFFLINE',
      },
      attachTo: document.body,
    })

    const pill = wrapper.get('[data-testid="direct-presence-pill"]')
    expect(pill.text()).toContain('离线')
    expect(pill.text()).toContain('上次在线')

    await pill.trigger('click')
    const pop = document.body.querySelector('.im-presence-popover')
    expect(pop?.textContent).toContain('最后在线时间')
    expect(pop?.textContent).toContain('最后在线设备')
    expect(pop?.textContent).toContain('Mac 电脑')

    await wrapper.setProps({ roomId: 'room-2' })
    expect(document.body.querySelector('.im-presence-popover')).toBeNull()

    wrapper.unmount()
  })

  it('浮卡防御性过滤旧服务端返回的 web 设备，不展示网页标签与台数', async () => {
    const presence: MemberPresence = {
      memberId: 'wg',
      online: true,
      activity: 'WAO',
      devices: [
        {
          deviceId: 'mac-c3d4',
          platform: 'mac',
          label: 'Mac 电脑',
          activity: 'COMPUTER',
          onlineSince: '2026-12-26T09:11:00+08:00',
          lastSeenAt: '2026-12-26T09:20:00+08:00',
        },
        {
          deviceId: 'web-e5f6',
          platform: 'web',
          label: '网页',
          activity: 'ONLINE',
          onlineSince: '2026-12-26T08:58:00+08:00',
          lastSeenAt: '2026-12-26T09:20:00+08:00',
        },
      ],
      onlineSince: '2026-12-26T08:58:00+08:00',
      previousOnlineAt: '2026-12-26T08:43:00+08:00',
      lastOnlineAt: '2026-12-26T08:43:00+08:00',
      lastPlatform: 'web',
    }
    const wrapper = mount(DirectPresencePill, {
      props: {
        roomId: 'room-1',
        title: '娃哥',
        presence,
        activity: 'WAO',
      },
      attachTo: document.body,
    })

    const pill = wrapper.get('[data-testid="direct-presence-pill"]')
    expect(pill.text()).toContain('电脑在线')
    expect(pill.text()).not.toContain('网页')

    await pill.trigger('click')
    const pop = document.body.querySelector('.im-presence-popover')
    expect(pop).not.toBeNull()
    const rows = pop?.querySelectorAll('[data-testid="presence-device-row"]') ?? []
    expect(rows).toHaveLength(1)
    expect(pop?.textContent).toContain('Mac 电脑')
    expect(pop?.textContent).not.toContain('网页')
    expect(pop?.textContent).not.toContain('2 台')
    expect(pop?.textContent).toContain('09:11')
    expect(pop?.textContent).not.toContain('08:58')

    wrapper.unmount()
  })

  afterEach(() => {
    delete window.waoWeReadReader
    delete window.waoOpenExternalLink
    clearWeReadPeerReadingCache()
    vi.restoreAllMocks()
  })

  it('私聊顶栏「最近在读」升级为可交互按钮：0ms 展开共读浮层、移除在线设备弹窗重复行、关闭 v-if 完整卸载', async () => {
    const peerReading: WeReadPeerReading = {
      visible: true,
      book: {
        bookId: 'book-money-1',
        title: '第一笔钱，别急着花完',
        author: '李明',
        cover: 'http://cdn.weread.qq.com/covers/first-money.jpg',
        readerLink: 'https://weread.qq.com/web/reader/first-money',
        progress: 87,
        updatedAt: '2026-12-31 15:58',
      },
    }

    const wrapper = mount(DirectPresencePill, {
      props: {
        roomId: 'room-1',
        title: '娃弟',
        peerReading,
      },
      attachTo: document.body,
    })

    // 1. 顶栏胶囊为 <button>，无原生 title 干扰，含展开微提示箭头
    const readingBtn = wrapper.get('[data-testid="direct-peer-reading-pill"]')
    expect(readingBtn.element.tagName).toBe('BUTTON')
    expect(readingBtn.attributes('title')).toBeUndefined()
    expect(readingBtn.find('i.ri-arrow-down-s-line').exists()).toBe(true)
    expect(document.body.querySelector('[data-testid="peer-reading-popover"]')).toBeNull()

    // 2. 在线设备弹窗中不再渲染重复的只读阅读行
    await wrapper.get('[data-testid="direct-presence-pill"]').trigger('click')
    expect(document.body.querySelector('[data-testid="presence-reading-section"]')).toBeNull()

    // 3. 点击阅读胶囊 -> 自动收起在线设备弹窗并 0ms 展开共读浮层
    await readingBtn.trigger('click')
    expect(document.body.querySelector('.im-presence-popover')).toBeNull()
    const pop = document.body.querySelector('[data-testid="peer-reading-popover"]')
    expect(pop).not.toBeNull()
    expect(pop?.querySelector('[data-testid="peer-reading-book-title"]')?.textContent).toBe('第一笔钱，别急着花完')
    expect(pop?.textContent).toContain('李明')
    expect(pop?.textContent).toContain('已读 87%')

    // 封面升级为 https 且失败时平稳回退品牌书封图标占位
    const coverImg = pop?.querySelector('img.im-reading-cover-img') as HTMLImageElement | null
    expect(coverImg).not.toBeNull()
    expect(coverImg?.getAttribute('src')).toBe('https://cdn.weread.qq.com/covers/first-money.jpg')
    expect(coverImg?.getAttribute('referrerpolicy')).toBe('no-referrer')
    coverImg?.dispatchEvent(new Event('error'))
    await wrapper.vm.$nextTick()
    expect(pop?.querySelector('[data-testid="peer-reading-cover-fallback"]')).not.toBeNull()

    // 4. 再次点击胶囊关闭 -> v-if 完整卸载（0 DOM 残留）
    await readingBtn.trigger('click')
    expect(document.body.querySelector('[data-testid="peer-reading-popover"]')).toBeNull()

    // 5. 切换房间自动卸载浮层
    await readingBtn.trigger('click')
    expect(document.body.querySelector('[data-testid="peer-reading-popover"]')).not.toBeNull()
    await wrapper.setProps({ roomId: 'room-2' })
    expect(document.body.querySelector('[data-testid="peer-reading-popover"]')).toBeNull()

    wrapper.unmount()
  })

  it('共读浮层三大动作：去读这本书（Mac 原生窗优先 & 浏览器检索兜底）、进我的书房、顺手聊聊乐观预填', async () => {
    const readerOpen = vi.fn().mockResolvedValue({ opened: true })
    window.waoWeReadReader = {
      open: readerOpen,
      toggleBossHide: vi.fn().mockResolvedValue({ hidden: false }),
      isOpen: vi.fn().mockResolvedValue({ open: true, hidden: false }),
    }
    const winOpen = vi.spyOn(window, 'open').mockImplementation(() => null)

    const bookWithLink = {
      bookId: 'book-1',
      title: '第一笔钱，别急着花完',
      author: '李明',
      cover: '',
      readerLink: 'https://weread.qq.com/web/reader/first-money',
      progress: 87,
      updatedAt: '2026-12-31 15:58',
    }
    const wrapper = mount(DirectPresencePill, {
      props: {
        roomId: 'room-1',
        title: '娃弟',
        peerReading: { visible: true, book: bookWithLink },
      },
      attachTo: document.body,
    })

    // 1. Mac 桌面端点击「去读这本书」-> 秒呼原生伴随窗并立即收起浮层
    await wrapper.get('[data-testid="direct-peer-reading-pill"]').trigger('click')
    const openBtn = document.body.querySelector('[data-testid="peer-reading-open-btn"]') as HTMLButtonElement
    openBtn.click()
    await flushPromises()
    expect(document.body.querySelector('[data-testid="peer-reading-popover"]')).toBeNull()
    expect(readerOpen).toHaveBeenCalledWith(expect.objectContaining({
      bookId: 'book-1',
      title: '第一笔钱，别急着花完',
      url: 'https://weread.qq.com/web/reader/first-money',
      mode: 'read',
    }))

    // 2. 纯浏览器且无 readerLink -> 兜底微信读书书名检索页并新标签打开
    delete window.waoWeReadReader
    await wrapper.setProps({
      peerReading: {
        visible: true,
        book: { ...bookWithLink, readerLink: '' },
      },
    })
    await wrapper.get('[data-testid="direct-peer-reading-pill"]').trigger('click')
    const fallbackOpenBtn = document.body.querySelector('[data-testid="peer-reading-open-btn"]') as HTMLButtonElement
    fallbackOpenBtn.click()
    await flushPromises()
    expect(winOpen).toHaveBeenCalledWith(
      `https://weread.qq.com/web/search/books?keyword=${encodeURIComponent('第一笔钱，别急着花完')}`,
      '_blank',
      'noopener,noreferrer',
    )

    // 3. 点击「进我的书房」-> 关闭浮层并 emit open-study
    await wrapper.get('[data-testid="direct-peer-reading-pill"]').trigger('click')
    const studyBtn = document.body.querySelector('[data-testid="peer-reading-study-btn"]') as HTMLButtonElement
    studyBtn.click()
    await wrapper.vm.$nextTick()
    expect(document.body.querySelector('[data-testid="peer-reading-popover"]')).toBeNull()
    expect(wrapper.emitted('open-study')).toHaveLength(1)

    // 4. 点击「顺手聊聊」-> 关闭浮层并 emit prefill-reading-chat（不自动发消息）
    await wrapper.get('[data-testid="direct-peer-reading-pill"]').trigger('click')
    const chatBtn = document.body.querySelector('[data-testid="peer-reading-chat-btn"]') as HTMLButtonElement
    chatBtn.click()
    await wrapper.vm.$nextTick()
    expect(document.body.querySelector('[data-testid="peer-reading-popover"]')).toBeNull()
    const chatEmits = wrapper.emitted('prefill-reading-chat')
    expect(chatEmits).toHaveLength(1)
    expect((chatEmits?.[0]?.[0] as { title: string }).title).toBe('第一笔钱，别急着花完')

    wrapper.unmount()
  })

  it('会话级 peerReading 内存缓存：5 分钟 TTL 新鲜度判定与上限 20 个 peer 严格有界淘汰', () => {
    clearWeReadPeerReadingCache()
    const t0 = 1_700_000_000_000
    const sample = (idx: number): WeReadPeerReading => ({
      visible: true,
      book: { title: `书-${idx}`, author: '作者', progress: idx, updatedAt: '2026-12-31 15:00' },
    })

    for (let i = 1; i <= PEER_READING_CACHE_MAX_ENTRIES + 5; i++) {
      setCachedWeReadPeerReading(`peer-${i}`, sample(i), t0 + i)
    }

    expect(getWeReadPeerReadingCacheSize()).toBe(PEER_READING_CACHE_MAX_ENTRIES)
    expect(getCachedWeReadPeerReading('peer-1', t0 + 100)).toBeNull()
    expect(getCachedWeReadPeerReading('peer-5', t0 + 100)).toBeNull()

    const freshHit = getCachedWeReadPeerReading('peer-25', t0 + 100)
    expect(freshHit?.fresh).toBe(true)
    expect(freshHit?.data.book?.title).toBe('书-25')

    const staleHit = getCachedWeReadPeerReading('peer-25', t0 + PEER_READING_CACHE_TTL_MS + 1000)
    expect(staleHit?.fresh).toBe(false)
    expect(staleHit?.data.book?.title).toBe('书-25')

    const now = new Date(2026, 11, 31, 16, 0, 0)
    expect(formatWeReadRelativeUpdatedAt('2026-12-31 15:58', now)).toBe('刚刚读过')
    expect(formatWeReadRelativeUpdatedAt('2026-12-31 15:40', now)).toBe('20 分钟前')
    expect(formatWeReadRelativeUpdatedAt('2026-12-31 13:00', now)).toBe('3 小时前')
    expect(formatWeReadRelativeUpdatedAt('2026-12-30 21:40', now)).toBe('昨天 21:40')
  })

  it('RoomThread 接线与永久性能红线：接入有界缓存、/reading 跳转、乐观预填不自动发消息，无禁用 CSS', () => {
    const roomThreadSrc = readFileSync(resolve(__dirname, '../components/chat/RoomThread.vue'), 'utf8')
    expect(roomThreadSrc).toContain('getCachedWeReadPeerReading(peerId)')
    expect(roomThreadSrc).toContain('setCachedWeReadPeerReading(peerId, res)')
    expect(roomThreadSrc).toContain('@open-study="openWeReadStudy"')
    expect(roomThreadSrc).toContain('@prefill-reading-chat="prefillPeerReadingChat"')
    expect(roomThreadSrc).toContain("void router.push('/reading')")
    expect(roomThreadSrc).toContain('看你在读《${cleanTitle}》，这本怎么样\uFF1F')
    const prefillFn = roomThreadSrc.match(/function prefillPeerReadingChat[\s\S]*?\n\}/)?.[0] ?? ''
    expect(prefillFn).not.toContain('toast(')

    const pillSrc = readFileSync(resolve(__dirname, '../components/chat/DirectPresencePill.vue'), 'utf8')
    expect(pillSrc).not.toMatch(/backdrop-filter|will-change|translateZ\(0\)|v-html/i)
    expect(pillSrc).not.toContain('presence-reading-section')
  })
})
