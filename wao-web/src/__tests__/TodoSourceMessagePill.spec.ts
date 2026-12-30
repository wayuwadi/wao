import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import TodoSourceMessagePill from '@/components/todo/TodoSourceMessagePill.vue'
import * as boardApi from '@/api/board'

vi.mock('@/api/board', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/board')>()
  return {
    ...actual,
    fetchTaskSourceMessage: vi.fn(),
  }
})

function makeRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/todo', name: 'todo', component: { template: '<div />' } },
      { path: '/communication', name: 'communication', component: { template: '<div />' } },
    ],
  })
}

describe('TodoSourceMessagePill', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('renders accessible pill and navigates to room + seq on click', async () => {
    vi.mocked(boardApi.fetchTaskSourceMessage).mockResolvedValue({
      accessible: true,
      roomId: 'room-dm-1',
      seq: 42,
      roomTitle: '娃弟',
      snippet: '下午三点前把接口文档发我',
      reason: null,
    })

    const router = makeRouter()
    await router.push('/todo')
    await router.isReady()

    const wrapper = mount(TodoSourceMessagePill, {
      props: { taskId: 'task-1' },
      global: { plugins: [router] },
    })
    await flushPromises()

    expect(boardApi.fetchTaskSourceMessage).toHaveBeenCalledWith('task-1')
    const button = wrapper.find('button.todo-source-pill.is-accessible')
    expect(button.exists()).toBe(true)
    expect(button.text()).toContain('来自「')
    expect(button.text()).toContain('娃弟')
    expect(button.text()).toContain('跳回上下文')
    expect(button.attributes('title')).toContain('下午三点前把接口文档发我')

    await button.trigger('click')
    await flushPromises()

    expect(wrapper.emitted('navigate')).toHaveLength(1)
    expect(router.currentRoute.value.name).toBe('communication')
    expect(router.currentRoute.value.query).toEqual({ room: 'room-dm-1', message: '42' })
  })

  it('renders muted non-clickable notice when no_access without leaking details', async () => {
    vi.mocked(boardApi.fetchTaskSourceMessage).mockResolvedValue({
      accessible: false,
      roomId: null,
      seq: null,
      roomTitle: null,
      snippet: null,
      reason: 'no_access',
    })

    const router = makeRouter()
    await router.push('/todo')
    await router.isReady()

    const wrapper = mount(TodoSourceMessagePill, {
      props: { taskId: 'task-no-access' },
      global: { plugins: [router] },
    })
    await flushPromises()

    expect(wrapper.find('button.todo-source-pill').exists()).toBe(false)
    const note = wrapper.find('span.todo-source-pill.is-muted')
    expect(note.exists()).toBe(true)
    expect(note.text()).toContain('当前无权查看原会话')
  })

  it('renders muted recalled notice when source message was recalled', async () => {
    vi.mocked(boardApi.fetchTaskSourceMessage).mockResolvedValue({
      accessible: false,
      roomId: null,
      seq: null,
      roomTitle: null,
      snippet: null,
      reason: 'recalled',
    })

    const router = makeRouter()
    await router.push('/todo')
    await router.isReady()

    const wrapper = mount(TodoSourceMessagePill, {
      props: { taskId: 'task-recalled' },
      global: { plugins: [router] },
    })
    await flushPromises()

    const note = wrapper.find('span.todo-source-pill.is-muted')
    expect(note.exists()).toBe(true)
    expect(note.text()).toContain('原聊天消息已撤回')
  })

  it('renders muted deleted notice when source message was soft-deleted', async () => {
    vi.mocked(boardApi.fetchTaskSourceMessage).mockResolvedValue({
      accessible: false,
      roomId: null,
      seq: null,
      roomTitle: null,
      snippet: null,
      reason: 'deleted',
    })

    const router = makeRouter()
    await router.push('/todo')
    await router.isReady()

    const wrapper = mount(TodoSourceMessagePill, {
      props: { taskId: 'task-deleted' },
      global: { plugins: [router] },
    })
    await flushPromises()

    expect(wrapper.find('button.todo-source-pill').exists()).toBe(false)
    const note = wrapper.find('span.todo-source-pill.is-muted')
    expect(note.exists()).toBe(true)
    expect(note.text()).toBe('原聊天消息已删除 · 暂不可跳转')
    expect(note.attributes('title')).toBe('原聊天消息已删除，暂不可跳转')
  })

  it('renders nothing when task has no source message conversion', async () => {
    vi.mocked(boardApi.fetchTaskSourceMessage).mockResolvedValue(null)

    const router = makeRouter()
    await router.push('/todo')
    await router.isReady()

    const wrapper = mount(TodoSourceMessagePill, {
      props: { taskId: 'task-plain' },
      global: { plugins: [router] },
    })
    await flushPromises()

    expect(wrapper.find('.todo-source-pill-row').exists()).toBe(false)
  })
})
