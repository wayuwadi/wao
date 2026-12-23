import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { avatarMonogram } from '@/utils/avatarMonogram'
import GroupAvatar from '@/components/chat/GroupAvatar.vue'
import type { Room } from '@/api/conversations'

describe('avatarMonogram：文字头像统一取字规则', () => {
  it('中文取首个字', () => {
    expect(avatarMonogram('消息')).toBe('消')
    expect(avatarMonogram('项目设置成员验收（临时验收账号）')).toBe('项')
    expect(avatarMonogram('娃弟')).toBe('娃')
  })

  it('英文：多个单词取前两个首字母，单词取开头连续大写（最多 2 个）否则取首字母，统一大写', () => {
    expect(avatarMonogram('Alice Wang')).toBe('AW')
    expect(avatarMonogram('wao dev team')).toBe('WD')
    expect(avatarMonogram('WAO')).toBe('WA')
    expect(avatarMonogram('Alice')).toBe('A')
    expect(avatarMonogram('iPhone')).toBe('I')
  })

  it('跳过开头的空白与标点；emoji 不被拆成半个代理对', () => {
    expect(avatarMonogram('  【测试】群')).toBe('测')
    expect(avatarMonogram('"Bob" Lee')).toBe('BL')
    expect(avatarMonogram('🚀发布群')).toBe('🚀')
    expect(avatarMonogram('')).toBe('')
    expect(avatarMonogram(undefined)).toBe('')
    expect(avatarMonogram('（）')).toBe('')
  })

  it('结果永远是单行：不含空白或换行，最多 2 个可见字符（emoji 视为 1 个）', () => {
    for (const sample of ['消息\n通知', 'A\nB', 'Alice\tWang', '项 目', 'WAO\nDEV']) {
      const value = avatarMonogram(sample)
      expect(value).not.toMatch(/\s/)
      expect(Array.from(value).length).toBeLessThanOrEqual(2)
    }
  })
})

describe('GroupAvatar 文字头像不换行', () => {
  const room = (overrides: Partial<Room>) => ({
    id: 'g1', direct: false, title: '消息通知群', ownerId: 'o', lastSeq: 1, updatedAt: '', joinedSeq: 0,
    readSeq: 0, pinned: false, muted: false, preview: null, unread: 0, avatarColor: '#ef9810', ...overrides,
  }) as Room

  it('两字中文群头像只显示首字，英文显示 1~2 个大写字母', () => {
    const mountAvatar = (r: Room) => mount(GroupAvatar, { props: { room: r }, global: { plugins: [createPinia()] } })
    expect(mountAvatar(room({ avatarText: '消息' })).get('.im-group-monogram').text()).toBe('消')
    expect(mountAvatar(room({ avatarText: 'WAO' })).get('.im-group-monogram').text()).toBe('WA')
    expect(mountAvatar(room({ avatarText: '消息\n通知' })).get('.im-group-monogram').text()).toBe('消')
  })

  it('没有头像文字时回退到群图标，不渲染空字', () => {
    const wrapper = mount(GroupAvatar, { props: { room: room({ avatarText: '' }) }, global: { plugins: [createPinia()] } })
    expect(wrapper.find('.im-group-monogram').exists()).toBe(false)
    expect(wrapper.find('.ri-group-fill').exists()).toBe(true)
  })
})
