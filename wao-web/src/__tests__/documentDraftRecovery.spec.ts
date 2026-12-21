import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IDBFactory } from 'fake-indexeddb'
import { createPinia, setActivePinia } from 'pinia'
import { useDataStore } from '@/stores/data'
import { DOCS } from '@/data/fixtures'
import { apiGetTask, apiPatchDoc, fetchDoc } from '@/api/board'
import { http } from '@/api/http'
import { readDocumentDraft } from '@/utils/documentDrafts'
import { dismissToast, toast, useToastHost, clearToasts } from '@/composables/toast'

vi.mock('@/api/board', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/api/board')>(),
  apiPatchDoc: vi.fn(),
  fetchDoc: vi.fn(),
}))

describe('恢复未同步的文档草稿', () => {
  beforeEach(() => {
    localStorage.clear()
    clearToasts()
    vi.stubGlobal('indexedDB', new IDBFactory())
    setActivePinia(createPinia())
    vi.mocked(apiPatchDoc).mockReset()
    vi.mocked(fetchDoc).mockReset()
  })
  afterEach(() => {
    clearToasts()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  function restoreSetup(baseRev = 3) {
    localStorage.setItem('wao-docs-v1:anonymous', JSON.stringify({
      'recovery-doc': { title: '恢复验收', content: { version: 1, document: null, markdown: '尚未同步的草稿' }, baseRev },
    }))
    const data = useDataStore()
    data.docs['recovery-doc'] = { ...Object.values(DOCS)[0]!, id: 'recovery-doc', title: '恢复验收', rev: 3,
      content: { version: 1, document: null, markdown: '服务器已有正文' } }
    return data
  }

  it('刷新恢复后标记待保存，连接未就绪时保留重试入口', async () => {
    const data = restoreSetup()
    await data.restoreDocumentDraft('recovery-doc')
    expect(data.docPending('recovery-doc')).toBe(true)
    expect(data.saveState('doc:recovery-doc').failed).toBe(true)
    expect(data.docDraftErrors['recovery-doc']).toBe(false)
    expect(data.docEdits['recovery-doc']?.content?.markdown).toBe('尚未同步的草稿')
  })

  it('兼容草稿同样检查服务器版本，不能绕过冲突处理', async () => {
    const data = restoreSetup(2)
    await data.restoreDocumentDraft('recovery-doc')
    expect(data.docConflicts['recovery-doc']?.rev).toBe(3)
    expect(data.docPending('recovery-doc')).toBe(true)
    expect(data.docs['recovery-doc']?.content?.markdown).toBe('服务器已有正文')
  })

  it('保存被拒绝时保留具体原因与草稿，重试成功后才清除两者', async () => {
    const data = restoreSetup()
    await data.restoreDocumentDraft('recovery-doc')
    const pending = JSON.parse(JSON.stringify(data.docEdits['recovery-doc']))
    vi.mocked(apiPatchDoc).mockRejectedValueOnce(new Error('有序列表编号样式不受支持'))

    expect(await data.persistDocNow('recovery-doc')).toBe(false)
    expect(data.saveState('doc:recovery-doc')).toMatchObject({
      failed: true, saving: false, savedAt: null, errorMessage: '有序列表编号样式不受支持',
    })
    expect(data.docEdits['recovery-doc']).toEqual(pending)
    // 旧 localStorage 草稿已在恢复时平滑迁移至 IndexedDB 并清理同步存储。
    expect(localStorage.getItem('wao-docs-v1:anonymous')).toBeNull()
    expect((await readDocumentDraft('anonymous', 'recovery-doc'))?.content.markdown).toBe('尚未同步的草稿')
    expect(data.docs['recovery-doc']?.content?.markdown).toBe('服务器已有正文')

    vi.mocked(apiPatchDoc).mockResolvedValueOnce({
      ...data.docs['recovery-doc']!, content: pending.content, rev: 4,
    })
    expect(await data.persistDocNow('recovery-doc')).toBe(true)
    expect(apiPatchDoc).toHaveBeenLastCalledWith('recovery-doc', expect.objectContaining({
      content: pending.content, expectedRev: 3,
    }))
    expect(data.saveState('doc:recovery-doc')).toMatchObject({ failed: false, errorMessage: '' })
    expect(data.saveState('doc:recovery-doc').savedAt).not.toBeNull()
    expect(data.docEdits['recovery-doc']).toBeUndefined()
    expect(localStorage.getItem('wao-docs-v1:anonymous')).toBeNull()
    expect(await readDocumentDraft('anonymous', 'recovery-doc')).toBeNull()
    expect(data.docs['recovery-doc']?.content?.markdown).toBe('尚未同步的草稿')
  })

  it('409 状态或「内容已修改」报错识别为文档冲突，convergeDocRev 安全收敛版本且 refreshDocRevForRetry 自动恢复本地版本落后', async () => {
    const data = restoreSetup(8)
    data.docs['recovery-doc']!.rev = 8
    await data.restoreDocumentDraft('recovery-doc')

    // 1. 桌面自收敛事件：syncedFromRev=8 -> rev=6，安全下调 docs.rev 与 docEdits.baseRev
    expect(data.convergeDocRev('recovery-doc', 6, 8)).toBe(true)
    expect(data.docs['recovery-doc']?.rev).toBe(6)
    expect(data.docEdits['recovery-doc']?.baseRev).toBe(6)

    // 2. 非自收敛且版本倒退时拒绝降版本
    expect(data.convergeDocRev('recovery-doc', 5, 99)).toBe(false)
    expect(data.docs['recovery-doc']?.rev).toBe(6)

    // 3. 保存收到本地 409「内容已修改，请刷新后重试」必须识别为冲突态
    const remoteSameContent = { ...data.docs['recovery-doc']!, rev: 5 }
    vi.mocked(apiPatchDoc).mockRejectedValueOnce(
      Object.assign(new Error('内容已修改，请刷新后重试'), { status: 409 }),
    )
    vi.mocked(fetchDoc).mockResolvedValueOnce(remoteSameContent)
    expect(await data.persistDocNow('recovery-doc')).toBe(false)
    expect(data.docConflicts['recovery-doc']?.rev).toBe(5)

    // 4. 重试前 refreshDocRevForRetry 发现远端正文与本地基线一致（纯本地收敛版本落后），自动对齐 rev=5 并清除误判冲突
    vi.mocked(fetchDoc).mockResolvedValueOnce(remoteSameContent)
    expect(await data.refreshDocRevForRetry('recovery-doc')).toBe(true)
    expect(data.docConflicts['recovery-doc']).toBeUndefined()
    expect(data.docs['recovery-doc']?.rev).toBe(5)
    expect(data.docEdits['recovery-doc']?.baseRev).toBe(5)

    // 5. 对齐后立即重试保存成功，并验证固定 key 的 doc-save-error toast 可按 id 回收不常驻
    const errorToastId = toast('内容已修改，请刷新后重试；本机草稿保持完整', 'ri-error-warning-line', {
      key: 'doc-save-error',
    })
    expect(useToastHost().items.some(item => item.key === 'doc-save-error')).toBe(true)
    vi.mocked(apiPatchDoc).mockResolvedValueOnce({
      ...remoteSameContent,
      content: data.docEdits['recovery-doc']!.content,
      rev: 6,
    })
    expect(await data.persistDocNow('recovery-doc')).toBe(true)
    dismissToast(errorToastId)
    expect(useToastHost().items.some(item => item.key === 'doc-save-error')).toBe(false)
    expect(data.docs['recovery-doc']?.rev).toBe(6)
  })

  it('migrateLocalProjectId 级联迁移项目、任务与任务草稿中的 local-* 清单 ID，且 apiGetTask 默认携带强制回源请求头', async () => {
    const data = useDataStore()
    data.projects.push({
      id: 'local-proj-1',
      name: 'Amer开发',
      icon: 'ri-stack-line',
      area: 'a1',
      status: '进行中',
      health: '正常',
      progress: 0,
      owner: 'wg',
      members: ['wg'],
      start: '2026-12-21',
      due: '',
      visibility: '私有',
      updated: '刚刚',
      goal: '',
      milestones: [],
      msDates: [],
      trend: [],
      blockers: [],
      docs: [],
      files: [],
      activity: [],
    })
    data.tasks.push({
      id: 't-local-proj',
      title: '测试任务',
      project: 'local-proj-1',
      status: '待办',
      pr: 'P2',
      owner: 'wg',
      due: '',
      desc: '',
      parts: [],
      steps: [],
      subs: [],
      files: [],
      docs: [],
      linkTasks: [],
      comments: [],
      custom: [],
      images: [],
      activity: [],
    })
    data.patchTask('t-local-proj', { title: '测试任务-草稿' })

    expect(data.migrateLocalProjectId('local-proj-1', 'p_real_amer')).toBe(true)
    expect(data.projectById('p_real_amer')?.name).toBe('Amer开发')
    expect(data.projectById('local-proj-1')).toBeUndefined()
    expect(data.taskById('t-local-proj')?.project).toBe('p_real_amer')

    const httpGetSpy = vi.spyOn(http, 'get').mockResolvedValueOnce({
      data: { code: 0, message: 'ok', data: data.taskById('t-local-proj'), timestamp: 1 },
    } as never)
    await apiGetTask('t-local-proj')
    expect(httpGetSpy).toHaveBeenCalledWith(
      '/api/tasks/t-local-proj',
      { headers: { 'X-WAO-Bypass-Local-Cache': '1' } },
    )
  })
})
