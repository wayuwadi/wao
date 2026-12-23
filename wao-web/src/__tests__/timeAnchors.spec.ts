import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import {
  TIME_ANCHORS_PREFERENCE_KEY,
  activeAnchorsForDate,
  computeTimelineAnchorLayout,
  defaultTimeAnchorsConfig,
  earliestActiveDeadlineAnchor,
  evaluateAnchorPhase,
  parseTimeAnchorsConfig,
  pruneDismissedDates,
  recommendedTimeAnchors,
  serializeTimeAnchorsConfig,
  summarizeTimeAnchorsMenuCaption,
  validateTimeAnchorsConfig,
  type TimeAnchor,
  type TimeAnchorsConfig,
} from '@/utils/timeAnchors'
import {
  clearTimeAnchorsDraft,
  fetchTimeAnchorsPreference,
  isTimeAnchorsConflictError,
  readTimeAnchorsDraft,
  saveTimeAnchorsPreference,
  timeAnchorsDraftKey,
  writeTimeAnchorsDraft,
  writeTimeAnchorsSnapshot,
} from '@/api/timeAnchors'
import { useTimeAnchorsStore } from '@/stores/timeAnchors'
import { useSessionStore } from '@/stores/session'
import { useDataStore } from '@/stores/data'
import TimeAnchorSettingsModal from '@/components/calendar/TimeAnchorSettingsModal.vue'
import CalendarView from '@/views/CalendarView.vue'
import { searchSettings } from '@/utils/settingsNavigation'
import { http } from '@/api/http'
import type { AlternateWorkWeekSchedule } from '@/utils/workSchedule'

vi.mock('@/api/agenda', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/agenda')>()),
  fetchAgenda: vi.fn(async () => []),
  fetchFeeds: vi.fn(async () => []),
  fetchFeed: vi.fn(async () => null),
  changeAgenda: vi.fn(),
}))
vi.mock('@/api/workdayRhythm', () => ({ fetchWorkdayRhythm: vi.fn(async () => ({ blocks: [] })) }))
vi.mock('@/api/workSchedule', () => ({
  fetchAlternateWorkWeek: vi.fn(async (today: string) => ({ enabled: false, anchorWeek: today, anchorType: 'small' })),
  saveAlternateWorkWeek: vi.fn(async (v: AlternateWorkWeekSchedule) => v),
}))
vi.mock('@/api/holiday', () => ({
  fetchHolidayEvents: vi.fn(async () => ({ events: [], years: [] })),
  fetchHolidaySettings: vi.fn(async () => ({
    selectedInternationalCategories: [],
    availableInternationalCategories: [],
    reminderChannelAvailable: true,
    reminderChannelHint: '',
  })),
  saveHolidaySettings: vi.fn(),
  saveHolidayReminder: vi.fn(),
}))
vi.mock('@/api/importantDates', () => ({
  fetchFamilyImportantDates: vi.fn(async () => ({
    items: [],
    events: [],
    reminderChannelAvailable: true,
    reminderChannelHint: '',
    groupChannelAvailable: true,
    groupChannelHint: '',
  })),
}))
vi.mock('@/api/caldav', () => ({
  fetchCaldavAccounts: vi.fn(async () => []),
  fetchCaldavEvents: vi.fn(async () => []),
}))
vi.mock('@/api/attendance', () => ({
  fetchAttendance: vi.fn(async () => ({ config: { status: 'UNCONFIGURED' }, days: [] })),
  syncAttendance: vi.fn(),
}))

enableAutoUnmount(afterEach)

function makeConfig(patch: Partial<TimeAnchorsConfig> = {}): TimeAnchorsConfig {
  return {
    ...defaultTimeAnchorsConfig(),
    enabled: true,
    anchors: recommendedTimeAnchors(),
    ...patch,
  }
}

describe('timeAnchors 纯函数引擎：契约、校验与排序', () => {
  it('默认配置关闭且无强塞数据；提供 2 条推荐模板并自动清理 7 天前 dismissed', () => {
    const def = defaultTimeAnchorsConfig()
    expect(def).toEqual({
      version: 1,
      enabled: false,
      respectHolidayAndWorkWeek: true,
      silenceOnLeave: true,
      anchors: [],
      dismissed: {},
    })

    const rec = recommendedTimeAnchors()
    expect(rec).toHaveLength(2)
    expect(rec[0]).toMatchObject({ id: 'leave-home', title: '最晚出门', time: '09:30', kind: 'node', tone: 'indigo', schedule: 'workday', customDays: [1, 2, 3, 4, 5] })
    expect(rec[1]).toMatchObject({ id: 'off-work-ddl', title: '下班 DDL', time: '22:00', kind: 'deadline', tone: 'amber', schedule: 'workday', customDays: [1, 2, 3, 4, 5] })

    const pruned = pruneDismissedDates(
      {
        old: '2026-12-15', // 8 days before 2026-12-23 -> pruned
        edge: '2026-12-16', // 7 days before -> kept
        today: '2026-12-23',
      },
      '2026-12-23',
    )
    expect(pruned).toEqual({ edge: '2026-12-16', today: '2026-12-23' })

    const serialized = serializeTimeAnchorsConfig(
      makeConfig({
        anchors: [rec[1]!, rec[0]!], // reverse order
        dismissed: { 'off-work-ddl': '2026-12-23', 'leave-home': '2026-12-10', ghost: '2026-12-23' },
      }),
      '2026-12-23',
    )
    const parsed = parseTimeAnchorsConfig(serialized, '2026-12-23')!
    expect(parsed.anchors.map((a) => a.time)).toEqual(['09:30', '22:00'])
    expect(parsed.dismissed).toEqual({ 'off-work-ddl': '2026-12-23' })
  })

  it('校验上限 5 条、名称 1–12 字、HH:mm、自定义星期至少 1 天、同分钟生效日重叠拦截', () => {
    const base = recommendedTimeAnchors()
    const six: TimeAnchor[] = Array.from({ length: 6 }, (_, i) => ({
      id: `a-${i}`,
      title: `锚点${i}`,
      time: `1${i}:00`,
      kind: 'node',
      tone: 'indigo',
      schedule: 'daily',
      customDays: [1, 2, 3, 4, 5],
      enabled: true,
    }))
    expect(validateTimeAnchorsConfig(makeConfig({ anchors: six })).valid).toBe(false)

    // 空名称与超长名称
    const badTitle = validateTimeAnchorsConfig(
      makeConfig({
        anchors: [
          { ...base[0]!, id: 'empty', title: '   ' },
          { ...base[1]!, id: 'long', title: '一二三四五六七八九十十一二' },
        ],
      }),
    )
    expect(badTitle.valid).toBe(false)
    expect(badTitle.fieldErrors.empty?.title).toBe('请输入锚点名称')
    expect(badTitle.fieldErrors.long?.title).toContain('12')

    // 自定义星期为空
    const badCustom = validateTimeAnchorsConfig(
      makeConfig({
        anchors: [{ ...base[0]!, id: 'c1', schedule: 'custom', customDays: [] }],
      }),
    )
    expect(badCustom.valid).toBe(false)
    expect(badCustom.fieldErrors.c1?.customDays).toBe('请至少选择一天')

    // 同分钟 + 生效日重叠 -> 拦截
    const overlapDup = validateTimeAnchorsConfig(
      makeConfig({
        anchors: [
          { ...base[0]!, id: 'w1', time: '09:30', schedule: 'workday' },
          { ...base[1]!, id: 'd1', time: '09:30', schedule: 'daily' },
        ],
      }),
    )
    expect(overlapDup.valid).toBe(false)
    expect(overlapDup.fieldErrors.d1?.time).toContain('09:30')

    // 同分钟 + 生效日不重叠（工作日 vs 周末自定义）-> 允许
    const nonOverlapSameMin = validateTimeAnchorsConfig(
      makeConfig({
        anchors: [
          { ...base[0]!, id: 'w1', time: '09:30', schedule: 'workday' },
          { ...base[1]!, id: 'wknd', time: '09:30', schedule: 'custom', customDays: [6, 7] },
        ],
      }),
    )
    expect(nonOverlapSameMin.valid).toBe(true)
  })
})

describe('timeAnchors 7 大状态豁免优先级与 4 阶段状态机', () => {
  const workScheduleBig: AlternateWorkWeekSchedule = {
    enabled: true,
    anchorWeek: '2026-12-21', // 2026-12-21 (Mon) .. 2026-12-27 (Sun) = 大周
    anchorType: 'big',
  }
  const workScheduleSmall: AlternateWorkWeekSchedule = {
    enabled: true,
    anchorWeek: '2026-12-21',
    anchorType: 'small',
  }

  it('严格按优先级：今天先忽略 > Moka 请假 > 法定节假日(休/班) > 大小周 > 普通周末 > 周视图逐日独立', () => {
    const dailyAnchor: TimeAnchor = {
      id: 'meds',
      title: '吃维生素',
      time: '21:00',
      kind: 'node',
      tone: 'mint',
      schedule: 'daily',
      customDays: [1, 2, 3, 4, 5, 6, 7],
      enabled: true,
    }
    const cfg = makeConfig({
      anchors: [...recommendedTimeAnchors(), dailyAnchor],
      dismissed: { 'off-work-ddl': '2026-12-23', meds: '2026-12-23' },
    })

    // 1. 今天先忽略覆盖一切（含 daily 和补班）
    const dayDismissed = activeAnchorsForDate(cfg, {
      dateIso: '2026-12-23', // Wed
      todayIso: '2026-12-23',
      holidays: [{ date: '2026-12-23', category: 'CHINA', dayType: 'ADJUSTED_WORKDAY' }],
    })
    expect(dayDismissed.map((a) => a.id)).toEqual(['leave-home'])

    // 次日自动恢复
    const nextDay = activeAnchorsForDate(cfg, {
      dateIso: '2026-12-24',
      todayIso: '2026-12-24',
    })
    expect(nextDay.map((a) => a.id)).toEqual(['leave-home', 'meds', 'off-work-ddl'])

    // 2. Moka 请假仅静默 workday，不影响 daily
    const leaveDay = activeAnchorsForDate(makeConfig({ anchors: [...recommendedTimeAnchors(), dailyAnchor] }), {
      dateIso: '2026-12-23',
      todayIso: '2026-12-23',
      attendanceStatus: 'leave',
    })
    expect(leaveDay.map((a) => a.id)).toEqual(['meds'])

    // 3. 法定节假日 DAY_OFF 隐藏工作日，ADJUSTED_WORKDAY 周末强制生效
    const dayOff = activeAnchorsForDate(makeConfig(), {
      dateIso: '2026-12-23', // Wed but DAY_OFF
      todayIso: '2026-12-23',
      holidays: [{ date: '2026-12-23', category: 'CHINA', dayType: 'DAY_OFF' }],
    })
    expect(dayOff).toEqual([])

    const adjustedSat = activeAnchorsForDate(makeConfig(), {
      dateIso: '2026-12-26', // Sat but ADJUSTED_WORKDAY
      todayIso: '2026-12-23',
      holidays: [{ date: '2026-12-26', category: 'CHINA', dayType: 'ADJUSTED_WORKDAY' }],
      workSchedule: workScheduleSmall,
    })
    expect(adjustedSat.map((a) => a.id)).toEqual(['leave-home', 'off-work-ddl'])

    // 4. 大小周：大周周日生效，小周周日隐藏，周六双休隐藏
    const bigSun = activeAnchorsForDate(makeConfig(), {
      dateIso: '2026-12-27', // Sun
      todayIso: '2026-12-23',
      workSchedule: workScheduleBig,
    })
    expect(bigSun.map((a) => a.id)).toEqual(['leave-home', 'off-work-ddl'])

    const smallSun = activeAnchorsForDate(makeConfig(), {
      dateIso: '2026-12-27',
      todayIso: '2026-12-23',
      workSchedule: workScheduleSmall,
    })
    expect(smallSun).toEqual([])

    const sat = activeAnchorsForDate(makeConfig(), {
      dateIso: '2026-12-26',
      todayIso: '2026-12-23',
      workSchedule: workScheduleBig,
    })
    expect(sat).toEqual([])

    // 5. 非本人视角或侧栏隐藏开关严格隐藏
    expect(
      activeAnchorsForDate(makeConfig(), { dateIso: '2026-12-23', todayIso: '2026-12-23', isOwner: false }),
    ).toEqual([])
    expect(
      activeAnchorsForDate(makeConfig(), { dateIso: '2026-12-23', todayIso: '2026-12-23', localVisible: false }),
    ).toEqual([])
  })

  it('4 阶段状态机：非今天保持静态参考线；今天精准切换平时/临近/到达/退潮或超时；00:00 跨日重置', () => {
    const [node, ddl] = recommendedTimeAnchors()

    // 历史/未来日期静态态
    expect(evaluateAnchorPhase(ddl!, 22 * 60 + 28, false)).toMatchObject({
      phase: 'static',
      suffix: '',
      lineOpacity: 0.42,
      isSolid: false,
      hasSurface: false,
    })

    // 节点型 09:30
    expect(evaluateAnchorPhase(node!, 8 * 60, true)).toMatchObject({ phase: 'calm', suffix: '', hasSurface: false })
    expect(evaluateAnchorPhase(node!, 9 * 60 + 12, true)).toMatchObject({ phase: 'approaching', suffix: '· 18m', hasSurface: true })
    expect(evaluateAnchorPhase(node!, 9 * 60 + 35, true)).toMatchObject({ phase: 'arrived', suffix: '· 该出门了', isSolid: true })
    expect(evaluateAnchorPhase(node!, 10 * 60, true)).toMatchObject({ phase: 'passed-node', suffix: '', lineOpacity: 0.28, hasSurface: false })

    // 底线型 22:00
    expect(evaluateAnchorPhase(ddl!, 14 * 60, true)).toMatchObject({ phase: 'calm', suffix: '' })
    expect(evaluateAnchorPhase(ddl!, 21 * 60 + 42, true)).toMatchObject({ phase: 'approaching', suffix: '· 18m', hasSurface: true })
    expect(evaluateAnchorPhase(ddl!, 22 * 60 + 2, true)).toMatchObject({ phase: 'arrived', suffix: '· 已到下班线', isSolid: true, twilightArrived: true })
    expect(evaluateAnchorPhase(ddl!, 22 * 60 + 28, true)).toMatchObject({ phase: 'overtime', suffix: '· +28m', twilightArrived: true })
    expect(evaluateAnchorPhase(ddl!, 24 * 60 + 10, true)).toMatchObject({ phase: 'overtime', suffix: '· +2h' })

    // 跨日 00:00 切换：昨日 22:00 变为非今天 -> static，今日 22:00 变为 calm
    expect(evaluateAnchorPhase(ddl!, 5, false).phase).toBe('static')
    expect(evaluateAnchorPhase(ddl!, 5, true).phase).toBe('calm')
  })

  it('多底线仅铺一层暮色区、now-line ±12m 避让、相邻锚点 <25m 下移、00:00–06:59 顶部折叠', () => {
    const anchors: TimeAnchor[] = [
      { id: 'early', title: '早起', time: '06:30', kind: 'node', tone: 'mint', schedule: 'daily', customDays: [1, 2, 3, 4, 5, 6, 7], enabled: true },
      { id: 'near-a', title: '锚点甲', time: '14:00', kind: 'node', tone: 'indigo', schedule: 'workday', customDays: [1, 2, 3, 4, 5], enabled: true },
      { id: 'near-b', title: '锚点乙', time: '14:15', kind: 'node', tone: 'mint', schedule: 'workday', customDays: [1, 2, 3, 4, 5], enabled: true },
      { id: 'ddl-1', title: '下班 DDL', time: '22:00', kind: 'deadline', tone: 'amber', schedule: 'workday', customDays: [1, 2, 3, 4, 5], enabled: true },
      { id: 'ddl-2', title: '晚间停工', time: '23:00', kind: 'deadline', tone: 'violet', schedule: 'daily', customDays: [1, 2, 3, 4, 5, 6, 7], enabled: true },
    ]

    expect(earliestActiveDeadlineAnchor(anchors)?.id).toBe('ddl-1')

    const layout = computeTimelineAnchorLayout(anchors, {
      hourPx: 46,
      timelineStartMin: 7 * 60,
      timelineEndMin: 24 * 60,
      isToday: true,
      nowMinutes: 21 * 60 + 58, // 距 22:00 仅 2 分钟
      showNowLine: true,
    })

    // 06:30 折叠至 earlyAnchors
    expect(layout.earlyAnchors.map((a) => a.id)).toEqual(['early'])
    expect(layout.items.map((i) => i.anchor.id)).toEqual(['near-a', 'near-b', 'ddl-1', 'ddl-2'])

    // 仅有一层暮色区且从最早底线 22:00 开始
    expect(layout.twilight?.anchor.id).toBe('ddl-1')
    expect(layout.twilight?.topPx).toBe(Math.round(((22 - 7) * 60 * 46) / 60))

    // 相邻锚点 14:00 & 14:15 (<25m) 像素间距 >= 22px
    const itemA = layout.items.find((i) => i.anchor.id === 'near-a')!
    const itemB = layout.items.find((i) => i.anchor.id === 'near-b')!
    expect(itemB.pillTopPx - itemA.pillTopPx).toBeGreaterThanOrEqual(22)

    // 与 now-line (21:58) 距 2m -> 日视图 ddl-1 左移且垂直错位
    const itemDDL = layout.items.find((i) => i.anchor.id === 'ddl-1')!
    expect(itemDDL.offsetX).toBeLessThan(0)
    expect(itemDDL.offsetY).not.toBe(0)

    // 周视图窄列模式（compactColumn: true）：严禁向左漂移（offsetX === 0），且遇到跨 22:00 日程或 ±12m 红线时改为垂直让位
    const weekLayoutNear = computeTimelineAnchorLayout(anchors, {
      hourPx: 40,
      timelineStartMin: 7 * 60,
      timelineEndMin: 24 * 60,
      isToday: true,
      nowMinutes: 21 * 60 + 58,
      showNowLine: true,
      compactColumn: true,
      occupiedRanges: [{ startMin: 21 * 60 + 30, endMin: 22 * 60 + 30 }],
    })
    const weekDDL = weekLayoutNear.items.find((i) => i.anchor.id === 'ddl-1')!
    expect(weekDDL.offsetX).toBe(0)
    expect(weekDDL.overlapsEvent).toBe(true)
    expect(weekDDL.offsetY).toBeGreaterThan(0)
    expect(weekDDL.pillTopPx).toBeGreaterThan(weekDDL.topPx)

    // 到达态紧凑尾缀（周视图）
    const arrivedPhase = evaluateAnchorPhase(anchors[3]!, 22 * 60 + 2, true)
    expect(arrivedPhase.suffix).toBe('· 已到下班线')
    expect(arrivedPhase.compactSuffix).toBe('· 到线')
  })
})

describe('timeAnchors API、CAS 409、草稿隔离与组件集成', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    setActivePinia(createPinia())
    vi.restoreAllMocks()
  })

  it('读写 API 带 expected CAS；409 冲突识别；断网降级读取最近快照不覆盖云端', async () => {
    const getSpy = vi.spyOn(http, 'get').mockResolvedValue({
      data: { code: 0, message: 'ok', data: { value: '' }, timestamp: 0 },
    } as never)
    const loaded = await fetchTimeAnchorsPreference('2026-12-23')
    expect(getSpy).toHaveBeenCalledWith(`/api/preferences/${TIME_ANCHORS_PREFERENCE_KEY}`)
    expect(loaded.config.enabled).toBe(false)
    expect(loaded.raw).toBe('')

    const putSpy = vi.spyOn(http, 'put').mockResolvedValue({
      data: { code: 0, message: 'ok', data: null, timestamp: 0 },
    } as never)
    const saved = await saveTimeAnchorsPreference(makeConfig(), '', '2026-12-23')
    expect(putSpy).toHaveBeenCalledWith(
      `/api/preferences/${TIME_ANCHORS_PREFERENCE_KEY}`,
      expect.objectContaining({ expected: '', value: saved.raw }),
    )

    const conflictErr = Object.assign(new Error('账号配置已被其他窗口修改'), { status: 409 })
    expect(isTimeAnchorsConflictError(conflictErr)).toBe(true)
    expect(isTimeAnchorsConflictError(new Error('network'))).toBe(false)

    // 断网降级：使用最近成功快照且保持只读态
    const session = useSessionStore()
    session.accept({
      accountId: 'acc-1',
      member: { id: 'wg', name: '娃哥', initial: '哥', color: '#4358d6', role: '管理员' },
      identities: [],
      createdAt: '2026-12-23T09:00:00+08:00',
    })
    writeTimeAnchorsSnapshot('wg', saved.raw)
    getSpy.mockRejectedValueOnce(new Error('网络中断'))
    const store = useTimeAnchorsStore()
    await store.load(true)
    expect(store.loadError).toContain('网络中断')
    expect(store.readonlyFallback).toBe(true)
    expect(store.config.anchors).toHaveLength(2)
    expect(summarizeTimeAnchorsMenuCaption(store.config, store.loadError)).toBe('读取失败')
  })

  it('草稿按成员隔离，切账号后自动重置内存态', () => {
    const cfg = makeConfig()
    writeTimeAnchorsDraft('wg', { baseRaw: '', config: cfg, updatedAt: '2026-12-23T20:00:00+08:00' })
    expect(timeAnchorsDraftKey('wg')).toBe('wao-time-anchors-draft:wg')
    expect(readTimeAnchorsDraft('wg', '2026-12-23')?.config.anchors).toHaveLength(2)
    expect(readTimeAnchorsDraft('wd', '2026-12-23')).toBeNull()
    clearTimeAnchorsDraft('wg')
    expect(readTimeAnchorsDraft('wg', '2026-12-23')).toBeNull()
  })

  it('TimeAnchorSettingsModal：空态展示 2 张推荐模板卡、一键启用、行内编辑与 409 冲突解决', async () => {
    const session = useSessionStore()
    session.accept({
      accountId: 'acc-1',
      member: { id: 'wg', name: '娃哥', initial: '哥', color: '#4358d6', role: '管理员' },
      identities: [],
      createdAt: '2026-12-23T09:00:00+08:00',
    })

    const remoteRaw = serializeTimeAnchorsConfig(
      makeConfig({
        anchors: [
          {
            id: 'off-work-ddl',
            title: '下班 DDL',
            time: '21:30',
            kind: 'deadline',
            tone: 'amber',
            schedule: 'workday',
            customDays: [1, 2, 3, 4, 5],
            enabled: true,
          },
        ],
      }),
      '2026-12-23',
    )

    vi.spyOn(http, 'get')
      .mockResolvedValueOnce({ data: { code: 0, message: 'ok', data: { value: '' }, timestamp: 0 } } as never)
      .mockResolvedValueOnce({ data: { code: 0, message: 'ok', data: { value: remoteRaw }, timestamp: 0 } } as never)

    const putSpy = vi
      .spyOn(http, 'put')
      .mockRejectedValueOnce(Object.assign(new Error('冲突'), { status: 409 }))
      .mockResolvedValueOnce({ data: { code: 0, message: 'ok', data: null, timestamp: 0 } } as never)

    const w = mount(TimeAnchorSettingsModal, {
      props: { today: '2026-12-23' },
      global: { stubs: { teleport: true } },
    })
    await flushPromises()

    // 空态 2 张推荐模板卡
    expect(w.findAll('.ta-template-card')).toHaveLength(2)
    await w.findAll('button').find((b) => b.text().includes('一键启用推荐配置'))!.trigger('click')
    expect(w.findAll('.ta-row-card')).toHaveLength(2)

    // 行内展开编辑（非嵌套弹窗）
    await w.findAll('.ta-row-main')[1]!.trigger('click')
    expect(w.find('.ta-inline-editor').exists()).toBe(true)

    // 点击保存触发 409 冲突
    await w.findAll('button').find((b) => b.text().includes('保存设置'))!.trigger('click')
    await flushPromises()
    expect(w.text()).toContain('云端配置已在其他窗口更新')
    expect(w.text()).toContain('保留我的修改并覆盖')
    expect(w.text()).toContain('使用云端最新配置')

    // 选择「保留我的修改并覆盖」使用最新 remoteRaw 作为 expected 重提交
    await w.findAll('button').find((b) => b.text().includes('保留我的修改并覆盖'))!.trigger('click')
    await flushPromises()
    expect(putSpy).toHaveBeenLastCalledWith(
      `/api/preferences/${TIME_ANCHORS_PREFERENCE_KEY}`,
      expect.objectContaining({ expected: remoteRaw }),
    )
    expect(w.emitted('close')).toBeTruthy()
  })

  it('CalendarView 集成：日/周视图正确渲染，月视图不渲染，day-inspector 元信息轻附注且不混入今日日程', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }],
    })
    const data = useDataStore(pinia)
    const session = useSessionStore(pinia)
    const me = { id: 'wg', name: '娃哥', initial: '哥', color: '#4358d6', role: '管理员' }
    session.accept({ accountId: 'acc-1', member: me, identities: [], createdAt: '2026-12-23T09:00:00+08:00' })
    session.members = [me]
    data.today = '2026-12-23'

    const savedRaw = serializeTimeAnchorsConfig(makeConfig(), '2026-12-23')
    vi.spyOn(http, 'get').mockImplementation(async (url: string) => {
      if (url.includes(TIME_ANCHORS_PREFERENCE_KEY)) {
        return { data: { code: 0, message: 'ok', data: { value: savedRaw }, timestamp: 0 } } as never
      }
      return { data: { code: 0, message: 'ok', data: [], timestamp: 0 } } as never
    })
    vi.spyOn(http, 'put').mockResolvedValue({
      data: { code: 0, message: 'ok', data: null, timestamp: 0 },
    } as never)

    const w = mount(CalendarView, {
      global: { plugins: [pinia, router], stubs: { teleport: true } },
    })
    await flushPromises()

    // 默认周视图：7 列中仅「今天」列展示完整微胶囊（2 个），省略重复 HH:mm 前缀且不左移穿列
    expect(w.get('.view-switch .on').text()).toBe('周')
    const weekPills = w.findAll('.anchor-pill')
    expect(weekPills).toHaveLength(2)
    expect(weekPills[1]!.find('.anchor-pill-time').exists()).toBe(false)
    expect(weekPills[1]!.text()).toContain('下班 DDL')
    expect(weekPills[1]!.attributes('style')).toContain('--anchor-shift-x: 0px')
    expect(w.findAll('.anchor-twilight').length).toBeGreaterThanOrEqual(5)
    expect(w.findAll('.anchor-week-tick').length).toBeGreaterThanOrEqual(8)

    // 切日视图：展示 2 个微胶囊（含 HH:mm）、1 层暮色区、day-inspector 轻附注且不混入今日日程列表
    await w.find('.view-switch button:last-child').trigger('click')
    await flushPromises()
    expect(w.findAll('.anchor-pill')).toHaveLength(2)
    expect(w.findAll('.anchor-pill')[1]!.find('.anchor-pill-time').text()).toBe('22:00')
    expect(w.findAll('.anchor-twilight')).toHaveLength(1)
    expect(w.findAll('.day-inspector-anchor-note')).toHaveLength(2)
    expect(w.findAll('.day-inspector-item')).toHaveLength(0)

    // 点击微胶囊展开 220px WaoPopover，包含长标题省略容器 .anchor-popover-name；点「今天先忽略」立即隐身
    await w.find('.anchor-pill[data-anchor-id="off-work-ddl"]').trigger('click')
    await flushPromises()
    expect(w.find('.anchor-popover-card').exists()).toBe(true)
    expect(w.find('.anchor-popover-name').exists()).toBe(true)
    await w.findAll('.anchor-pop-btn').find((b) => b.text().includes('今天先忽略'))!.trigger('click')
    await flushPromises()
    expect(w.findAll('.anchor-pill')).toHaveLength(1)

    // 切月视图：严格不渲染
    await w.findAll('.view-switch button')[1]!.trigger('click')
    await flushPromises()
    expect(w.findAll('.anchor-pill')).toHaveLength(0)
    expect(w.findAll('.anchor-line')).toHaveLength(0)
  })

  it('设置搜索索引覆盖个人时间锚点关键词，tokens.css 三主题完整定义 --wao-anchor-* 令牌', () => {
    for (const q of ['时间锚点', '下班', 'DDL', '出门时间', '刻度线']) {
      expect(searchSettings(q).some((entry) => entry.id === 'time-anchors')).toBe(true)
    }

    const css = readFileSync(resolve(process.cwd(), 'src/styles/tokens.css'), 'utf8')
    const ddlLineCount = [...css.matchAll(/--wao-anchor-ddl-line:/g)].length
    const nodeLineCount = [...css.matchAll(/--wao-anchor-node-line:/g)].length
    const mintLineCount = [...css.matchAll(/--wao-anchor-mint-line:/g)].length
    const violetLineCount = [...css.matchAll(/--wao-anchor-violet-line:/g)].length
    expect(ddlLineCount).toBe(3)
    expect(nodeLineCount).toBe(3)
    expect(mintLineCount).toBe(3)
    expect(violetLineCount).toBe(3)
  })
})
