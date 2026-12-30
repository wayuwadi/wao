import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import SpeechReaderMiniBar from '@/components/overlays/SpeechReaderMiniBar.vue'
import { useSpeechReaderStore } from '@/stores/speechReader'
import { useSessionStore } from '@/stores/session'
import { useSpeechBlockHighlight } from '@/composables/useSpeechBlockHighlight'
import { buildDocumentSpeechSegments, buildWeReadNoteSegments } from '@/utils/speechSegments'

const routerPush = vi.fn()
vi.mock('vue-router', () => ({
  useRouter: () => ({ push: routerPush }),
  useRoute: () => ({ name: 'reading', fullPath: '/reading', params: {}, query: {} }),
}))

interface MockUtterance {
  text: string
  lang: string
  rate: number
  voice: SpeechSynthesisVoice | null
  onend: (() => void) | null
  onerror: ((e: { error: string }) => void) | null
}

function installMockSpeechSynthesis(voices: Array<Partial<SpeechSynthesisVoice>> = []) {
  const spoken: MockUtterance[] = []
  const cancel = vi.fn()
  const speak = vi.fn((u: MockUtterance) => {
    spoken.push(u)
  })
  const getVoices = vi.fn(() => voices as SpeechSynthesisVoice[])
  const addEventListener = vi.fn()

  class FakeUtterance {
    text: string
    lang = ''
    rate = 1
    voice: SpeechSynthesisVoice | null = null
    onend: (() => void) | null = null
    onerror: ((e: { error: string }) => void) | null = null
    constructor(text: string) {
      this.text = text
    }
  }

  Object.defineProperty(window, 'speechSynthesis', {
    configurable: true,
    writable: true,
    value: { speak, cancel, getVoices, addEventListener },
  })
  Object.defineProperty(window, 'SpeechSynthesisUtterance', {
    configurable: true,
    writable: true,
    value: FakeUtterance,
  })

  return { spoken, speak, cancel, getVoices }
}

function removeSpeechSynthesis() {
  Object.defineProperty(window, 'speechSynthesis', {
    configurable: true,
    writable: true,
    value: undefined,
  })
  Object.defineProperty(window, 'SpeechSynthesisUtterance', {
    configurable: true,
    writable: true,
    value: undefined,
  })
}

const wrappers: ReturnType<typeof mount>[] = []

function setupPinia() {
  const pinia = createPinia()
  setActivePinia(pinia)
  const session = useSessionStore()
  session.$patch({
    account: { accountId: 'acc-1', member: { id: 'm1', name: '娃哥', initial: '哥', color: '#4358d6', role: '管理员' } },
    currentUser: { id: 'm1', name: '娃哥', initial: '哥', color: '#4358d6', role: '管理员' },
  } as never)
  return { pinia }
}

beforeEach(() => {
  localStorage.clear()
  routerPush.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
  wrappers.splice(0).forEach(w => w.unmount())
  document.body.innerHTML = ''
})

describe('合规语音朗读引擎与悬浮迷你播放器', () => {
  it('优先挑选自然度高的中文语音，支持倍速切换、上一句/下一句、自动续播与定时关闭', async () => {
    vi.useFakeTimers()
    const mock = installMockSpeechSynthesis([
      { voiceURI: 'en-us', name: 'Alex', lang: 'en-US', localService: true, default: true },
      { voiceURI: 'zh-basic', name: 'Chinese Basic', lang: 'zh-CN', localService: true, default: false },
      { voiceURI: 'zh-xiaoxiao', name: 'Microsoft Xiaoxiao Online (Natural)', lang: 'zh-CN', localService: false, default: false },
    ])

    const { pinia } = setupPinia()
    const speech = useSpeechReaderStore()
    const segments = buildWeReadNoteSegments([
      {
        chapterUid: 1,
        chapterTitle: '第一章',
        items: [
          { id: 'n1', type: 'thought', markText: '简单的体验把复杂留给系统。', thoughtText: '值得在工具设计中践行', createdAt: '2026-12-30' },
          { id: 'n2', type: 'highlight', markText: '合理组织信息比堆砌按钮更重要。', thoughtText: null, createdAt: '2026-12-30' },
        ],
      },
    ])

    expect(speech.startQueue({
      sourceType: 'weread-notes',
      sourceId: 'book-1',
      sourceTitle: '《简约至上》划线笔记',
      sourceRoute: '/reading',
      segments,
    })).toBe(true)

    expect(speech.status).toBe('playing')
    expect(speech.selectedVoiceURI).toBe('zh-xiaoxiao')
    expect(mock.spoken).toHaveLength(1)
    expect(mock.spoken[0]!.voice?.voiceURI).toBe('zh-xiaoxiao')
    expect(mock.spoken[0]!.rate).toBe(1.0)

    // 切换倍速 -> 立即以新倍速重播当前句
    speech.setRate(1.5)
    expect(speech.rate).toBe(1.5)
    expect(mock.spoken).toHaveLength(2)
    expect(mock.spoken[1]!.rate).toBe(1.5)

    // 当前句自然结束 -> 自动进入下一句
    mock.spoken[1]!.onend?.()
    expect(speech.currentIndex).toBe(1)
    expect(speech.activeSegment?.noteId).toBe('n2')
    expect(mock.spoken).toHaveLength(3)

    // 上一句 / 暂停 / 继续
    speech.prev()
    expect(speech.currentIndex).toBe(0)
    speech.togglePlayPause()
    expect(speech.status).toBe('paused')
    speech.togglePlayPause()
    expect(speech.status).toBe('playing')

    // 定时关闭（15 分钟）到期自动暂停
    speech.setSleepTimer(15)
    expect(speech.sleepTimerMinutes).toBe(15)
    expect(speech.sleepRemainingSec).toBe(900)
    vi.advanceTimersByTime(15 * 60 * 1000)
    expect(speech.status).toBe('paused')
    expect(speech.sleepTimerMinutes).toBe(0)

    // 停止并关闭
    const wrapper = mount(SpeechReaderMiniBar, {
      attachTo: document.body,
      global: { plugins: [pinia] },
    })
    wrappers.push(wrapper)
    await flushPromises()
    const bar = document.body.querySelector('[data-testid="speech-mini-bar"]')
    expect(bar).not.toBeNull()

    // 展开语音/倍速/定时关闭 Popover，验证去工程词标题、无原生 select、自绘语音列表可切换，以及选择 2.0× 与 30分
    const trigger = document.body.querySelector<HTMLButtonElement>('[data-testid="speech-controls-trigger"]')!
    trigger.click()
    await flushPromises()
    const popoverEl = document.body.querySelector('[data-testid="speech-controls-popover"]')
    expect(popoverEl).not.toBeNull()
    expect(popoverEl!.textContent).toContain('语音朗读设置')
    expect(popoverEl!.textContent).not.toContain('合规')
    expect(popoverEl!.querySelector('select')).toBeNull()

    const voiceTrigger = document.body.querySelector<HTMLButtonElement>('[data-testid="speech-voice-trigger"]')!
    expect(voiceTrigger.textContent).toContain('晓晓')
    voiceTrigger.click()
    await flushPromises()
    expect(document.body.querySelector('[data-testid="speech-voice-list"]')).not.toBeNull()
    document.body.querySelector<HTMLButtonElement>('[data-testid="speech-voice-opt-zh-basic"]')?.click()
    await flushPromises()
    expect(speech.selectedVoiceURI).toBe('zh-basic')
    expect(document.body.querySelector('[data-testid="speech-voice-list"]')).toBeNull()

    document.body.querySelector<HTMLButtonElement>('[data-testid="speech-rate-opt-2"]')?.click()
    document.body.querySelector<HTMLButtonElement>('[data-testid="speech-sleep-opt-30"]')?.click()
    await flushPromises()
    expect(speech.rate).toBe(2.0)
    expect(speech.sleepTimerMinutes).toBe(30)

    document.body.querySelector<HTMLButtonElement>('[data-testid="speech-stop-btn"]')?.click()
    await flushPromises()
    expect(speech.active).toBe(false)
    expect(document.body.querySelector('[data-testid="speech-mini-bar"]')).toBeNull()
  })

  it('无 speechSynthesis 环境优雅静音回退，不抛错且仍支持上下句高亮跟随', async () => {
    removeSpeechSynthesis()
    const { pinia } = setupPinia()
    const speech = useSpeechReaderStore()

    expect(() => speech.startQueue({
      sourceType: 'kb-doc',
      sourceId: 'doc-1',
      sourceTitle: '系统架构笔记',
      sourceRoute: '/kb/kb-1?doc=doc-1',
      segments: [
        { id: 's0', text: '第一段：清晰的边界决定系统的演进速度。', blockIndex: 0 },
        { id: 's1', text: '第二段：保持轻量与克制。', blockIndex: 1 },
      ],
    })).not.toThrow()

    expect(speech.active).toBe(true)
    expect(speech.status).toBe('unsupported')
    expect(speech.unsupportedReason).toContain('暂不支持语音朗读')

    const wrapper = mount(SpeechReaderMiniBar, {
      attachTo: document.body,
      global: { plugins: [pinia] },
    })
    wrappers.push(wrapper)
    await flushPromises()
    expect(document.body.querySelector('[data-testid="speech-unsupported-badge"]')?.textContent).toContain('静音跟随')

    speech.next()
    expect(speech.currentIndex).toBe(1)
    expect(() => speech.togglePlayPause()).not.toThrow()
    speech.stop()
  })

  it('知识库文档块级高亮跟随（useSpeechBlockHighlight）精准切换 .wao-speech-active-block', async () => {
    installMockSpeechSynthesis()
    const { pinia } = setupPinia()
    const speech = useSpeechReaderStore()

    const Host = defineComponent({
      setup() {
        const box = ref<HTMLElement | null>(null)
        useSpeechBlockHighlight({
          containerRef: box,
          sourceType: 'kb-doc',
          sourceId: () => 'doc-42',
        })
        return { box }
      },
      template: `<div ref="box"><div class="ProseMirror"><p id="p0">第一段架构复盘。</p><p id="p1">第二段设计原则。</p></div></div>`,
    })

    const wrapper = mount(Host, { global: { plugins: [pinia] } })
    wrappers.push(wrapper)
    await flushPromises()

    const segments = buildDocumentSpeechSegments(wrapper.element as HTMLElement, '', '架构复盘')
    expect(segments).toHaveLength(2)
    speech.startQueue({
      sourceType: 'kb-doc',
      sourceId: 'doc-42',
      sourceTitle: '架构复盘',
      segments,
    })
    await flushPromises()

    expect(wrapper.get('#p0').classes()).toContain('wao-speech-active-block')
    expect(wrapper.get('#p1').classes()).not.toContain('wao-speech-active-block')

    speech.next()
    await flushPromises()
    expect(wrapper.get('#p0').classes()).not.toContain('wao-speech-active-block')
    expect(wrapper.get('#p1').classes()).toContain('wao-speech-active-block')

    speech.stop()
    await flushPromises()
    expect(wrapper.get('#p1').classes()).not.toContain('wao-speech-active-block')
  })
})
