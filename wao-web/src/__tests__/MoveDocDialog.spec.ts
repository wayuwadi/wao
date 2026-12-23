import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import MoveDocDialog from '@/components/knowledge/MoveDocDialog.vue'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { apiMoveDoc } from '@/api/board'
import type { KnowledgeBase } from '@/types'

vi.mock('@/api/board', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/board')>()
  return {
    ...actual,
    apiMoveDoc: vi.fn<typeof actual.apiMoveDoc>(),
  }
})

enableAutoUnmount(afterEach)

describe('MoveDocDialog 跨知识库文档移动弹窗', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
    sessionStorage.clear()
    vi.clearAllMocks()

    const session = useSessionStore()
    session.account = { accountId: 'acc-1', member: { id: 'u1' } } as never

    const data = useDataStore()
    data.apiLive = true
    data.kbs = [
      {
        id: 'kb-notes',
        name: '小记',
        icon: 'ri-quill-pen-fill',
        color: '#4358d6',
        project: null,
        desc: '',
        notes: true,
        perm: '仅自己',
        ownerId: 'u1',
        folders: [{ id: 'f-notes', name: '小记', docs: ['note-1'] }],
      },
      {
        id: 'kb-src',
        name: '工作笔记',
        icon: 'ri-book-2-line',
        color: '#4358d6',
        project: null,
        desc: '',
        perm: '仅自己',
        ownerId: 'u1',
        folders: [
          { id: 'f-root', name: 'Digital China', docs: ['d-parent', 'd-child', 'd-sibling'] },
          { id: 'f-nested', name: '嵌套子分组', docs: ['d-deep'] },
        ],
        directory: {
          'f:f-root': '',
          'd:d-parent': 'f:f-root',
          'd:d-child': 'd:d-parent',
          'f:f-nested': 'd:d-parent',
          'd:d-deep': 'f:f-nested',
          'd:d-sibling': 'f:f-root',
        },
        directoryOrder: ['f:f-root', 'd:d-parent', 'd:d-child', 'f:f-nested', 'd:d-deep', 'd:d-sibling'],
      },
      {
        id: 'kb-target',
        name: '团队共享库',
        icon: 'ri-book-open-line',
        color: '#2c8a5b',
        project: null,
        desc: '',
        perm: '成员可编辑',
        ownerId: 'u2',
        folders: [{ id: 'f-target', name: '归档目录', docs: ['d-target'] }],
        directory: {
          'f:f-target': '',
          'd:d-target': 'f:f-target',
        },
      },
      {
        id: 'kb-readonly',
        name: '他人私密库',
        icon: 'ri-lock-line',
        color: '#5a5e6b',
        project: null,
        desc: '',
        perm: '仅自己',
        ownerId: 'u2',
        folders: [{ id: 'f-ro', name: '只读目录', docs: [] }],
      },
    ]
    Object.assign(data.docs, {
      'd-parent': { id: 'd-parent', title: 'Email 常用语', author: 'u1', created: '', updated: '', links: [], blocks: [], backlinks: [], kbId: 'kb-src', folderId: 'f-root', bodyLoaded: true },
      'd-child': { id: 'd-child', title: '子文档', author: 'u1', created: '', updated: '', links: [], blocks: [], backlinks: [], kbId: 'kb-src', folderId: 'f-root', bodyLoaded: true },
      'd-deep': { id: 'd-deep', title: '深层文档', author: 'u1', created: '', updated: '', links: [], blocks: [], backlinks: [], kbId: 'kb-src', folderId: 'f-nested', bodyLoaded: true },
      'd-sibling': { id: 'd-sibling', title: '同级文档', author: 'u1', created: '', updated: '', links: [], blocks: [], backlinks: [], kbId: 'kb-src', folderId: 'f-root', bodyLoaded: true },
      'd-target': { id: 'd-target', title: '目标父文档', author: 'u2', created: '', updated: '', links: [], blocks: [], backlinks: [], kbId: 'kb-target', folderId: 'f-target', bodyLoaded: true },
    })
  })

  it('过滤有创建权限的目标知识库，展示私密锁图标，并禁用自身及所有后代节点防止成环', async () => {
    const wrapper = mount(MoveDocDialog, {
      attachTo: document.body,
      props: { docId: 'd-parent', sourceKbId: 'kb-src' },
      global: { stubs: { teleport: true } },
    })

    expect(wrapper.text()).toContain('移动到...')
    expect(wrapper.text()).toContain('可移动到有创建文档权限的知识库')
    expect(wrapper.text()).toContain('请选择要放置的目录位置')
    expect(wrapper.get('.move-dialog-actions .wao-button--success').text()).toBe('确认')

    // 展开目标知识库下拉：排除 kb-notes 和无编辑权限的 kb-readonly
    await wrapper.get('.kb-picker-trigger').trigger('click')
    const options = wrapper.findAll('[role="option"]')
    expect(options.map(item => item.text())).toEqual(['工作笔记', '团队共享库'])
    expect(options[0]!.find('.ri-lock-line').exists()).toBe(true)
    expect(options[0]!.attributes('aria-selected')).toBe('true')
    expect(options[1]!.find('.ri-global-line').exists()).toBe(true)

    // 关闭下拉
    await wrapper.get('.kb-picker-trigger').trigger('click')

    // 源知识库内：被移动文档自身及其子文档、子分组、深层文档均禁用，根目录与同级文档可选
    for (const key of ['d:d-parent', 'd:d-child', 'f:f-nested', 'd:d-deep']) {
      const node = wrapper.get(`[data-move-target="${key}"]`)
      expect(node.attributes('disabled')).toBeDefined()
      expect(node.attributes('aria-disabled')).toBe('true')
    }
    expect(wrapper.get('[data-move-target="__root__"]').attributes('disabled')).toBeUndefined()
    expect(wrapper.get('[data-move-target="f:f-root"]').attributes('disabled')).toBeUndefined()
    expect(wrapper.get('[data-move-target="d:d-sibling"]').attributes('disabled')).toBeUndefined()

    // 点击被禁用节点不会改变当前选中项
    await wrapper.get('[data-move-target="d:d-child"]').trigger('click')
    expect(wrapper.get('[data-move-target="f:f-root"]').attributes('aria-selected')).toBe('true')
  })

  it('支持跨知识库移动到目标库根目录与指定父文档，并更新源/目标知识库目录与文档归属', async () => {
    const data = useDataStore()
    const updatedSource: KnowledgeBase = {
      ...data.kbById('kb-src')!,
      folders: [{ id: 'f-root', name: 'Digital China', docs: ['d-sibling'] }],
      directory: { 'f:f-root': '', 'd:d-sibling': 'f:f-root' },
    }
    const updatedTarget: KnowledgeBase = {
      ...data.kbById('kb-target')!,
      folders: [{ id: 'f-target', name: '归档目录', docs: ['d-target', 'd-parent', 'd-child', 'd-deep'] }],
      directory: {
        'f:f-target': '',
        'd:d-target': 'f:f-target',
        'd:d-parent': 'd:d-target',
        'd:d-child': 'd:d-parent',
        'd:d-deep': 'd:d-parent',
      },
    }
    vi.mocked(apiMoveDoc).mockResolvedValueOnce({
      doc: { ...data.docs['d-parent']!, kbId: 'kb-target', folderId: 'f-target' },
      sourceKb: updatedSource,
      targetKb: updatedTarget,
      movedDocIds: ['d-parent', 'd-child', 'd-deep'],
    })

    const wrapper = mount(MoveDocDialog, {
      attachTo: document.body,
      props: { docId: 'd-parent', sourceKbId: 'kb-src' },
      global: { stubs: { teleport: true } },
    })

    // 切换到目标知识库「团队共享库」
    await wrapper.get('.kb-picker-trigger').trigger('click')
    await wrapper.findAll('[role="option"]')[1]!.trigger('click')
    // 切换目标库后默认选中目标库根目录
    expect(wrapper.get('[data-move-target="__root__"]').attributes('aria-selected')).toBe('true')

    // 选择目标知识库下的父文档 d:d-target
    await wrapper.get('[data-move-target="d:d-target"]').trigger('click')
    expect(wrapper.get('[data-move-target="d:d-target"]').attributes('aria-selected')).toBe('true')

    await wrapper.get('.move-dialog-actions .wao-button--success').trigger('click')
    await flushPromises()

    expect(apiMoveDoc).toHaveBeenCalledWith('d-parent', {
      targetKbId: 'kb-target',
      targetParent: 'd:d-target',
      beforeSibling: null,
    })
    expect(data.kbById('kb-src')!.folders[0]!.docs).toEqual(['d-sibling'])
    expect(data.kbById('kb-target')!.folders[0]!.docs).toEqual(['d-target', 'd-parent', 'd-child', 'd-deep'])
    expect(data.docs['d-parent']!.kbId).toBe('kb-target')
    expect(data.docs['d-child']!.kbId).toBe('kb-target')
    expect(data.docs['d-deep']!.kbId).toBe('kb-target')
    expect(wrapper.emitted('moved')?.[0]?.[0]).toEqual({
      docId: 'd-parent',
      sourceKbId: 'kb-src',
      targetKbId: 'kb-target',
      targetParent: 'd:d-target',
    })
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('支持放到目标知识库根目录（targetParent 为 null），失败时保留选择并展示错误', async () => {
    vi.mocked(apiMoveDoc).mockRejectedValueOnce(new Error('目标知识库无权限'))
    const wrapper = mount(MoveDocDialog, {
      attachTo: document.body,
      props: { docId: 'd-parent', sourceKbId: 'kb-src' },
      global: { stubs: { teleport: true } },
    })

    await wrapper.get('.kb-picker-trigger').trigger('click')
    await wrapper.findAll('[role="option"]')[1]!.trigger('click')
    await wrapper.get('.move-dialog-actions .wao-button--success').trigger('click')
    await flushPromises()

    expect(apiMoveDoc).toHaveBeenCalledWith('d-parent', {
      targetKbId: 'kb-target',
      targetParent: null,
      beforeSibling: null,
    })
    expect(wrapper.get('[role="alert"]').text()).toContain('目标知识库无权限')
    expect(wrapper.emitted('close')).toBeUndefined()
  })

  it('优先采纳服务端下发的 canCreateDoc 权限标识过滤目标知识库', async () => {
    const data = useDataStore()
    data.kbs.push({
      id: 'kb-server-blocked',
      name: '受限共享库',
      icon: 'ri-book-2-line',
      color: '#4358d6',
      project: null,
      desc: '',
      perm: '成员可编辑',
      ownerId: 'u1',
      canCreateDoc: false,
      folders: [{ id: 'f-blocked', name: '目录', docs: [] }],
    })
    data.kbById('kb-notes')!.canCreateDoc = true

    const wrapper = mount(MoveDocDialog, {
      attachTo: document.body,
      props: { docId: 'd-parent', sourceKbId: 'kb-src' },
      global: { stubs: { teleport: true } },
    })

    await wrapper.get('.kb-picker-trigger').trigger('click')
    const optionNames = wrapper.findAll('[role="option"]').map(item => item.text())
    expect(optionNames).toEqual(['工作笔记', '团队共享库'])
    expect(optionNames).not.toContain('受限共享库')
    expect(optionNames).not.toContain('小记')
  })
})
