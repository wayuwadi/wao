import { describe, expect, it } from 'vitest'
import { taskFollowUpLabel } from '@/utils/taskFollowUp'
import type { Task } from '@/types'
import { defaultTodoView, decodeTodoView, sortTodoTasks, todoTaskGroups, todoTimelinePlacement, timelineScheduleRange, todoViewPreferenceKey } from '@/utils/todoViewSettings'
const task = (id:string, fields:Partial<Task>={}) => ({ id, title:id, pr:'P2', due:'', project:'', status:'待办', ...fields }) as Task
const meta = { tags:(id:string) => id==='tagged' ? ['乙','甲'] : [], list:(t:Task) => t.project || '收集箱', priorityUnset:(id:string) => id==='unset', today:'2026-11-04' }
describe('todo presentation rules',()=>{
  it('按状态分组时合并历史进度，不重写原任务', () => {
    const collected = task('old', { status:'收集中' })
    const running = task('run', { status:'AI 进行中' })
    const groups = todoTaskGroups([running, task('work', {status:'进行中'}), collected, task('new')], 'status', meta)
    expect(groups.map(group => [group.name, group.tasks.length])).toEqual([['未开始', 2], ['进行中', 2]])
    expect([collected.status, running.status]).toEqual(['收集中', 'AI 进行中'])
  })
  it('按真实时刻排序，未知时间始终放最后，并支持反向与稳定相等顺序',()=>{
    const early=task('a',{createdAt:'2026-11-04T09:00:00+08:00'})
    const late=task('b',{createdAt:'2026-11-04T02:00:00Z'})
    const equal=task('c',{createdAt:'2026-11-04T10:00:00'})
    const missing=task('missing')
    expect(sortTodoTasks([late,missing,equal,early],'created','asc',meta).map(t=>t.id)).toEqual(['a','b','c','missing'])
    expect(sortTodoTasks([early,missing,late,equal],'created','desc',meta).map(t=>t.id)).toEqual(['b','c','a','missing'])
    expect(sortTodoTasks([early,late],'modified','desc',meta).map(t=>t.id)).toEqual(['b','a'])
    expect(sortTodoTasks([early,task('edit',{createdAt:'2026-01-01',updatedAt:'2026-11-04T12:00'})],'modified','desc',meta)[0]?.id).toBe('edit')
  })
  it('评论提示按上海自然日判断，识别无评论、历史时间和关闭状态', () => {
    const comment = (time: string) => ({ time, who: '成员', text: '进展' })
    const item = task('a', { comments: [comment('2026-11-29T15:59:59Z'), comment('2026-11-20T11:00')] })
    expect(taskFollowUpLabel(item, '2026-11-30')).toBe('有评论')
    item.comments.push(comment('2026-11-30T00:01:00'))
    expect(taskFollowUpLabel(item, '2026-11-30')).toBe('今天有评论')
    expect(taskFollowUpLabel(task('empty'), '2026-11-30')).toBe('')
    expect(taskFollowUpLabel(task('old', { comments: [comment('刚刚')] }), '2026-11-30')).toBe('有评论')
    item.comments.push(comment('2026-12-01T00:00:00+08:00'))
    expect(taskFollowUpLabel(item, '2026-11-30')).toBe('今天有评论')
    expect(taskFollowUpLabel(item, '2026-12-02')).toBe('有评论')
    for (const closed of [task('done', {status:'已完成'}), task('dropped', {status:'已放弃'}), task('note', {workItemType:'note'})]) {
      expect(taskFollowUpLabel(closed, '2026-11-30')).toBe('')
    }
  })
  it('最久未跟进按最后评论和首次等待时间交错排序，新评论会改变顺序', () => {
    const comment = (time: string) => ({ time, who: '成员', text: '进展' })
    const open = task('open', {comments:[comment('2026-11-20T09:00+08:00')], updatedAt:'2026-11-30T11:00Z'})
    const recent = task('recent', {createdAt:'2026-11-28'})
    const items = [task('done', {status:'已完成'}), recent, task('unknown'), open, task('waiting', {createdAt:'2026-11-10'})]
    const view = decodeTodoView(JSON.stringify({sort:'followUp'}))
    const ids = () => sortTodoTasks(items, view.sort, view.direction, meta).map(item=>item.id)
    expect(ids()).toEqual(['waiting','open','recent','unknown','done'])
    open.comments.push(comment('2026-11-30T02:00Z'))
    expect(ids()).toEqual(['waiting','recent','open','unknown','done'])
  })
  it('P0 到 P3 默认从高到低，未设优先级的子项独立排在末尾',()=>{
    const items=[task('low',{pr:'P3'}),task('unset'),task('high',{pr:'P0'})]
    expect(sortTodoTasks(items,'priority','desc',meta).map(t=>t.id)).toEqual(['high','low','unset'])
    expect(sortTodoTasks(items,'priority','asc',meta).map(t=>t.id)).toEqual(['unset','low','high'])
  })
  it('每个实际标签均可分组，无标签独立展示，日期组不会遗漏过去的执行日期',()=>{
    const tagged=task('tagged'), empty=task('empty')
    const groups=todoTaskGroups([tagged,empty],'tags',meta)
    expect(groups.map(g=>g.name)).toEqual(['甲','乙','无标签'])
    expect(groups.slice(0,2).every(g=>g.tasks[0]===tagged)).toBe(true)
    const past=task('past',{start:'2026-11-01'})
    expect(todoTaskGroups([past,task('overdue',{due:'2026-11-03'})],'time',meta).map(g=>g.id)).toEqual(['overdue','2026-11-01'])
  })
  it('按日期调整排期保留原时分，整天区间的末日跨年按次日零点存储',()=>{
    expect(timelineScheduleRange({startAt:'2026-12-01T09:30',endAt:'2026-12-01T15:45'},'2026-12-10','2026-12-12'))
      .toEqual({startAt:'2026-12-10T09:30',endAt:'2026-12-12T15:45'})
    expect(timelineScheduleRange({startAt:'2026-12-01T09:30',endAt:'2026-12-02T09:30:00'},'2026-12-10','2026-12-10').endAt)
      .toBe('2026-12-11T00:00')
    expect(timelineScheduleRange({},'2026-12-30','2026-12-31'))
      .toEqual({startAt:'2026-12-30T00:00',endAt:'2027-01-01T00:00'})
  })
  it('时间线分别显示执行和截止，截断跨范围区间并排除午夜结束的下一天',()=>{
    const range=task('range',{startAt:'2026-11-03T09:00',endAt:'2026-11-06T00:00',due:'2026-11-07'})
    expect(todoTimelinePlacement(range,'2026-11-04','2026-11-17')).toEqual({execution:{from:1,to:3},deadline:4,undated:false})
    expect(todoTimelinePlacement(task('empty'),'2026-11-04','2026-11-17').undated).toBe(true)
    expect(todoTimelinePlacement(task('old',{due:'2026-10-03'}),'2026-11-04','2026-11-17')).toEqual({execution:null,deadline:null,undated:false})
  })
  it('偏好解码拒绝损坏、原型字段和旧视图，标签键不进入路径且保持稳定',()=>{
    expect(decodeTodoView('{oops')).toEqual(defaultTodoView())
    expect(decodeTodoView('{"layout":"table","sort":"toString","group":"__proto__"}')).toEqual(defaultTodoView())
    const key=todoViewPreferenceKey('tag:设计/计划'.repeat(10))
    expect(key.length).toBeLessThan(64)
    expect(key).not.toContain('/')
    expect(key).toBe(todoViewPreferenceKey('tag:设计/计划'.repeat(10)))
  })
})
