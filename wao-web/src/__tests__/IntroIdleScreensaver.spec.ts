import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, ref } from 'vue'
import { mount } from '@vue/test-utils'
import IntroIdleScreensaver from '@/components/intro/IntroIdleScreensaver.vue'
import type { IntroTheme } from '@/data/introLanding'

function mockMatchMedia(overrides: Record<string, boolean> = {}) {
  const fn = vi.fn((query: string): MediaQueryList => {
    const matches = overrides[query] ?? (query === '(pointer: fine)')
    return {
      matches,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(() => true),
    } as unknown as MediaQueryList
  })
  Object.defineProperty(window, 'matchMedia', { writable: true, configurable: true, value: fn })
}

function setDocumentHidden(hidden: boolean) {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => (hidden ? 'hidden' : 'visible'),
  })
  document.dispatchEvent(new Event('visibilitychange'))
}

function createHost(opts?: {
  theme?: IntroTheme
  reducedMotion?: boolean
  paused?: boolean
  idleTimeoutMs?: number
}) {
  return defineComponent({
    components: { IntroIdleScreensaver },
    setup() {
      const active = ref(false)
      const theme = ref<IntroTheme>(opts?.theme ?? 'dark')
      const reducedMotion = ref(opts?.reducedMotion ?? false)
      const paused = ref(opts?.paused ?? false)
      return { active, theme, reducedMotion, paused, idleTimeoutMs: opts?.idleTimeoutMs ?? 60_000 }
    },
    template: `
      <div class="intro-page" :data-intro-theme="theme">
        <input data-testid="demo-input" type="text" />
        <IntroIdleScreensaver
          v-model="active"
          :theme="theme"
          :reduced-motion="reducedMotion"
          :paused="paused"
          :idle-timeout-ms="idleTimeoutMs"
        />
      </div>
    `,
  })
}

describe('IntroIdleScreensaver 60s 静置全屏像素星海屏保与安全护栏', () => {
  let scrollYValue = 0
  let scrollToSpy: ReturnType<typeof vi.fn>
  let rafSpy: ReturnType<typeof vi.spyOn>
  let cancelRafSpy: ReturnType<typeof vi.spyOn>
  let mockCtx: {
    setTransform: ReturnType<typeof vi.fn>
    createLinearGradient: ReturnType<typeof vi.fn>
    fillRect: ReturnType<typeof vi.fn>
    save: ReturnType<typeof vi.fn>
    restore: ReturnType<typeof vi.fn>
    fillStyle: unknown
    globalAlpha: number
  }
  let gradientStops: Array<[number, string]>

  beforeEach(() => {
    vi.useFakeTimers()
    scrollYValue = 420
    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 1440 })
    Object.defineProperty(window, 'innerHeight', { writable: true, configurable: true, value: 900 })
    Object.defineProperty(window, 'scrollY', {
      configurable: true,
      get: () => scrollYValue,
    })
    scrollToSpy = vi.fn((_x: number, y: number) => {
      scrollYValue = y
    })
    window.scrollTo = scrollToSpy as unknown as typeof window.scrollTo

    gradientStops = []
    mockCtx = {
      setTransform: vi.fn(),
      createLinearGradient: vi.fn(() => ({
        addColorStop: (offset: number, color: string) => {
          gradientStops.push([offset, color])
        },
      })),
      fillRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      fillStyle: '',
      globalAlpha: 1,
    }
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      mockCtx as unknown as CanvasRenderingContext2D,
    )

    let nextId = 1
    rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      const id = nextId++
      setTimeout(() => cb(performance.now()), 16)
      return id
    })
    cancelRafSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})

    setDocumentHidden(false)
    mockMatchMedia({ '(pointer: fine)': true, '(pointer: coarse)': false })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  it('桌面端细指针静置满 60s 自动触发，450ms 防误退保护生效，之后移动 >6px 或按键退出且严格保持 scrollY (delta = 0px)', async () => {
    const wrapper = mount(createHost(), { attachTo: document.body })

    // 59s -> not active yet
    vi.advanceTimersByTime(59_000)
    await wrapper.vm.$nextTick()
    expect(wrapper.vm.active).toBe(false)

    // +1s -> 60s reached -> activates
    vi.advanceTimersByTime(1_000)
    await wrapper.vm.$nextTick()
    expect(wrapper.vm.active).toBe(true)
    expect(wrapper.get('[data-testid="intro-idle-screensaver"]').classes()).toContain('active')

    // Within 450ms guard -> click / keydown / move must NOT exit
    vi.advanceTimersByTime(300)
    window.dispatchEvent(new Event('pointerdown'))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await wrapper.vm.$nextTick()
    expect(wrapper.vm.active).toBe(true)

    // After 450ms guard -> tiny pointermove <= 6px does NOT exit
    vi.advanceTimersByTime(200)
    window.dispatchEvent(new MouseEvent('pointermove', { clientX: 100, clientY: 100 }))
    window.dispatchEvent(new MouseEvent('pointermove', { clientX: 103, clientY: 102 }))
    await wrapper.vm.$nextTick()
    expect(wrapper.vm.active).toBe(true)

    // Large pointermove > 6px exits and keeps exact scrollY = 420
    window.dispatchEvent(new MouseEvent('pointermove', { clientX: 120, clientY: 100 }))
    await wrapper.vm.$nextTick()
    expect(wrapper.vm.active).toBe(false)
    expect(window.scrollY).toBe(420)

    // Re-enter via 60s idle and wake with wheel -> wheel prevented, scrollY untouched
    vi.advanceTimersByTime(60_000)
    await wrapper.vm.$nextTick()
    expect(wrapper.vm.active).toBe(true)
    vi.advanceTimersByTime(500)
    const wheelEv = new WheelEvent('wheel', { deltaY: 80, cancelable: true })
    window.dispatchEvent(wheelEv)
    await wrapper.vm.$nextTick()
    expect(wheelEv.defaultPrevented).toBe(true)
    expect(wrapper.vm.active).toBe(false)
    expect(window.scrollY).toBe(420)

    wrapper.unmount()
  })

  it('输入框聚焦或弹窗打开时暂停 60s 静置计时，不打断用户操作', async () => {
    const wrapper = mount(createHost(), { attachTo: document.body })

    // Focus input -> timer paused
    const input = wrapper.get('[data-testid="demo-input"]').element as HTMLInputElement
    input.focus()
    input.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    vi.advanceTimersByTime(120_000)
    await wrapper.vm.$nextTick()
    expect(wrapper.vm.active).toBe(false)

    // Blur input -> resumes timer, triggers after 60s
    input.blur()
    input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    vi.advanceTimersByTime(60_000)
    await wrapper.vm.$nextTick()
    expect(wrapper.vm.active).toBe(true)

    // Reset and verify open modal dialog blocks trigger
    wrapper.vm.active = false
    await wrapper.vm.$nextTick()
    const modal = document.createElement('div')
    modal.setAttribute('role', 'dialog')
    modal.setAttribute('aria-modal', 'true')
    document.body.appendChild(modal)

    vi.advanceTimersByTime(120_000)
    await wrapper.vm.$nextTick()
    expect(wrapper.vm.active).toBe(false)

    modal.remove()
    wrapper.unmount()
  })

  it('document.visibilityState 切去后台立即停帧并重置静置计时', async () => {
    const wrapper = mount(createHost(), { attachTo: document.body })

    // Advance 45s then switch tab hidden -> resets countdown
    vi.advanceTimersByTime(45_000)
    setDocumentHidden(true)
    vi.advanceTimersByTime(120_000)
    await wrapper.vm.$nextTick()
    expect(wrapper.vm.active).toBe(false)

    // Return to visible -> fresh 60s required
    setDocumentHidden(false)
    vi.advanceTimersByTime(40_000)
    await wrapper.vm.$nextTick()
    expect(wrapper.vm.active).toBe(false)
    vi.advanceTimersByTime(20_000)
    await wrapper.vm.$nextTick()
    expect(wrapper.vm.active).toBe(true)

    // Switch hidden while active -> cancels rAF immediately
    cancelRafSpy.mockClear()
    setDocumentHidden(true)
    expect(cancelRafSpy).toHaveBeenCalled()

    wrapper.unmount()
  })

  it('prefers-reduced-motion 自动禁用静置全屏屏保与 rAF 动画循环', async () => {
    const wrapper = mount(createHost({ reducedMotion: true }), { attachTo: document.body })

    vi.advanceTimersByTime(120_000)
    await wrapper.vm.$nextTick()
    expect(wrapper.vm.active).toBe(false)

    // Even if manually previewed under reducedMotion, rAF loop must NOT start (static frame only)
    rafSpy.mockClear()
    wrapper.vm.active = true
    await wrapper.vm.$nextTick()
    expect(rafSpy).not.toHaveBeenCalled()
    expect(mockCtx.fillRect).toHaveBeenCalled()

    wrapper.unmount()
  })

  it('移动端窄屏 (<768px) 或粗指针默认关闭自动静置触发', async () => {
    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 390 })
    const mobileWrapper = mount(createHost(), { attachTo: document.body })
    vi.advanceTimersByTime(120_000)
    await mobileWrapper.vm.$nextTick()
    expect(mobileWrapper.vm.active).toBe(false)
    mobileWrapper.unmount()

    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 1024 })
    mockMatchMedia({ '(pointer: coarse)': true, '(pointer: fine)': false })
    const coarseWrapper = mount(createHost(), { attachTo: document.body })
    vi.advanceTimersByTime(120_000)
    await coarseWrapper.vm.$nextTick()
    expect(coarseWrapper.vm.active).toBe(false)
    coarseWrapper.unmount()
  })

  it('浅色主题屏保使用晨雾浅海画布 (#eef6fb → #d9edf5)，绝不黑屏闪烁', async () => {
    const wrapper = mount(createHost({ theme: 'light' }), { attachTo: document.body })
    wrapper.vm.active = true
    await wrapper.vm.$nextTick()
    vi.advanceTimersByTime(32)
    await wrapper.vm.$nextTick()

    expect(gradientStops.some(([stop, col]) => stop === 0 && col.toLowerCase() === '#eef6fb')).toBe(
      true,
    )
    expect(gradientStops.some(([stop, col]) => stop === 1 && col.toLowerCase() === '#d9edf5')).toBe(
      true,
    )
    wrapper.unmount()
  })
})
