import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import TaskDetailLayout from '@/components/task/TaskDetailLayout.vue'
import TaskComments from '@/components/task/TaskComments.vue'
import TaskRelationPicker from '@/components/task/TaskRelationPicker.vue'
import SaveHint from '@/components/ui/SaveHint.vue'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { seedDataStore } from '@/__tests__/helpers/seedDataStore'

enableAutoUnmount(afterEach)

const TARGET_COMPONENTS = [
  'wao-web/src/components/task/TaskDetailLayout.vue',
  'wao-web/src/components/task/TaskComments.vue',
  'wao-web/src/components/task/TaskRelationPicker.vue',
  'wao-web/src/components/ui/SaveHint.vue',
] as const

const REPO_ROOT = resolve(import.meta.dirname, '../../../../..')

describe('E87 待办详情骨架、评论、关联选择器与保存提示纯净守卫', () => {
  it('4 个组件源码 0 infinite 动画、0 backdrop-filter、0 will-change', () => {
    for (const relPath of TARGET_COMPONENTS) {
      const source = readFileSync(resolve(REPO_ROOT, relPath), 'utf8')
      expect(source, `${relPath} 不得包含 infinite 动画`).not.toMatch(/\binfinite\b/i)
      expect(source, `${relPath} 不得包含 waoSpin 关键帧`).not.toMatch(/\bwaoSpin\b/)
      expect(source, `${relPath} 不得包含 backdrop-filter`).not.toMatch(/backdrop-filter/i)
      expect(source, `${relPath} 不得包含 will-change`).not.toMatch(/will-change/i)
    }
  })

  it('SaveHint 保存中渲染静态语义图标与文案，无旋转类', () => {
    const wrapper = mount(SaveHint, {
      props: { saving: true, savedAt: '2026-12-31T14:32:00+08:00' },
    })
    expect(wrapper.text()).toContain('保存中…')
    expect(wrapper.find('.spin').exists()).toBe(false)
    expect(wrapper.find('i.ri-time-line').exists()).toBe(true)
  })

  it('TaskRelationPicker 支持静态搜索提示、Esc 关闭且卸载后清理监听', async () => {
    const wrapper = mount(TaskRelationPicker, {
      attachTo: document.body,
      props: {
        docs: [{ id: 'd1', title: '需求文档', kbName: '产品库', createdAt: '2026-12-31T08:00:00+08:00' }],
        tasks: [{ id: 't1', title: '联调任务', projectName: 'WAO', createdAt: '2026-12-31T09:00:00' }],
        files: [],
        pages: [],
        selectedDocIds: ['d1'],
        selectedTaskIds: [],
        selectedFileIds: [],
        selectedPageIds: [],
        pageLoadState: 'loading',
        pageLoadError: '',
      },
    })

    // 切换至 HTML 页签查看 loading 态：静态图标 + 搜索中…，无 spin
    const htmlTab = wrapper.findAll('nav button').find((btn) => btn.text().includes('HTML'))
    expect(htmlTab).toBeDefined()
    await htmlTab!.trigger('click')
    expect(wrapper.text()).toContain('搜索中…')
    expect(wrapper.find('.spin').exists()).toBe(false)
    expect(wrapper.find('i.ri-time-line').exists()).toBe(true)

    // 切回全部，点击关联行触发 toggle
    const allTab = wrapper.findAll('nav button').find((btn) => btn.text().includes('全部'))
    await allTab!.trigger('click')
    const rows = wrapper.findAll('.relation-row')
    expect(rows).toHaveLength(2)
    await rows[0]!.trigger('click')
    expect(wrapper.emitted('toggle')?.[0]).toEqual(['task', 't1'])

    // Esc 关闭
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    expect(wrapper.emitted('close')).toHaveLength(1)

    // 卸载后清理 window keydown 监听
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    wrapper.unmount()
    expect(removeSpy).toHaveBeenCalledWith('keydown', expect.any(Function))
    removeSpy.mockRestore()
  })

  describe('TaskComments 与 TaskDetailLayout 核心交互不回归', () => {
    beforeEach(() => {
      vi.restoreAllMocks()
      localStorage.clear()
      setActivePinia(createPinia())
      useSessionStore().accept({
        accountId: 'acc-e87',
        member: { id: 'me', name: '本人', initial: '本', role: '', color: '' },
        identities: [],
        createdAt: '',
      })
      seedDataStore()
    })

    it('TaskComments 展示低噪元信息与收敛的次级操作，且编辑交互正常', async () => {
      const data = useDataStore()
      const id = 'e87-comment-task'
      data.tasks = [
        {
          ...data.tasks[0]!,
          id,
          comments: [{ id: 'c1', who: 'me', time: '2026-12-31T10:00:00+08:00', text: '测试评论内容' }],
          subs: [],
        },
      ]
      const wrapper = mount(TaskComments, { props: { taskId: id } })
      expect(wrapper.find('.comment-meta strong').text()).toBe('本人')
      expect(wrapper.find('.comment-meta time').exists()).toBe(true)
      expect(wrapper.find('.comment-actions button[aria-label="修改评论"]').exists()).toBe(true)
      expect(wrapper.find('.comment-actions button[aria-label="删除评论"]').exists()).toBe(true)

      await wrapper.get('button[aria-label="修改评论"]').trigger('click')
      expect(wrapper.find('textarea[aria-label="修改评论内容"]').exists()).toBe(true)
    })

    it('TaskDetailLayout 页签切换与属性面板展开/收起正常', async () => {
      const wrapper = mount(TaskDetailLayout, {
        attachTo: document.body,
        props: {
          contextKey: 'e87-layout',
          description: '',
          subtaskCount: 2,
        },
        slots: {
          heading: '<h2>待办标题</h2>',
          subtasks: '<div>子任务列表</div>',
          properties: '<div>属性字段</div>',
        },
      })
      expect(wrapper.get('.description-preview').text()).toContain('暂无描述')
      await wrapper.get('[data-section="subtasks"]').trigger('click')
      expect(wrapper.get('[data-section="subtasks"]').attributes('aria-selected')).toBe('true')
      await wrapper.get('.properties-toggle').trigger('click')
      expect(wrapper.get('.properties-toggle').attributes('aria-expanded')).toBe('false')
    })
  })
})
