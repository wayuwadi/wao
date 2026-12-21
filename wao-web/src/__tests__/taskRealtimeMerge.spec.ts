import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { seedDataStore } from './helpers/seedDataStore'
import { useSessionStore } from '@/stores/session'
import { useDataStore } from '@/stores/data'
import { fetchProjects, fetchTasks } from '@/api/board'
import type { Task } from '@/types'
vi.mock('@/api/board',async original=>({...await original<typeof import('@/api/board')>(),fetchProjects:vi.fn(),fetchTasks:vi.fn(),apiPutTask:vi.fn(async(_id,task)=>({...task,editVersion:'saved-version'}))}))
beforeEach(()=>{
  vi.useFakeTimers();vi.setSystemTime(new Date('2026-10-29T12:00:00Z'))
  localStorage.clear();setActivePinia(createPinia())
  useSessionStore().accept({accountId:'first',member:{id:'wg',name:'测试',initial:'测',role:'',color:''},identities:[],createdAt:''})
})
afterEach(()=>{useDataStore().$dispose();vi.useRealTimers()})
it('迟到的旧快照不能覆盖已写透子项；之后的新快照无需再等20秒',async()=>{
  const data=seedDataStore(); data.apiLive=true
  const task=data.tasks[0]!;task.subs=[{id:'child',text:'子任务',done:false,pr:'P3'}]
  const old=JSON.parse(JSON.stringify(task)) as Task
  vi.mocked(fetchProjects).mockResolvedValue([...data.projects])
  let resolve!: (tasks:Task[])=>void
  vi.mocked(fetchTasks).mockImplementationOnce(()=>new Promise(done=>{resolve=done}))
  const syncing=data.syncFromServer()
  await vi.advanceTimersByTimeAsync(10)
  data.updateSub(task.id,'child',{pr:'P0'})
  await data.flushTask(task.id)
  resolve([old]);await syncing
  expect(data.subById(task.id,'child')?.pr).toBe('P0')
  await vi.advanceTimersByTimeAsync(10)
  const latest={...task,subs:[{...task.subs[0]!,pr:'P1' as const}]}
  vi.mocked(fetchTasks).mockResolvedValueOnce([latest])
  await data.syncFromServer()
  expect(data.subById(task.id,'child')?.pr).toBe('P1')
})
it('账号切换期间旧请求返回也不能混入另一账号',async()=>{
  const data=seedDataStore();data.apiLive=true
  vi.mocked(fetchProjects).mockResolvedValue([...data.projects])
  let resolve!: (tasks:Task[])=>void
  vi.mocked(fetchTasks).mockImplementationOnce(()=>new Promise(done=>{resolve=done}))
  const old={...data.tasks[0]!,id:'private-old-account'}
  const syncing=data.syncFromServer()
  useSessionStore().accept({accountId:'second',member:{id:'second',name:'另一成员',initial:'测',role:'',color:''},identities:[],createdAt:''})
  data.tasks=[]
  resolve([old]);await syncing
  expect(data.tasks).toHaveLength(0)
})
it('EDIT_GUARD_MS 内无未提交草稿时允许回填纯服务端元字段，不覆盖文本；有草稿时不改动',async()=>{
  const data=seedDataStore();data.apiLive=true
  const task=data.tasks[0]!
  task.title='我的本地文本'
  task.desc='本地描述'
  task.editVersion='ev1'
  task.subtaskVersion='sv1'
  vi.mocked(fetchProjects).mockResolvedValue([...data.projects])
  // 1. 写透后进入 EDIT_GUARD_MS（无未提交草稿、未 persisting）
  data.patchTask(task.id,{title:'我的本地文本'})
  await data.flushTask(task.id)
  expect(task.editVersion).toBe('saved-version')
  // 2. 保护期内远端快照回来（带新 editVersion/subtaskVersion/updatedAt/number 和旧标题）
  vi.mocked(fetchTasks).mockResolvedValueOnce([{
    ...JSON.parse(JSON.stringify(task)),
    title:'服务端旧标题',
    desc:'服务端旧描述',
    editVersion:'ev2',
    subtaskVersion:'sv2',
    updatedAt:'2026-10-29T12:00:05Z',
    number:88,
  }])
  await data.hydrate(['tasks'])
  expect(data.taskById(task.id)?.title).toBe('我的本地文本')
  expect(data.taskById(task.id)?.desc).toBe('本地描述')
  expect(data.taskById(task.id)?.editVersion).toBe('ev2')
  expect(data.taskById(task.id)?.subtaskVersion).toBe('sv2')
  expect(data.taskById(task.id)?.updatedAt).toBe('2026-10-29T12:00:05Z')
  expect(data.taskById(task.id)?.number).toBe(88)
  // 3. 若当前存在未提交草稿，则绝不覆写 editVersion 或文本
  data.patchTask(task.id,{title:'正在输入中的草稿'})
  vi.mocked(fetchTasks).mockResolvedValueOnce([{
    ...JSON.parse(JSON.stringify(task)),
    title:'远端另一版本',
    editVersion:'ev3',
    subtaskVersion:'sv3',
  }])
  await data.hydrate(['tasks'])
  expect(data.taskById(task.id)?.title).toBe('正在输入中的草稿')
  expect(data.taskById(task.id)?.editVersion).toBe('ev2')
})
