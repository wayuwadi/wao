import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import WorkdayRhythmPage from '@/components/workday/WorkdayRhythmPage.vue'
import NewProjectModal from '@/components/overlays/NewProjectModal.vue'
import ProjectSettingsModal from '@/components/overlays/ProjectSettingsModal.vue'
import { useDataStore } from '@/stores/data'
import { useUiStore } from '@/stores/ui'
import { useSessionStore } from '@/stores/session'
import { useProjectListLayoutStore } from '@/stores/projectListLayout'
import { seedDataStore } from './helpers/seedDataStore'
import {
  DEFAULT_WORKDAY_RHYTHM,
  cloneRhythmConfig,
  defaultRhythmDay,
} from '@/utils/workdayRhythm'

vi.mock('@/api/workdayRhythm', () => ({
  fetchRhythmReview: vi.fn().mockResolvedValue({ revision: 0, entries: [] }),
  saveRhythmReview: vi.fn(),
  fetchWorkdayRhythmHistory: vi.fn(),
  fetchWorkdayRhythm: vi.fn(async () => cloneRhythmConfig(DEFAULT_WORKDAY_RHYTHM)),
  fetchWorkdayRhythmDay: vi.fn(async (date: string, weekday: number) => defaultRhythmDay(date, weekday)),
  saveWorkdayRhythm: vi.fn(),
  saveWorkdayRhythmDay: vi.fn(),
  sendEnergyNotification: vi.fn(),
  sendFocusNotification: vi.fn(),
  saveRhythmFocus: vi.fn(),
  setRhythmWorkdayStatus: vi.fn(),
}))

vi.mock('@/api/favorites', () => ({
  fetchFavorites: vi.fn(async () => []),
  apiAddFavorite: vi.fn(),
  apiRemoveFavorite: vi.fn(),
}))

vi.mock('@/api/conversations', () => ({
  contacts: vi.fn(async () => [{ id: 'wg', name: '甲' }, { id: 'wd', name: '乙' }]),
}))

const readSrc = (rel: string) => readFileSync(resolve(__dirname, '..', rel), 'utf8')

enableAutoUnmount(afterEach)

describe('E17 今日节奏与项目弹窗纯净减噪回归', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    setActivePinia(createPinia())
  })

  afterEach(() => {
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  it('WorkdayRhythmPage 去除英文 eyebrow 与鸡汤副标题，呈现清爽单行顶栏并保留草稿告警与 0 backdrop-filter', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/workday-rhythm', component: { template: '<div />' } }],
    })
    await router.push('/workday-rhythm')
    await router.isReady()
    useSessionStore().account = { member: { id: 'wg' } } as never

    const storageSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota')
    })

    const wrapper = mount(WorkdayRhythmPage, {
      global: {
        plugins: [router],
        stubs: {
          WeatherPanel: true,
          WorkdayRhythmDailyPanel: true,
          WorkdayRhythmDailySettings: true,
          WorkdayRhythmHexagramSummary: true,
          WorkdayRhythmReview: true,
          PendingRhythmFocus: true,
          Teleport: true,
        },
      },
    })
    await flushPromises()

    const head = wrapper.get('.page-head')
    expect(head.get('h1').text()).toBe('今日节奏')
    expect(head.find('.eyebrow').exists()).toBe(false)
    expect(head.text()).not.toContain('WORKDAY RHYTHM')
    expect(head.text()).not.toContain('守住精力边界')
    expect(head.get('.head-meta').text()).toMatch(/\d{4}-\d{2}-\d{2}\s*·\s*星期[一二三四五六日]\s*·\s*\d{2}:\d{2}/)

    // 触发本机草稿写入失败时保留 localDraftError 告警
    await wrapper.get('.focus-card textarea').setValue('保留草稿错误提示')
    expect(wrapper.get('.save-banner.error[role="alert"]').text()).toContain('本机草稿保存失败')

    storageSpy.mockRestore()

    const rhythmSrc = readSrc('components/workday/WorkdayRhythmPage.vue')
    const bfMatches = rhythmSrc.match(/backdrop-filter\s*:[^;]+/gi) ?? []
    expect(bfMatches.every((decl) => /:\s*none$/i.test(decl.trim()))).toBe(true)
    // 守护英雄卡内天气重试更新按钮在浅/暗双主题下保持高对比度（非白底白字）
    expect(rhythmSrc).toMatch(/\.hero-copy\s+:deep\(\.weather-compact\s+p\s+button\)\s*\{[^}]*background:\s*transparent;[^}]*color:\s*var\(--wao-on-primary\);/s)
  })

  it('NewProjectModal 去除冗长提示，打开自动聚焦，支持 Esc 关闭与 Ctrl/Cmd+Enter 提交，且选中态中性单焦点', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }],
    })
    await router.push('/projects')
    const wrapper = mount(NewProjectModal, {
      global: { plugins: [router] },
      attachTo: document.body,
    })
    await flushPromises()

    expect(wrapper.text()).not.toContain('将相关任务放在同一份清单')
    expect(wrapper.text()).not.toContain('新项目默认仅创建者可见')
    expect(wrapper.text()).not.toContain('创建后可在项目设置中添加或移除成员')

    // 打开自动聚焦名称输入框
    const titleInput = wrapper.get<HTMLInputElement>('.title-input')
    expect(document.activeElement).toBe(titleInput.element)

    // Esc 关闭顺畅
    const closeSpy = vi.spyOn(useUiStore(), 'closeModal')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    expect(closeSpy).toHaveBeenCalledOnce()

    // Cmd/Ctrl + Enter 快捷提交
    const createSpy = vi
      .spyOn(useDataStore(), 'addProject')
      .mockResolvedValue({ id: 'p-new', name: '快捷新建清单' } as never)
    vi.spyOn(useProjectListLayoutStore(), 'consumeCreateGroupTarget').mockResolvedValue()
    vi.spyOn(useUiStore(), 'celebrate').mockImplementation(() => {})

    await titleInput.setValue('快捷新建清单')
    await wrapper.get('.goal').trigger('keydown', { key: 'Enter', ctrlKey: true })
    await flushPromises()
    expect(createSpy).toHaveBeenCalledWith(
      expect.objectContaining({ name: '快捷新建清单' }),
    )

    // 静态源码红线：0 backdrop-filter，选中态不使用品牌蓝
    const src = readSrc('components/overlays/NewProjectModal.vue')
    expect(src).not.toContain('backdrop-filter')
    expect(src).not.toMatch(/\.pill\.on\s*\{[^}]*--wao-primary/s)
    expect(src).not.toMatch(/\.vis\.on\s*\{[^}]*--wao-primary/s)
  })

  it('ProjectSettingsModal 精简智能清单提示、单焦点中性选中态，支持自动聚焦、Esc 与 Ctrl/Cmd+Enter 并保留冲突保护', async () => {
    seedDataStore()
    const project = useDataStore().projects[0]!
    useSessionStore().account = { member: { id: 'wg' } } as never

    const wrapper = mount(ProjectSettingsModal, {
      props: { project },
      global: { stubs: { Teleport: true, RouterLink: true } },
      attachTo: document.body,
    })
    await flushPromises()

    // 精简 1 行提示，完整说明退入 title
    expect(wrapper.text()).toContain('仅控制智能清单聚合展示')
    expect(wrapper.text()).not.toContain('仅影响我的所有、今天、明天和最近 7 天')
    expect(wrapper.get('select[aria-label="在智能清单中显示"]').attributes('title')).toContain(
      '仅影响我的所有、今天、明天和最近 7 天',
    )

    // 打开自动聚焦名称输入框
    expect(document.activeElement).toBe(wrapper.get('.title-input').element)

    // Esc 先收起图标选择，再无冲突顺畅关闭
    const details = wrapper.get<HTMLDetailsElement>('.icon-picker')
    details.element.open = true
    await details.trigger('keydown', { key: 'Escape' })
    expect(details.element.open).toBe(false)
    expect(wrapper.emitted('close')).toBeUndefined()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    expect(wrapper.emitted('close')).toHaveLength(1)

    // Ctrl/Cmd + Enter 在非冲突态保存并关闭
    const updateSpy = vi.spyOn(useDataStore(), 'updateProject').mockResolvedValue(true)
    await wrapper.get('.title-input').setValue('快捷键保存清单')
    await wrapper.get('.goal').trigger('keydown', { key: 'Enter', metaKey: true })
    await flushPromises()
    expect(updateSpy).toHaveBeenCalledWith(project.id, { name: '快捷键保存清单' })
    expect(wrapper.emitted('close')).toHaveLength(2)
    wrapper.unmount()

    // 冲突态下 Ctrl/Cmd + Enter 不绕过冲突核对
    const first = mount(ProjectSettingsModal, {
      props: { project },
      global: { stubs: { Teleport: true, RouterLink: true } },
    })
    await first.get('.title-input').setValue('本机冲突名称')
    first.unmount()
    project.name = '远端更新名称'

    updateSpy.mockClear()
    const conflictSaveSpy = vi.spyOn(useDataStore(), 'updateProject').mockResolvedValue(true)
    const conflictModal = mount(ProjectSettingsModal, {
      props: { project },
      global: { stubs: { Teleport: true, RouterLink: true } },
    })
    await flushPromises()
    await conflictModal.get('.goal').trigger('keydown', { key: 'Enter', ctrlKey: true })
    await flushPromises()
    expect(conflictSaveSpy).not.toHaveBeenCalled()
    expect(conflictModal.find('.draft-conflict').exists()).toBe(true)

    // 静态源码红线：0 backdrop-filter，图标与 Tab 选中态采用中性色
    const src = readSrc('components/overlays/ProjectSettingsModal.vue')
    expect(src).not.toContain('backdrop-filter')
    expect(src).not.toMatch(/\.icon-cell\.on\s*\{[^}]*--wao-primary/s)
    expect(src).not.toMatch(/\.icon-picker summary\s*\{[^}]*--wao-primary/s)
  })
})
