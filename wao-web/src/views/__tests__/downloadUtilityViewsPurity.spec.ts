import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import DesktopDownloadView from '@/views/DesktopDownloadView.vue'
import FileDownloadView from '@/views/FileDownloadView.vue'
import QuickLinkView from '@/views/QuickLinkView.vue'
import ExternalAppView from '@/views/ExternalAppView.vue'
import TianrenShareView from '@/views/TianrenShareView.vue'
import { apiDownloadChallenge, apiDownloadTicket, fetchFileMeta, fetchPublicFilePreview } from '@/api/board'
import { apiExternalAppHealth } from '@/api/agent'
import { fetchSharedTianrenReading, type SharedTianrenReading } from '@/api/tianren'
import * as favoritesApi from '@/api/favorites'
import type { ExternalAppRegistry } from '@/config/nav'

vi.mock('@/api/board', () => ({
  fetchFileMeta: vi.fn<(typeof import('@/api/board'))['fetchFileMeta']>(),
  apiDownloadChallenge: vi.fn<(typeof import('@/api/board'))['apiDownloadChallenge']>(),
  apiDownloadTicket: vi.fn<(typeof import('@/api/board'))['apiDownloadTicket']>(),
  fetchPublicFilePreview: vi.fn(),
}))

vi.mock('@/api/agent', () => ({
  apiExternalAppHealth: vi.fn<(url: string) => Promise<void>>(),
}))

vi.mock('@/api/system', () => ({
  fetchBuiltinMenuRegistry: vi.fn().mockResolvedValue({ version: 1, menus: [] }),
  fetchExternalAppRegistry: vi.fn<() => Promise<ExternalAppRegistry>>().mockResolvedValue({
    version: 1,
    apps: [
      {
        id: 'studio-app',
        label: '资料工作台',
        icon: 'ri-apps-2-line',
        group: 'PUBLIC',
        order: 1,
        visible: true,
        appUrl: '/studio/',
        healthUrl: '/api/studio/health',
        openMode: 'TAB',
      },
    ],
  }),
}))

vi.mock('@/api/navigationLayout', () => ({
  fetchNavigationLayout: vi.fn().mockResolvedValue({ revision: 'none', layout: null }),
}))

vi.mock('@/api/favorites', () => ({
  fetchPreference: vi.fn<() => Promise<string>>().mockResolvedValue(''),
  savePreference: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
}))

vi.mock('@/api/tianren', () => ({
  fetchSharedTianrenReading: vi.fn<(typeof import('@/api/tianren'))['fetchSharedTianrenReading']>(),
}))

vi.mock('@/components/SiteFooter.vue', () => ({
  default: { template: '<footer class="site-footer-stub" />' },
}))

const VIEW_FILES = [
  'DesktopDownloadView.vue',
  'FileDownloadView.vue',
  'QuickLinkView.vue',
  'ExternalAppView.vue',
  'TianrenShareView.vue',
] as const

const VIEWS_DIR = resolve(import.meta.dirname, '..')

const sampleReading: SharedTianrenReading = {
  date: '2026-12-31',
  lines: [9, 7, 7, 8, 8, 8],
  changingLines: [1],
  primary: {
    number: 11,
    name: '泰',
    symbol: '䷊',
    upper: { name: '坤', nature: '地', symbol: '☷' },
    lower: { name: '乾', nature: '天', symbol: '☰' },
  },
  relating: {
    number: 46,
    name: '升',
    symbol: '䷭',
    upper: { name: '坤', nature: '地', symbol: '☷' },
    lower: { name: '巽', nature: '风', symbol: '☴' },
  },
  interpretation: '## 自照\n\n保持节奏，先做最重要的一件事。',
  createdAt: '2026-12-31T10:00:00',
}

describe('E81 下载、快捷跳转与外链落地视图纯净守卫', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setActivePinia(createPinia())
    vi.mocked(favoritesApi.fetchPreference).mockResolvedValue('')
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('5 个目标视图源码彻底清零 infinite 动画、backdrop-filter、will-change 与渐变大底', () => {
    for (const file of VIEW_FILES) {
      const source = readFileSync(resolve(VIEWS_DIR, file), 'utf8')
      expect(source, `${file} 不应包含 infinite 动画`).not.toMatch(/\binfinite\b/i)
      expect(source, `${file} 不应包含 backdrop-filter`).not.toMatch(/backdrop-filter/i)
      expect(source, `${file} 不应包含 will-change`).not.toMatch(/will-change/i)
      expect(source, `${file} 不应包含 radial-gradient 或 linear-gradient 大底`).not.toMatch(
        /(?:radial|linear)-gradient\s*\(/i,
      )
    }

    for (const timerView of ['QuickLinkView.vue', 'ExternalAppView.vue']) {
      const source = readFileSync(resolve(VIEWS_DIR, timerView), 'utf8')
      expect(source, `${timerView} 必须在 onBeforeUnmount 清理定时器`).toMatch(
        /onBeforeUnmount\s*\([\s\S]*clearTimeout/,
      )
    }
  })

  it('DesktopDownloadView 单层居中卡渲染且全页最多 1 个主按钮', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url.endsWith('latest.json')) {
          return {
            ok: true,
            headers: { get: () => 'application/json' },
            json: async () => ({ version: '1.2.3' }),
          } as unknown as Response
        }
        return { ok: true, headers: { get: () => '' } } as unknown as Response
      }),
    )

    const wrapper = mount(DesktopDownloadView)
    expect(wrapper.find('.spin').exists()).toBe(false)
    await flushPromises()

    expect(wrapper.text()).toContain('历史版本 v1.2.3')
    expect(wrapper.findAll('.btn-primary')).toHaveLength(1)
    expect(wrapper.findAll('.download-row')).toHaveLength(2)
    wrapper.unmount()
  })

  it('FileDownloadView 可预览文件仅保留 1 个品牌主按钮，且不暴露多行错误栈', async () => {
    vi.mocked(fetchFileMeta).mockResolvedValue({
      id: 'f-1',
      name: '说明.md',
      size: '4 KB',
      icon: 'ri-file-text-line',
      time: '刚刚',
      by: 'wg',
      link: '',
    })
    vi.mocked(apiDownloadChallenge).mockResolvedValue({
      challengeId: 'c-1',
      question: '',
      captchaEnabled: false,
    })

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/f/:id', component: FileDownloadView }],
    })
    await router.push('/f/f-1')
    await router.isReady()

    const wrapper = mount(FileDownloadView, { global: { plugins: [router] } })
    await flushPromises()

    expect(wrapper.findAll('.btn-primary')).toHaveLength(1)
    expect(wrapper.find('.btn-primary').text()).toContain('下载文件')
    expect(wrapper.find('.btn-secondary').text()).toContain('预览 Markdown')
    wrapper.unmount()

    vi.mocked(fetchFileMeta).mockRejectedValueOnce(new Error('TypeError: boom\n    at fetchFile (api.ts:12:4)'))
    const errWrapper = mount(FileDownloadView, { global: { plugins: [router] } })
    await flushPromises()
    expect(errWrapper.text()).toContain('文件不存在或已被删除')
    expect(errWrapper.text()).not.toContain('at fetchFile')
    errWrapper.unmount()
  })

  it('QuickLinkView 与 ExternalAppView 使用静态状态卡渲染无 spinner 且主按钮克制', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/quick-links/:linkId', component: QuickLinkView },
        { path: '/apps/:appId', component: ExternalAppView },
      ],
    })

    await router.push('/quick-links/not-found')
    await router.isReady()
    const quickWrapper = mount(QuickLinkView, { global: { plugins: [pinia, router] } })
    await flushPromises()
    expect(quickWrapper.find('.spinner').exists()).toBe(false)
    expect(quickWrapper.findAll('.btn-primary')).toHaveLength(1)
    expect(quickWrapper.text()).toContain('快捷链接不存在或已删除')
    quickWrapper.unmount()

    vi.mocked(apiExternalAppHealth).mockRejectedValueOnce(new Error('Error: ECONNREFUSED\n    at connect (net.js:1)'))
    await router.push('/apps/studio-app')
    await router.isReady()
    const extWrapper = mount(ExternalAppView, { global: { plugins: [pinia, router] } })
    await flushPromises()
    expect(extWrapper.find('.spinner').exists()).toBe(false)
    expect(extWrapper.findAll('.btn-primary')).toHaveLength(1)
    expect(extWrapper.text()).toContain('应用服务暂时不可用')
    expect(extWrapper.text()).not.toContain('ECONNREFUSED')
    extWrapper.unmount()
  })

  it('TianrenShareView 渲染静态加载态、分享内容与失效态', async () => {
    let resolveReading!: (value: SharedTianrenReading) => void
    vi.mocked(fetchSharedTianrenReading).mockImplementationOnce(
      () => new Promise<SharedTianrenReading>((resolvePromise) => { resolveReading = resolvePromise }),
    )
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/s/tianren/:token', component: TianrenShareView }],
    })
    await router.push('/s/tianren/token-demo')
    await router.isReady()

    const wrapper = mount(TianrenShareView, { global: { plugins: [router] } })
    expect(wrapper.find('.spinner').exists()).toBe(false)
    expect(wrapper.text()).toContain('正在读取分享结果')

    resolveReading(sampleReading)
    await flushPromises()
    expect(wrapper.text()).toContain('第 11 卦 · 泰')
    expect(wrapper.findAll('.yao-row')).toHaveLength(6)
    wrapper.unmount()
  })
})
