import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { nextTick, reactive } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import ChatView from '@/views/ChatView.vue'
import PetWorldView from '@/views/PetWorldView.vue'
import { useSessionStore } from '@/stores/session'
import {
  editSharedChatMessage,
  fetchSharedChatMessages,
  markSharedChatRead,
  sendSharedChatMessage,
  toggleSharedChatReaction,
  type SharedChatMessage,
} from '@/api/chat'

vi.mock('@/api/chat', () => ({
  editSharedChatMessage: vi.fn(),
  fetchSharedChatMessages: vi.fn(),
  markSharedChatRead: vi.fn(),
  sendSharedChatMessage: vi.fn(),
  toggleSharedChatReaction: vi.fn(),
  uploadSharedChatFile: vi.fn(),
  uploadSharedChatImage: vi.fn(),
}))

const petScene = vi.hoisted(() => ({ render: vi.fn(), dispose: vi.fn(), create: vi.fn() }))
vi.mock('@/features/pet-world/scene', () => ({ createWorldScene: petScene.create }))

const sampleMessage: SharedChatMessage = {
  id: 'msg-e32-1',
  author: { id: 'm1', name: '娃哥', initial: '娃', color: '#4358d6', role: '管理员' },
  content: '晚间自进化 E32 测试消息',
  source: 'WAO',
  deleted: false,
  read: true,
  readCount: 2,
  feishuReadCount: 0,
  reactions: [],
  feishuStatus: 'LOCAL',
  createdAt: '2026-12-31T19:00:00+08:00',
}

let wrappers: VueWrapper[] = []

async function mountChatView(authorId = 'm1') {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { template: '<div />' } },
      { path: '/kb/:id', component: { template: '<div />' } },
    ],
  })
  await router.push('/')
  await router.isReady()
  useSessionStore().$patch({
    account: { member: { ...sampleMessage.author, id: authorId } },
  } as never)
  const wrapper = mount(ChatView, {
    attachTo: document.body,
    global: {
      plugins: [router],
      stubs: {
        MarkdownEditor: {
          props: ['modelValue'],
          emits: ['update:modelValue'],
          template:
            '<textarea class="markdown-editor-stub" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)"></textarea>',
        },
      },
    },
  })
  Object.defineProperties(wrapper.get('.message-stream').element, {
    clientHeight: { value: 400, configurable: true },
    scrollHeight: { value: 400, configurable: true },
  })
  wrappers.push(wrapper)
  await flushPromises()
  return wrapper
}

describe('E32 公共聊天与桌宠小世界去 Eyebrow 减噪与键盘收口', () => {
  beforeEach(() => {
    vi.useRealTimers()
    vi.clearAllMocks()
    localStorage.clear()
    setActivePinia(createPinia())
    vi.mocked(fetchSharedChatMessages).mockResolvedValue([sampleMessage])
    vi.mocked(markSharedChatRead).mockResolvedValue(undefined)
    vi.mocked(sendSharedChatMessage).mockResolvedValue(sampleMessage)
    vi.mocked(toggleSharedChatReaction).mockResolvedValue(sampleMessage)
    vi.mocked(editSharedChatMessage).mockResolvedValue(sampleMessage)
    petScene.render.mockClear()
    petScene.dispose.mockClear()
    petScene.create.mockReset().mockResolvedValue(petScene)
  })

  afterEach(() => {
    while (wrappers.length) wrappers.pop()!.unmount()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('ChatView 移除公共空间 eyebrow、副说明与常态草稿自嗨提示，同时保留真实存储与发送失败告警', async () => {
    const wrapper = await mountChatView()

    expect(wrapper.find('.eyebrow').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('公共空间')
    expect(wrapper.text()).not.toContain('和团队聊一聊，任务、图片和想法都能在这里分享')
    expect(wrapper.get('.chat-header h1').text()).toContain('聊天')

    // 输入草稿时不展示常态“草稿已保存在本机”技术自嗨提示
    await wrapper.get('textarea').setValue('一条正在输入的草稿')
    await nextTick()
    expect(wrapper.text()).not.toContain('草稿已保存在本机')

    // 真实发送失败告警必须保留
    vi.mocked(sendSharedChatMessage).mockRejectedValueOnce(new Error('服务暂时不可用'))
    await wrapper.get('form.composer').trigger('submit')
    await flushPromises()
    expect(wrapper.text()).toContain('服务暂时不可用')

    // 真实存储失败告警与重试按钮必须保留
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota')
    })
    await wrapper.get('textarea').setValue('触发存储告警')
    await nextTick()
    expect(wrapper.find('[data-testid="retry-chat-storage"]').exists()).toBe(true)
    setItemSpy.mockRestore()
  })

  it('ChatView 弹层与编辑态支持 Esc 顺畅收起，卸载时移除全局监听', async () => {
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    const wrapper = await mountChatView('m1')

    // 1. 表情弹层 Esc 收起
    await wrapper.get('.emoji-wrap .emoji-button').trigger('click')
    expect(wrapper.find('.emoji-menu').exists()).toBe(true)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(wrapper.find('.emoji-menu').exists()).toBe(false)

    // 2. 消息表情回复弹层 Esc 收起
    await wrapper.get('.reaction-picker-wrap > button').trigger('click')
    expect(wrapper.find('.reaction-picker').exists()).toBe(true)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(wrapper.find('.reaction-picker').exists()).toBe(false)

    // 3. 消息编辑态 Esc 收起
    await wrapper.get('.message-actions > button').trigger('click')
    expect(wrapper.find('.message-edit').exists()).toBe(true)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(wrapper.find('.message-edit').exists()).toBe(false)

    // 4. 引用条 Esc 收起
    const actionButtons = wrapper.findAll('.message-actions > button')
    await actionButtons[1]!.trigger('click')
    expect(wrapper.find('.replying').exists()).toBe(true)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(wrapper.find('.replying').exists()).toBe(false)

    wrapper.unmount()
    wrappers.pop()
    expect(removeSpy).toHaveBeenCalledWith('keydown', expect.any(Function))
  })

  it('PetWorldView 移除单人原型 eyebrow、副标题与底部工程长说明，并支持 Esc 退出聚焦且卸载清理监听', async () => {
    vi.useFakeTimers()
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) =>
      setTimeout(() => cb(performance.now()), 16),
    )
    vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id))
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    const session = reactive({ userId: 'pet-e32-member' })
    useSessionStore().$patch({ account: { member: { ...sampleMessage.author, id: session.userId } } } as never)

    const wrapper = mount(PetWorldView, { attachTo: document.body })
    wrappers.push(wrapper)
    await flushPromises()
    await vi.advanceTimersByTimeAsync(16)

    expect(wrapper.find('.eyebrow').exists()).toBe(false)
    expect(wrapper.find('.world-note').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('单人原型')
    expect(wrapper.text()).not.toContain('张三丰的小世界')
    expect(wrapper.text()).not.toContain('山间有清风，心中有天地')
    expect(wrapper.text()).not.toContain('第一处落脚点')
    expect(wrapper.text()).not.toContain('当前位置仅保存在本浏览器')
    expect(wrapper.get('.world-heading h1').text()).toBe('松风庭院')

    // 聚焦后按 Esc 顺畅退出聚焦并停止移动
    const host = wrapper.get('.world-canvas')
    await host.trigger('focus')
    expect(wrapper.find('.focus-hint').exists()).toBe(false)
    await host.trigger('keydown', { key: 'Escape' })
    await nextTick()
    expect(wrapper.find('.focus-hint').exists()).toBe(true)

    wrapper.unmount()
    wrappers.pop()
    expect(removeSpy).toHaveBeenCalledWith('keydown', expect.any(Function))
    expect(petScene.dispose).toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('两页源码严守零 backdrop-filter 与单焦点品牌蓝主按钮红线', () => {
    const chatSfc = readFileSync(resolve(import.meta.dirname, '../views/ChatView.vue'), 'utf8')
    const petSfc = readFileSync(resolve(import.meta.dirname, '../views/PetWorldView.vue'), 'utf8')

    expect(chatSfc).not.toMatch(/backdrop-filter/i)
    expect(petSfc).not.toMatch(/backdrop-filter/i)

    const chatPrimaryBgs = chatSfc.match(/background:\s*var\(--wao-primary\)/g) ?? []
    const petPrimaryBgs = petSfc.match(/background:\s*var\(--wao-primary\)/g) ?? []
    expect(chatPrimaryBgs).toHaveLength(1)
    expect(petPrimaryBgs).toHaveLength(1)
  })
})
