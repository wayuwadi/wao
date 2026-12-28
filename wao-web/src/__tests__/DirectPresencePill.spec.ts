import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import DirectPresencePill from '@/components/chat/DirectPresencePill.vue'
import type { MemberPresence } from '@/api/presence'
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
})
