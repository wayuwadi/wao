import { createPinia } from 'pinia'
import { useUiStore } from '@/stores/ui'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import VersionUpdateNotice from '@/components/ui/VersionUpdateNotice.vue'
import { fetchWebRelease } from '@/api/version'
import { CURRENT_RELEASE } from '@/data/featureCatalog'
import { MODULES } from '@/config/nav'
import { resolveReleaseAction } from '@/utils/releaseActions'
import { companionEditing, companionQuiet } from '@/composables/quietCompanions'
import {
  reloadToLatestVersion,
  WEB_UPDATE_EVENT,
  reportWorkspaceReloadState,
  openReleaseHighlights,
} from '@/utils/versionUpdate'

vi.mock('@/api/version', () => ({ fetchWebRelease: vi.fn() }))
vi.mock('@/utils/versionUpdate', async (original) => ({
  ...(await original<typeof import('@/utils/versionUpdate')>()),
  reloadToLatestVersion: vi.fn(),
}))
let wrapper: VueWrapper
const fallbackHighlight = CURRENT_RELEASE.highlights[0] ?? {
  featureId: 'notes' as const,
  eyebrow: '功能改进',
  title: '目标版本的更新内容',
  summary: '小记已更新：目标版本的更新内容。',
  points: [],
}
const upcoming = {
  ...CURRENT_RELEASE,
  attention: 'feature' as const,
  prominence: 'major' as const,
  title: '目标版本的更新内容',
  highlights: [
    {
      ...fallbackHighlight,
      title: '目标版本的更新内容',
      steps: ['打开对应功能', '按指引开始使用'],
    },
  ],
}
const notify = (version: unknown) =>
  document.body.dispatchEvent(new CustomEvent(WEB_UPDATE_EVENT, { detail: { version } }))
const click = async (selector: string) => {
  document.body.querySelector<HTMLButtonElement>(selector)!.click()
  await nextTick()
}
async function render() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { template: '<div />' } },
      ...Object.values(MODULES).map((item) => ({
        path: item.path,
        component: { template: '<div />' },
      })),
    ],
  })
  await router.push('/')
  wrapper = mount(VersionUpdateNotice, {
    attachTo: document.body,
    global: { plugins: [createPinia(), router] },
  })
  return router
}
beforeEach(() => {
  sessionStorage.clear()
  companionEditing.value = false
  companionQuiet.value = false
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  vi.mocked(fetchWebRelease)
    .mockReset()
    .mockResolvedValue({ version: 'new1234', release: upcoming })
})
afterEach(() => {
  wrapper?.unmount()
  document.body.innerHTML = ''
  vi.clearAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('顶栏更新入口', () => {
  it('待更新可传递新版安全入口，错误关联与未知功能不提供体验', async () => {
    const first = {
      ...upcoming.highlights[0]!,
      featureId: 'settings' as const,
      title: '新版入口',
      action: { target: 'future-settings-entry', label: '新分类' },
    }
    const wrong = {
      ...first,
      title: '错误关联',
      action: { target: 'notes-reading', label: '错误关联' },
    }
    vi.mocked(fetchWebRelease).mockResolvedValue({
      version: 'new1234',
      release: { ...upcoming, highlights: [first, wrong] },
    })
    await render()
    notify('new1234')
    await flushPromises()
    await click('.experience')
    expect(reloadToLatestVersion).toHaveBeenCalledWith('new1234', {
      featureId: 'settings',
      action: first.action,
    })
    await click('[aria-label="查看变化：错误关联"]')
    expect(document.querySelector('.experience')).toBeNull()
    expect(document.querySelector('.update-button')?.textContent).toContain('保存并刷新')
  })
  it('去看看请求保存刷新后打开具体入口，失败可重试且旧页面不提前跳转', async () => {
    const item = {
      ...upcoming.highlights[0]!,
      featureId: 'settings' as const,
      action: { target: 'settings-about', label: '关于 WAO' },
    }
    vi.mocked(fetchWebRelease).mockResolvedValue({
      version: 'new1234',
      release: { ...upcoming, highlights: [item] },
    })
    const router = await render()
    notify('new1234')
    await flushPromises()
    await click('.experience')
    expect(reloadToLatestVersion).toHaveBeenCalledWith('new1234', {
      featureId: 'settings',
      action: item.action,
    })
    expect(router.currentRoute.value.path).toBe('/')
    reportWorkspaceReloadState({ state: 'saving' })
    await nextTick()
    expect(document.querySelector<HTMLButtonElement>('.experience')!.disabled).toBe(true)
    reportWorkspaceReloadState({ state: 'failed', message: '草稿保存失败' })
    await nextTick()
    expect(document.body.textContent).toContain('草稿保存失败')
    await click('.experience')
    expect(reloadToLatestVersion).toHaveBeenCalledTimes(2)
    expect(router.currentRoute.value.path).toBe('/')
  })
  it('小优化只显示更新入口，编辑期间重大更新延后提示', async () => {
    vi.mocked(fetchWebRelease).mockResolvedValue({
      version: 'minor-version',
      release: { ...upcoming, prominence: 'minor' },
    })
    await render()
    notify('minor-version')
    await flushPromises()
    expect(document.querySelector('[role=dialog]')).toBeNull()
    expect(document.querySelector('.arriving')).toBeNull()
    await click('.update-entry')
    expect(document.body.textContent).toContain(upcoming.title)
    await click('[aria-label="关闭更新内容"]')
    companionEditing.value = true
    vi.mocked(fetchWebRelease).mockResolvedValue({ version: 'major-version', release: upcoming })
    notify('major-version')
    await flushPromises()
    expect(document.querySelector('[role=dialog]')).toBeNull()
    expect(sessionStorage.getItem('wao-update-arrival-version')).not.toBe('major-version')
    companionEditing.value = false
    await flushPromises()
    expect(document.querySelector('[role=dialog]')).not.toBeNull()
  })
  it('设置页手动查看复用卡片，不重复开关，不再打开三页介绍', async () => {
    await render()
    openReleaseHighlights()
    await nextTick()
    expect(document.querySelector('.update-panel')).not.toBeNull()
    openReleaseHighlights()
    await nextTick()
    expect(document.querySelectorAll('.update-panel')).toHaveLength(1)
    expect(document.querySelector('.release-tour')).toBeNull()
  })
  it('已在历史锚点时，重复点击仍定位时间线且关闭浮层', async () => {
    const router = await render()
    await router.push('/features#recent-updates')
    const section = document.createElement('section')
    section.id = 'recent-updates'
    section.scrollIntoView = vi.fn()
    document.body.append(section)
    for (let index = 0; index < 2; index++) {
      await click('.update-entry')
      await click('.history-toggle')
      await click('a[href="/features#recent-updates"]')
      await flushPromises()
      expect(document.querySelector('[role="dialog"]')).toBeNull()
    }
    expect(section.scrollIntoView).toHaveBeenCalledTimes(2)
    expect(router.currentRoute.value.hash).toBe('#recent-updates')
  })
  it('新版本主动展开但不抢输入焦点，同版事件不重复提醒，稍后可重开', async () => {
    await render()
    const input = document.createElement('textarea')
    input.value = '草稿'
    document.body.append(input)
    input.focus()
    notify('new1234')
    notify('new1234')
    notify('')
    notify(123)
    await flushPromises()
    expect(document.activeElement).toBe(input)
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull()
    expect(fetchWebRelease).toHaveBeenCalledOnce()
    expect(document.querySelectorAll('.update-entry')).toHaveLength(1)
    await flushPromises()
    expect(document.body.textContent).toContain(upcoming.title)
    expect(document.querySelector('[aria-label^="去体验"]')).toBeNull()
    await click('[aria-label="关闭更新内容"]')
    notify('new1234')
    await nextTick()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(document.querySelector('.update-entry')?.textContent).toContain('有更新')
    await click('.update-entry')
    expect(fetchWebRelease).toHaveBeenCalledOnce()
    expect(input.value).toBe('草稿')
  })
  it('说明慢加载期间手动打开并收起，响应到达不重新弹出', async () => {
    let resolve!: (value: Awaited<ReturnType<typeof fetchWebRelease>>) => void
    vi.mocked(fetchWebRelease).mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done
        }),
    )
    await render()
    notify('new1234')
    await nextTick()
    await click('.update-entry')
    await click('[aria-label="关闭更新内容"]')
    resolve({ version: 'new1234', release: upcoming })
    await flushPromises()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(sessionStorage.getItem('wao-update-arrival-version')).toBe('new1234')
    await click('.update-entry')
    expect(document.body.textContent).toContain(upcoming.title)
    expect(document.querySelector('.arriving')).toBeNull()
  })
  it('维护更新只保留入口，手动可读，无新功能动效', async () => {
    vi.mocked(fetchWebRelease).mockResolvedValue({
      version: 'new1234',
      release: { ...upcoming, attention: 'maintenance' },
    })
    await render()
    notify('new1234')
    await flushPromises()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(document.querySelector('.update-entry')?.textContent).toContain('有更新')
    await click('.update-entry')
    expect(document.body.textContent).toContain(upcoming.title)
    expect(document.querySelector('.arrival-hero')).toBeNull()
    expect(document.querySelector('.arriving')).toBeNull()
  })
  it('登场动效十秒后结束，稍后重开不重播，卸载清理计时器', async () => {
    vi.useFakeTimers()
    await render()
    notify('new1234')
    await flushPromises()
    expect(document.querySelector('.arriving')).not.toBeNull()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(document.querySelector('.arriving')).toBeNull()
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
    await click('[aria-label="关闭更新内容"]')
    await click('.update-entry')
    expect(document.querySelector('.arriving')).toBeNull()
    vi.mocked(fetchWebRelease).mockResolvedValue({ version: 'next-version', release: upcoming })
    notify('next-version')
    await flushPromises()
    const timersBeforeUnmount = vi.getTimerCount()
    wrapper.unmount()
    expect(vi.getTimerCount()).toBe(timersBeforeUnmount - 1)
  })
  it('后台收到更新只在返回前台时展示，减少动态效果不播放动画', async () => {
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    vi.stubGlobal('matchMedia', () => ({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }))
    await render()
    notify('new1234')
    await nextTick()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(fetchWebRelease).not.toHaveBeenCalled()
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
    expect(document.querySelector('.arriving')).toBeNull()
    vi.restoreAllMocks()
  })
  it('同标签页重新挂载不重复自动弹出，手动打开仍能读取目标说明', async () => {
    sessionStorage.setItem('wao-update-arrival-version', 'new1234')
    await render()
    notify('new1234')
    await nextTick()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    await click('.update-entry')
    await flushPromises()
    expect(document.body.textContent).toContain(upcoming.title)
  })
  it('隐藏锚点使用视口内位置，会话存储失败仍能提醒', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    await render()
    notify('new1234')
    await flushPromises()
    const panel = document.querySelector<HTMLElement>('.update-panel')!
    expect(panel.style.top).toBe('12px')
    expect(parseFloat(panel.style.left)).toBeGreaterThanOrEqual(12)
    vi.restoreAllMocks()
  })
  it('当前制品说明提供真实功能入口', async () => {
    const router = await render()
    await click('.update-entry')
    expect(document.body.textContent).toContain(
      CURRENT_RELEASE.highlights[0]?.title ?? CURRENT_RELEASE.title,
    )
    expect(document.querySelector('.panel-content .experience')).toBeNull()
    expect(document.querySelector('.explore-link')).toBeNull()
    for (const [index, highlight] of CURRENT_RELEASE.highlights.entries()) {
      if (!document.querySelector('.update-panel')) await click('.update-entry')
      const options = document.querySelectorAll<HTMLInputElement>('.change-picker input')
      if (options.length) {
        options[index]!.checked = true
        options[index]!.dispatchEvent(new Event('change'))
        await nextTick()
      }
      for (const point of highlight.points.slice(0, 2))
        expect(document.body.textContent).toContain(point)
      const navigable =
        (highlight.featureId !== 'changelog' ||
          resolveReleaseAction(highlight.featureId, highlight.action)) &&
        CURRENT_RELEASE.attention !== 'maintenance' &&
        Object.prototype.hasOwnProperty.call(MODULES, highlight.featureId)
      expect(document.querySelectorAll('.panel-actions button')).toHaveLength(navigable ? 1 : 0)
      if (!navigable) continue
      await click('.experience')
      await flushPromises()
      const destination = resolveReleaseAction(highlight.featureId, highlight.action)
      if (destination && destination.id !== 'notes-compose')
        expect(router.currentRoute.value.path).toBe(destination.path)
      else if (highlight.featureId === 'notes') {
        expect(useUiStore().modal).toBe('note')
        useUiStore().closeModal()
      } else expect(router.currentRoute.value.path).toBe(MODULES[highlight.featureId].path)
      expect(document.querySelector('[role="dialog"]')).toBeNull()
    }
  })
  it('多项更新主按钮跟随选择，只保留一个', async () => {
    const first = {
      ...upcoming.highlights[0]!,
      featureId: 'notes' as const,
      title: '小记更新',
      action: undefined,
    }
    const second = {
      ...first,
      featureId: 'settings' as const,
      title: '关于更新',
      action: { target: 'settings-about', label: '看看关于 WAO' },
    }
    vi.mocked(fetchWebRelease).mockResolvedValue({
      version: 'new1234',
      release: { ...upcoming, highlights: [first, second] },
    })
    await render()
    notify('new1234')
    await flushPromises()
    expect(document.querySelectorAll('.panel-actions button')).toHaveLength(1)
    expect(document.querySelector('.update-button')?.textContent).toContain('更新并去看看 · 小记')
    await click('[aria-label="查看变化：关于更新"]')
    expect(document.querySelector('.update-button')?.textContent).toContain(
      '更新并去看看 · 关于 WAO',
    )
    await click('.update-button')
    expect(reloadToLatestVersion).toHaveBeenCalledWith('new1234', {
      featureId: 'settings',
      action: second.action,
    })
    expect(document.querySelector('.later')).toBeNull()
    expect(document.querySelector('.panel-actions a')).toBeNull()
  })
  it('维护说明只有安全更新，历史菜单 Esc 优先收起并恢复焦点', async () => {
    vi.mocked(fetchWebRelease).mockResolvedValue({
      version: 'new1234',
      release: { ...upcoming, attention: 'maintenance' },
    })
    await render()
    notify('new1234')
    await flushPromises()
    await click('.update-entry')
    expect(document.querySelector('.experience')).toBeNull()
    expect(document.querySelector('.update-button')?.textContent).toContain('保存并刷新')
    await click('.history-toggle')
    expect(document.querySelector('[role="menu"]')).not.toBeNull()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(document.querySelector('[role="menu"]')).toBeNull()
    expect(document.querySelector('.update-panel')).not.toBeNull()
    expect(document.activeElement).toBe(document.querySelector('.history-toggle'))
  })
  it('缺少说明时显示空状态，保存屏障失败可重试且不丢失目标版本', async () => {
    vi.mocked(fetchWebRelease).mockResolvedValue({ version: 'new1234', release: null })
    await render()
    notify('new1234')
    await flushPromises()
    expect(document.querySelector('[role=dialog]')).toBeNull()
    await click('.update-entry')
    expect(document.body.textContent).toContain('暂未附带更新说明')
    await click('.update-button')
    expect(reloadToLatestVersion).toHaveBeenCalledWith('new1234')
    reportWorkspaceReloadState({ state: 'saving' })
    await nextTick()
    expect(document.querySelector<HTMLButtonElement>('.update-button')!.disabled).toBe(true)
    expect(document.querySelector<HTMLButtonElement>('[aria-label="关闭更新内容"]')!.disabled).toBe(
      true,
    )
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
    reportWorkspaceReloadState({ state: 'failed', message: '保存失败，草稿已保留' })
    await nextTick()
    expect(document.body.textContent).toContain('保存失败，草稿已保留')
    await click('.update-button')
    expect(reloadToLatestVersion).toHaveBeenCalledTimes(2)
  })
  it('版本错配不展示说明，重试后恢复', async () => {
    vi.mocked(fetchWebRelease)
      .mockResolvedValueOnce({ version: 'old', release: upcoming })
      .mockResolvedValueOnce({ version: 'old', release: upcoming })
    await render()
    notify('new1234')
    await flushPromises()
    await click('.update-entry')
    await flushPromises()
    expect(document.body.textContent).toContain('版本正在切换')
    expect(document.body.textContent).not.toContain(upcoming.title)
    await click('.text-button')
    await flushPromises()
    expect(document.body.textContent).toContain(upcoming.title)
  })
  it('连续版本事件使旧请求失效，不覆盖后到的新版本内容', async () => {
    let resolveOld!: (value: Awaited<ReturnType<typeof fetchWebRelease>>) => void
    vi.mocked(fetchWebRelease).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOld = resolve
        }),
    )
    await render()
    notify('old')
    notify('new1234')
    await flushPromises()
    resolveOld({ version: 'old', release: { ...upcoming, title: '过期说明' } })
    await flushPromises()
    expect(document.body.textContent).toContain(upcoming.title)
    expect(document.body.textContent).not.toContain('过期说明')
  })
  it('紧凑头部不再展示臃肿横幅与大插画，左下角锚点也能获得舒展高度', async () => {
    const anchor = document.createElement('button')
    anchor.getBoundingClientRect = () =>
      ({
        left: 18,
        right: 50,
        top: 740,
        bottom: 772,
        width: 32,
        height: 32,
        x: 18,
        y: 740,
        toJSON: () => ({}),
      }) as DOMRect
    document.body.append(anchor)
    vi.stubGlobal('innerWidth', 1280)
    vi.stubGlobal('innerHeight', 800)

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: { template: '<div />' } },
        ...Object.values(MODULES).map((item) => ({
          path: item.path,
          component: { template: '<div />' },
        })),
      ],
    })
    await router.push('/')
    wrapper = mount(VersionUpdateNotice, {
      attachTo: document.body,
      props: { anchor },
      global: { plugins: [createPinia(), router] },
    })
    await click('.update-entry')

    const panel = document.querySelector<HTMLElement>('.update-panel')!
    expect(document.querySelector('.arrival-callout')).toBeNull()
    expect(document.querySelector('.arrival-hero')).toBeNull()
    expect(parseFloat(panel.style.left)).toBeGreaterThanOrEqual(50)
    expect(parseFloat(panel.style.maxHeight)).toBeGreaterThanOrEqual(400)
  })
  it('Esc 恢复焦点，点击外部关闭，卸载后清除监听', async () => {
    await render()
    await click('.update-entry')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(document.activeElement).toBe(document.querySelector('.update-entry'))
    await click('.update-entry')
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    await nextTick()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    wrapper.unmount()
    notify('new1234')
    await nextTick()
    expect(document.querySelector('.update-entry')).toBeNull()
  })
})
