import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import type { AuthSession } from '@/api/auth'
import * as im from '@/api/conversations'
import CommunicationView from '@/views/CommunicationView.vue'
import { useConversations } from '@/stores/conversations'
import { useSessionStore } from '@/stores/session'

const LONG_PREVIEW =
  '请各位在周五下班前把季度复盘材料、预算调整建议和下一季度的重点事项一并提交到共享文档里，逾期将顺延到下个月评审'

function makeRoom(overrides: Partial<im.Room> & Pick<im.Room, 'id' | 'title'>): im.Room {
  return {
    direct: false,
    ownerId: 'other',
    lastSeq: 10,
    updatedAt: '2026-12-23T10:02:00Z',
    joinedSeq: 0,
    readSeq: 10,
    pinned: false,
    muted: false,
    preview: '最新消息',
    unread: 0,
    manualUnread: false,
    completed: false,
    ...overrides,
  }
}

const rooms: im.Room[] = [
  makeRoom({ id: 'r-both', title: '置顶免打扰群', pinned: true, muted: true }),
  makeRoom({ id: 'r-pin', title: '仅置顶群', pinned: true }),
  makeRoom({ id: 'r-mute', title: '仅免打扰群', muted: true }),
  makeRoom({ id: 'r-both-unread', title: '置顶免打扰未读群', pinned: true, muted: true, unread: 3, lastSeq: 13 }),
  makeRoom({ id: 'r-both-manual', title: '置顶免打扰手动未读群', pinned: true, muted: true, manualUnread: true }),
  makeRoom({ id: 'r-pin-unread', title: '置顶未读群', pinned: true, unread: 5, lastSeq: 15 }),
  makeRoom({ id: 'r-unread', title: '普通未读群', unread: 2, lastSeq: 12 }),
  makeRoom({ id: 'r-plain', title: '普通群' }),
  makeRoom({
    id: 'r-long',
    title: '跨部门季度复盘与年度预算评审工作组（含外部合作伙伴）',
    pinned: true,
    muted: true,
    unread: 128,
    lastSeq: 138,
    preview: LONG_PREVIEW,
  }),
]

function createTestRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { template: '<div />' }, meta: { module: 'home' } },
      { path: '/communication', name: 'communication', component: { template: '<div />' }, meta: { module: 'communication' } },
      { path: '/communication/window', name: 'communication-window', component: { template: '<div />' }, meta: { module: 'communication' } },
    ],
  })
}

function seed() {
  const session = useSessionStore()
  session.account = { accountId: 'acc-1', member: { id: 'me', name: '我' } } as AuthSession
  const store = useConversations()
  const people = rooms.flatMap((r) => [
    { roomId: r.id, memberId: 'me', name: '我', joinedSeq: 0, readSeq: 10 },
    { roomId: r.id, memberId: 'other', name: '同事', joinedSeq: 0, readSeq: 10 },
  ])
  store.ready = true
  store.state = { rooms, people, calls: [] }
}

describe('会话列表行右侧元信息：置顶与免打扰同时展示', () => {
  let wrapper: VueWrapper | undefined

  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    setActivePinia(createPinia())
    vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{ width: 300, height: 500 }] as unknown as DOMRectList)
    if (!Range.prototype.getClientRects) {
      Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [] })
    }
    if (!Range.prototype.getBoundingClientRect) {
      Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => new DOMRect() })
    }
    Element.prototype.scrollIntoView = vi.fn()
    vi.spyOn(im, 'inbox').mockImplementation(async () => useConversations().state)
    vi.spyOn(im, 'messages').mockResolvedValue({ messages: [], reactions: [] })
    vi.spyOn(im, 'contacts').mockResolvedValue([])
    vi.spyOn(im, 'read').mockResolvedValue()
    vi.spyOn(im, 'filteredRooms').mockResolvedValue([])
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = undefined
    document.body.replaceChildren()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  async function mountList(room = 'r-both') {
    seed()
    const router = createTestRouter()
    await router.push('/communication?room=' + room)
    await router.isReady()
    wrapper = mount(CommunicationView, { attachTo: document.body, global: { plugins: [router] } })
    await flushPromises()
    return wrapper
  }

  const rowOf = (w: VueWrapper, title: string) => {
    const row = w.findAll('.im-inbox button.im-contact').find((b) => b.text().includes(title))
    if (!row) throw new Error('missing row ' + title)
    return row
  }
  /** 状态槽内按 DOM 顺序列出的标识：pin / mute / badge。 */
  const slotOf = (row: ReturnType<typeof rowOf>) =>
    row.findAll('.im-status > *').map((el) => (el.classes().includes('im-flag-pin') ? 'pin' : el.classes().includes('im-flag-mute') ? 'mute' : 'badge'))

  it('仅置顶：只显示图钉，带「已置顶」可访问名称', async () => {
    const row = rowOf(await mountList(), '仅置顶群')
    expect(slotOf(row)).toEqual(['pin'])
    const pin = row.get('.im-flag-pin')
    expect(pin.attributes('aria-label')).toBe('已置顶')
    expect(pin.attributes('title')).toBe('已置顶')
    expect(pin.attributes('role')).toBe('img')
  })

  it('仅免打扰：只显示免打扰图标，带「消息免打扰」可访问名称', async () => {
    const row = rowOf(await mountList(), '仅免打扰群')
    expect(slotOf(row)).toEqual(['mute'])
    const mute = row.get('.im-flag-mute')
    expect(mute.attributes('aria-label')).toBe('消息免打扰')
    expect(mute.attributes('title')).toBe('消息免打扰')
    expect(mute.classes()).toContain('ri-notification-off-line')
  })

  const kids = (el: { element: Element }) => [...el.element.children].map((c) => c.className.split(' ')[0])

  it('置顶 + 免打扰：上下两行结构，图钉与免打扰图标并排在下行，时间在上行', async () => {
    const row = rowOf(await mountList(), '置顶免打扰群')
    expect(slotOf(row)).toEqual(['pin', 'mute'])
    expect(kids(row.get('.im-contact-head'))).toEqual(['im-clip', 'im-time'])
    expect(kids(row.get('.im-contact-foot'))).toEqual(['im-clip', 'im-status'])
    expect(row.get('.im-contact-head .im-time').text()).toBe('10:02')
    expect(row.find('.im-contact-head .im-status').exists()).toBe(false)
    expect(row.find('.im-end').exists()).toBe(false)
    expect(row.find('.im-badge').exists()).toBe(false)
  })

  it('置顶 + 免打扰 + 数字未读：三者并排，未读角标按免打扰语义灰色弱化', async () => {
    const row = rowOf(await mountList(), '置顶免打扰未读群')
    expect(slotOf(row)).toEqual(['pin', 'mute', 'badge'])
    const badge = row.get('.im-badge')
    expect(badge.text()).toBe('3')
    expect(badge.classes()).toContain('im-badge-muted')
    expect(badge.attributes('aria-label')).toBe('3 条未读')
  })

  it('置顶 + 免打扰 + 手动未读：灰色实心小圆点与两个图标并排，不再渲染文字圆点', async () => {
    const row = rowOf(await mountList(), '置顶免打扰手动未读群')
    expect(slotOf(row)).toEqual(['pin', 'mute', 'badge'])
    const badge = row.get('.im-badge')
    expect(badge.classes()).toEqual(expect.arrayContaining(['im-badge-dot', 'im-badge-muted']))
    expect(badge.text()).toBe('')
    expect(badge.attributes('role')).toBe('img')
    expect(badge.attributes('aria-label')).toBe('标记为未读')
  })

  it('置顶未读（未免打扰）：图钉不再被未读角标覆盖，角标保持品牌色', async () => {
    const row = rowOf(await mountList(), '置顶未读群')
    expect(slotOf(row)).toEqual(['pin', 'badge'])
    expect(row.get('.im-badge').classes()).not.toContain('im-badge-muted')
    expect(row.get('.im-badge').classes()).not.toContain('im-badge-dot')
    expect(row.get('.im-badge').text()).toBe('5')
  })

  it('普通未读与普通会话：不渲染多余图标，无标识时不输出状态槽', async () => {
    const w = await mountList()
    expect(slotOf(rowOf(w, '普通未读群'))).toEqual(['badge'])
    expect(rowOf(w, '普通群').find('.im-status').exists()).toBe(false)
  })

  it('选中态与悬停态：标识保持显示且互不遮挡', async () => {
    const w = await mountList('r-both')
    const selected = rowOf(w, '置顶免打扰群')
    expect(selected.attributes('aria-pressed')).toBe('true')
    expect(slotOf(selected)).toEqual(['pin', 'mute'])
    const hovered = rowOf(w, '仅免打扰群')
    await hovered.trigger('mouseenter')
    await hovered.trigger('mouseover')
    expect(slotOf(hovered)).toEqual(['mute'])
    expect(hovered.attributes('aria-pressed')).toBe('false')
  })

  it('长标题与长预览截断：标题只与时间同行，预览只与状态槽同行，状态槽不挤压标题', async () => {
    const row = rowOf(await mountList(), '跨部门季度复盘')
    const head = row.get('.im-contact-head')
    const foot = row.get('.im-contact-foot')
    expect(head.get('.im-row-title').text()).toContain('跨部门季度复盘与年度预算评审工作组')
    expect(head.find('.im-status').exists()).toBe(false)
    expect(foot.get('.im-preview').text()).toBe(LONG_PREVIEW)
    expect(foot.find('.im-time').exists()).toBe(false)
    expect(slotOf(row)).toEqual(['pin', 'mute', 'badge'])
    expect(row.get('.im-badge').text()).toBe('128')
  })

  it('样式只使用语义令牌：槽位不收缩、图标与弱化角标不含硬编码颜色或字号', () => {
    const css = readFileSync(resolve(__dirname, '../styles/communication.css'), 'utf8')
    const block = (selector: string) => {
      const start = css.indexOf(selector + ' {')
      expect(start, selector).toBeGreaterThanOrEqual(0)
      return css.slice(start, css.indexOf('}', start))
    }
    const rows = block('.im-contact-head,\n.im-contact-foot')
    expect(rows).toMatch(/justify-content:\s*space-between/)
    expect(rows).toMatch(/min-width:\s*0/)
    expect(block('.im-time')).toMatch(/flex:\s*none/)
    expect(block('.im-status')).toMatch(/flex:\s*none/)
    expect(block('.im-status')).toMatch(/gap:\s*4px/)
    expect(block('.im-status')).toMatch(/min-height:\s*18px/)
    const badge = block('.im-badge')
    for (const rule of [/min-width:\s*18px/, /height:\s*18px/, /line-height:\s*1;/, /box-sizing:\s*border-box/, /tabular-nums/]) {
      expect(badge).toMatch(rule)
    }
    const dot = block('.im-badge.im-badge-dot,\n.im-badge.im-badge-dot.im-badge-muted')
    expect(dot).toMatch(/width:\s*8px/)
    expect(dot).toMatch(/height:\s*8px/)
    expect(dot).toContain('var(--wao-primary)')
    expect(block('.im-badge.im-badge-dot.im-badge-muted,\n.im .im-contact:hover .im-badge.im-badge-dot.im-badge-muted')).toContain('var(--wao-text-3)')
    expect(block('.im .im-contact:hover .im-badge.im-badge-muted')).toContain('var(--wao-bg-card)')
    const flag = block('.im-flag')
    expect(flag).toContain('var(--wao-text-3)')
    expect(flag).toContain('var(--wao-font-body)')
    const muted = block('.im-badge.im-badge-muted')
    for (const token of ['--wao-bg-hover', '--wao-line-control', '--wao-text-2']) expect(muted).toContain(token)
    for (const part of [flag, muted, badge, dot, block('.im-status'), block('.im .im-contact:hover .im-badge.im-badge-muted')]) {
      expect(part).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/)
      expect(part).not.toMatch(/font-size:\s*[\d.]+px/)
    }
  })
})
