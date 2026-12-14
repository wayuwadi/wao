import { mount } from '@vue/test-utils'
import ChatEmojiPicker from '@/components/chat/ChatEmojiPicker.vue'
import { chatEmojiPack } from '@/utils/chatEmoji'
import { describe, expect, it } from 'vitest'
import { safeChatHtml } from '@/utils/chatFormatting'

describe('聊天行内表情', () => {
  it('全新会话直接展示内置图集，可搜索并选择呲牙', async () => {
    const picker = mount(ChatEmojiPicker)
    try {
      expect(picker.findAll('button')).toHaveLength(chatEmojiPack.items.length)
      expect(picker.find('input[type="file"]').exists()).toBe(false)
      await picker.get('input[type="search"]').setValue('呲牙')
      await picker.get('button[aria-label="呲牙"]').trigger('click')
      expect(picker.emitted('select')?.[0]?.[0]).toMatchObject({ key: 'BLUSH' })
    } finally {
      picker.unmount()
    }
  })

  it('最近表情去重并在同一账号下重开可用，搜索时只显示匹配项', async () => {
    const historyScope = 'account-a:member-a'
    localStorage.removeItem('wao.im.composer-emoji.' + historyScope)
    const picker = mount(ChatEmojiPicker, { props: { historyScope } })
    for (const label of ['呲牙', '微笑', '呲牙']) {
      await picker.get('input[type="search"]').setValue(label)
      await picker.get('button[aria-label="' + label + '"]').trigger('click')
    }
    picker.unmount()
    const reopened = mount(ChatEmojiPicker, { props: { historyScope } })
    const other = mount(ChatEmojiPicker, { props: { historyScope: 'other:member-a' } })
    try {
      expect(reopened.findAll('button').slice(0, 5).map(button => button.attributes('aria-label')))
        .toEqual(['喝水', '休息', '撒尿', '工作', '下楼转转'])
      await reopened.get('button[aria-label="下楼转转"]').trigger('click')
      expect(reopened.emitted('select')?.[0]?.[0]).toMatchObject({ key: 'WAO_WALK', daily: true })
      expect(reopened.get('[aria-label="最近使用"]').findAll('button').map(button => button.attributes('aria-label')))
        .toEqual(['呲牙', '微笑'])
      expect(other.find('[aria-label="最近使用"]').exists()).toBe(false)
      await reopened.get('input[type="search"]').setValue('呲牙')
      expect(reopened.find('[aria-label="最近使用"]').exists()).toBe(false)
      expect(reopened.findAll('button')).toHaveLength(1)
    } finally {
      reopened.unmount()
      other.unmount()
      localStorage.removeItem('wao.im.composer-emoji.' + historyScope)
    }
  })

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
