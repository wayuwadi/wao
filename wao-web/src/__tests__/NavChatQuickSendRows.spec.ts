import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import * as im from '@/api/conversations'
import type { AuthSession } from '@/api/auth'
import SideNav from '@/components/nav/SideNav.vue'
import { useConversations } from '@/stores/conversations'
import { useSessionStore } from '@/stores/session'
import { clearToasts } from '@/composables/toast'

vi.mock('@/components/WaoLogo.vue', () => ({ default: { template: '<span />' } }))
vi.mock('@/api/system', () => ({ fetchExternalAppRegistry: vi.fn().mockResolvedValue({ apps: [] }) }))

const source = readFileSync(resolve(process.cwd(), 'src/components/nav/NavChatPreviewPopover.vue'), 'utf8')
const css = source.slice(source.indexOf('<style scoped>')).replace(/\/\*[\s\S]*?\*\//g, '')
function cssDeclarations(selector: string) {
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, selectors]) => selectors!.split(',').some(item => item.trim() === selector))
    .map(([, , body]) => body!)
    .join(';')
}

const room = (o: Partial<im.Room>): im.Room => ({
  ownerId: 'x', lastSeq: 3, joinedSeq: 0, readSeq: 3, pinned: false, muted: false, unread: 0, preview: '好的',
  updatedAt: '2026-12-23T01:00:00Z', direct: false, id: 'r', title: 'r', ...o,
}) as im.Room

function seed() {
  const session = useSessionStore()
  session.account = { accountId: 'acc-1', member: { id: 'me', name: '我' } } as AuthSession
  const store = useConversations()
  store.ready = true
  store.state = {
    rooms: [
      room({ id: 'r-wadi', direct: true, title: '娃弟', updatedAt: '2026-12-23T01:05:00Z' }),
      room({ id: 'r-notify', title: '消息通知群', updatedAt: '2026-12-23T01:04:00Z', avatarText: '消息', avatarColor: '#ef9810' }),
      room({ id: 'r-accept', direct: true, title: '项目设置成员验收（临时验收账号）', updatedAt: '2026-12-23T01:03:00Z' }),
      room({ id: 'r-wao', title: 'WAO 研发群', updatedAt: '2026-12-23T01:02:00Z', avatarText: 'WAO', avatarColor: '#4989ff' }),
      room({ id: 'r-proj', roomKind: 'project', title: '项目验收群', updatedAt: '2026-12-23T01:01:00Z' }),
    ],
    people: [
      { roomId: 'r-wadi', memberId: 'me', name: '我', joinedSeq: 0, readSeq: 3 },
      { roomId: 'r-wadi', memberId: 'wadi', name: '娃弟', joinedSeq: 0, readSeq: 3 },
      { roomId: 'r-accept', memberId: 'me', name: '我', joinedSeq: 0, readSeq: 3 },
      { roomId: 'r-accept', memberId: 'acc', name: '项目设置成员验收（临时验收账号）', joinedSeq: 0, readSeq: 3 },
    ],
    calls: [],
  } as never
  vi.spyOn(im, 'inbox').mockImplementation(async () => store.state)
}

describe('快捷发送 · 最近会话弹层行结构', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    localStorage.clear()
    sessionStorage.clear()
    clearToasts()
    setActivePinia(createPinia())
    window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  async function openQuickSend() {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: { template: '<div />' }, meta: { module: 'home' } },
        { path: '/todo', component: { template: '<div />' }, meta: { module: 'todo' } },
        { path: '/communication', component: { template: '<div />' }, meta: { module: 'communication' } },
      ],
    })
    await router.push('/todo')
    seed()
    const wrapper = mount(SideNav, { global: { plugins: [router] } })
    await wrapper.get('[aria-label^="消息"]').trigger('mouseenter')
    await vi.advanceTimersByTimeAsync(160)
    await flushPromises()
    const dialog = document.body.querySelector<HTMLElement>('[aria-label="最近会话与快捷发送"]')!
    return { wrapper, dialog }
  }
  const rowOf = (dialog: HTMLElement, name: string) =>
    [...dialog.querySelectorAll<HTMLElement>('.nav-chat-room')].find(row => row.querySelector('.nav-chat-room-name')?.textContent === name)!

  it('快捷发送行右侧操作区仅保留「写消息」「收起」，彻底移除「提醒喝水」并过滤 muted/completed 会话', async () => {
    const { wrapper, dialog } = await openQuickSend()
    const rows = [...dialog.querySelectorAll<HTMLElement>('.nav-chat-room')]
    expect(rows).toHaveLength(5)
    expect(dialog.querySelectorAll('.nav-chat-water')).toHaveLength(0)
    expect(dialog.textContent).not.toContain('提醒喝水')
    const tools = rowOf(dialog, '娃弟').querySelector('.nav-chat-room-tools')!
    expect([...tools.querySelectorAll('button')].map(button => button.textContent!.trim())).toEqual(['收起'])
    expect([...rowOf(dialog, '消息通知群').querySelectorAll('.nav-chat-room-tools button')].map(button => button.textContent!.trim())).toEqual(['写消息'])
    wrapper.unmount()
  })

  it('已屏蔽（muted）与已完成（completed）的群聊/会话不再出现在快捷发送列表，自我对话正确显示姓名与「我」徽标', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: { template: '<div />' }, meta: { module: 'home' } },
        { path: '/todo', component: { template: '<div />' }, meta: { module: 'todo' } },
        { path: '/communication', component: { template: '<div />' }, meta: { module: 'communication' } },
      ],
    })
    await router.push('/todo')
    seed()
    const session = useSessionStore()
    session.account = { accountId: 'acc-1', member: { id: 'me', name: '娃哥' } } as AuthSession
    const store = useConversations()
    store.state.rooms.find(r => r.id === 'r-notify')!.muted = true
    store.state.rooms.find(r => r.id === 'r-accept')!.completed = true
    store.state.rooms.push(
      room({ id: 'r-self', direct: true, isSelfChat: true, title: '', updatedAt: '2026-12-23T01:06:00Z' }),
    )
    store.state.people.push({ roomId: 'r-self', memberId: 'me', name: '娃哥', joinedSeq: 0, readSeq: 3 })
    const wrapper = mount(SideNav, { global: { plugins: [router] } })
    await wrapper.get('[aria-label^="消息"]').trigger('mouseenter')
    await vi.advanceTimersByTimeAsync(160)
    await flushPromises()
    const dialog = document.body.querySelector<HTMLElement>('[aria-label="最近会话与快捷发送"]')!
    const names = [...dialog.querySelectorAll('.nav-chat-room-name')].map(el => el.textContent!.trim())
    expect(names).toEqual(['娃哥', '娃弟', 'WAO 研发群', '项目验收群'])
    expect(names).not.toContain('消息通知群')
    expect(names).not.toContain('项目设置成员验收（临时验收账号）')
    const selfRow = rowOf(dialog, '娃哥')
    expect(selfRow.querySelector('.nav-chat-self-badge')?.textContent?.trim()).toBe('我')
    expect(selfRow.querySelector('.nav-chat-avatar')?.textContent?.trim()).toBe('娃')
    expect(dialog.querySelectorAll('.nav-chat-water')).toHaveLength(0)
    wrapper.unmount()
  })

  it('文字头像规则统一：群两字取首字、英文取大写首字母，圆形里始终单行文字', async () => {
    const { wrapper, dialog } = await openQuickSend()
    const monogram = (name: string) => rowOf(dialog, name).querySelector('.nav-chat-avatar')!.textContent!.trim()
    expect(monogram('消息通知群')).toBe('消')
    expect(monogram('WAO 研发群')).toBe('WA')
    expect(monogram('娃弟')).toBe('娃')
    expect(monogram('项目设置成员验收（临时验收账号）')).toBe('项')
    for (const row of dialog.querySelectorAll('.nav-chat-room')) {
      expect(row.querySelector('.nav-chat-avatar')!.textContent).not.toMatch(/\s/)
    }
    expect(rowOf(dialog, '项目验收群').querySelector('.nav-chat-avatar .ri-group-fill')).not.toBeNull()
    wrapper.unmount()
  })

  it('展开的快捷回复卡：「进入会话」是带图标的次级按钮，位于图标组与「发送」之间', async () => {
    const { wrapper, dialog } = await openQuickSend()
    const foot = dialog.querySelector('.nav-chat-reply-foot')!
    const children = [...foot.children]
    const link = foot.querySelector('.nav-chat-link')!
    const send = foot.querySelector('.nav-chat-send')!
    expect(link.textContent!.trim()).toBe('进入会话')
    expect(link.querySelector('i.ri-arrow-right-up-line')).not.toBeNull()
    expect(children.indexOf(link)).toBeGreaterThan(children.findIndex(el => el.classList.contains('nav-chat-attach')))
    expect(children.indexOf(link)).toBeLessThan(children.indexOf(send))
    expect(send.textContent!.trim()).toBe('发送')
    wrapper.unmount()
  })

  it('样式约束：标题可收缩省略，右侧操作区与按钮不收缩，点击热区 ≥32px，具备悬停/聚焦/按下态', () => {
    expect(cssDeclarations('.nav-chat-room-name')).toMatch(/min-width:\s*0/)
    expect(cssDeclarations('.nav-chat-room-name')).toMatch(/text-overflow:\s*ellipsis/)
    expect(cssDeclarations('.nav-chat-room-name')).toMatch(/white-space:\s*nowrap/)
    expect(cssDeclarations('.nav-chat-room-trigger')).toMatch(/min-width:\s*0/)
    expect(cssDeclarations('.nav-chat-room-tools')).toMatch(/flex-shrink:\s*0/)
    for (const selector of ['.nav-chat-tool', '.nav-chat-link', '.nav-chat-send']) {
      const body = cssDeclarations(selector)
      expect(body, selector).toMatch(/min-height:\s*32px/)
      expect(body, selector).toMatch(/white-space:\s*nowrap/)
      expect(body, selector).toMatch(/flex-shrink:\s*0/)
    }
    expect(cssDeclarations('.nav-chat-tool:focus-visible')).toMatch(/outline/)
    expect(cssDeclarations('.nav-chat-link:hover')).toMatch(/primary/)
    expect(cssDeclarations('.nav-chat-link')).toMatch(/border:\s*1px solid/)
    expect(cssDeclarations('.nav-chat-tool:active:not(:disabled)')).toMatch(/background/)
  })

  it('样式约束：头像文字永不换行（nowrap），字号走令牌；浮层顶栏「打开消息页」单行不收缩', () => {
    const avatar = readFileSync(resolve(process.cwd(), 'src/components/chat/GroupAvatar.vue'), 'utf8')
    const mono = [...avatar.matchAll(/\.im-group-monogram\s*\{([^}]*)\}/g)].map(match => match[1]).join(';')
    expect(mono).toMatch(/white-space:\s*nowrap/)
    expect(mono).toMatch(/font-size:\s*var\(--wao-font-caption\)/)
    expect(cssDeclarations('.nav-chat-avatar')).toMatch(/white-space:\s*nowrap/)
    const panelCss = readFileSync(resolve(process.cwd(), 'src/components/nav/NavQuickPanel.vue'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
    const enterAll = [...panelCss.matchAll(/\.nav-quick-enter-all\s*\{([^}]*)\}/g)].map(match => match[1]).join(';')
    expect(enterAll).toMatch(/white-space:\s*nowrap/)
    expect(enterAll).toMatch(/flex-shrink:\s*0/)
  })

  it('未读消息模式（quickSend=false）：保留 99+、快捷回复、标为已读与单行展开底栏，无提醒喝水入口，且回退 room.preview 清洗 Markdown', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: { template: '<div />' }, meta: { module: 'home' } },
        { path: '/todo', component: { template: '<div />' }, meta: { module: 'todo' } },
        { path: '/communication', component: { template: '<div />' }, meta: { module: 'communication' } },
      ],
    })
    await router.push('/todo')
    seed()
    const store = useConversations()
    store.state.rooms[0]!.unread = 128
    store.state.rooms[0]!.preview = '已合入 `origin/main`（[GitHub PR](https://github.com/wayuwadi/wao/pull/290)）**完成**'
    store.state.rooms[2]!.unread = 105
    store.state.rooms[2]!.preview = '挂在 [【小狮达-REQ26120321】POS购买套餐](it'
    vi.spyOn(im, 'messages').mockRejectedValue(new Error('offline'))
    const wrapper = mount(SideNav, { global: { plugins: [router] } })
    await wrapper.get('[aria-label^="消息"]').trigger('mouseenter')
    await vi.advanceTimersByTimeAsync(160)
    await flushPromises()
    const dialog = document.body.querySelector<HTMLElement>('[aria-label="未读消息预览与快捷回复"]')!
    const unreadRows = [...dialog.querySelectorAll<HTMLElement>('.nav-chat-room.is-unread')]
    expect(unreadRows).toHaveLength(2)
    expect(unreadRows[0]!.querySelector('.nav-chat-room-badge')!.textContent!.trim()).toBe('99+')
    expect(unreadRows[0]!.querySelector('.nav-chat-text')!.textContent!.trim()).toBe('已合入 origin/main（GitHub PR）完成')
    expect(unreadRows[1]!.querySelector('.nav-chat-text')!.textContent!.trim()).toBe('挂在【小狮达-REQ26120321】POS购买套餐')
    expect([...unreadRows[1]!.querySelectorAll('.nav-chat-room-tools button')].map(b => b.textContent!.trim())).toEqual(['快捷回复', '标为已读'])
    expect(dialog.querySelectorAll('.nav-chat-water')).toHaveLength(0)
    const foot = unreadRows[0]!.querySelector('.nav-chat-reply-foot')!
    expect(foot.querySelector('.nav-chat-link')!.textContent!.trim()).toBe('进入会话')
    expect(foot.querySelector('.nav-chat-send')!.textContent!.trim()).toBe('发送并标已读')

    // 布局与空间预算 CSS 断言：416px 宽面板、底栏不折行、28px 头像与双大写微距
    const panelCss = readFileSync(resolve(process.cwd(), 'src/components/nav/NavQuickPanel.vue'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
    expect(panelCss).toMatch(/width:\s*min\(416px/)
    expect(cssDeclarations('.nav-chat-reply-foot')).toMatch(/flex-wrap:\s*nowrap/)
    expect(cssDeclarations('.nav-chat-tool')).toMatch(/padding:\s*0 6px/)
    expect(css).toMatch(/@container \(max-width: 316px\)\s*\{[\s\S]*?\.nav-chat-send/)
    expect(cssDeclarations('.nav-chat-avatar')).toMatch(/width:\s*28px/)
    expect(css).toMatch(/\.nav-chat-avatar\s+\.im-group-monogram[\s\S]*letter-spacing:\s*-0\.04em/)
    wrapper.unmount()
  })
})
