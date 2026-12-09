import { describe, expect, it } from 'vitest'
import type { Room } from '@/api/conversations'
import { newUnreadRooms } from '@/composables/conversationAlerts'

const room: Room = { id: 'r', title: '', direct: true, ownerId: 'm', updatedAt: '', joinedSeq: 1,
  lastSeq: 4, readSeq: 1, unread: 2, latestUnreadSeq: 4, pinned: false, muted: false, preview: null }
describe('消息提醒', () => {
  it('按新收到的消息序号提醒，未读数量相同也可识别', () => {
    const incoming = { ...room, latestUnreadSeq: 5, lastSeq: 6 }
    expect(newUnreadRooms([incoming], [room])).toEqual([incoming])
    expect(newUnreadRooms([incoming], [incoming])).toEqual([])
  })
  it('跳过自己发言、免打扰、撤回和已读的消息', () => {
    for (const next of [{ lastSeq: 5 }, { muted: true, latestUnreadSeq: 6 }, { latestUnreadSeq: 3 }, { unread: 0 }])
      expect(newUnreadRooms([{ ...room, ...next }], [room])).toEqual([])
  })
  it('新会话从加入后开始提醒', () => {
    expect(newUnreadRooms([room], [])).toEqual([room])
    expect(newUnreadRooms([{ ...room, joinedSeq: 4 }], [])).toEqual([])
  })
})
