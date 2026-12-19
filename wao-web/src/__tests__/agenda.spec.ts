import { afterEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { defineComponent, ref } from 'vue'
import { agendaDays, mergeFeeds, moveAgenda, newAgenda, overlaps } from '@/utils/agenda'
import {
  createFeed,
  fetchAgenda,
  fetchFeed,
  fetchFeeds,
  uploadFeedSnapshot,
  type AgendaFeed,
  type Mutation,
} from '@/api/agenda'
import { classifyFeedError, useAgenda } from '@/composables/useAgenda'
import AgendaEditor from '@/components/calendar/AgendaEditor.vue'
import AgendaSources from '@/components/calendar/AgendaSources.vue'

vi.mock('@/api/agenda', async (original) => ({
  ...(await original<typeof import('@/api/agenda')>()),
  fetchAgenda: vi.fn(async () => []),
  fetchFeeds: vi.fn(async () => []),
  fetchFeed: vi.fn(async () => null),
  createFeed: vi.fn(),
  updateFeed: vi.fn(),
  uploadFeedSnapshot: vi.fn(),
  deleteFeed: vi.fn(),
}))

enableAutoUnmount(afterEach)
afterEach(() => {
  localStorage.clear()
  delete window.waoDesktop
  vi.clearAllMocks()
})

const day = '2026-12-16'
const next = '2026-12-17'
const period = { from: day, to: next }

function makeFeed(partial: Partial<AgendaFeed> = {}): AgendaFeed {
  return {
    id: partial.id ?? 'feed-1',
    provider: partial.provider ?? 'FEISHU',
    sourceType: partial.sourceType ?? 'ICS_FILE',
    name: partial.name ?? '飞书日历',
    color: partial.color ?? '#3370FF',
    externalKey: partial.externalKey ?? null,
    accountName: partial.accountName ?? '',
    enabled: partial.enabled ?? true,
    sortOrder: partial.sortOrder ?? 0,
    hideTitle: partial.hideTitle ?? false,
    revision: partial.revision ?? '1',
    file: partial.file ?? true,
    syncedAt: partial.syncedAt ?? null,
    events: partial.events ?? [],
    error: partial.error ?? null,
  }
}

describe('个人日程与外部会议', () => {
  it('跨午夜分段，拖动续段保留原时长，零点结束不占次日', () => {
    const item = newAgenda(day, 1410, 1485)
    expect(agendaDays(item.entry, period)).toEqual([
      { date: day, time: '23:30', endTime: '24:00' },
      { date: next, time: '00:00', endTime: '00:45' },
    ])
    expect(moveAgenda(item, next, next, 60).entry).toMatchObject({
      start: next + 'T00:30',
      end: next + 'T01:45',
    })
    expect(agendaDays(newAgenda(day, 1380, 1440).entry, period)).toHaveLength(1)
  })

  it('旧服务端未升级时静默降级、不报红字，接口可用后恢复本人日程', async () => {
    vi.mocked(fetchAgenda).mockRejectedValueOnce(
      Object.assign(new Error('接口不存在'), { status: 404 }),
    )
    vi.mocked(fetchFeeds).mockRejectedValueOnce(
      Object.assign(new Error('接口不存在'), { status: 404 }),
    )
    const page = mount(
      defineComponent({
        setup() {
          return useAgenda(ref('user'), ref(period))
        },
        template: '<main />',
      }),
    )
    await flushPromises()
    expect(page.vm.unavailable).toBe(true)
    expect(page.vm.serverFeedsUnsupported).toBe(true)
    expect(page.vm.feedErrors).toEqual({})
    expect(page.vm.hasFeedError).toBe(false)

    await page.vm.refresh()
    await flushPromises()
    expect(page.vm.unavailable).toBe(false)
    expect(page.vm.serverFeedsUnsupported).toBe(false)
    expect(fetchFeeds).toHaveBeenCalledTimes(2)
  })

  it('区分 404 静默降级、离线未缓存与真实 500 错误，不再全部吞成同一句读取失败', async () => {
    expect(classifyFeedError(Object.assign(new Error('Not Found'), { status: 404 }))).toEqual({
      kind: 'unsupported',
      message: '',
    })
    expect(
      classifyFeedError(Object.assign(new Error('当前离线，此内容尚未缓存到本地'), { code: 'OFFLINE_UNCACHED' })),
    ).toMatchObject({ kind: 'offline' })
    expect(
      classifyFeedError(Object.assign(new Error('Internal Server Error'), { status: 500 })),
    ).toEqual({ kind: 'server', message: '服务端暂不可用，请稍后重试' })

    // 离线未缓存：显示温和离线 notice，不触发红字错误
    vi.mocked(fetchFeeds).mockRejectedValueOnce(
      Object.assign(new Error('当前离线，此内容尚未缓存到本地'), { code: 'OFFLINE_UNCACHED' }),
    )
    const page = mount(
      defineComponent({
        setup() {
          return useAgenda(ref('user'), ref(period))
        },
        template: '<main />',
      }),
    )
    await flushPromises()
    expect(page.vm.feedsNotice).toContain('离线')
    expect(page.vm.hasFeedError).toBe(false)

    // 真实 500：给出明确服务端原因而非「读取失败，请重试」
    vi.mocked(fetchFeeds).mockRejectedValueOnce(
      Object.assign(new Error('500'), { status: 500 }),
    )
    await page.vm.refreshFeeds()
    await flushPromises()
    expect(page.vm.feedErrors._global).toBe('服务端暂不可用，请稍后重试')
    expect(page.vm.hasFeedError).toBe(true)
  })

  it('Mac EventKit 本地优先即时生效：即使线上返回 404 也立即渲染分色日程并支持仅忙闲脱敏', async () => {
    vi.mocked(fetchAgenda).mockRejectedValue(Object.assign(new Error('404'), { status: 404 }))
    vi.mocked(fetchFeeds).mockRejectedValue(Object.assign(new Error('404'), { status: 404 }))
    vi.mocked(createFeed).mockRejectedValue(Object.assign(new Error('404'), { status: 404 }))

    const listCalendars = vi.fn(async () => [
      { id: 'ek-feishu', title: '飞书日历', sourceTitle: 'Feishu', colorHex: '#3370FF', type: 'caldav' },
      { id: 'ek-teams-a', title: 'Calendar', sourceTitle: '公司邮箱 A', colorHex: '#6957E6', type: 'exchange' },
    ])
    const listEvents = vi.fn(async (ids: string[]) =>
      [
        {
          uid: 'u1',
          calendarId: 'ek-feishu',
          title: '产品评审',
          start: day + 'T10:00',
          end: day + 'T11:00',
          allDay: false,
          location: '飞书会议',
          url: 'https://vc.feishu.cn/j/1',
          busy: 'BUSY' as const,
        },
        {
          uid: 'u2',
          calendarId: 'ek-teams-a',
          title: '客户机密沟通',
          start: day + 'T14:00',
          end: day + 'T15:00',
          allDay: false,
          location: 'Teams',
          url: 'https://teams.microsoft.com/l/1',
          busy: 'BUSY' as const,
        },
      ].filter((e) => ids.includes(e.calendarId)),
    )
    window.waoDesktop = {
      macCalendar: {
        authStatus: vi.fn(async () => ({ supported: true, status: 'authorized' as const })),
        requestAccess: vi.fn(async () => ({ supported: true, status: 'authorized' as const })),
        listCalendars,
        listEvents,
        openSettings: vi.fn(async () => {}),
        onChanged: vi.fn(async () => () => {}),
      },
    } as unknown as typeof window.waoDesktop

    const page = mount(
      defineComponent({
        setup() {
          return useAgenda(ref('user-mac'), ref(period))
        },
        template: '<main />',
      }),
    )
    await flushPromises()

    await page.vm.saveMacSelections([
      {
        calendarId: 'ek-feishu',
        name: '飞书主日历',
        color: '#3370FF',
        accountName: 'Feishu',
        enabled: true,
        hideTitle: false,
      },
      {
        calendarId: 'ek-teams-a',
        name: 'Teams - 邮箱 A',
        color: '#D9634C',
        accountName: '公司邮箱 A',
        enabled: true,
        hideTitle: true,
      },
    ])
    await flushPromises()

    // 即使线上 404，本机仍立即渲染 2 个分色来源且零红字报错
    expect(page.vm.hasFeedError).toBe(false)
    expect(page.vm.feeds).toHaveLength(2)
    expect(page.vm.meetings).toHaveLength(2)
    expect(page.vm.meetings[0]).toMatchObject({
      title: '产品评审',
      feedName: '飞书主日历',
      color: '#3370FF',
    })
    // hideTitle 开启后自动脱敏为「忙碌」，隐藏地点与链接
    expect(page.vm.meetings[1]).toMatchObject({
      title: '忙碌',
      location: '',
      url: null,
      feedName: 'Teams - 邮箱 A',
      color: '#D9634C',
    })

    // 服务端支持新接口时，自动后台同步加密快照（且脱敏后上传）
    vi.mocked(fetchAgenda).mockResolvedValue([])
    vi.mocked(fetchFeeds).mockResolvedValue([])
    vi.mocked(createFeed).mockImplementation(async (body) =>
      makeFeed({
        id: 'srv-' + body.externalKey,
        provider: 'MAC_EVENTKIT',
        sourceType: 'MAC_EVENTKIT',
        name: body.name,
        color: body.color,
        externalKey: body.externalKey ?? null,
        hideTitle: !!body.hideTitle,
      }),
    )
    vi.mocked(uploadFeedSnapshot).mockImplementation(async (id) =>
      makeFeed({ id, provider: 'MAC_EVENTKIT', sourceType: 'MAC_EVENTKIT' }),
    )
    await page.vm.refresh()
    await page.vm.saveMacSelections(page.vm.macSelections)
    await flushPromises()
    expect(uploadFeedSnapshot).toHaveBeenCalledTimes(2)
    const teamsSnapshotCall = vi.mocked(uploadFeedSnapshot).mock.calls.find(
      (call) => call[0] === 'srv-ek-teams-a',
    )
    expect(teamsSnapshotCall?.[1].events[0]).toMatchObject({
      title: '忙碌',
      location: '',
      url: null,
    })
  })

  it('相邻不冲突，编辑跳过当前实例但保留系列内其他实例', () => {
    const slot = { ...newAgenda(day, 540).entry, id: 'same' }
    const other = { ...slot, id: 'other' }
    expect(overlaps([slot, other], day + 'T09:59', day + 'T11:00', 'same')).toEqual([other])
    expect(overlaps([slot], day + 'T10:00', day + 'T11:00')).toEqual([])
  })

  it('只合并同一标识和时间的会议，保留多来源名称与配色，同名或改期疑似重复仍可查看', () => {
    const event = {
      ...newAgenda(day, 540).entry,
      title: '周会',
      key: 'a',
      busy: 'BUSY' as const,
      url: null,
    }
    const merged = mergeFeeds([
      makeFeed({ id: 'f-feishu', provider: 'FEISHU', name: '飞书日历', color: '#3370FF', events: [event] }),
      makeFeed({
        id: 'f-wecom',
        provider: 'WECOM',
        name: '企微日历',
        color: '#2C8A5B',
        events: [{ ...event, busy: 'FREE' }],
      }),
      makeFeed({
        id: 'f-ms',
        provider: 'MICROSOFT',
        name: 'Teams A',
        color: '#6957E6',
        events: [
          { ...event, key: 'b' },
          { ...event, start: day + 'T09:30' },
        ],
      }),
    ])
    expect(merged).toHaveLength(3)
    expect(merged[0]).toMatchObject({
      busy: 'UNKNOWN',
      providers: ['FEISHU', 'WECOM'],
      sourceIds: ['f-feishu', 'f-wecom'],
      sourceNames: ['飞书日历', '企微日历'],
      color: '#3370FF',
      duplicate: true,
    })
    expect(merged[2]?.duplicate).toBe(true)
  })

  it('同范围不重复拉订阅，切换成员后迟到的结果不会回填', async () => {
    const user = ref('first'),
      range = ref({ ...period })
    let resolve!: (items: ReturnType<typeof newAgenda>[]) => void
    vi.mocked(fetchAgenda).mockReturnValueOnce(
      new Promise((done) => {
        resolve = done
      }),
    )
    const page = mount(
      defineComponent({
        setup() {
          return useAgenda(user, range)
        },
        template: '<main />',
      }),
    )
    range.value = { ...period }
    await flushPromises()
    expect(fetchFeeds).toHaveBeenCalledTimes(1)
    user.value = 'second'
    resolve([newAgenda(day)])
    await flushPromises()
    expect(page.vm.items).toEqual([])
    expect(fetchFeeds).toHaveBeenCalledTimes(2)
  })

  it('管理外部日程弹窗展示 Mac 系统日历账户分组、授权拒绝对接设置入口以及多来源 ICS 列表', async () => {
    const openMacSettings = vi.fn(async () => {})
    const saveMacSelections = vi.fn(async () => {})
    const deniedDialog = mount(AgendaSources, {
      props: {
        feeds: [],
        errors: {},
        notice: '',
        serverUnsupported: true,
        hasMacCalendar: true,
        macAuthStatus: 'denied',
        macCalendars: [],
        macSelections: [],
        macSyncing: false,
        macSyncStatus: 'local-only',
        macError: '',
        addFeed: vi.fn(),
        editFeed: vi.fn(),
        removeFeed: vi.fn(),
        saveMacSelections,
        requestMacPermission: vi.fn(async () => {}),
        refreshMac: vi.fn(async () => {}),
        openMacSettings,
      },
      global: { stubs: { teleport: true } },
    })
    expect(deniedDialog.text()).toContain('本机已实时同步')
    expect(deniedDialog.find('[role="alert"]').exists()).toBe(false)
    await deniedDialog.find('.auth-actions button').trigger('click')
    expect(openMacSettings).toHaveBeenCalledTimes(1)

    const pickerDialog = mount(AgendaSources, {
      props: {
        feeds: [
          makeFeed({ id: 'ics-1', provider: 'MICROSOFT', name: 'Teams - 邮箱 A', color: '#6957E6' }),
          makeFeed({ id: 'ics-2', provider: 'MICROSOFT', name: 'Teams - 邮箱 B', color: '#D9634C' }),
        ],
        errors: {},
        notice: '',
        serverUnsupported: false,
        hasMacCalendar: true,
        macAuthStatus: 'authorized',
        macCalendars: [
          { id: 'c1', title: '我的日程', sourceTitle: 'Feishu', colorHex: '#3370FF', type: 'caldav' },
          { id: 'c2', title: 'Calendar', sourceTitle: 'Corp Exchange', colorHex: '#6957E6', type: 'exchange' },
        ],
        macSelections: [],
        macSyncing: false,
        macSyncStatus: 'idle',
        macError: '',
        addFeed: vi.fn(),
        editFeed: vi.fn(),
        removeFeed: vi.fn(),
        saveMacSelections,
        requestMacPermission: vi.fn(async () => {}),
        refreshMac: vi.fn(async () => {}),
        openMacSettings,
      },
      global: { stubs: { teleport: true } },
    })
    expect(pickerDialog.text()).toContain('Feishu')
    expect(pickerDialog.text()).toContain('Corp Exchange')
    expect(pickerDialog.text()).toContain('Teams - 邮箱 A')
    expect(pickerDialog.text()).toContain('Teams - 邮箱 B')
    await pickerDialog.find('.mac-cal-check input[type="checkbox"]').trigger('change')
    expect(saveMacSelections).toHaveBeenCalledWith([
      expect.objectContaining({ calendarId: 'c1', name: '我的日程', accountName: 'Feishu' }),
    ])
  })

  it('离线后草稿按成员和起始时段隔离，同一提交重试保留标识，修改后重新生成', async () => {
    const item = newAgenda(day)
    const save = vi.fn(async (_change: Mutation) => {
      throw new Error('保存失败')
    })
    const editor = (start = item, identity = 'a') =>
      mount(AgendaEditor, {
        props: { item: start, save, identity, slots: [], saving: false, incomplete: () => false },
        global: { stubs: { teleport: true } },
      })
    const page = editor()
    await page.get('input[autofocus]').setValue('保留草稿')
    await page.get('form').trigger('submit')
    await flushPromises()
    expect(page.text()).toContain('保存失败')
    page.unmount()
    expect(editor(newAgenda(next)).text()).not.toContain('已恢复')
    expect(editor(item, 'b').text()).not.toContain('已恢复')
    const again = editor()
    expect(again.text()).toContain('已恢复')
    await again.get('form').trigger('submit')
    await flushPromises()
    expect(save.mock.calls[1]?.[0].changeId).toBe(save.mock.calls[0]?.[0].changeId)
    await again.get('input[autofocus]').setValue('另一份安排')
    await again.get('form').trigger('submit')
    expect(save.mock.calls[2]?.[0].changeId).not.toBe(save.mock.calls[0]?.[0].changeId)
  })

  it('旧版本保留输入且禁止覆盖，用户可重新读取', async () => {
    const item = { ...newAgenda(day), revision: 1 }
    const save = vi.fn(async () => {
      throw Object.assign(new Error('版本冲突'), { status: 409 })
    })
    const page = mount(AgendaEditor, {
      props: { item, save, identity: 'a', slots: [], saving: false, incomplete: () => false },
      global: { stubs: { teleport: true } },
    })
    await page.get('input[autofocus]').setValue('编辑中')
    await page.get('form').trigger('submit')
    await flushPromises()
    expect(page.get('[role=alert]').text()).toContain('版本冲突')
    expect(page.get('button[type=submit]').attributes('disabled')).toBeDefined()
    expect(localStorage.getItem('wao:agenda:a:' + item.id + ':0:' + day)).toContain('编辑中')
    await page.get('[role=alert] button').trigger('click')
    expect(page.emitted('reload')).toHaveLength(1)
  })
})
