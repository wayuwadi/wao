import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import OrcaNeedsYouPicker from '@/components/orca/OrcaNeedsYouPicker.vue'
import type { OrcaNeedsYouSnapshot } from '@/utils/desktopHost'

const sampleSnapshot = (): OrcaNeedsYouSnapshot => ({
  installed: true,
  running: true,
  updatedAt: Date.now(),
  worktreesUpdatedAt: Date.now(),
  needsYouCount: 2,
  workingCount: 1,
  bots: [],
  items: [
    {
      uid: 'u1',
      number: 11,
      botId: 'bot-wao',
      botName: 'WAO-研发负责人',
      title: '确认快捷键默认值',
      status: 'needs_you',
      lastEventId: 'e12',
      questionEventId: 'e10',
      questionGist: '请选择默认快捷键',
      questionText: '请选择默认快捷键',
      decisions: [
        {
          question: '使用哪组快捷键？',
          multi: false,
          replies: [
            { label: '⌘ ⇧ ?', recommended: true },
            { label: '⌥ ⇧ O', recommended: false },
          ],
        },
      ],
      lastActivityAt: Date.now() - 120_000,
      createdAt: Date.now() - 300_000,
      updatedAt: Date.now() - 120_000,
      dedupeKey: 'u1:e10',
    },
    {
      uid: 'u2',
      number: 22,
      botId: 'bot-mac',
      botName: 'Mac 小管家',
      title: '清理旧缓存目录',
      status: 'needs_you',
      lastEventId: 'e5',
      questionEventId: 'e5',
      questionGist: '是否删除 7 天前的暂存图片？',
      questionText: '是否删除 7 天前的暂存图片？',
      decisions: [],
      lastActivityAt: Date.now() - 600_000,
      createdAt: Date.now() - 900_000,
      updatedAt: Date.now() - 600_000,
      dedupeKey: 'u2:e5',
    },
  ],
})

const wrappers: ReturnType<typeof mount>[] = []
afterEach(() => {
  while (wrappers.length) wrappers.pop()?.unmount()
})

describe('OrcaNeedsYouPicker', () => {
  it('展示编号徽标、高亮项问题摘要与推荐选项以及底栏提示', async () => {
    const wrapper = mount(OrcaNeedsYouPicker, {
      attachTo: document.body,
      props: {
        getSnapshot: vi.fn().mockResolvedValue(sampleSnapshot()),
        refresh: vi.fn().mockResolvedValue(sampleSnapshot()),
        openItem: vi.fn().mockResolvedValue(true),
        hide: vi.fn().mockResolvedValue(true),
      },
    })
    wrappers.push(wrapper)
    await flushPromises()

    expect(wrapper.findAll('.picker-row')).toHaveLength(2)
    expect(wrapper.get('.picker-count').text()).toBe('2')
    expect(wrapper.get('.row-preview').text()).toContain('使用哪组快捷键？')
    expect(wrapper.get('.preview-chip.recommended').text()).toContain('⌘ ⇧ ?')
    expect(wrapper.get('.preview-chip.recommended').text()).toContain('推荐')
    expect(wrapper.get('.picker-foot').text()).toContain('1–9 秒选快捷回复')
    expect(wrapper.get('.picker-foot').text()).toContain('⌘ ⌥ ↓ / ⌘ ⌥ ↑')
  })

  it('支持 1-9 秒跳、↑↓+Enter、R 刷新、Esc 隐藏与 IME 忽略', async () => {
    const openItem = vi.fn().mockResolvedValue(true)
    const refresh = vi.fn().mockResolvedValue(sampleSnapshot())
    const hide = vi.fn().mockResolvedValue(true)
    const wrapper = mount(OrcaNeedsYouPicker, {
      attachTo: document.body,
      props: {
        getSnapshot: vi.fn().mockResolvedValue(sampleSnapshot()),
        refresh,
        openItem,
        hide,
      },
    })
    wrappers.push(wrapper)
    await flushPromises()

    // IME composing should be ignored.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '1', isComposing: true }))
    expect(openItem).not.toHaveBeenCalled()

    // Press ArrowDown then Enter opens second item.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }))
    await flushPromises()
    expect(wrapper.get('.row-preview').text()).toContain('是否删除 7 天前的暂存图片？')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
    await flushPromises()
    expect(openItem).toHaveBeenLastCalledWith('bot-mac', 22)

    // Press digit 1 jumps directly to first item.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '1' }))
    await flushPromises()
    expect(openItem).toHaveBeenLastCalledWith('bot-wao', 11)

    // Press R refreshes.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r' }))
    await flushPromises()
    expect(refresh).toHaveBeenCalledTimes(1)

    // Press Escape hides panel.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    expect(hide).toHaveBeenCalledTimes(1)
  })
})
