import { beforeEach, describe, expect, it } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import {
  forgetKnowledgeDocument,
  forgetKnowledgeResume,
  installKnowledgeResume,
  type KnowledgeSessionLocation,
} from '@/utils/knowledgeResume'

describe('知识库主导航冷启动与会话记忆', () => {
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

  it('首次冷启动进入知识库根路径直接跳转小记，即使旧 localStorage 有历史文档记录', async () => {
    localStorage.setItem(
      'wao-knowledge-last-document-v1:account:member',
      JSON.stringify({ kb: 'kb-old', doc: 'doc-old' }),
    )
    const router = setup()
    await router.push('/knowledge')
    expect(router.currentRoute.value.path).toBe('/notes')
    expect(router.currentRoute.value.query).toEqual({})
  })

  it('本会话打开草图、知识库首页或文档后切走，再点知识库回到上次页面；冷重启重置为小记', async () => {
    const router = setup()

    // 打开草图 -> 切待办 -> 点知识库回到草图
    await router.push('/drawings')
    await router.push('/todo')
    await router.push('/knowledge')
    expect(router.currentRoute.value.path).toBe('/drawings')

    // 打开某知识库首页 -> 切消息 -> 点知识库回到该知识库首页
    await router.push('/knowledge?kb=kb1')
    await router.push('/communication')
    await router.push('/knowledge')
    expect(router.currentRoute.value.path).toBe('/knowledge')
    expect(router.currentRoute.value.query).toEqual({ kb: 'kb1' })

    // 打开某篇文档 -> 切待办 -> 点知识库回到该文档
    await router.push('/knowledge?kb=kb1&doc=doc1')
    await router.push('/todo')
    await router.push('/knowledge')
    expect(router.currentRoute.value.path).toBe('/knowledge')
    expect(router.currentRoute.value.query).toEqual({ kb: 'kb1', doc: 'doc1' })

    // 模拟冷重启（清空 sessionStorage）-> 再次进入知识库回到小记
    sessionStorage.clear()
    const coldRouter = setup()
    await coldRouter.push('/knowledge')
    expect(coldRouter.currentRoute.value.path).toBe('/notes')
  })

  it('记录的知识库或文档已删除/无权限时，安全兜底回到小记', async () => {
    let valid = true
    const router = setup(() => 'account:member', () => valid)
    await router.push('/knowledge?kb=kb1&doc=doc1')
    await router.push('/todo')
    valid = false
    await router.push('/knowledge')
    expect(router.currentRoute.value.path).toBe('/notes')

    // 主动删除文档或移除知识库也会清理会话记忆
    valid = true
    await router.push('/knowledge?kb=kb2&doc=doc2')
    forgetKnowledgeDocument('account:member', 'doc2')
    await router.push('/todo')
    await router.push('/knowledge')
    expect(router.currentRoute.value.path).toBe('/notes')

    await router.push('/knowledge?kb=kb3')
    forgetKnowledgeResume('account:member', new Set(['kb3']))
    await router.push('/todo')
    await router.push('/knowledge')
    expect(router.currentRoute.value.path).toBe('/notes')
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

  it('账号隔离，损坏的 sessionStorage 记录安全兜底到小记', async () => {
    let account = 'a'
    const router = setup(() => account)
    await router.push('/knowledge?kb=private&doc=one')
    await router.push('/todo')
    account = 'b'
    await router.push('/knowledge')
    expect(router.currentRoute.value.path).toBe('/notes')

    await router.push('/todo')
    sessionStorage.setItem('wao-knowledge-session-location-v1:b', '{"kind":"kb","kb":"https://bad.example","doc":"x"}')
    await router.push('/knowledge')
    expect(router.currentRoute.value.path).toBe('/notes')
  })
})
