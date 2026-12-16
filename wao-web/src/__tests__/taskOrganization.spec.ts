import { describe, expect, it } from 'vitest'
import type { Project, Task } from '@/types'
import { decodeTaskFilters, decodeTaskFolders, emptyTaskOrganizationFilter, matchesOrganizedTask, normalizeTaskOrganizationFilter, moveDirectoryRow, taskDirectory } from '@/utils/taskOrganization'
const task = (patch: Partial<Task> = {}): Task => ({ id:'t1', title:'计划', project:'p1', status:'待办', pr:'P1', start:'2026-11-07', due:'2026-11-10', ...patch } as Task)

describe('组合筛选与个人清单组织', () => {
  it('清单、优先级、标签与日期取交集，执行安排或截止日期任一落入范围即可', () => {
    const filter = { ...emptyTaskOrganizationFilter(), projects:['p1'], priorities:['P1'], tags:['工作','沟通'], tagMode:'all' as const, from:'2026-11-06',to:'2026-11-08' }
    expect(matchesOrganizedTask(task(),['工作','沟通'],filter,'2026-11-06')).toBe(true)
    expect(matchesOrganizedTask(task(),['工作'],filter,'2026-11-06')).toBe(false)
    expect(matchesOrganizedTask(task({project:'private'}),['工作','沟通'],filter,'2026-11-06')).toBe(false)
    expect(matchesOrganizedTask(task({start:'2026-11-01'}),['工作','沟通'],filter,'2026-11-06')).toBe(false)
    expect(matchesOrganizedTask(task({start:'',due:'2026-11-08'}),['工作','沟通'],filter,'2026-11-06')).toBe(true)
  })
  it('逾期不包含已完成任务，无标签和无日期可组合；空过滤不改变已放弃范围', () => {
    expect(matchesOrganizedTask(task({due:'2026-11-01',status:'已完成'}),[],{...emptyTaskOrganizationFilter(),date:'overdue'},'2026-11-06')).toBe(false)
    const filter={...emptyTaskOrganizationFilter(),date:'undated' as const,tagMode:'none' as const}
    expect(matchesOrganizedTask(task({start:'',due:''}),[],filter,'2026-11-06')).toBe(true)
    expect(matchesOrganizedTask(task({start:'',due:''}),['工作'],filter,'2026-11-06')).toBe(false)
    expect(matchesOrganizedTask(task({status:'已放弃'}),[],emptyTaskOrganizationFilter(),'2026-11-06')).toBe(true)
    expect(matchesOrganizedTask(task({status:'已放弃'}),['工作'],{...emptyTaskOrganizationFilter(),priorities:['P1'],tags:['工作']},'2026-11-06')).toBe(true)
    expect(matchesOrganizedTask(task({status:'已放弃'}),['工作'],{...emptyTaskOrganizationFilter(),priorities:['P0']},'2026-11-06')).toBe(false)
  })
  it('恢复时过滤损坏字段、非法日期及重复预设，不把不可信 JSON 直接交给界面', () => {
    expect(normalizeTaskOrganizationFilter({projects:['p1','p1',42],from:'2026-02-31',priorities:['P1','P9'],date:'anything',status:'anything'})).toEqual({...emptyTaskOrganizationFilter(),projects:['p1'],priorities:['P1']})
    const rows=decodeTaskFilters(JSON.stringify([{id:'a',name:' 工作 ',filter:{date:'week'}},{id:'a',name:'重复'},{id:42,name:'损坏'}]))
    expect(rows).toHaveLength(1);expect(rows[0]).toMatchObject({name:'工作',filter:{date:'week'}})
    expect(decodeTaskFilters('broken')).toEqual([])
  })
  it('文件夹只投影当前授权清单，失效归属回到根目录且不修改业务项目', () => {
    const projects=[{id:'p1',name:'可见'},{id:'p2',name:'新清单'}] as Project[]
    const settings=decodeTaskFolders(JSON.stringify({folders:[{id:'work',name:'工作'}],assignments:{p1:'work',p2:'deleted',secret:'work'}}))
    const rows=taskDirectory(projects,settings)
    expect(rows.map(row=>[row.key,row.parent])).toEqual([['folder:work',''],['project:p1','work'],['project:p2','']])
    expect(projects).toEqual([{id:'p1',name:'可见'},{id:'p2',name:'新清单'}])
    expect(settings.assignments).toEqual({p1:'work',secret:'work'})
  })
})

it('文件夹和独立清单混排，拖入和拖回根目录后可还原顺序', () => {
  const lists = ['a','b','c'].map(id=>({id,name:id})) as Project[]
  const folder = { id:'f', name:'收纳' }
  let settings = decodeTaskFolders(JSON.stringify({folders:[folder],assignments:{a:'f'}}))
  const rows = () => taskDirectory(lists, settings)
  function move(key:string, target:string, side:'before'|'inside'|'after') {
    settings = decodeTaskFolders(JSON.stringify(moveDirectoryRow(settings, rows(), key, target, side)))
  }
  move('project:b','folder:f','before')
  move('project:c','folder:f','inside')
  move('project:c','project:a','before')
  expect(rows().map(row=>row.key)).toEqual(['project:b','folder:f','project:c','project:a'])
  expect(settings.assignments).toEqual({a:'f',c:'f'})
  expect(moveDirectoryRow(settings,rows(),'folder:f','project:a','after')).toBeUndefined()
  move('project:c','project:b','after')
  expect(rows().map(row=>row.key)).toEqual(['project:b','project:c','folder:f','project:a'])
  expect(settings.assignments).toEqual({a:'f'})
})
