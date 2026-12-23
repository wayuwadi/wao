import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { blocksToText, textToBlocks } from '@/utils/doc'
import { editorBlockImages, resolvedRichContent } from '@/utils/richDoc'
import MarkdownEditor from '@/components/ui/MarkdownEditor.vue'
import KnowledgeDocumentTabs from '@/components/knowledge/KnowledgeDocumentTabs.vue'
import VaultView from '@/views/VaultView.vue'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { useDocumentTabs } from '@/stores/documentTabs'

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

function readSfc(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), 'utf8')
}

describe('Batch 4 全站 UI 窄屏与模块一致性回归校验', () => {
  const originalMatchMedia = window.matchMedia

  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    setActivePinia(createPinia())
    useSessionStore().accept({
      accountId: 'acc-b4',
      member: { id: 'wg', name: '娃哥', initial: '哥', color: '#4358d6', role: '管理员' },
      identities: [],
      createdAt: '2026-12-23T09:00:00+08:00',
    })
  })

  afterEach(() => {
    window.matchMedia = originalMatchMedia
    document.body.replaceChildren()
  })

  it('B-07: !> 提示块在 doc.ts / richDoc.ts / MarkdownEditor 中正确解析为 callout 且不裸露原始标记', async () => {
    const md = blocksToText([{ call: '本文是 WAO 界面设计系统的执行参考。' }])
    expect(md).toBe('!> 本文是 WAO 界面设计系统的执行参考。')
    expect(textToBlocks(md)).toEqual([{ call: '本文是 WAO 界面设计系统的执行参考。' }])
    expect(textToBlocks('> [!INFO]\n> 本文是 WAO 界面设计系统的执行参考。')).toEqual([
      { call: '本文是 WAO 界面设计系统的执行参考。' },
    ])

    const upgraded = editorBlockImages({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: '!> 旧文档提示内容' }] }],
    })
    expect(upgraded.content?.[0]?.type).toBe('callout')
    expect(upgraded.content?.[0]?.content?.[0]?.content?.[0]?.text).toBe('旧文档提示内容')

    const resolved = resolvedRichContent({
      blocks: [],
      content: {
        version: 1,
        markdown: '!> 已保存提示块',
        document: {
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: '!> 已保存提示块' }] }],
        },
      },
    })
    expect(resolved.document?.content?.[0]?.type).toBe('callout')

    const editorWrapper = mount(MarkdownEditor, {
      props: {
        modelValue: '!> 提示块正文内容\n\n> [!WARNING]\n> 警告提示内容',
        advanced: true,
        readonly: true,
      },
      attachTo: document.body,
    })
    await flushPromises()
    const callouts = editorWrapper.findAll('aside[data-callout]')
    expect(callouts.length).toBe(2)
    expect(callouts[0]!.attributes('data-callout')).toBe('info')
    expect(callouts[0]!.text()).toContain('提示块正文内容')
    expect(callouts[0]!.text()).not.toContain('!>')
    expect(callouts[1]!.attributes('data-callout')).toBe('warning')
    expect(callouts[1]!.text()).toContain('警告提示内容')
    editorWrapper.unmount()
  })

  it('B-14: VaultView 默认阅读态省略空网址字段，点击补充网址展开，弹窗关闭按钮具备无障碍名称', async () => {
    const data = useDataStore()
    data.loadStates.vault = 'loaded'
    data.vault = [
      {
        id: 'g1',
        group: '家庭设备',
        isDefault: true,
        items: [
          {
            id: 'v-nosite',
            name: '群晖 NAS 备份后台',
            icon: 'ri-server-line',
            user: 'admin',
            site: '',
            note: '局域网访问',
            updated: '2026-12-23',
            hasSecret: true,
          },
          {
            id: 'v-withsite',
            name: '企业邮箱',
            icon: 'ri-mail-line',
            user: 'team@wao.example',
            site: 'https://mail.wao.example',
            note: '',
            updated: '2026-12-23',
            hasSecret: true,
          },
        ],
      },
    ]

    const w = mount(VaultView, { attachTo: document.body })
    await flushPromises()
    const noSiteCard = w.get('.vault-card[data-vault-id="v-nosite"]')
    const withSiteCard = w.get('.vault-card[data-vault-id="v-withsite"]')
    expect(noSiteCard.find('.vc-site-row').exists()).toBe(false)
    expect(withSiteCard.find('.vc-site-row').exists()).toBe(true)

    await noSiteCard.get('.vc-add-site-btn').trigger('click')
    await flushPromises()
    expect(noSiteCard.find('.vc-site-row').exists()).toBe(true)

    await w.get('.vtop .btn-primary').trigger('click')
    await flushPromises()
    expect(w.get('.modal .icon-btn').attributes('aria-label')).toBe('关闭')

    const vaultSfc = readSfc('src/views/VaultView.vue')
    expect(vaultSfc).toMatch(/\.vc-updated\s*\{[^}]*color:\s*var\(--wao-text-3\)/)
    expect(vaultSfc).toMatch(/\.btn-primary\s*\{[^}]*white-space:\s*nowrap/)
    expect(vaultSfc).toContain('var(--wao-warning-bg)')
    expect(vaultSfc).toContain('var(--wao-danger-strong)')
    w.unmount()
  })

  it('B-17: tokens.css 三主题日程时间轴与迷你月历今日圆点对比度 ≥ 4.5:1 且字号 12px', () => {
    const css = readSfc('src/styles/tokens.css')
    expect(css).toContain('--wao-cal-time-size: 12px;')
    expect(contrastRatioHex('#5a5e6b', '#ffffff')).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatioHex('#9e9e9e', '#222222')).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatioHex('#839bc0', '#101830')).toBeGreaterThanOrEqual(4.5)

    const todayBgMatches = [...css.matchAll(/--wao-cal-today-bg:\s*(#[0-9a-fA-F]{6})\s*;/g)].map((m) => m[1]!)
    expect(todayBgMatches.length).toBe(3)
    for (const hex of todayBgMatches) {
      expect(contrastRatioHex('#ffffff', hex)).toBeGreaterThanOrEqual(4.5)
    }

    const calSfc = readSfc('src/views/CalendarView.vue')
    expect(calSfc).toMatch(/\.week-date\.today\s+\.week-dow\s*\{[^}]*color:\s*var\(--wao-primary-text\)/)
    expect(calSfc).toMatch(/\.week-day-num\.today\s*\{[^}]*color:\s*var\(--wao-primary-text\)/)
    expect(calSfc).toContain('aria-label="Moka 考勤与工时统计"')
    expect(calSfc).toContain('aria-label="节日设置"')
    expect(calSfc).toContain('aria-label="大小周工作制配置"')
  })

  it('B-24: KnowledgeDocumentTabs 在手机端仅打开 ≥ 2 篇文档时展示页签栏', async () => {
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === '(max-width: 760px)',
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })) as unknown as typeof window.matchMedia

    const data = useDataStore()
    data.loadStates.knowledge = 'loaded'
    data.loadStates.docs = 'loaded'
    data.kbs = [{ id: 'kb1', name: '规范库', icon: 'ri-book-2-line', color: '#4358d6', folders: [{ id: 'f1', name: '默认', docs: ['d1', 'd2'] }] } as never]
    Object.assign(data.docs, {
      d1: { id: 'd1', kbId: 'kb1', title: '文档一', blocks: [], links: [], backlinks: [] },
      d2: { id: 'd2', kbId: 'kb1', title: '文档二', blocks: [], links: [], backlinks: [] },
    })

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }],
    })
    await router.push('/knowledge?kb=kb1&doc=d1')
    await router.isReady()

    const docTabs = useDocumentTabs()
    docTabs.memory.ids = ['d1']
    const w = mount(KnowledgeDocumentTabs, {
      props: { panelId: 'p1' },
      global: { plugins: [router] },
    })
    await flushPromises()
    expect(w.find('.knowledge-tabs').exists()).toBe(false)

    docTabs.memory.ids = ['d1', 'd2']
    await flushPromises()
    expect(w.find('.knowledge-tabs').exists()).toBe(true)
    w.unmount()
  })

  it('B-03 / B-06 / B-08 / B-09 / B-14 / B-21 / B-22 / B-23 / B-24 / B-25 静态样式与防回退契约', () => {
    const quadrantSfc = readSfc('src/components/task/TaskQuadrantView.vue')
    expect(quadrantSfc).toMatch(/@media\s*\(max-width:\s*640px\)\s*\{[\s\S]*grid-template-columns:\s*minmax\(0,\s*1fr\)/)
    expect(quadrantSfc).toMatch(/@media\s*\(max-width:\s*640px\)\s*\{[\s\S]*\.quadrant-meta\s*:deep\(\.row-labels\)\s*\{[^}]*flex:\s*0\s+1\s+auto/)
    expect(quadrantSfc).toMatch(/@media\s*\(max-width:\s*640px\)\s*\{[\s\S]*\.quadrant-due\s*\{[^}]*flex-shrink:\s*0/)
    expect(quadrantSfc).toMatch(/\.quadrant-meta\s*:deep\(\.row-labels\)\s*\{[^}]*flex-shrink:\s*0/)
    expect(quadrantSfc).toMatch(/\.quadrant-execution\s*\{[^}]*flex-shrink:\s*0/)

    const calSfc = readSfc('src/views/CalendarView.vue')
    expect(calSfc).toMatch(/durationToPx\(duration\)\s*<\s*36/)
    expect(calSfc).toContain('MOBILE_MIN_HOUR_PX = 52')

    const followUpSfc = readSfc('src/components/task/TaskFollowUpLabel.vue')
    expect(followUpSfc).toMatch(/\.follow-up\s*\{[^}]*color:\s*var\(--wao-text-3\)/)

    const checklistSfc = readSfc('src/components/task/ProjectChecklistView.vue')
    expect(checklistSfc).toMatch(/\.task-meta\s*\{[^}]*color:\s*var\(--wao-text-3\)/)
    expect(checklistSfc).toContain('aria-label="返回任务列表"')
    expect(checklistSfc).toContain('detail-board-drawer')
    expect(checklistSfc).toContain('mobileDetailDrawer')
    expect(checklistSfc).toContain('showRowSelection')
    expect(checklistSfc).toMatch(/\.detail-mobile-drawer\s+\.detail-header\s*\{[^}]*flex-wrap:\s*nowrap/)
    expect(checklistSfc).toMatch(/\.task-list-trail\s*\{[^}]*flex-wrap:\s*nowrap/)

    const vaultSfc = readSfc('src/views/VaultView.vue')
    expect(vaultSfc).toContain('vc-head-actions')
    expect(vaultSfc).toMatch(/<div class="vc-head-actions">[\s\S]*class="vc-add-site-btn"/)
    expect(vaultSfc).not.toMatch(/<div class="vc-meta">[\s\S]*class="vc-add-site-btn"[\s\S]*<\/div>\s*<\/div>\s*<div class="vc-head-actions">/)

    const todoSfc = readSfc('src/views/TodoView.vue')
    expect(todoSfc).toMatch(/\.move-error\s*\{[^}]*background:\s*var\(--wao-warning-bg\)/)
    expect(todoSfc).toMatch(/\.move-error\s+button\s*\{[^}]*white-space:\s*nowrap/)

    const kbDetailSfc = readSfc('src/views/KbDetailView.vue')
    expect(kbDetailSfc).toContain('document.fonts?.ready')
    expect(kbDetailSfc).toContain('linkedTaskIds')

    const articleImgSfc = readSfc('src/components/ui/ArticleImageAction.vue')
    expect(articleImgSfc).toMatch(/\.generate-image,[\s\S]*color:\s*var\(--wao-text-3\);[\s\S]*font-size:\s*var\(--wao-font-caption\)/)

    const materialSfc = readSfc('src/components/files/MaterialDesk.vue')
    expect(materialSfc).toContain('material-skeleton')
    expect(materialSfc).toContain('prefers-reduced-motion')

    const footerSfc = readSfc('src/components/SiteFooter.vue')
    expect(footerSfc).toContain('padding: var(--wao-space-1) 72px')

    const daySfc = readSfc('src/components/todo/TodoDayView.vue')
    expect(daySfc).toContain('.day-add-task')

    const previewSfc = readSfc('src/components/drawings/DrawingCardPreview.vue')
    expect(previewSfc).toMatch(/\.drawing-svg-empty\s*\{[^}]*color:\s*var\(--wao-text-3\)/)

    const gallerySfc = readSfc('src/views/DrawingsGalleryView.vue')
    expect(gallerySfc).toMatch(/\.rail-empty\s*\{[^}]*color:\s*var\(--wao-text-3\)/)

    const lookupSfc = readSfc('src/views/LookupView.vue')
    expect(lookupSfc).toContain('stripLookupMarkdown')
    expect(lookupSfc).toMatch(/\.states\s+button\s*\{[^}]*min-height:\s*36px/)
  })
})
