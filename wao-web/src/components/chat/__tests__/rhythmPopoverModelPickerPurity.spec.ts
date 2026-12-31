import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { AuthSession } from '@/api/auth'
import type { Participant, Room } from '@/api/conversations'
import { fetchAskAiModels, type AskAiModelCatalog } from '@/api/askAiModels'
import AskAiModelPicker from '@/components/ai/AskAiModelPicker.vue'
import DirectRhythmPopover from '@/components/chat/DirectRhythmPopover.vue'
import { resetAskAiModelPoolForTests } from '@/composables/useAskAiModelPool'
import { useConversations } from '@/stores/conversations'
import { useSessionStore } from '@/stores/session'
import { useWaterRestReminder } from '@/stores/waterRestReminder'

vi.mock('@/api/askAiModels', () => ({
  fetchAskAiModels: vi.fn(),
  refreshAskAiModels: vi.fn(),
}))

const TARGET_FILES = [
  '../DirectRhythmPopover.vue',
  '../../ai/AskAiModelPicker.vue',
] as const

function readComponentSource(relativePath: string): string {
  return readFileSync(resolve(__dirname, relativePath), 'utf8')
}

function extractStyleBlocks(source: string): string {
  const matches = source.match(/<style\b[^>]*>[\s\S]*?<\/style>/gi) ?? []
  return matches.join('\n')
}

const sampleRoom: Room = {
  id: 'room-e86',
  title: '星野',
  direct: true,
  ownerId: 'me',
  joinedSeq: 0,
  readSeq: 0,
  lastSeq: 5,
  updatedAt: '2026-12-31T10:00:00Z',
  unread: 0,
  muted: false,
  pinned: false,
  preview: null,
}

const sampleCatalog: AskAiModelCatalog = {
  provider: 'orca',
  defaultSelection: 'auto',
  healthy: true,
  stale: false,
  updatedAt: '2026-12-31T10:00:00Z',
  statusMessage: '已连接模型池',
  groups: [
    {
      agent: 'antigravity',
      label: 'Antigravity',
      isDefault: false,
      models: [
        {
          key: 'antigravity:gemini-4-neon',
          agent: 'antigravity',
          agentLabel: 'Antigravity',
          modelId: 'gemini-4-neon',
          label: 'Gemini Neon',
          description: '多模态深度推理模型',
          isDefault: true,
          defaultEffort: 'high',
          efforts: ['low', 'medium', 'high'],
          status: 'available',
          available: true,
          cooldownUntil: null,
          cooldownRemainingSeconds: 0,
          cooldownReason: null,
        },
      ],
    },
  ],
}

const popoverStub = {
  name: 'WaoPopover',
  template: '<div class="wao-popover-stub"><slot /></div>',
  props: ['anchor', 'width', 'above', 'alignStart'],
  emits: ['close'],
}

describe('E86 私聊节奏弹层与 AI 模型选择器减噪及无限动画清零守卫', () => {
  beforeEach(() => {
    localStorage.clear()
    resetAskAiModelPoolForTests()
    vi.clearAllMocks()
    document.body.innerHTML = ''
    setActivePinia(createPinia())
    useSessionStore().account = {
      accountId: 'acc-e86',
      member: { id: 'me', name: '林晓' },
    } as AuthSession
    const inbox = useConversations()
    inbox.ready = true
    inbox.state = { rooms: [sampleRoom], people: [], calls: [] }
    vi.mocked(fetchAskAiModels).mockResolvedValue(sampleCatalog)
  })

  afterEach(() => {
    document.body.innerHTML = ''
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('两组件源码严格满足 0 infinite、0 backdrop-filter、0 will-change，且无残留历史无限动画', () => {
    for (const rel of TARGET_FILES) {
      const source = readComponentSource(rel)
      const style = extractStyleBlocks(source)

      expect(style, `${rel} 不得包含 infinite 动画`).not.toMatch(/\binfinite\b/i)
      expect(source, `${rel} 不得包含 backdrop-filter`).not.toMatch(/backdrop-filter/i)
      expect(style, `${rel} 不得包含 will-change`).not.toMatch(/will-change/i)
    }

    const rhythmSrc = readComponentSource('../DirectRhythmPopover.vue')
    expect(rhythmSrc).not.toContain('waoPulse')
    expect(rhythmSrc).toContain('onBeforeUnmount')
    expect(rhythmSrc).toContain("window.removeEventListener('keydown'")

    const pickerSrc = readComponentSource('../../ai/AskAiModelPicker.vue')
    expect(pickerSrc).not.toContain('ask-model-rotate')
    expect(pickerSrc).not.toContain('ask-model-spin')
    expect(pickerSrc).toContain('onBeforeUnmount')
    expect(pickerSrc).toContain("window.removeEventListener('keydown'")
  })

  it('DirectRhythmPopover 去冗余文案、保持最多 1 个实心品牌蓝主操作，并支持 Esc 关闭与卸载清理', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const now = Date.parse('2026-12-31T11:30:00+08:00')
    vi.setSystemTime(now)

    const anchor = document.createElement('button')
    document.body.appendChild(anchor)

    const peer: Participant = {
      roomId: sampleRoom.id,
      memberId: 'xingye',
      name: '星野',
      joinedSeq: 0,
      readSeq: 0,
      lastWaterAt: now - 30 * 60_000,
      lastReadyAt: now - 90 * 60_000,
      lastOfflineAt: null,
      lastMeditateAt: null,
      meditateTodayCount: 0,
    }
    const mine: Participant = {
      roomId: sampleRoom.id,
      memberId: 'me',
      name: '林晓',
      joinedSeq: 0,
      readSeq: 0,
      lastWaterAt: now - 75 * 60_000,
      lastReadyAt: now - 90 * 60_000,
      lastOfflineAt: null,
      lastMeditateAt: null,
      meditateTodayCount: 0,
    }

    const restStore = useWaterRestReminder()
    restStore.startMeditationRest(now - 15_000, sampleRoom)
    restStore.tickRest(now)

    const removeSpy = vi.spyOn(window, 'removeEventListener')
    const onClose = vi.fn()
    const wrapper = mount(DirectRhythmPopover, {
      props: { anchor, room: sampleRoom, peer, mine, onClose },
      global: { stubs: { WaoPopover: popoverStub } },
      attachTo: document.body,
    })

    // 去除冗余文案
    expect(wrapper.text()).not.toContain('一键直达')

    // 即使同时喝水超期与冥想进行中，实心品牌蓝主操作最多 1 个
    const solidPrimaryBtns = wrapper.findAll('.rhythm-btn--water-solid, .rhythm-btn--primary')
    expect(solidPrimaryBtns.length).toBeLessThanOrEqual(1)

    // 按 Esc 触发关闭
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await flushPromises()
    expect(onClose).toHaveBeenCalledTimes(1)

    // 卸载后清理 window keydown 监听
    wrapper.unmount()
    expect(removeSpy.mock.calls.some(([ev]) => ev === 'keydown')).toBe(true)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await flushPromises()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('AskAiModelPicker 展开后支持 Esc 关闭，并在关闭与卸载时清理监听', async () => {
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    const wrapper = mount(AskAiModelPicker, {
      attachTo: document.body,
      global: { stubs: { WaoPopover: popoverStub } },
    })

    await wrapper.get('.ask-model-trigger').trigger('click')
    await flushPromises()

    expect(wrapper.find('.wao-popover-stub').exists()).toBe(true)
    expect(wrapper.text()).toContain('跨厂商自动择优并故障切换')
    expect(wrapper.text()).not.toContain('遇额度或异常自动切换重试')

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await flushPromises()
    expect(wrapper.find('.wao-popover-stub').exists()).toBe(false)
    expect(removeSpy.mock.calls.some(([ev]) => ev === 'keydown')).toBe(true)

    wrapper.unmount()
  })
})
