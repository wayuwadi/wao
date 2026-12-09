import { describe, expect, it } from 'vitest'
import { conversationNoteDrafts, selectionKey } from '@/utils/conversationNoteDrafts'

describe('选段整理草稿', () => {
  it('恢复相同版本的选段，换选段、账号、房间或重新入群时隔离', () => {
    const drafts = conversationNoteDrafts('a', 'r', 0)
    const key = selectionKey([{ seq: 1, revision: 0 }])
    const entry = { key, text: '手工调整', id: 'n' }
    drafts.save(entry)
    expect(conversationNoteDrafts('a', 'r', 0).get(key)).toEqual(entry)
    expect(drafts.get(selectionKey([{ seq: 2, revision: 0 }]))).toBeUndefined()
    expect(drafts.get(selectionKey([{ seq: 1, revision: 1 }]))).toBeUndefined()
    expect(conversationNoteDrafts('b', 'r', 0).get(key)).toBeUndefined()
    expect(conversationNoteDrafts('a', 'q', 0).get(key)).toBeUndefined()
    expect(conversationNoteDrafts('a', 'r', 10).get(key)).toBeUndefined()
    drafts.remove(key)
    expect(drafts.get(key)).toBeUndefined()
  })
})
