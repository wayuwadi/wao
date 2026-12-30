import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineComponent } from 'vue'
import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const sseDisconnectSpy = vi.fn()
const connectConversationEventsMock = vi.fn((..._args: unknown[]) => sseDisconnectSpy)

vi.mock('@/api/conversationEvents', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/conversationEvents')>()
  return {
    ...actual,
    connectConversationEvents: (...args: Parameters<typeof actual.connectConversationEvents>) =>
      connectConversationEventsMock(...args),
  }
})

import { drawingFontPreference } from '@/composables/drawingFontPreference'
import { resetAutoEvolveStateForTest, useAutoEvolve } from '@/composables/useAutoEvolve'
import { __resetOrcaHubForTest, useOrcaHub } from '@/composables/useOrcaHub'

describe('Wave 3D · 重依赖按需切割与防泄漏回归测试', () => {
  beforeEach(() => {
    localStorage.clear()
    sseDisconnectSpy.mockClear()
    connectConversationEventsMock.mockClear()
    resetAutoEvolveStateForTest()
    __resetOrcaHubForTest()
  })

  afterEach(() => {
    resetAutoEvolveStateForTest()
    __resetOrcaHubForTest()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('drawingFontPreference 不再静态运行时导入 @excalidraw/excalidraw，且保持全部合法字体枚举契约', () => {
    const source = readFileSync(
      resolve(__dirname, '../composables/drawingFontPreference.ts'),
      'utf8',
    )
    expect(source).not.toMatch(/import\s+\{[^}]*\}\s+from\s+['"]@excalidraw\/excalidraw['"]/)

    const scope = `wave3d-test-${Date.now()}`
    const pref = drawingFontPreference(scope)
    expect(pref.font.value).toBeUndefined()

    for (const validId of [1, 2, 3, 5, 6, 7, 8, 9]) {
      pref.set(validId)
      expect(pref.font.value).toBe(validId)
      expect(localStorage.getItem(`wao:drawing-font:${scope}`)).toBe(String(validId))
    }

    pref.set(4)
    expect(pref.font.value).toBe(9)
    pref.set(999)
    expect(pref.font.value).toBe(9)
    pref.set('Excalifont')
    expect(pref.font.value).toBe(9)
  })

  it('stores/directMedia.ts 仅以 import type 与动态 import 引用 liveKitMediaTransport，避免首屏拉起 livekit-client', () => {
    const source = readFileSync(resolve(__dirname, '../stores/directMedia.ts'), 'utf8')
    expect(source).not.toMatch(
      /import\s+\{(?!\s*type\b)[^}]*LiveKitMediaTransport[^}]*\}\s+from\s+['"]@\/utils\/liveKitMediaTransport['"]/,
    )
    expect(source).toMatch(/import\(['"]@\/utils\/liveKitMediaTransport['"]\)/)
  })

  it('useAutoEvolve 在最后一个消费组件卸载时自动释放 SSE 订阅与 15s 定时器，重挂载后恢复', () => {
    vi.useFakeTimers()
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval')
    const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval')

    const Consumer = defineComponent({
      setup() {
        useAutoEvolve()
        return () => null
      },
    })

    const w1 = mount(Consumer)
    const w2 = mount(Consumer)

    expect(connectConversationEventsMock).toHaveBeenCalledTimes(1)
    expect(setIntervalSpy).toHaveBeenCalledTimes(1)
    expect(sseDisconnectSpy).not.toHaveBeenCalled()

    // 卸载第一个消费组件，仍有一个活跃消费方，不释放
    w1.unmount()
    expect(sseDisconnectSpy).not.toHaveBeenCalled()
    expect(clearIntervalSpy).not.toHaveBeenCalled()

    // 卸载最后一个消费组件，立即释放 SSE 与定时器
    w2.unmount()
    expect(sseDisconnectSpy).toHaveBeenCalledTimes(1)
    expect(clearIntervalSpy).toHaveBeenCalledTimes(1)

    // 再次挂载时 cleanly 重新订阅与启动定时器
    const w3 = mount(Consumer)
    expect(connectConversationEventsMock).toHaveBeenCalledTimes(2)
    expect(setIntervalSpy).toHaveBeenCalledTimes(2)
    w3.unmount()
    expect(sseDisconnectSpy).toHaveBeenCalledTimes(2)
    expect(clearIntervalSpy).toHaveBeenCalledTimes(2)
  })

  it('useOrcaHub 在最后一个消费组件卸载时移除全部 window 监听与防抖定时器', () => {
    const addSpy = vi.spyOn(window, 'addEventListener')
    const removeSpy = vi.spyOn(window, 'removeEventListener')

    const Consumer = defineComponent({
      setup() {
        useOrcaHub()
        return () => null
      },
    })

    const w1 = mount(Consumer)
    const w2 = mount(Consumer)

    expect(addSpy).toHaveBeenCalledWith('wao-orca-updated', expect.any(Function))
    expect(addSpy).toHaveBeenCalledWith('wao-orca-needs-you-updated', expect.any(Function))
    expect(addSpy).toHaveBeenCalledWith('keydown', expect.any(Function))

    w1.unmount()
    expect(removeSpy).not.toHaveBeenCalledWith('wao-orca-updated', expect.any(Function))

    w2.unmount()
    expect(removeSpy).toHaveBeenCalledWith('wao-orca-updated', expect.any(Function))
    expect(removeSpy).toHaveBeenCalledWith('wao-orca-needs-you-updated', expect.any(Function))
    expect(removeSpy).toHaveBeenCalledWith('keydown', expect.any(Function))
  })
})
