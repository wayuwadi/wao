import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import DirectPresencePill from '@/components/chat/DirectPresencePill.vue'
import type { MemberPresence } from '@/api/presence'
import {
  formatPresenceHeaderSummary,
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
})
