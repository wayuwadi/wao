import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { h } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoField from '@/components/ui/WaoField.vue'
import DataLoadStatus from '@/components/ui/DataLoadStatus.vue'
import ToastHost from '@/components/ui/ToastHost.vue'
import ShortcutsHelp from '@/components/overlays/ShortcutsHelp.vue'
import WaoTimeStatusPill from '@/components/waoTime/WaoTimeStatusPill.vue'
import LookupCard from '@/components/lookup/LookupCard.vue'
import { clearToasts, toast } from '@/composables/toast'
import { renderLookupInlineMarkdown, stripLookupMarkdown } from '@/utils/lookupMarkdown'
import { dueInfo, priorityMeta, statusMeta } from '@/utils/domain'
import { TASK_QUADRANTS } from '@/utils/taskQuadrants'
import { lookup } from '@/api/lookup'

vi.mock('@/api/lookup', () => ({
  lookup: vi.fn(),
  bookmarkWord: vi.fn(),
  searchWords: vi.fn(),
  updateWord: vi.fn(),
  retryWord: vi.fn(),
}))

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '')
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ]
}

function contrastRatioHex(fgHex: string, bgHex: string): number {
  const lum = (hex: string) => {
    const [r, g, b] = hexToRgb(hex).map((v) => {
      const s = v / 255
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
  }
  const l1 = Math.max(lum(fgHex), lum(bgHex))
  const l2 = Math.min(lum(fgHex), lum(bgHex))
  return (l1 + 0.05) / (l2 + 0.05)
}

describe('Batch 2 公共基线与对比度止血', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    clearToasts()
    vi.clearAllMocks()
  })

  afterEach(() => {
    clearToasts()
    document.body.replaceChildren()
  })

  it('A-08: WaoButton 支持 size="small" 与防折行类名', () => {
    const small = mount(WaoButton, {
      props: { size: 'small', variant: 'secondary' },
      slots: { default: '取消排队' },
    })
    expect(small.classes()).toContain('wao-button--small')
    expect(small.classes()).toContain('wao-button--secondary')
    expect(small.text()).toBe('取消排队')

    const sm = mount(WaoButton, { props: { size: 'sm' }, slots: { default: '刷新' } })
    expect(sm.classes()).toContain('wao-button--small')

    const def = mount(WaoButton, { slots: { default: '保存' } })
    expect(def.classes()).not.toContain('wao-button--small')
    small.unmount()
    sm.unmount()
    def.unmount()
  })

  it('A-11: WaoField 渲染原生 select 并保留右侧箭头 28px 留白与可访问关联', () => {
    const w = mount(WaoField, {
      props: { label: '显示范围', hint: '长选项不压右侧箭头' },
      slots: {
        default: ({ id }: { id: string }) =>
          h('select', { id }, [h('option', '显示所有未完成任务与子任务')]),
      },
    })
    const labelFor = w.find('label').attributes('for')
    expect(labelFor).toBeTruthy()
    expect(w.find('select').attributes('id')).toBe(labelFor)
    const sfc = readFileSync(resolve(process.cwd(), 'src/components/ui/WaoField.vue'), 'utf8')
    expect(sfc).toMatch(/select:not\(\[multiple\]\):not\(\[size\]\)\)\s*\{\s*padding-right:\s*28px;/)
    w.unmount()
  })

  it('A-01: ToastHost 在支持原生 Popover API 时置顶推入 top-layer', async () => {
    const showPopover = vi.fn()
    const hidePopover = vi.fn()
    const origShow = HTMLElement.prototype.showPopover
    const origHide = HTMLElement.prototype.hidePopover
    Object.defineProperty(HTMLElement.prototype, 'showPopover', {
      value: showPopover,
      configurable: true,
    })
    Object.defineProperty(HTMLElement.prototype, 'hidePopover', {
      value: hidePopover,
      configurable: true,
    })
    try {
      const w = mount(ToastHost, { attachTo: document.body })
      expect(w.get('.toast-host').attributes('popover')).toBe('manual')
      toast('已复制提示词')
      await flushPromises()
      expect(showPopover).toHaveBeenCalled()
      w.unmount()
    } finally {
      if (origShow) {
        Object.defineProperty(HTMLElement.prototype, 'showPopover', { value: origShow, configurable: true })
      } else {
        delete (HTMLElement.prototype as { showPopover?: unknown }).showPopover
      }
      if (origHide) {
        Object.defineProperty(HTMLElement.prototype, 'hidePopover', { value: origHide, configurable: true })
      } else {
        delete (HTMLElement.prototype as { hidePopover?: unknown }).hidePopover
      }
    }
  })

  it('A-04: WaoTimeStatusPill 收起态展开浮层时标题圆点位于浮层标题内', async () => {
    const w = mount(WaoTimeStatusPill, {
      attachTo: document.body,
      props: { placement: 'sidebar', compact: true },
    })
    await w.get('button.wao-time-pill').trigger('click')
    await flushPromises()
    const popover = document.body.querySelector('.wao-time-popover')
    expect(popover).not.toBeNull()
    expect(popover?.querySelector('.wao-time-pop-title > .wao-time-pill-dot')).not.toBeNull()
    w.unmount()
  })

  it('A-15: ShortcutsHelp 复用 SettingsDialogShell 提供 dialog 语义、固定底栏与 WaoButton', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }],
    })
    await router.push('/')
    await router.isReady()
    const w = mount(ShortcutsHelp, {
      attachTo: document.body,
      global: { plugins: [router] },
    })
    await flushPromises()
    const dialog = document.body.querySelector('[role="dialog"][aria-modal="true"]')
    expect(dialog).not.toBeNull()
    expect(dialog?.getAttribute('aria-label')).toBe('键盘快捷键')
    expect(dialog?.querySelector('.dialog-footer')).not.toBeNull()
    expect(dialog?.querySelectorAll('.wao-button').length).toBeGreaterThanOrEqual(3)
    const closeBtn = dialog?.querySelector('.dialog-footer .wao-button')
    expect(closeBtn?.classList.contains('wao-button--secondary')).toBe(true)
    w.unmount()
  })

  it('B-01 / B-05: 四象限防截断挤压与通知设置底栏贴底零漏缝', () => {
    const quadrantSfc = readFileSync(
      resolve(process.cwd(), 'src/components/task/TaskQuadrantView.vue'),
      'utf8',
    )
    expect(quadrantSfc).toMatch(/\.quadrant-meta\s*:deep\(\.row-labels\)\s*\{[^}]*flex-shrink:\s*0/)
    expect(quadrantSfc).toMatch(/\.quadrant-execution\s*\{[^}]*flex-shrink:\s*0/)
    expect(quadrantSfc).toMatch(/@container\s*\(max-width:\s*620px\)/)

    const notifSfc = readFileSync(
      resolve(process.cwd(), 'src/components/settings/NotificationSettingsPanel.vue'),
      'utf8',
    )
    expect(notifSfc).toMatch(/footer\s*\{[^}]*position:\s*sticky;[^}]*bottom:\s*0;/)
    expect(notifSfc).not.toMatch(/footer\s*\{[^}]*bottom:\s*12px;/)
  })

  it('A-23: DataLoadStatus 使用卡片提示条与小号重试按钮', async () => {
    const w = mount(DataLoadStatus, {
      props: {
        states: {
          tasks: 'error',
          projects: 'ready',
          kbs: 'ready',
          docs: 'ready',
          files: 'ready',
          images: 'ready',
          vault: 'ready',
          schedule: 'ready',
          suggestions: 'ready',
          goals: 'ready',
          jobs: 'ready',
        } as Record<string, 'ready' | 'error'>,
        activeDomains: ['tasks'],
      } as never,
    })
    expect(w.find('.data-load-status').exists()).toBe(true)
    expect(w.get('.wao-button').classes()).toContain('wao-button--small')
    await w.get('.wao-button').trigger('click')
    expect(w.emitted('retry')).toEqual([['tasks']])
    w.unmount()
  })

  it('B-02: 四象限与 domain 域展示配色全部改用 CSS 语义变量，不含硬编码浅色 Hex', () => {
    for (const q of TASK_QUADRANTS) {
      expect(q.color).toMatch(/^var\(--wao-[\w-]+\)$/)
    }
    expect(dueInfo('2026-12-20', '2026-12-23').color).toBe('var(--wao-danger-strong)')
    expect(dueInfo('2026-12-23', '2026-12-23').color).toBe('var(--wao-warning-strong)')
    expect(dueInfo('2026-12-29', '2026-12-23').color).toBe('var(--wao-text-3)')
    expect(dueInfo(null, '2026-12-23').color).toBe('var(--wao-text-3)')
    for (const p of ['P0', 'P1', 'P2', 'P3'] as const) {
      expect(priorityMeta(p).bg).toMatch(/^var\(--wao-p\d-bg\)$/)
      expect(priorityMeta(p).color).toMatch(/^var\(--wao-p\d\)$/)
    }
    expect(statusMeta('进行中').color).toBe('var(--wao-primary-text)')
    expect(statusMeta('已完成').color).toBe('var(--wao-success-strong)')
  })

  it('B-04: Lookup 行内 Markdown 安全渲染并剥离 XSS，单词本纯文本不裸露符号', async () => {
    const sample =
      '**ergonomics** `/ˌɜːɡəˈnɒmɪks/`\n1. **人体工程学** — *Good ergonomics* <script>alert(1)</script>'
    const html = renderLookupInlineMarkdown(sample)
    expect(html).toContain('<strong>ergonomics</strong>')
    expect(html).toContain('<code>/ˌɜːɡəˈnɒmɪks/</code>')
    expect(html).toContain('<em>Good ergonomics</em>')
    expect(html).not.toContain('**')
    expect(html).not.toContain('<script')

    const plain = stripLookupMarkdown(sample)
    expect(plain).not.toContain('**')
    expect(plain).not.toContain('`')
    expect(plain).not.toContain('*Good')
    expect(plain).toContain('人体工程学')

    vi.mocked(lookup).mockResolvedValueOnce({
      answer: '**ergonomics** `/ˌɜːɡəˈnɒmɪks/`\n1. **人体工程学** — *Good ergonomics*',
      word: null,
      pending: false,
      ipa: '/ˌɜːɡəˈnɒmɪks/',
    })
    const card = mount(LookupCard, { props: { input: { text: 'ergonomics' }, pinned: false } })
    await flushPromises()
    expect(card.get('.meaning').text()).not.toContain('**')
    expect(card.get('.meaning').text()).not.toContain('`')
    expect(card.findAll('.meaning strong').length).toBeGreaterThanOrEqual(2)
    expect(card.findAll('.meaning code').length).toBe(1)
    expect(card.findAll('.meaning em').length).toBe(1)
    card.unmount()
  })

  it('A-04 / B-11 / B-16: tokens.css 三主题 --wao-note-save 与深色首页侧栏 --wao-primary 配白字对比度 ≥ 4.5:1', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/styles/tokens.css'), 'utf8')
    const noteSaveMatches = [...css.matchAll(/--wao-note-save:\s*(#[0-9a-fA-F]{6})\s*;/g)].map((m) => m[1]!)
    expect(noteSaveMatches.length).toBeGreaterThanOrEqual(3)
    for (const hex of noteSaveMatches) {
      expect(contrastRatioHex('#ffffff', hex)).toBeGreaterThanOrEqual(4.5)
    }
    expect(css).not.toContain('--wao-primary: #7c96f6')
    expect(css).toContain('--wao-z-toast: 4200')
  })
})
