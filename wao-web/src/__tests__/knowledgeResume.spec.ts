import { beforeEach, describe, expect, it } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import {
  forgetKnowledgeDocument,
  forgetKnowledgeDrawing,
  forgetKnowledgeResume,
  installKnowledgeResume,
  isResumedKnowledgeDrawing,
  isResumedKnowledgeTarget,
  updateKnowledgeDocumentKb,
  type KnowledgeSessionLocation,
} from '@/utils/knowledgeResume'

describe('知识库主导航持久化记忆与回退策略', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
  })

  function setup(
    member = () => 'account:member',
    isLocationValid?: (location: KnowledgeSessionLocation) => boolean,
  ) {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/knowledge', component: {} },
        { path: '/kb/:id', component: {} },
        { path: '/notes', component: {} },
        { path: '/drawings', component: {} },
        { path: '/todo', component: {} },
        { path: '/communication', component: {} },
      ],
    })
    installKnowledgeResume(router, member, isLocationValid)
    return router
  }

  it('首次全新使用（无历史记录）进入知识库根路径安全回退到小记', async () => {
    const router = setup()
    await router.push('/knowledge')
    expect(router.currentRoute.value.path).toBe('/notes')
    expect(router.currentRoute.value.query).toEqual({})
  })

  it('切其他主菜单及冷重启后均精准恢复上次打开的文档、画板、画板墙、知识库首页或小记', async () => {
    const router = setup()

    // 1. 打开具体画板 -> 切待办 -> 点知识库回到具体画板（并标记 resumed drawing）
    await router.push('/drawings?drawing=dr1')
    await router.push('/todo')
    await router.push('/knowledge')
    expect(router.currentRoute.value.path).toBe('/drawings')
    expect(router.currentRoute.value.query).toEqual({ drawing: 'dr1' })
    expect(isResumedKnowledgeDrawing('account:member', 'dr1')).toBe(true)

    // 2. 模拟冷重启（清空 sessionStorage，仅保留 localStorage）仍回到具体画板
    sessionStorage.clear()
    const coldDrawingRouter = setup()
    await coldDrawingRouter.push('/knowledge')
    expect(coldDrawingRouter.currentRoute.value.path).toBe('/drawings')
    expect(coldDrawingRouter.currentRoute.value.query).toEqual({ drawing: 'dr1' })

    // 3. 打开画板墙 -> 切消息 -> 回到画板墙
    await router.push('/drawings')
    await router.push('/communication')
    await router.push('/knowledge')
    expect(router.currentRoute.value.path).toBe('/drawings')
    expect(router.currentRoute.value.query).toEqual({})

    // 4. 打开某知识库首页 -> 切消息 -> 回到该知识库首页
    await router.push('/knowledge?kb=kb1')
    await router.push('/communication')
    await router.push('/knowledge')
    expect(router.currentRoute.value.path).toBe('/knowledge')
    expect(router.currentRoute.value.query).toEqual({ kb: 'kb1' })
    expect(isResumedKnowledgeTarget('account:member', 'kb1')).toBe(true)

    // 5. 打开某篇文档 -> 模拟冷重启 -> 回到该文档
    await router.push('/knowledge?kb=kb1&doc=doc1')
    sessionStorage.clear()
    const coldDocRouter = setup()
    await coldDocRouter.push('/knowledge')
    expect(coldDocRouter.currentRoute.value.path).toBe('/knowledge')
    expect(coldDocRouter.currentRoute.value.query).toEqual({ kb: 'kb1', doc: 'doc1' })
    expect(isResumedKnowledgeTarget('account:member', 'kb1', 'doc1')).toBe(true)

    // 6. 打开小记 -> 模拟冷重启 -> 回到小记
    await router.push('/notes')
    sessionStorage.clear()
    const coldNotesRouter = setup()
    await coldNotesRouter.push('/knowledge')
    expect(coldNotesRouter.currentRoute.value.path).toBe('/notes')
  })

  it('记录的知识库、文档或画板已删除/无权限时安全兜底回退到小记', async () => {
    let valid = true
    const router = setup(() => 'account:member', () => valid)
    await router.push('/knowledge?kb=kb1&doc=doc1')
    await router.push('/todo')
    valid = false
    await router.push('/knowledge')
    expect(router.currentRoute.value.path).toBe('/notes')

    // 主动删除文档、画板或移除知识库均清除持久化记忆
    valid = true
    await router.push('/knowledge?kb=kb2&doc=doc2')
    forgetKnowledgeDocument('account:member', 'doc2')
    await router.push('/todo')
    await router.push('/knowledge')
    expect(router.currentRoute.value.path).toBe('/notes')

    await router.push('/drawings?drawing=dr-del')
    forgetKnowledgeDrawing('account:member', 'dr-del')
    await router.push('/todo')
    await router.push('/knowledge')
    expect(router.currentRoute.value.path).toBe('/notes')

    await router.push('/knowledge?kb=kb3')
    forgetKnowledgeResume('account:member', new Set(['kb3']))
    await router.push('/todo')
    await router.push('/knowledge')
    expect(router.currentRoute.value.path).toBe('/notes')
  })

  it('文档跨知识库移动后同步更新持久化记忆中的知识库 ID', async () => {
    const router = setup()
    await router.push('/knowledge?kb=kb1&doc=doc1')
    updateKnowledgeDocumentKb('account:member', 'doc1', 'kb2')
    await router.push('/todo')
    await router.push('/knowledge')
    expect(router.currentRoute.value.path).toBe('/knowledge')
    expect(router.currentRoute.value.query).toEqual({ kb: 'kb2', doc: 'doc1' })
  })

  it('支持旧文档链接、直接 URL 跳转与快捷入口不被覆盖', async () => {
    const router = setup()
    await router.push('/kb/legacy?doc=old')
    await router.push('/knowledge?home=1')
    expect(router.currentRoute.value.query).toEqual({ home: '1' })
    await router.push('/knowledge')
    expect(router.currentRoute.value.query).toEqual({ kb: 'legacy', doc: 'old' })
    await router.push('/knowledge?kb=other&doc=new')
    expect(router.currentRoute.value.query).toEqual({ kb: 'other', doc: 'new' })
    await router.push('/drawings')
    expect(router.currentRoute.value.path).toBe('/drawings')
    await router.push('/notes')
    expect(router.currentRoute.value.path).toBe('/notes')
  })

  it('账号隔离，损坏的 localStorage 记录安全兜底到小记', async () => {
    let account = 'a'
    const router = setup(() => account)
    await router.push('/knowledge?kb=private&doc=one')
    await router.push('/todo')
    account = 'b'
    await router.push('/knowledge')
    expect(router.currentRoute.value.path).toBe('/notes')

    await router.push('/todo')
    localStorage.setItem('wao-knowledge-last-location-v1:b', '{"kind":"kb","kb":"https://bad.example","doc":"x"}')
    await router.push('/knowledge')
    expect(router.currentRoute.value.path).toBe('/notes')
  })
})
