import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import MessageReadReceipt from '@/components/chat/MessageReadReceipt.vue'
import type { Participant } from '@/api/conversations'

const person = (memberId: string, readSeq: number, joinedSeq = 0): Participant => ({
  memberId,
  name: memberId,
  readSeq,
  joinedSeq,
  roomId: 'sample',
})

it('随阅读进度更新回执，排除发送者和发送后加入的成员', async () => {
  const wrapper = mount(MessageReadReceipt, {
    attachTo: document.body,
    props: {
      people: [person('发送者', 4), person('甲', 3), person('乙', 2), person('后来加入', 4, 4)],
      sender: '发送者',
      seq: 4,
    },
  })
  try {
    expect(wrapper.get('button').attributes('aria-label')).toContain('未读')
    // 关闭态懒挂载：不创建弹层与已读/未读分组 DOM
    expect(document.body.querySelectorAll('.im-receipt-members section')).toHaveLength(0)

    await wrapper.get('button').trigger('click')
    expect([...document.body.querySelectorAll('.im-receipt-members section')].map((row) => row.textContent?.trim())).toEqual([
      '0 已读',
      '2 未读甲乙',
    ])

    await wrapper.setProps({ people: [person('甲', 5), person('乙', 3)] })
    expect(wrapper.get('button').attributes('aria-label')).toContain('部分已读')
    expect([...document.body.querySelectorAll('.im-receipt-members section')].map((row) => row.textContent?.trim())).toEqual([
      '1 已读甲',
      '1 未读乙',
    ])

    await wrapper.setProps({ people: [person('甲', 5), person('乙', 4)] })
    expect(wrapper.get('button').attributes('aria-label')).toContain('全部已读')

    await wrapper.setProps({ people: [person('发送者', 4)] })
    expect(wrapper.find('button').exists()).toBe(false)
    expect(document.body.querySelectorAll('.im-receipt-members section')).toHaveLength(0)
  } finally {
    wrapper.unmount()
    document.body.innerHTML = ''
  }
})
