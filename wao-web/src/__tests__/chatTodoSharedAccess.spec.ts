import { describe, expect, it } from 'vitest'
import type { Task } from '@/types'
import { personalWorkItems } from '@/utils/personalWorkItems'
import { projectWorkItems } from '@/utils/projectWorkItems'

function makeTask(overrides: Partial<Task>): Task {
  return {
    id: 't1',
    title: '测试待办',
    project: '',
    status: '待办',
    pr: 'P2',
    owner: 'wg',
    createdBy: 'wg',
    parts: [],
    due: '',
    desc: '',
    steps: [],
    subs: [],
    files: [],
    docs: [],
    linkTasks: [],
    comments: [],
    custom: [],
    activity: [],
    ...overrides,
  }
}

describe('聊天共享待办前端可见性（personalWorkItems）', () => {
  it('会话另一方可在个人待办列表看到共享聊天待办及其未指派子项，且非会话第三人与私密待办保持严格隔离', () => {
    const sharedChatTodo = makeTask({
      id: 't-chat-shared',
      title: '群里讨论的待办',
      project: '',
      owner: 'wg',
      createdBy: 'wg',
      sharedMembers: ['wg', 'wd'],
      subs: [
        { id: 's1', text: '未指派子项', done: false },
        { id: 's2', text: '指派给娃哥', done: false, owner: 'wg' },
      ],
    })
    const privatePersonalTodo = makeTask({
      id: 't-private',
      title: '娃哥私密待办',
      project: '',
      owner: 'wg',
      createdBy: 'wg',
    })
    const otherProjectTask = makeTask({
      id: 't-proj',
      title: '娃哥负责的项目任务',
      project: 'p1',
      owner: 'wg',
      createdBy: 'wg',
    })

    const projection = projectWorkItems([sharedChatTodo, privatePersonalTodo, otherProjectTask])

    // 发起人 wg 全部可见
    const wgIds = personalWorkItems(projection.items, projection.refs, 'wg').map((item) => item.id)
    expect(wgIds).toContain('t-chat-shared')
    expect(wgIds).toContain('t-private')
    expect(wgIds).toContain('t-proj')

    // 另一方 wd 可看到共享聊天待办及其未指派子项，但看不到娃哥私密待办与娃哥负责的项目任务
    const wdIds = personalWorkItems(projection.items, projection.refs, 'wd').map((item) => item.id)
    expect(wdIds).toContain('t-chat-shared')
    expect(wdIds).toContain('sub:t-chat-shared:s1')
    expect(wdIds).not.toContain('sub:t-chat-shared:s2')
    expect(wdIds).not.toContain('t-private')
    expect(wdIds).not.toContain('t-proj')

    // 非会话第三人 outsider 一条也看不到
    const outsiderIds = personalWorkItems(projection.items, projection.refs, 'outsider').map((item) => item.id)
    expect(outsiderIds).toEqual([])
  })
})
