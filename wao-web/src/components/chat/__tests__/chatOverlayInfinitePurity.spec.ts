import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import ChatImageViewer, { type ChatPhoto } from '@/components/chat/ChatImageViewer.vue'

const TARGET_FILES = [
  '../ConversationUrgentAlert.vue',
  '../media/DirectCallFloatingBanner.vue',
  '../DirectRhythmBar.vue',
  '../ChatImageViewer.vue',
] as const

function readComponentSource(relativePath: string): string {
  return readFileSync(resolve(__dirname, relativePath), 'utf8')
}

function extractStyleBlocks(source: string): string {
  const matches = source.match(/<style\b[^>]*>[\s\S]*?<\/style>/gi) ?? []
  return matches.join('\n')
}

describe('E80 聊天浮层提醒、通话浮条、私聊节奏条与看图器纯净守卫', () => {
  it('4 个目标组件源码严格满足 0 infinite、0 backdrop-filter 与 0 will-change', () => {
    for (const rel of TARGET_FILES) {
      const source = readComponentSource(rel)
      const style = extractStyleBlocks(source)

      expect(style, `${rel} 不得包含 infinite 动画`).not.toMatch(/\binfinite\b/i)
      expect(source, `${rel} 不得包含 backdrop-filter`).not.toMatch(/backdrop-filter/i)
      expect(style, `${rel} 不得包含 will-change`).not.toMatch(/will-change/i)
    }
  })

  it('已彻底移除 5 处历史无限动画 keyframes 与噪点层', () => {
    const urgentSrc = readComponentSource('../ConversationUrgentAlert.vue')
    expect(urgentSrc).not.toContain('urgentEdgeBreath')
    expect(urgentSrc).not.toContain('urgentSheenDrift')
    expect(urgentSrc).not.toContain('urgentDotPulse')
    expect(urgentSrc).not.toContain('urgent-edge-breath')
    expect(urgentSrc).not.toContain('urgent-corner-sheen')

    const bannerSrc = readComponentSource('../media/DirectCallFloatingBanner.vue')
    expect(bannerSrc).not.toContain('dcBannerPulse')
    expect(bannerSrc).not.toContain('.dc-banner-dot::after')

    const rhythmSrc = readComponentSource('../DirectRhythmBar.vue')
    expect(rhythmSrc).not.toContain('rhythmBreezeBreath')
  })

  describe('ChatImageViewer Esc 关闭与监听清理', () => {
    const sampleImages: ChatPhoto[] = [
      { source: '/api/conversations/r/files/1', fileName: 'demo.png', seq: 1, idx: 0 },
    ]

    beforeEach(() => {
      setActivePinia(createPinia())
      HTMLDialogElement.prototype.showModal = function () {
        this.open = true
      }
      HTMLDialogElement.prototype.close = function () {
        this.open = false
      }
    })

    afterEach(() => {
      document.body.innerHTML = ''
      vi.restoreAllMocks()
    })

    it('支持 dialog 与 window 级 Esc 关闭，并在 onBeforeUnmount 清理监听', async () => {
      const removeSpy = vi.spyOn(window, 'removeEventListener')
      const onClose = vi.fn()
      const wrapper = mount(ChatImageViewer, {
        props: {
          images: sampleImages,
          initial: sampleImages[0]!.source,
          older: false,
          newer: false,
          loadPage: async () => false,
          onClose,
        },
        attachTo: document.body,
      })

      const dialog = document.querySelector<HTMLDialogElement>('dialog.chat-photo')!
      expect(dialog.open).toBe(true)

      // 1. dialog 内按 Esc 触发 close
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      await flushPromises()
      expect(onClose).toHaveBeenCalledTimes(1)

      // 2. 焦点逸出到 window 时按 Esc 同样触发 close
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      await flushPromises()
      expect(onClose).toHaveBeenCalledTimes(2)

      // 3. 卸载后清理 window keydown 监听，再次按 Esc 不再触发
      wrapper.unmount()
      expect(removeSpy.mock.calls.some(([eventName]) => eventName === 'keydown')).toBe(true)
      const afterUnmount = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      window.dispatchEvent(afterUnmount)
      await flushPromises()
      expect(afterUnmount.defaultPrevented).toBe(false)
      expect(onClose).toHaveBeenCalledTimes(2)
    })
  })
})
