import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import type { AuthSession } from '@/api/auth'
import ChatMessageText from '@/components/chat/ChatMessageText.vue'
import SideNav from '@/components/nav/SideNav.vue'
import { useMessageLinks } from '@/composables/messageLinks'
import { useSessionStore } from '@/stores/session'
import { useChatLinkTabs } from '@/stores/chatLinkTabs'
import { chatLinkUrl, feishuLinkIcon } from '@/utils/chatLinks'
import ChatLinkView from '@/views/ChatLinkView.vue'

const entry = { template: '<div />' }
const routes = [
  { path: '/', component: entry },
  { path: '/todo', component: entry, meta: { module: 'todo' } },
  { path: '/notes', component: entry, meta: { module: 'notes' } },
  { path: '/kb/:id', name: 'kb', component: entry, meta: { module: 'knowledge' } },
  { path: '/chat-links/:linkId', name: 'chat-link', component: ChatLinkView },
]

describe('聊天链接', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
    sessionStorage.clear()
    useSessionStore().account = { accountId: 'a', member: { id: 'm' } } as AuthSession
  })
  afterEach(() => vi.unstubAllGlobals())

  it('能点击普通和富文本消息内的安全链接，链接菜单有独立入口', () => {
    const plain = mount(ChatMessageText, { props: { segment: { kind: 'text', text: '查看 https://example.test/docs。' } } })
    expect(plain.get('a').attributes()).toMatchObject({ href: 'https://example.test/docs', target: '_blank', rel: 'noopener noreferrer' })
    expect(plain.get('.im-link-options').attributes('aria-haspopup')).toBe('menu')
    plain.unmount()

    const html = mount(ChatMessageText, { props: { segment: { kind: 'html', html: '<a href="javascript:alert(1)">非法</a><a href="https://example.test">有效</a>' } } })
    expect(html.findAll('a[href]')).toHaveLength(1)
    expect(html.findAll('.im-link-options')).toHaveLength(1)
    html.unmount()
  })

  it('识别 WAO 待办、知识库、小记和飞书文档类型，并保留普通外链浏览方式', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes })
    await router.push('/')
    let actions!: ReturnType<typeof useMessageLinks>
    const view = mount(defineComponent({ setup: () => { actions = useMessageLinks(); return () => h('div') } }), { global: { plugins: [router] } })
    const origin = window.location.origin
    expect(actions.targetFor(`${origin}/api/share/tasks/task1/subs/sub1.md`)).toMatchObject({ kind: 'workspace', path: '/todo?task=task1&sub=sub1', icon: 'ri-checkbox-circle-line' })
    expect(actions.targetFor(`${origin}/kb/kb1?doc=doc1`)).toMatchObject({ path: '/kb/kb1?doc=doc1', icon: 'ri-file-text-line' })
    expect(actions.targetFor(`${origin}/notes?note=doc1`)).toMatchObject({ icon: 'ri-sticky-note-line' })
    expect(actions.targetFor(`${origin}/s/n/share-token`)).toMatchObject({ kind: 'preview', icon: 'ri-file-text-line' })
    expect(feishuLinkIcon(chatLinkUrl('https://company.feishu.cn/wiki/document')!)).toBe('ri-book-2-line')
    expect(feishuLinkIcon(chatLinkUrl('https://company.feishu.cn.invalid/wiki/document')!)).toBeUndefined()
    expect(chatLinkUrl('https://example.test@lookalike.test/')).toBeNull()

    const open = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('waoOpenExternalLink', open)
    const outside = new MouseEvent('click', { cancelable: true })
    actions.activate(outside, 'https://example.test/path')
    expect(outside.defaultPrevented).toBe(true)
    expect(open).toHaveBeenCalledWith('https://example.test/path')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/')
    const document = new MouseEvent('click', { cancelable: true })
    actions.activate(document, 'https://company.feishu.cn/docx/document')
    await flushPromises()
    expect(document.defaultPrevented).toBe(true)
    expect(router.currentRoute.value.name).toBe('chat-link')
    expect(open).toHaveBeenCalledTimes(1)
    const preview = mount(ChatLinkView, { global: { plugins: [router] } })
    expect(preview.get('iframe').attributes()).toMatchObject({ sandbox: 'allow-scripts allow-forms', referrerpolicy: 'no-referrer' })
    await preview.get('.chat-link-header a').trigger('click')
    expect(open).toHaveBeenLastCalledWith('https://company.feishu.cn/docx/document')
    preview.unmount()
    view.unmount()
  })

  it('单独展示侧栏链接的分隔线，其图标随当前账号保存并恢复', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes })
    await router.push('/')
    const store = useChatLinkTabs()
    const key = store.remember({ kind: 'workspace', path: '/notes?note=1', title: '会议记录', icon: 'ri-sticky-note-line' })!
    const view = mount(SideNav, { global: { plugins: [router], stubs: { PaneResizeHandle: true } }, attachTo: document.body })
    expect(view.get('.custom-link-divider').attributes('role')).toBe('separator')
    expect(view.find('.custom-link .ri-sticky-note-line').exists()).toBe(true)
    await view.get('.custom-link-options').trigger('click')
    const star = document.body.querySelector<HTMLButtonElement>('[role="menuitemradio"][aria-label="星标"]')
    expect(star).toBeTruthy()
    star?.click()
    await flushPromises()
    expect(view.find('.custom-link .ri-star-line').exists()).toBe(true)
    await router.push(key)
    await flushPromises()
    expect(view.get('.custom-link .wao-action-icon').classes()).toContain('is-selected')
    expect(view.get('button.item[aria-label="知识库"]').attributes('aria-current')).toBeUndefined()
    await router.push('/todo')
    await flushPromises()
    expect(view.get('.custom-link .wao-action-icon').classes()).toContain('is-unselected')
    expect(view.get('button.item[aria-label="待办"]').attributes('aria-current')).toBe('page')

    const original = useSessionStore().account
    useSessionStore().account = { accountId: 'b', member: { id: 'm2' } } as AuthSession
    await flushPromises()
    expect(view.find('.custom-link-divider').exists()).toBe(false)
    useSessionStore().account = original
    await flushPromises()
    expect(store.links.find(link => link.path === key)?.customIcon).toBe('ri-star-line')
    expect(view.find('.custom-link .ri-star-line').exists()).toBe(true)
    view.unmount()
  })
})
