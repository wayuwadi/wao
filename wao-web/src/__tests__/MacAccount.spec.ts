import { describe, expect, it, vi } from 'vitest'
import { macSession } from '@/api/mac'
import type { AuthSession } from '@/api/auth'

const post = vi.hoisted(() => vi.fn())
vi.mock('@/api/http', () => ({ http: { post } }))
const user = { accountId: 'acct', member: { id: 'first' } } as AuthSession
describe('Mac 账号设置', () => {
  it('只给新建并再次确认的私有库指定协作者', async () => {
    const item = { id: 'kb1', kind: 'kb', version: 'v1', status: '仅自己' }
    post.mockImplementation(async (path, body) => {
      expect(body.member).toBe('first')
      const change = body.changes?.[0]
      if (change?.base) {
        expect(change.base.status).toBe('仅自己')
        expect(change.value.status).toBe('双人:second')
        item.status = change.value.status
      }
      const data = path.endsWith('pull') ? {items: [{...item}], more:false} : [{...item,operation:change.operation}]
      return {data:{code:0,data}}
    })
    const result = await macSession(user).createPair('测试', 'second')
    expect(result.status).toBe('双人:second')
    expect(post).toHaveBeenCalledTimes(4)
  })
  it('拒绝将非备份文件发给服务器', async () => {
    post.mockClear()
    await expect(macSession(user).verifyBackup({ name: 'input.txt' } as File)).rejects.toThrow('加密备份')
    expect(post).not.toHaveBeenCalled()
  })
})
