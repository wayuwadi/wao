import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import RoomThread from '@/components/chat/RoomThread.vue'
import MessageHoverToolbar from '@/components/chat/MessageHoverToolbar.vue'
import * as api from '@/api/conversations'
import { useSessionStore } from '@/stores/session'
import { useToastHost } from '@/composables/toast'
import {
  applySelectToHere,
  applyShiftClickSelect,
  computeDragSweepSelection,
  MAX_MULTI_SELECT_MESSAGES,
  rangeSelectHint,
  rangeSelectLabel,
  type MultiSelectItem,
} from '@/utils/chatMultiSelect'
import {
  clearQuickReactionCache,
  DEFAULT_QUICK_REACTIONS,
  rememberQuickReaction,
  resolveQuickReactions,
} from '@/utils/chatQuickReactions'

const rootDir = resolve(import.meta.dirname, '..')
const communicationCss = readFileSync(resolve(rootDir, 'styles/communication.css'), 'utf8')
const waoButtonSource = readFileSync(resolve(rootDir, 'components/ui/WaoButton.vue'), 'utf8')
const tokensCss = readFileSync(resolve(rootDir, 'styles/tokens.css'), 'utf8')

function relativeLuminance(hex: string) {
  const [r, g, b] = hex
    .replace('#', '')
    .match(/../g)!
    .map((part) => {
      const value = Number.parseInt(part, 16) / 255
      return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
    })
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}

function contrastRatioHex(fg: string, bg: string) {
  const l1 = relativeLuminance(fg)
  const l2 = relativeLuminance(bg)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

function extractThemeBlock(selectorSnippet: string) {
  const start = tokensCss.indexOf(selectorSnippet)
  expect(start).toBeGreaterThanOrEqual(0)
  const braceStart = tokensCss.indexOf('{', start)
  let depth = 0
  for (let i = braceStart; i < tokensCss.length; i++) {
    if (tokensCss[i] === '{') depth++
    else if (tokensCss[i] === '}') {
      depth--
      if (depth === 0) return tokensCss.slice(braceStart, i + 1)
    }
  }
  return ''
}

function readHexToken(block: string, token: string): string {
  const match = block.match(new RegExp(`${token}:\\s*(#[0-9a-fA-F]{6})\\s*;`))
  expect(match?.[1], `缺少 ${token}`).toBeTruthy()
  return match![1]!
}

const room: api.Room = {
  id: 'room-batch0',
  direct: false,
  title: 'Batch0 体验测试群',
  ownerId: 'wg',
  lastSeq: 6,
  updatedAt: '2026-12-25T15:00:00+08:00',
  joinedSeq: 0,
  readSeq: 6,
  pinned: false,
  muted: false,
  preview: null,
  unread: 0,
}

const people: api.Participant[] = [
  { roomId: room.id, memberId: 'wg', name: '娃哥', joinedSeq: 0, readSeq: 6, groupAdmin: true },
  { roomId: room.id, memberId: 'wd', name: '娃弟', joinedSeq: 0, readSeq: 6, groupAdmin: false },
]

function makeMessages(count: number, recalledSeqs: number[] = []): api.Message[] {
  const recalledSet = new Set(recalledSeqs)
  return Array.from({ length: count }, (_, idx) => {
    const seq = idx + 1
    return {
      seq,
      senderId: seq % 2 === 0 ? 'wg' : 'wd',
      author: seq % 2 === 0 ? '娃哥' : '娃弟',
      body: recalledSet.has(seq) ? '' : `测试消息 ${seq}`,
      richBody: null,
      replySeq: null,
      quote: null,
      fileName: null,
      mediaType: null,
      createdAt: `2026-12-25T15:0${idx % 10}:00+08:00`,
      revision: 0,
      recalled: recalledSet.has(seq),
    }
  })
}

async function mountThread(messages: api.Message[]) {
  vi.spyOn(api, 'messages').mockResolvedValue({
    messages,
    reactions: [],
    attachments: [],
    conversions: [],
    aiAsks: [],
  })
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/communication', name: 'communication', component: { template: '<div />' } }],
  })
  await router.push('/communication')
  await router.isReady()

  const wrapper = mount(RoomThread, {
    props: {
      room: { ...room, lastSeq: messages.length, readSeq: messages.length },
      people,
      title: room.title,
      contacts: [],
      visible: true,
    },
    global: { plugins: [router] },
    attachTo: document.body,
  })
  await flushPromises()
  return wrapper
}

describe('B0-1 按钮 Hover 融色清零与三主题对比度守护', () => {
  it('communication.css 严格排除 .wao-button，不再出现裸 .im button:not(:disabled):hover', () => {
    expect(communicationCss).not.toMatch(/\.im\s+button:not\(:disabled\):hover\b/)
    expect(communicationCss).toContain('.im button:not(.wao-button):not(:disabled):hover')
    expect(communicationCss).toContain('.im button:not(.wao-button):focus-visible')
    expect(communicationCss).toContain('.im .im-capture-help button:first-of-type:hover:not(:disabled)')
  })

  it('WaoButton.vue 显式锁定各变体 :hover 与 :focus-visible 前景色和背景色', () => {
    expect(waoButtonSource).toMatch(
      /\.wao-button--primary:hover:not\(:disabled\),\s*\.wao-button--primary:focus-visible:not\(:disabled\)\s*\{[^}]*color:\s*var\(--wao-on-primary\);[^}]*background:\s*var\(--wao-primary-hover\);/s,
    )
    expect(waoButtonSource).toMatch(
      /\.wao-button--ghost:hover:not\(:disabled\),\s*\.wao-button--ghost:focus-visible:not\(:disabled\)\s*\{[^}]*color:\s*var\(--wao-primary-text\);/s,
    )
    expect(waoButtonSource).toMatch(
      /\.wao-button--danger:hover:not\(:disabled\),\s*\.wao-button--danger:focus-visible:not\(:disabled\)\s*\{[^}]*color:\s*var\(--wao-danger-strong\);/s,
    )
  })

  it('浅色 / 深色 / 夜幕赛博三主题下主按钮普通态与悬停态对比度均 ≥ 4.5:1 (WCAG AA)', () => {
    const light = extractThemeBlock("[data-wao-theme='light']")
    const dark = extractThemeBlock("[data-wao-theme='dark']")
    const cyber = extractThemeBlock(":root[data-surface][data-theme='dark'][data-wao-time='cyber']")

    const lightOnPrimary = readHexToken(light, '--wao-on-primary')
    expect(contrastRatioHex(lightOnPrimary, readHexToken(light, '--wao-primary'))).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatioHex(lightOnPrimary, readHexToken(light, '--wao-primary-hover'))).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatioHex(readHexToken(light, '--wao-danger-strong'), readHexToken(light, '--wao-danger-bg'))).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatioHex(readHexToken(light, '--wao-primary-text'), readHexToken(light, '--wao-bg-hover'))).toBeGreaterThanOrEqual(4.5)

    expect(contrastRatioHex(lightOnPrimary, readHexToken(dark, '--wao-primary'))).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatioHex(lightOnPrimary, readHexToken(dark, '--wao-primary-hover'))).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatioHex(readHexToken(dark, '--wao-danger-strong'), readHexToken(dark, '--wao-danger-bg'))).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatioHex(readHexToken(dark, '--wao-primary-text'), readHexToken(dark, '--wao-bg-hover'))).toBeGreaterThanOrEqual(4.5)

    const cyberOnPrimary = readHexToken(cyber, '--wao-on-primary')
    expect(contrastRatioHex(cyberOnPrimary, readHexToken(cyber, '--wao-primary'))).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatioHex(cyberOnPrimary, readHexToken(cyber, '--wao-primary-hover'))).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatioHex(readHexToken(cyber, '--wao-danger-strong'), readHexToken(cyber, '--wao-danger-bg'))).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatioHex(readHexToken(cyber, '--wao-primary-text'), readHexToken(cyber, '--wao-bg-card'))).toBeGreaterThanOrEqual(4.5)
  })
})

describe('B0-2 聊天批量多选连选纯逻辑与交互', () => {
  let wrapper: VueWrapper | undefined

  beforeEach(() => {
    localStorage.clear()
    clearQuickReactionCache()
    setActivePinia(createPinia())
    const session = useSessionStore()
    session.account = {
      accountId: 'acc-b0',
      member: { id: 'wg', name: '娃哥', initial: '娃', color: '#4358d6', role: 'OWNER' },
      identities: [],
      createdAt: '2026-01-01T00:00:00Z',
    }
    vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue({
      length: 1,
      item: () => new DOMRect(0, 0, 800, 600),
      0: new DOMRect(0, 0, 800, 600),
      [Symbol.iterator]: function* () {
        yield new DOMRect(0, 0, 800, 600)
      },
    } as unknown as DOMRectList)
    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
    )
    Element.prototype.scrollIntoView = vi.fn()
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = undefined
    document.body.innerHTML = ''
    useToastHost().items.splice(0)
    vi.restoreAllMocks()
  })

  it('chatMultiSelect 纯逻辑：↑/↓ 方向判断、跳过撤回、60 条截断、Shift 连选与拖拽扫选', () => {
    expect(rangeSelectHint([], 4)).toBeNull()
    expect(rangeSelectHint([3], 3)).toBeNull()
    expect(rangeSelectHint([3], 7)).toBe('up')
    expect(rangeSelectHint([3], 1)).toBe('down')
    expect(rangeSelectLabel('up')).toBe('↑ 选择到这里')
    expect(rangeSelectLabel('down')).toBe('↓ 选择到这里')

    const items: MultiSelectItem[] = [
      { seq: 1, selectable: true },
      { seq: 2, selectable: true },
      { seq: 3, selectable: false }, // recalled
      { seq: 4, selectable: true },
      { seq: 5, selectable: true },
    ]
    const toHere = applySelectToHere(items, [1], 5)
    expect(toHere.next).toEqual([1, 2, 4, 5])
    expect(toHere.truncated).toBe(false)

    const shiftRes = applyShiftClickSelect(items, [5], 5, 1)
    expect(shiftRes.next).toEqual([5, 4, 2, 1])

    const dragAdd = computeDragSweepSelection(items, [1], 2, 5, true)
    expect(dragAdd.next).toEqual([1, 2, 4, 5])
    const dragRemove = computeDragSweepSelection(items, [1, 2, 4, 5], 2, 4, false)
    expect(dragRemove.next).toEqual([1, 5])

    // 超过 60 条上限时保留前 60 条并标记 truncated
    const many: MultiSelectItem[] = Array.from({ length: 65 }, (_, i) => ({
      seq: i + 1,
      selectable: true,
    }))
    const capped = applySelectToHere(many, [1], 65, 1, MAX_MULTI_SELECT_MESSAGES)
    expect(capped.next).toHaveLength(60)
    expect(capped.truncated).toBe(true)
  })

  it('RoomThread 多选态：↑/↓ 选择到这里胶囊、Shift 连选、60 条上限提示与复选框列拖拽扫选', async () => {
    wrapper = await mountThread(makeMessages(65, [3]))

    // 通过右键菜单进入多选（默认选中第 2 条）
    await wrapper.get('article[data-seq="2"]').trigger('contextmenu')
    await flushPromises()
    document.body.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label="多选"]')!.click()
    await flushPromises()

    // 第 1 条在已选上方 -> ↓ 选择到这里；第 5 条在已选下方 -> ↑ 选择到这里；已选的第 2 条不出现胶囊
    expect(wrapper.find('article[data-seq="2"] .im-select-to-here').exists()).toBe(false)
    expect(wrapper.get('article[data-seq="1"] .im-select-to-here').text()).toBe('↓ 选择到这里')
    expect(wrapper.get('article[data-seq="5"] .im-select-to-here').text()).toBe('↑ 选择到这里')

    // 点击「↑ 选择到这里」连选 2..5（含已撤回占位第 3 条以便批量软删）
    await wrapper.get('article[data-seq="5"] .im-select-to-here').trigger('click')
    await flushPromises()
    expect((wrapper.vm as unknown as { selected: number[] }).selected).toEqual([2, 3, 4, 5])

    // Shift + 单击第 1 条，从锚点 5 连选回第 1 条
    await wrapper.get('article[data-seq="1"]').trigger('click', { shiftKey: true })
    await flushPromises()
    expect((wrapper.vm as unknown as { selected: number[] }).selected).toEqual([2, 3, 4, 5, 1])

    // 点击第 65 条的「↑ 选择到这里」触发 60 条上限截断并轻提示
    await wrapper.get('article[data-seq="65"] .im-select-to-here').trigger('click')
    await flushPromises()
    expect((wrapper.vm as unknown as { selected: number[] }).selected).toHaveLength(60)
    expect(useToastHost().items.some((item) => item.text.includes('60'))).toBe(true)

    // 重置选择后测试复选框列按住上下拖拽扫选（第 4..7 条）
    ;(wrapper.vm as unknown as { selected: number[] }).selected = []
    await nextTick()
    const articles = [4, 5, 6, 7].map((seq) => {
      const el = wrapper!.get(`article[data-seq="${seq}"]`).element as HTMLElement
      vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, seq * 50, 600, 48))
      return el
    })
    expect(articles).toHaveLength(4)

    const check4 = wrapper.get('article[data-seq="4"] .im-select-check').element as HTMLElement
    check4.dispatchEvent(
      new MouseEvent('pointerdown', {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: 580,
        clientY: 220,
      }),
    )
    window.dispatchEvent(new MouseEvent('pointermove', { clientX: 580, clientY: 360 }))
    window.dispatchEvent(new MouseEvent('pointerup', { clientX: 580, clientY: 360 }))
    await flushPromises()
    expect((wrapper.vm as unknown as { selected: number[] }).selected).toEqual([4, 5, 6, 7])
  })
})

describe('B0-3 消息悬停快捷操作条瘦身重构、3 表情记忆与单键快捷键', () => {
  let wrapper: VueWrapper | undefined

  beforeEach(() => {
    localStorage.clear()
    clearQuickReactionCache()
    setActivePinia(createPinia())
    const session = useSessionStore()
    session.account = {
      accountId: 'acc-b0',
      member: { id: 'wg', name: '娃哥', initial: '娃', color: '#4358d6', role: 'OWNER' },
      identities: [],
      createdAt: '2026-01-01T00:00:00Z',
    }
    vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue({
      length: 1,
      item: () => new DOMRect(0, 0, 800, 600),
      0: new DOMRect(0, 0, 800, 600),
      [Symbol.iterator]: function* () {
        yield new DOMRect(0, 0, 800, 600)
      },
    } as unknown as DOMRectList)
    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
    )
    Element.prototype.scrollIntoView = vi.fn()
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = undefined
    document.body.innerHTML = ''
    useToastHost().items.splice(0)
    vi.restoreAllMocks()
  })

  it('chatQuickReactions 默认 OK/👍/👀，动态更新常用前 3 排序并按用户持久化', () => {
    expect(DEFAULT_QUICK_REACTIONS.map((item) => item.value)).toEqual(['fs|OK|OK', '👍', '👀'])
    expect(resolveQuickReactions([]).map((item) => item.value)).toEqual(['fs|OK|OK', '👍', '👀'])

    const scope = '["acc-b0","wg"]'
    // 点击已展示的 👍 动态提升至首位并落盘
    rememberQuickReaction(scope, '👍', { now: 1_000 })
    const afterThumbs = JSON.parse(localStorage.getItem('wao.im.quick-reactions.v2.' + scope) || '{}') as {
      entries?: Record<string, { count: number }>
    }
    expect(afterThumbs.entries?.['👍']?.count).toBe(1)

    // 从表情面板选择新表情并连续使用 2 次，自动排到动态前 3 首位，保留用过的 👍 与默认 OK 兜底
    rememberQuickReaction(scope, 'fs|HEART|爱心', { now: 2_000 })
    rememberQuickReaction(scope, 'fs|HEART|爱心', { now: 3_000 })
    expect(resolveQuickReactions(['fs|HEART|爱心', '👍']).map((item) => item.value)).toEqual([
      'fs|HEART|爱心',
      '👍',
      'fs|OK|OK',
    ])
  })

  it('MessageHoverToolbar 渲染 3 快捷表情 + 更多表情/引用回复/转待办/添加小记/转到 Orca/编辑消息/更多，且无转发图标', () => {
    const toolbar = mount(MessageHoverToolbar, {
      props: {
        quickReactions: DEFAULT_QUICK_REACTIONS,
        activeReactions: ['fs|OK|OK'],
        canQuote: true,
        canConvertTodo: true,
        canConvertNote: true,
        canConvertOrca: true,
        canEdit: true,
      },
    })
    const emojiButtons = toolbar.findAll('.im-ht-emoji')
    expect(emojiButtons).toHaveLength(3)
    expect(emojiButtons[0]!.attributes('aria-pressed')).toBe('true')
    expect(toolbar.find('button[aria-label="更多表情"] .im-ht-kbd').text()).toBe('R')
    expect(toolbar.find('button[aria-label="引用回复"] .im-ht-kbd').text()).toBe('T')
    expect(toolbar.find('button[aria-label="转发文字"]').exists()).toBe(false)
    expect(toolbar.find('button[aria-label="转待办"] .im-ht-kbd').text()).toBe('A')
    expect(toolbar.find('button[aria-label="转小记"]').exists()).toBe(true)
    expect(toolbar.find('button[aria-label="转到 Orca"]').exists()).toBe(true)
    expect(toolbar.find('button[aria-label="编辑消息"]').exists()).toBe(true)
    expect(toolbar.find('button[aria-label="更多操作"]').exists()).toBe(true)
    expect(toolbar.find('button[aria-label="问 AI"]').exists()).toBe(false)
    toolbar.unmount()
  })

  it('RoomThread：一键直拍快捷表情、表情面板记忆更新、分段更多菜单、单键快捷键不破坏输入框/IME 与触屏回退', async () => {
    const reactSpy = vi.spyOn(api, 'react').mockResolvedValue()
    wrapper = await mountThread(makeMessages(3))

    const row1 = wrapper.get('article[data-seq="1"]')
    await row1.trigger('pointerenter')
    await flushPromises()
    const quickBtns = row1.findAll('.im-hover-tools .im-ht-emoji')
    expect(quickBtns.map((b) => b.attributes('aria-label'))).toEqual(['OK', '点赞', '在看'])

    // 1. 单击 OK 直接贴表情，无需二级弹层
    await quickBtns[0]!.trigger('click')
    await flushPromises()
    expect(reactSpy).toHaveBeenCalledWith(room.id, 1, 'fs|OK|OK', true)
    expect(document.querySelector('.im-reaction-palette')).toBeNull()
    expect(row1.get('.im-hover-tools .im-ht-emoji[aria-label="OK"]').attributes('aria-pressed')).toBe('true')

    // 2. 点击「更多表情」打开弹层并选择新表情，自动动态更新前 3 快捷表情
    await row1.get('.im-hover-tools button[aria-label="更多表情"]').trigger('click')
    await flushPromises()
    const heartBtn = document.body.querySelector<HTMLButtonElement>('.im-reaction-palette button[aria-label="爱心"]')!
    expect(heartBtn).toBeTruthy()
    heartBtn.click()
    await flushPromises()
    expect(reactSpy).toHaveBeenCalledWith(room.id, 1, 'fs|HEART|爱心', true)
    expect(row1.findAll('.im-hover-tools .im-ht-emoji')[0]!.attributes('aria-label')).toBe('爱心')

    // 3. 点击「更多」展开分段更多菜单，转小记 / 问 AI / 多选均工整收口在内
    await row1.get('.im-hover-tools button[aria-label="更多操作"]').trigger('click')
    await flushPromises()
    const menuItems = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).map(
      (btn) => btn.getAttribute('aria-label'),
    )
    expect(menuItems).toContain('多选')
    expect(menuItems).toContain('问 AI')
    expect(menuItems).toContain('转小记')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()

    // 4. 悬停消息行后按 T 触发引用回复；但在输入框聚焦或 IME 组合输入时绝不拦截单键
    const composer = wrapper.get<HTMLTextAreaElement>('textarea[aria-label="发送消息"]')
    composer.element.focus()
    await row1.trigger('pointerenter')
    composer.element.dispatchEvent(new KeyboardEvent('keydown', { key: 't', bubbles: true }))
    await flushPromises()
    expect(wrapper.find('.im-quote-compose').exists()).toBe(false)

    // IME 组合态也不触发
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 't', isComposing: true }))
    await flushPromises()
    expect(wrapper.find('.im-quote-compose').exists()).toBe(false)

    // 焦点不在输入区时，按 T 直接引用当前悬停消息
    composer.element.blur()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 't' }))
    await flushPromises()
    expect(wrapper.find('.im-quote-compose').exists()).toBe(true)

    // 5. 触屏回退入口 .im-touch-menu 保持存在，且 CSS 保留 @media (pointer: coarse) 规则
    expect(row1.find('button.im-touch-menu').exists()).toBe(true)
    expect(communicationCss).toContain('@media (pointer: coarse)')
    expect(communicationCss).toContain('.im .im-message .im-hover-tools { display: none; }')
  })
})
