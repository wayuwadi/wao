import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import OrcaNeedsYouPicker from '@/components/orca/OrcaNeedsYouPicker.vue'
import type { OrcaNeedsYouSnapshot, OrcaPickerDisplayState } from '@/utils/desktopHost'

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

  it('空待决定 Tips 模式展示对勾与文案，支持点击或 Esc 关闭且忽略列表快捷键', async () => {
    const getSnapshot = vi.fn().mockResolvedValue(sampleSnapshot())
    const refresh = vi.fn().mockResolvedValue(sampleSnapshot())
    const openItem = vi.fn().mockResolvedValue(true)
    const hide = vi.fn().mockResolvedValue(true)
    const wrapper = mount(OrcaNeedsYouPicker, {
      attachTo: document.body,
      props: {
        initialMode: 'tip',
        initialTipKind: 'empty',
        getSnapshot,
        refresh,
        openItem,
        hide,
      },
    })
    wrappers.push(wrapper)
    await flushPromises()

    expect(wrapper.find('.orca-tip.is-empty').exists()).toBe(true)
    expect(wrapper.find('.picker-list').exists()).toBe(false)
    expect(wrapper.get('.tip-icon i').classes()).toContain('ri-checkbox-circle-line')
    expect(wrapper.get('.tip-text').text()).toBe('当前暂无待确认的 Orca 决策')
    expect(getSnapshot).not.toHaveBeenCalled()

    window.dispatchEvent(new KeyboardEvent('keydown', { key: '1' }))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r' }))
    await flushPromises()
    expect(openItem).not.toHaveBeenCalled()
    expect(refresh).not.toHaveBeenCalled()

    await wrapper.get('.orca-tip').trigger('click')
    expect(hide).toHaveBeenCalledTimes(1)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(hide).toHaveBeenCalledTimes(2)
  })

  it('Orca 未运行 Tips 模式展示信息图标与离线文案并支持点击关闭', async () => {
    const hide = vi.fn().mockResolvedValue(true)
    const wrapper = mount(OrcaNeedsYouPicker, {
      attachTo: document.body,
      props: {
        initialMode: 'tip',
        initialTipKind: 'offline',
        getSnapshot: vi.fn().mockResolvedValue(sampleSnapshot()),
        refresh: vi.fn().mockResolvedValue(sampleSnapshot()),
        openItem: vi.fn().mockResolvedValue(true),
        hide,
      },
    })
    wrappers.push(wrapper)
    await flushPromises()

    expect(wrapper.find('.orca-tip.is-offline').exists()).toBe(true)
    expect(wrapper.get('.tip-icon i').classes()).toContain('ri-information-line')
    expect(wrapper.get('.tip-text').text()).toBe('Orca 当前未运行')

    await wrapper.get('.orca-tip').trigger('click')
    expect(hide).toHaveBeenCalledTimes(1)
  })

  it('支持从 Tips 切换到完整选择器列表并忽略过期代际号事件', async () => {
    let emitMode: ((state: OrcaPickerDisplayState) => void) | undefined
    const getSnapshot = vi.fn().mockResolvedValue(sampleSnapshot())
    const openItem = vi.fn().mockResolvedValue(true)
    const refresh = vi.fn().mockResolvedValue(sampleSnapshot())
    const hide = vi.fn().mockResolvedValue(true)
    const wrapper = mount(OrcaNeedsYouPicker, {
      attachTo: document.body,
      props: {
        initialMode: 'tip',
        initialTipKind: 'empty',
        getSnapshot,
        refresh,
        openItem,
        hide,
        onModeChanged: async (handler) => {
          emitMode = handler
          return () => {
            emitMode = undefined
          }
        },
      },
    })
    wrappers.push(wrapper)
    await flushPromises()

    expect(wrapper.get('.tip-text').text()).toBe('当前暂无待确认的 Orca 决策')

    // Switch empty -> offline via onModeChanged.
    emitMode?.({ mode: 'tip', tipKind: 'offline', generation: 2 })
    await flushPromises()
    expect(wrapper.get('.tip-text').text()).toBe('Orca 当前未运行')

    // Switch tip -> picker via window event.
    window.dispatchEvent(
      new CustomEvent<OrcaPickerDisplayState>('wao-orca-picker-mode', {
        detail: { mode: 'picker', generation: 3 },
      }),
    )
    await flushPromises()
    expect(wrapper.find('.orca-tip').exists()).toBe(false)
    expect(wrapper.findAll('.picker-row')).toHaveLength(2)
    expect(getSnapshot).toHaveBeenCalledTimes(1)

    // Stale lower-generation tip event must be ignored.
    emitMode?.({ mode: 'tip', tipKind: 'empty', generation: 1 })
    await flushPromises()
    expect(wrapper.find('.orca-tip').exists()).toBe(false)
    expect(wrapper.findAll('.picker-row')).toHaveLength(2)

    // Full picker keyboard shortcuts work after mode switch.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }))
    await flushPromises()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
    await flushPromises()
    expect(openItem).toHaveBeenLastCalledWith('bot-mac', 22)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: '1' }))
    await flushPromises()
    expect(openItem).toHaveBeenLastCalledWith('bot-wao', 11)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r' }))
    await flushPromises()
    expect(refresh).toHaveBeenCalledTimes(1)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    expect(hide).toHaveBeenCalledTimes(1)
  })
})

describe('OrcaNeedsYouPicker 预览清洗', () => {
  it('高亮项的问题摘要与标题不露出 Markdown 语法', async () => {
    const snapshot = sampleSnapshot()
    snapshot.items[0]!.title = '确认 **快捷键** 默认值'
    snapshot.items[0]!.decisions = []
    snapshot.items[0]!.questionGist = '是否使用 `⌘ ⇧ ?`？见 [说明](https://x.test/doc'
    const wrapper = mount(OrcaNeedsYouPicker, {
      attachTo: document.body,
      props: {
        getSnapshot: vi.fn().mockResolvedValue(snapshot),
        refresh: vi.fn().mockResolvedValue(snapshot),
        openItem: vi.fn().mockResolvedValue(true),
        hide: vi.fn().mockResolvedValue(true),
      },
    })
    wrappers.push(wrapper)
    await flushPromises()
    expect(wrapper.get('.row-title').text()).toBe('确认 快捷键 默认值')
    expect(wrapper.get('.preview-text').text()).toBe('是否使用 ⌘ ⇧ ?？见 说明')
  })
})

describe('OrcaNeedsYouPicker 多问与配对服务器兼容', () => {
  it('展示远端服务器徽标与 0/4 问进度，部分已答时优先预览首个未答题并正常跳转', async () => {
    const openItem = vi.fn().mockResolvedValue(true)
    const snapshot = {
      installed: true,
      running: true,
      updatedAt: Date.now(),
      worktreesUpdatedAt: Date.now(),
      needsYouCount: 2,
      workingCount: 0,
      bots: [],
      items: [
        {
          uid: 'u-remote-79',
          number: 79,
          botId: 'bot-pd-24h',
          botName: '产品经理-乔布斯（24h）',
          serverName: 'Home-Win32G',
          environment: 'env-home-win',
          title: '伴随视频框缺陷修复',
          status: 'needs_you',
          lastEventId: 'e964',
          questionEventId: 'e963',
          questionGist: '请拍板 4 项问题',
          questionText: '请拍板 4 项问题',
          decisions: [
            { question: '问题 1?', multi: false, answered: false, replies: [{ label: '仅 WAO 内', recommended: true }] },
            { question: '问题 2?', multi: false, answered: false, replies: [{ label: '微胶囊', recommended: true }] },
            { question: '问题 3?', multi: false, answered: false, replies: [{ label: '自动退场', recommended: true }] },
            { question: '问题 4?', multi: false, answered: false, replies: [{ label: '旗舰精雕', recommended: true }] },
          ],
          lastActivityAt: Date.now() - 60_000,
          createdAt: Date.now() - 120_000,
          updatedAt: Date.now() - 60_000,
          dedupeKey: 'u-remote-79:e963',
        },
        {
          uid: 'u-remote-80',
          number: 80,
          botId: 'bot-pd-24h',
          botName: '产品经理-乔布斯（24h）',
          serverName: 'Home-Win32G',
          environment: 'env-home-win',
          title: '部分已答多问项',
          status: 'needs_you',
          lastEventId: 'e10',
          questionEventId: 'e9',
          questionGist: '待继续回答',
          questionText: '待继续回答',
          decisions: [
            { question: '已答问题 1?', multi: false, answered: true, replies: [{ label: '已选', recommended: false }] },
            { question: '未答问题 2?', multi: false, answered: false, replies: [{ label: '推荐方案', recommended: true }] },
            { question: '未答问题 3?', multi: false, answered: false, replies: [{ label: 'C', recommended: false }] },
            { question: '未答问题 4?', multi: false, answered: false, replies: [{ label: 'D', recommended: false }] },
          ],
          lastActivityAt: Date.now() - 180_000,
          createdAt: Date.now() - 240_000,
          updatedAt: Date.now() - 180_000,
          dedupeKey: 'u-remote-80:e9',
        },
      ],
    } as unknown as OrcaNeedsYouSnapshot

    const wrapper = mount(OrcaNeedsYouPicker, {
      attachTo: document.body,
      props: {
        getSnapshot: vi.fn().mockResolvedValue(snapshot),
        refresh: vi.fn().mockResolvedValue(snapshot),
        openItem,
        hide: vi.fn().mockResolvedValue(true),
      },
    })
    wrappers.push(wrapper)
    await flushPromises()

    const rows = wrapper.findAll('.picker-row')
    expect(rows).toHaveLength(2)
    expect(rows[0]!.get('.row-server').text()).toBe('Home-Win32G')
    expect(rows[0]!.get('.row-progress').text()).toBe('0/4 问')
    expect(rows[0]!.get('.row-preview').text()).toContain('问题 1?')
    expect(rows[0]!.get('.preview-chip.recommended').text()).toContain('仅 WAO 内')

    // 切到第二条（1/4 已答），应跳过已答第 1 题并预览未答第 2 题。
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }))
    await flushPromises()
    expect(rows[1]!.get('.row-progress').text()).toBe('1/4 问')
    expect(rows[1]!.get('.row-preview').text()).toContain('未答问题 2?')
    expect(rows[1]!.get('.preview-chip.recommended').text()).toContain('推荐方案')

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
    await flushPromises()
    expect(openItem).toHaveBeenCalledWith('bot-pd-24h', 80)
  })

  it('向后兼容无 serverName 与 answered 字段的旧版单问条目', async () => {
    const legacy = sampleSnapshot()
    legacy.items = [legacy.items[0]!]
    const wrapper = mount(OrcaNeedsYouPicker, {
      attachTo: document.body,
      props: {
        getSnapshot: vi.fn().mockResolvedValue(legacy),
        refresh: vi.fn().mockResolvedValue(legacy),
        openItem: vi.fn().mockResolvedValue(true),
        hide: vi.fn().mockResolvedValue(true),
      },
    })
    wrappers.push(wrapper)
    await flushPromises()

    expect(wrapper.find('.row-server').exists()).toBe(false)
    expect(wrapper.find('.row-progress').exists()).toBe(false)
    expect(wrapper.get('.row-preview').text()).toContain('使用哪组快捷键？')
  })
})
