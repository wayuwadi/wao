import { flushPromises, mount } from '@vue/test-utils'
import ReactionPalette from '@/components/chat/ReactionPalette.vue'
import { useChatEmojiHistory } from '@/composables/chatEmojiHistory'
import ChatEmojiPicker from '@/components/chat/ChatEmojiPicker.vue'
import dailySvg from '@/assets/chat-emoji/daily.svg?raw'
import { chatEmojiPack, spriteStyle } from '@/utils/chatEmoji'
import { describe, expect, it, vi } from 'vitest'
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

  it('日常表情完整覆盖图集，搜索并选择新表情时保留原版吃饭和最近记录', async () => {
    const historyScope = 'daily-test'
    const picker = mount(ChatEmojiPicker, { props: { historyScope } })
    try {
      const daily = chatEmojiPack.items.filter(item => item.daily)
      const labels = ['喝水', '休息', '撒尿', '工作', '下楼转转', '吃饭', '跑步', '冥想', '闭眼休息', '躺着睡觉', '认真工作', '我来了（闲了）']
      expect(picker.get('[aria-label="日常表情"]').findAll('button').map(button => button.attributes('title'))).toEqual(labels)
      expect(dailySvg).toContain(`viewBox="0 0 ${daily.length * 96} 96"`)
      daily.forEach((item, index) => {
        expect(spriteStyle(chatEmojiPack, item, 22)).toMatchObject({
          backgroundSize: `${daily.length * 22}px 22px`,
          backgroundPosition: `${-index * 22}px 0px`,
        })
      })
      const search = picker.get('input[type="search"]')
      await search.setValue('吃饭')
      for (const button of picker.findAll('button')) await button.trigger('click')
      await search.setValue('闲了')
      expect(picker.findAll('button')).toHaveLength(1)
      await picker.get('button').trigger('click')
      expect(picker.emitted<[typeof daily[number]]>('select')?.map(([item]) => item.key))
        .toEqual(['WAO_MEAL', 'EatingFood', 'WAO_HERE'])
      await search.setValue('')
      expect(picker.get('[aria-label="最近使用"]').findAll('button').map(button => button.attributes('title'))).toEqual(['吃饭'])
    } finally {
      picker.unmount()
      localStorage.removeItem('wao.im.composer-emoji.' + historyScope)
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

  it('从独立窗加载本机记录，旧数据中的重复和失效项不影响当前选择', async () => {
    const scope = JSON.stringify(['demo', 'member'])
    const storage = 'wao.im.composer-emoji.' + scope
    localStorage.setItem(storage, JSON.stringify(['BLUSH','BLUSH','STALE','WAO_WATER']))
    const native = vi.fn().mockResolvedValueOnce([['OK', 1], ['BLUSH', 1]])
      .mockResolvedValueOnce([['SMILE', 1], ['OK', 1], ['BLUSH', 1]])
    vi.stubGlobal('waoChatEmojiHistory', native)
    try {
      const picker = useChatEmojiHistory(scope, 'composer')
      await flushPromises()
      expect(native).toHaveBeenCalledWith({ scope, kind: 'composer', seed: [['BLUSH', 1]] })
      expect(picker.recent.value.map(e => e.key)).toEqual(['OK', 'BLUSH'])
      picker.remember('SMILE')
      await flushPromises()
      expect(native.mock.calls[1]![0]).toMatchObject({ scope, pick: 'SMILE' })
      vi.unstubAllGlobals()
      expect(useChatEmojiHistory(scope,'composer').recent.value.map(e => e.key)).toEqual(['SMILE','OK','BLUSH'])
    } finally {
      vi.unstubAllGlobals()
      localStorage.removeItem(storage)
    }
  })

  it('快速重开并连选时，较早的窗口响应不能覆盖新选择', async () => {
    const scope = 'rapid'
    const storage = 'wao.im.composer-emoji.' + scope
    const native = vi.fn().mockResolvedValueOnce([['OK', 1]])
      .mockResolvedValueOnce([['BLUSH', 1], ['OK', 1]])
      .mockRejectedValue(new Error('offline'))
    vi.stubGlobal('waoChatEmojiHistory', native)
    try {
      useChatEmojiHistory(scope, 'composer').remember('BLUSH')
      useChatEmojiHistory(scope, 'composer').remember('SMILE')
      await flushPromises()
      expect(JSON.parse(localStorage.getItem(storage)!)).toEqual(['SMILE', 'BLUSH'])
    } finally {
      vi.unstubAllGlobals()
      localStorage.removeItem(storage)
    }
  })

  it('本机写入失败时保留内存中的新选择，恢复写入后继续保存', () => {
    const scope = 'storage-failure'
    const storage = 'wao.im.composer-emoji.' + scope
    localStorage.setItem(storage, JSON.stringify(['OK']))
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => { throw Error('quota') })
    try {
      useChatEmojiHistory(scope, 'composer').remember('SMILE')
      const reopened = useChatEmojiHistory(scope, 'composer')
      expect(reopened.recent.value.map(item => item.key)).toEqual(['SMILE', 'OK'])
      reopened.remember('BLUSH')
      expect(JSON.parse(localStorage.getItem(storage)!)).toEqual(['BLUSH', 'SMILE', 'OK'])
    } finally {
      write.mockRestore()
      localStorage.removeItem(storage)
    }
  })

  it('旧版回应次数按表情标识迁移，常用在顶部展示并保留使用次数', async () => {
    const member = 'demo'
    const historyScope = JSON.stringify(['demo-account', member])
    const old = 'wao.im.reactions.' + member
    const key = 'wao.im.reactions.v2.' + historyScope
    localStorage.setItem(old, JSON.stringify(['fs|OK|OK', 'fs|BLUSH|旧称']))
    localStorage.setItem(old + '.count', JSON.stringify({ 'fs|OK|OK': 3, 'fs|BLUSH|旧称': 2 }))
    const palette = mount(ReactionPalette, { props: { member, historyScope, anchor: document.createElement('button') } })
    try {
      expect(document.querySelector('.im-reaction-palette small')?.textContent).toBe('最常使用')
      const first = () => document.querySelector<HTMLButtonElement>('.im-frequent button')!
      expect(first().title).toBe('OK')
      document.querySelector<HTMLButtonElement>('.im-frequent [aria-label="呲牙"]')!.click()
      await flushPromises()
      expect(first().title).toBe('呲牙')
      expect(JSON.parse(localStorage.getItem(key)!)).toEqual([['BLUSH',3],['OK',3]])
      expect(palette.emitted('choose')?.[0]).toEqual(['fs|BLUSH|呲牙'])
    } finally {
      palette.unmount()
      for (const k of [old,old+'.count',key]) localStorage.removeItem(k)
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
