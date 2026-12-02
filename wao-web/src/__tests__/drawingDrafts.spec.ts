import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { IDBFactory } from 'fake-indexeddb'
import { acknowledgeDrawingDraft, readDrawingSnapshot, writeDrawingSnapshot, forgetDrawingSnapshot, readDrawingDraft, removeDrawingDraft, writeDrawingDraft } from '@/utils/drawingDrafts'

beforeEach(() => vi.stubGlobal('indexedDB', new IDBFactory()))
afterEach(() => vi.unstubAllGlobals())
const draft = {
  memberId: 'a',
  id: 'drawing',
  sceneJson: '{"elements":[]}',
  revision: 3,
  updatedAt: 1,
}

it('同一画板在不同成员下隔离，删除不影响其他成员', async () => {
  await writeDrawingDraft(draft)
  await writeDrawingDraft({ ...draft, memberId: 'b', sceneJson: 'another' })
  expect(await readDrawingDraft('a', draft.id)).toMatchObject(draft)
  await removeDrawingDraft('a', draft.id)
  expect(await readDrawingDraft('a', draft.id)).toBeNull()
  expect(await readDrawingDraft('b', draft.id)).toMatchObject({
    memberId: 'b',
    sceneJson: 'another',
  })
})

it('旧草稿仅在个人文件授权成功后迁移一次，共享画板不读取旧草稿', async () => {
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.open('wao-drawing-drafts', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('drafts', { keyPath: 'id' })
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      const transaction = db.transaction('drafts', 'readwrite')
      const { memberId: _owner, ...legacy } = draft
      transaction.objectStore('drafts').put(legacy)
      transaction.oncomplete = () => {
        db.close()
        resolve()
      }
    }
  })
  expect(await readDrawingDraft('b', draft.id, Promise.resolve(false))).toBeNull()
  expect(await readDrawingDraft('a', draft.id, Promise.resolve(true))).toMatchObject(draft)
  expect(await readDrawingDraft('b', draft.id, true)).toBeNull()
  await removeDrawingDraft('a', draft.id)
  expect(await readDrawingDraft('a', draft.id, true)).toBeNull()
})

it('最近场景与未保存草稿独立，保留同账号的多个画板并独立释放', async () => {
  await writeDrawingDraft(draft)
  const snapshot = { id: draft.id, revision: 3, sceneJson: draft.sceneJson, title: '甲' }
  await writeDrawingSnapshot('account:a', snapshot)
  expect(await readDrawingSnapshot('account:a', draft.id)).toMatchObject({ revision: 3, sceneJson: draft.sceneJson })
  expect(await readDrawingSnapshot('account:b', draft.id)).toBeUndefined()
  await writeDrawingSnapshot('account:a', { ...snapshot, id: 'next' })
  expect(await readDrawingSnapshot('account:a', draft.id)).toMatchObject({ id: draft.id })
  await forgetDrawingSnapshot('account:a', draft.id)
  expect(await readDrawingSnapshot('account:a', draft.id)).toBeUndefined()
  expect(await readDrawingSnapshot('account:a', 'next')).toBeDefined()
  await forgetDrawingSnapshot('account:a', 'next')
  expect(await readDrawingSnapshot('account:a', 'next')).toBeUndefined()
  expect(await readDrawingDraft('a', draft.id)).toMatchObject(draft)
})

it('后台续传完成时只清除已确认的那一笔，保留另一窗口的新编辑', async () => {
  await writeDrawingDraft(draft)
  const next = { ...draft, updatedAt: 2, sceneJson: '更新的草稿' }
  await writeDrawingDraft(next)
  expect(await acknowledgeDrawingDraft(draft)).toBe(false)
  expect(await readDrawingDraft('a', draft.id)).toMatchObject(next)
  expect(await acknowledgeDrawingDraft(next)).toBe(true)
  expect(await readDrawingDraft('a', draft.id)).toBeNull()
})
