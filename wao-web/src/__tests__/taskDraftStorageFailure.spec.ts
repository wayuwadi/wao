import { useSessionStore } from '@/stores/session'
import { TaskWriteStorageUnavailable } from '@/api/taskWriteJournal'
import { TaskWriteUnconfirmed } from '@/api/taskWriteReceipt'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useDataStore } from '@/stores/data'
import { apiPutTask } from '@/api/board'
import { TASKS } from '@/data/fixtures'
vi.mock('@/api/board', async original => ({ ...await original<typeof import('@/api/board')>(), apiPutTask: vi.fn() }))
describe('任务本机存储失败', () => {
  beforeEach(() => { localStorage.clear(); setActivePinia(createPinia()); vi.useFakeTimers(); vi.mocked(apiPutTask).mockReset() })
  afterEach(() => { vi.restoreAllMocks(); vi.clearAllTimers(); vi.useRealTimers() })
  it('超过浏览器配额的图片先存到 Mac，关闭详情后自动重试，收到回执再清理', async () => {
    const copies = new Map<string, string>()
    const native = { copies, put: async (key: string, raw: string) => { copies.set(key, raw) },
      remove: async (key: string) => { copies.delete(key) } }
    vi.stubGlobal('waoDesktop', { taskStorage: () => native })
    try {
      const data = useDataStore()
      data.tasks = JSON.parse(JSON.stringify([TASKS[0]!]))
      const id = data.tasks[0]!.id
      const desc = 'data:image/png;base64,' + 'A'.repeat(6_000_000)
      vi.mocked(apiPutTask).mockRejectedValueOnce(new TaskWriteUnconfirmed()).mockImplementation(async (_, task) => task)
      data.patchTask(id, { desc })
      expect(data.localSaved.has(id)).toBe(false)
      await data.flushTask(id)
      expect(data.localSaved.has(id)).toBe(true)
      expect(JSON.parse([...copies.values()][0]!).task.desc === desc).toBe(true)
      expect(data.taskDraftErrors[id]).toBeFalsy()
      await vi.advanceTimersByTimeAsync(1000)
      expect(apiPutTask).toHaveBeenCalledTimes(2)
      expect(copies.size).toBe(0)
      expect(data.taskSaveState(id)).toBe('saved')
    } finally { vi.unstubAllGlobals() }
  })
  it('本机存储拒绝写入也会排队保存服务器，不能沿用已保存状态', async () => {
    const data = useDataStore(); data.tasks = JSON.parse(JSON.stringify([TASKS[0]!]))
    const id = data.tasks[0]!.id
    vi.mocked(apiPutTask).mockImplementation(async (_id, body) => body)
    await data.flushTask(id)
    const storage = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('QuotaExceededError') })
    expect(() => data.patchTask(id, { desc: '本机失败但仍应上传' })).not.toThrow()
    expect(data.taskSaveState(id)).toBe('saving'); expect(data.taskDraftErrors[id]).toBe(true)
    await vi.advanceTimersByTimeAsync(600)
    expect(apiPutTask).toHaveBeenLastCalledWith(id, expect.objectContaining({ desc: '本机失败但仍应上传' }))
    expect(data.taskSaveState(id)).toBe('saved')
    storage.mockRestore()
    data.patchTask(id, { desc: '存储恢复后继续输入' }); await data.flushTask(id)
    expect(data.taskDraftErrors[id]).toBeFalsy()
  })
  it('两处都失败时保留内存和明确错误，重试提交同一份最新内容', async () => {
    const data = useDataStore(); data.tasks = JSON.parse(JSON.stringify([TASKS[0]!]))
    const id = data.tasks[0]!.id
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
    vi.mocked(apiPutTask).mockRejectedValueOnce(new Error('offline'))
    data.patchTask(id, { desc: '不能丢失' }); await data.flushTask(id)
    expect(data.taskSaveState(id)).toBe('error'); expect(data.tasks[0]!.desc).toBe('不能丢失')
    vi.mocked(apiPutTask).mockImplementation(async (_id, body) => body)
    await data.flushTask(id)
    expect(data.taskSaveState(id)).toBe('saved')
  })

  it('操作记录写入失败后自动退避，网络恢复立即补存，无需点击', async () => {
    const data = useDataStore(); data.tasks = [structuredClone(TASKS[0]!)]
    const id = data.tasks[0]!.id
    vi.mocked(apiPutTask).mockRejectedValueOnce(new TaskWriteStorageUnavailable())
      .mockRejectedValueOnce(new TaskWriteUnconfirmed()).mockImplementation(async (_, body) => body)
    data.patchTask(id, { desc: '等待自动保存' })
    await vi.advanceTimersByTimeAsync(600)
    expect(data.taskRetrying(id)).toBe(true)
    expect(data.taskSaveError(id)).toContain('自动保存')
    expect(data.taskSavedAt(id)).toBeNull()
    await vi.advanceTimersByTimeAsync(2999)
    expect(apiPutTask).toHaveBeenCalledTimes(2)
    window.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(60000)
    expect(apiPutTask).toHaveBeenCalledTimes(3)
    expect(data.taskRetrying(id)).toBe(false)
    expect(data.taskSaveState(id)).toBe('saved')
    expect(data.taskSaveError(id)).toBe('')
    data.$dispose()
  })
  it('退避期间继续输入只保存最新版，不再触发旧计时器', async () => {
    const data = useDataStore(); data.tasks = [structuredClone(TASKS[0]!)]
    const id = data.tasks[0]!.id
    vi.mocked(apiPutTask).mockRejectedValueOnce(new TaskWriteUnconfirmed()).mockImplementation(async (_, body) => body)
    data.patchTask(id, { desc: '旧内容' })
    await vi.advanceTimersByTimeAsync(600)
    data.patchTask(id, { desc: '继续输入' })
    await vi.advanceTimersByTimeAsync(60000)
    expect(apiPutTask).toHaveBeenCalledTimes(2)
    expect(apiPutTask).toHaveBeenLastCalledWith(id, expect.objectContaining({ desc: '继续输入' }))
    data.$dispose()
  })
  it('切换账号后取消旧账号自动补存', async () => {
    const data = useDataStore(); data.tasks = [structuredClone(TASKS[0]!)]
    const id = data.tasks[0]!.id
    vi.mocked(apiPutTask).mockRejectedValue(new TaskWriteUnconfirmed())
    data.patchTask(id, { desc: '不能跨账号' })
    await vi.advanceTimersByTimeAsync(600)
    useSessionStore().accept({ accountId:'other', member:{ id:'other', name:'other', initial:'o', color:'', role:'' }, identities:[], createdAt:'' })
    await vi.advanceTimersByTimeAsync(60000)
    expect(apiPutTask).toHaveBeenCalledTimes(1)
    data.$dispose()
  })
})
