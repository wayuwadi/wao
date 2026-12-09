import { describe, expect, it } from 'vitest'
import { safeChatHtml } from '@/utils/chatFormatting'

describe('聊天行内表情', () => {
  it('清洗后保留连续的表情标记及正文', () => {
    const mark = '<span data-chat-emoji="BLUSH" aria-label="呲牙">😁</span>'
    const root = document.createElement('div')
    root.innerHTML = safeChatHtml('<p>' + mark.repeat(3) + '收到</p>')
    expect(root.querySelectorAll('p > [data-chat-emoji="BLUSH"]')).toHaveLength(3)
    expect(root.textContent).toBe('😁😁😁收到')
  })

  it('仅保留显示所需标记', () => {
    const root = document.createElement('div')
    root.innerHTML = safeChatHtml('<span data-chat-emoji="BLUSH" data-private="other" onclick="bad()">😁</span>')
    expect(root.querySelector('[data-private], [onclick]')).toBeNull()
  })
})
