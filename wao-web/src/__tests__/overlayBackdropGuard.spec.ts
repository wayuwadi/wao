import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/api/chatReviews', () => ({
  createSharedChatReview: vi.fn(),
  fetchChatReview: vi.fn().mockResolvedValue(null),
  fetchChatReviews: vi.fn().mockResolvedValue({ activeRun: null, history: [] }),
  fetchChatReviewAutomation: vi.fn().mockResolvedValue({
    enabled: false,
    intervalSeconds: 21600,
    rangeKind: 'MESSAGES',
    rangeValue: 20,
    focus: '',
    aiCapabilityId: 'local-codex',
    nextFireAt: null,
  }),
  rerunChatReview: vi.fn(),
  retryChatReview: vi.fn(),
  saveChatReviewAutomation: vi.fn(),
}))

vi.mock('@/api/assistant', () => ({
  fetchAiCapabilities: vi.fn().mockResolvedValue([
    { id: 'local-codex', label: '本地 Codex', model: 'codex', available: true },
  ]),
}))

import ChatReviewPanel from '@/components/chat/ChatReviewPanel.vue'

const GUARDED_OVERLAY_FILES = [
  'components/overlays/DailyRitualCapsule.vue',
  'components/overlays/SpeechReaderMiniBar.vue',
  'components/navigation/PageSectionNav.vue',
  'components/assistant/AiAssistantPanel.vue',
  'components/chat/ChatReviewPanel.vue',
] as const

const SOLID_SURFACE_FILES = [
  'components/overlays/DailyRitualCapsule.vue',
  'components/overlays/SpeechReaderMiniBar.vue',
  'components/navigation/PageSectionNav.vue',
] as const

const MASK_FILES = [
  'components/assistant/AiAssistantPanel.vue',
  'components/chat/ChatReviewPanel.vue',
] as const

function stripComments(source: string): string {
  return source
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
}

function findActiveBackdropFilterDeclarations(source: string): string[] {
  const cleaned = stripComments(source)
  const matches = cleaned.matchAll(/(?:-webkit-)?backdrop-filter\s*:\s*([^;}\n]+)/gi)
  const active: string[] = []
  for (const match of matches) {
    const value = (match[1] ?? '').trim().toLowerCase()
    if (value !== 'none') {
      active.push(match[0].trim())
    }
  }
  return active
}

describe('E9 全局登录态浮层与常驻导航 backdrop-filter 红线防回归守卫', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
  })

  afterEach(() => {
    document.body.innerHTML = ''
    vi.restoreAllMocks()
  })

  it.each(GUARDED_OVERLAY_FILES)(
    '%s 源码不含任何有效 backdrop-filter 模糊声明',
    (relPath) => {
      const fullPath = resolve(__dirname, '..', relPath)
      const source = readFileSync(fullPath, 'utf8')
      const activeDecls = findActiveBackdropFilterDeclarations(source)
      expect(activeDecls, `${relPath} 检测到未清零的 backdrop-filter: ${activeDecls.join(', ')}`).toEqual([])
    },
  )

  it.each(SOLID_SURFACE_FILES)(
    '%s 使用实色卡片表面 var(--wao-bg-card) 与柔和边框 var(--wao-line)',
    (relPath) => {
      const source = readFileSync(resolve(__dirname, '..', relPath), 'utf8')
      expect(source).toContain('var(--wao-bg-card)')
      expect(source).toContain('var(--wao-line)')
    },
  )

  it.each(MASK_FILES)(
    '%s 遮罩层保留语义半透明背景 var(--wao-mask-bg) 且无 blur',
    (relPath) => {
      const source = readFileSync(resolve(__dirname, '..', relPath), 'utf8')
      expect(source).toContain('var(--wao-mask-bg)')
    },
  )

  it('ChatReviewPanel 顶栏已去除冗余工程副说明，支持 Esc 关闭且卸载零监听泄漏', async () => {
    const addSpy = vi.spyOn(window, 'addEventListener')
    const removeSpy = vi.spyOn(window, 'removeEventListener')

    const wrapper = mount(ChatReviewPanel, {
      props: { open: true },
      attachTo: document.body,
    })
    await flushPromises()

    const header = document.body.querySelector('.panel-head')
    expect(header?.textContent?.trim()).toBe('聊天复盘')
    expect(header?.querySelector('p')).toBeNull()

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    await flushPromises()
    expect(wrapper.emitted('update:open')).toEqual([[false]])

    const keydownAdded = addSpy.mock.calls.filter(([type]) => type === 'keydown').length
    expect(keydownAdded).toBe(1)

    wrapper.unmount()
    const keydownRemoved = removeSpy.mock.calls.filter(([type]) => type === 'keydown').length
    expect(keydownRemoved).toBe(1)
  })
})
