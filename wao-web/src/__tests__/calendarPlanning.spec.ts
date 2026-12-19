import { describe, expect, it } from 'vitest'
import {
  layoutTimelineEvents,
  scheduleAtTime,
  scheduleSummary,
  timeLanes,
  timelineEventBoxStyle,
  validateSchedule,
} from '@/utils/calendarPlanning'

describe('日历排期边界', () => {
  it('未排期任务拖入时间格默认一小时，午夜正确跨日而不生成24:00', () => {
    expect(scheduleAtTime({}, '2026-12-31', 23 * 60 + 30)).toEqual({ start: '2026-12-31', startAt: '2026-12-31T23:30', endAt: '2027-01-01T00:30', schedulePeriod: null })
  })
  it('已有跨日任务拖动保留持续长度，续段拖动保留相对偏移', () => {
    const task = { startAt: '2026-11-06T23:00', endAt: '2026-11-07T02:30' }
    expect(scheduleAtTime(task, '2026-11-08', 9 * 60).endAt).toBe('2026-11-08T12:30')
    expect(scheduleAtTime(task, '2026-11-08', 9 * 60, '2026-11-07')).toMatchObject({ startAt: '2026-11-08T08:00', endAt: '2026-11-08T11:30' })
  })
  it('拒绝无效日期与倒置区间，接受全天和清除安排', () => {
    expect(() => scheduleAtTime({}, '2026-02-30', 0)).toThrow()
    expect(validateSchedule({ start: '2026-02-30' })).toBeTruthy()
    expect(validateSchedule({ startAt: '2026-11-06T24:00', endAt: '2026-11-07T01:00' })).toBeTruthy()
    expect(validateSchedule({ startAt: '2026-11-06T12:00', endAt: '2026-11-06T11:00' })).toBeTruthy()
    expect(validateSchedule({ start: '2026-11-06', startAt: '2026-11-07T12:00', endAt: '2026-11-07T13:00' })).toBeTruthy()
    expect(validateSchedule({ startAt: '2026-11-06T12:00', endAt: '2026-11-06T12:00:00' })).toBeTruthy()
    expect(validateSchedule({ start: '2026-11-06' })).toBe('')
    expect(validateSchedule({ start: '', startAt: null, endAt: null })).toBe('')
  })
  it('跨日提示包含结束日期，全天与未排期分开', () => {
    expect(scheduleSummary({ startAt: '2026-11-06T23:00', endAt: '2026-11-07T02:30' })).toContain('2026-11-07 02:30')
    expect(scheduleSummary({ start: '2026-11-06' })).toContain('全天')
    expect(scheduleSummary({})).toBe('未安排执行时间')
  })
  it('直接与传递重叠任务分列，相邻时间复用列', () => {
    const a = { time: '09:00', endTime: '10:00' }, b = { time: '09:30', endTime: '10:30' }, c = { time: '10:00', endTime: '11:00' }, d = { time: '12:00', endTime: '13:00' }
    const lanes = timeLanes([a, b, c, d])
    expect(lanes.get(a)).toEqual({ lane: 0, count: 2 })
    expect(lanes.get(b)).toEqual({ lane: 1, count: 2 })
    expect(lanes.get(c)).toEqual({ lane: 0, count: 2 })
    expect(lanes.get(d)).toEqual({ lane: 0, count: 1 })
  })
})

describe('苹果日历风时间轴层叠布局 layoutTimelineEvents', () => {
  it('不重叠日程铺满列宽且 stackDepth 为 0', () => {
    const a = { time: '09:00', endTime: '10:00' }
    const b = { time: '11:00', endTime: '12:00' }
    const layout = layoutTimelineEvents([a, b])
    expect(layout.get(a)).toMatchObject({ col: 0, colCount: 1, stackDepth: 0, leftPct: 0, widthPct: 100, leftOffsetPx: 0, zIndex: 3 })
    expect(layout.get(b)).toMatchObject({ col: 0, colCount: 1, stackDepth: 0, leftPct: 0, widthPct: 100, leftOffsetPx: 0, zIndex: 3 })
  })

  it('错开开始时间的 2 层重叠采用向右缩进层叠，早开始保留整宽，后开始递增 zIndex', () => {
    const early = { time: '10:00', endTime: '14:00' }
    const late = { time: '11:00', endTime: '13:00' }
    const layout = layoutTimelineEvents([early, late])
    expect(layout.get(early)).toMatchObject({ col: 0, colCount: 1, stackDepth: 0, widthPct: 100, leftOffsetPx: 0, zIndex: 3 })
    expect(layout.get(late)).toMatchObject({ col: 0, colCount: 1, stackDepth: 1, widthPct: 100, leftOffsetPx: 8, zIndex: 4 })

    const lateBox = timelineEventBoxStyle(layout.get(late)!)
    expect(lateBox.left).toContain('min(8px, 42%)')
    expect(lateBox.width).toContain('min(8px, 42%)')
  })

  it('3 到 6 层连续叠压逐级递增 zIndex，且触发最大缩进保护避免挤扁右侧', () => {
    const events = [
      { time: '10:00', endTime: '16:00' },
      { time: '10:30', endTime: '16:00' },
      { time: '11:00', endTime: '16:00' },
      { time: '11:30', endTime: '16:00' },
      { time: '12:00', endTime: '16:00' },
      { time: '12:30', endTime: '16:00' },
    ]
    const layout = layoutTimelineEvents(events)
    expect(events.map((e) => layout.get(e)!.stackDepth)).toEqual([0, 1, 2, 3, 4, 5])
    expect(events.map((e) => layout.get(e)!.leftOffsetPx)).toEqual([0, 8, 16, 24, 32, 32])
    expect(events.map((e) => layout.get(e)!.zIndex)).toEqual([3, 4, 5, 6, 7, 8])
  })

  it('同一时间点或差值 < 30 分钟（如 15 分钟）的并发日程自动并排不遮挡标题，>= 30 分钟进入层叠', () => {
    const a = { time: '11:15', endTime: '13:30' }
    const b = { time: '11:30', endTime: '13:30' }
    const c = { time: '11:44', endTime: '12:30' }
    // 11:15 与 11:30 相差 15 分钟：苹果日历风格并排 2 列，标题互不截断
    const pair = layoutTimelineEvents([a, b])
    expect(pair.get(a)).toMatchObject({ col: 0, colCount: 2, stackDepth: 0, leftPct: 0, widthPct: 50, leftOffsetPx: 0 })
    expect(pair.get(b)).toMatchObject({ col: 1, colCount: 2, stackDepth: 0, leftPct: 50, widthPct: 50, leftOffsetPx: 0 })

    // 三个均在 30 分钟安全区内：并排 3 列
    const trio = layoutTimelineEvents([a, b, c])
    expect(trio.get(a)!.colCount).toBe(3)
    expect(trio.get(b)!.colCount).toBe(3)
    expect(trio.get(c)).toMatchObject({ col: 2, colCount: 3, stackDepth: 0, leftOffsetPx: 0 })

    // 相差恰好 30 分钟：上层不遮挡下层标题行，安全进入层叠
    const d = { time: '11:45', endTime: '13:00' }
    const staggered = layoutTimelineEvents([a, d])
    expect(staggered.get(a)).toMatchObject({ col: 0, colCount: 1, stackDepth: 0, leftOffsetPx: 0 })
    expect(staggered.get(d)).toMatchObject({ col: 0, colCount: 1, stackDepth: 1, leftOffsetPx: 8 })
  })

  it('所有已有列均处于标题安全区内时自动扩展新列并排，杜绝截断下层标题', () => {
    const a = { time: '11:00', endTime: '14:00' }
    const b = { time: '11:15', endTime: '14:00' }
    const c = { time: '11:30', endTime: '14:00' } // 距 11:00 差 30 分钟，安全叠入列 0
    const d = { time: '11:35', endTime: '14:00' } // 距列 0 的 11:30 仅 5 分钟、距列 1 的 11:15 仅 20 分钟，自动新开列 2
    const layout = layoutTimelineEvents([a, b, c, d])
    expect(layout.get(a)).toMatchObject({ col: 0, colCount: 3, stackDepth: 0 })
    expect(layout.get(b)).toMatchObject({ col: 1, colCount: 3, stackDepth: 0 })
    expect(layout.get(c)).toMatchObject({ col: 0, colCount: 3, stackDepth: 1 })
    expect(layout.get(d)).toMatchObject({ col: 2, colCount: 3, stackDepth: 0 })
  })

  it('长日程包裹多个不互相重叠的短日程时，短日程稳定保持 depth=1 而不累积右移', () => {
    const longEvent = { time: '09:00', endTime: '17:00' }
    const s1 = { time: '10:00', endTime: '11:00' }
    const s2 = { time: '13:00', endTime: '14:00' }
    const s3 = { time: '15:00', endTime: '16:00' }
    const layout = layoutTimelineEvents([longEvent, s1, s2, s3])
    expect(layout.get(longEvent)).toMatchObject({ stackDepth: 0, leftOffsetPx: 0, zIndex: 3 })
    expect(layout.get(s1)).toMatchObject({ stackDepth: 1, leftOffsetPx: 8, zIndex: 4 })
    expect(layout.get(s2)).toMatchObject({ stackDepth: 1, leftOffsetPx: 8, zIndex: 4 })
    expect(layout.get(s3)).toMatchObject({ stackDepth: 1, leftOffsetPx: 8, zIndex: 4 })
  })

  it('真实复杂场景（12月19日 7 条密集重叠日程）：11:00/11:15 与 15:00/15:15 均并排不截字，整体清爽双列层叠', () => {
    const e1 = { time: '11:00', endTime: '20:00' }
    const e2 = { time: '11:15', endTime: '19:15' }
    const e3 = { time: '12:00', endTime: '15:30' }
    const e4 = { time: '12:45', endTime: '13:00' }
    const e5 = { time: '14:00', endTime: '20:00' }
    const e6 = { time: '15:00', endTime: '21:00' }
    const e7 = { time: '15:15', endTime: '19:00' }
    const layout = layoutTimelineEvents([e1, e2, e3, e4, e5, e6, e7])

    // 11:00 与 11:15 并排占两列
    expect(layout.get(e1)).toMatchObject({ col: 0, colCount: 2, stackDepth: 0, leftOffsetPx: 0 })
    expect(layout.get(e2)).toMatchObject({ col: 1, colCount: 2, stackDepth: 0, leftOffsetPx: 0 })
    // 12:00 与 12:45 分别安全层叠在左、右列
    expect(layout.get(e3)).toMatchObject({ col: 0, colCount: 2, stackDepth: 1, leftOffsetPx: 8 })
    expect(layout.get(e4)).toMatchObject({ col: 1, colCount: 2, stackDepth: 1, leftOffsetPx: 8 })
    // 14:00 时 12:45 已结束，安全层叠在右列 depth=1
    expect(layout.get(e5)).toMatchObject({ col: 1, colCount: 2, stackDepth: 1, leftOffsetPx: 8 })
    // 15:00 与 15:15 差 15 分钟，分别落入左列与右列 depth=2，互不遮挡标题
    expect(layout.get(e6)).toMatchObject({ col: 0, colCount: 2, stackDepth: 2, leftOffsetPx: 16 })
    expect(layout.get(e7)).toMatchObject({ col: 1, colCount: 2, stackDepth: 2, leftOffsetPx: 16 })
  })

  it('混合场景：长日程之上出现同起并发子波次时，子波次在缩进区内并排，更晚日程继续叠压其上', () => {
    const backdrop = { time: '09:00', endTime: '17:00' }
    const subA = { time: '11:00', endTime: '12:00' }
    const subB = { time: '11:00', endTime: '12:00' }
    const later = { time: '11:30', endTime: '12:30' }
    const layout = layoutTimelineEvents([backdrop, subA, subB, later])

    expect(layout.get(backdrop)).toMatchObject({ col: 0, colCount: 1, stackDepth: 0, leftOffsetPx: 0, zIndex: 3 })
    expect(layout.get(subA)).toMatchObject({ col: 0, colCount: 2, stackDepth: 1, leftOffsetPx: 8, indentMode: 'cluster', zIndex: 4 })
    expect(layout.get(subB)).toMatchObject({ col: 1, colCount: 2, stackDepth: 1, leftOffsetPx: 8, indentMode: 'cluster', zIndex: 4 })
    expect(layout.get(later)).toMatchObject({ stackDepth: 2, leftOffsetPx: 16, zIndex: 5 })

    const subBBox = timelineEventBoxStyle(layout.get(subB)!)
    expect(subBBox.left).toContain('min(8px, 42%)')
    expect(subBBox.width).toContain('/ 2')
  })
})
