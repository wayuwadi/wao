import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { config, DOMWrapper, flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import FilesView from '@/views/FilesView.vue'
import { useDataStore } from '@/stores/data'
import { fetchFileSettings } from '@/api/system'
import { copyText } from '@/utils/clipboard'
import { copyImageWithToast } from '@/utils/imageClipboard'
import type { FileItem, HostedPage, ImageItem } from '@/types'

vi.mock('@/utils/clipboard', () => ({ copyText: vi.fn() }))
vi.mock('@/utils/imageClipboard', () => ({ copyImageWithToast: vi.fn() }))

const route = vi.hoisted(() => ({ query: {} as Record<string, string> }))
vi.mock('vue-router', async (original) => ({
  ...(await original<typeof import('vue-router')>()),
  useRoute: () => route,
}))

vi.mock('@/api/system', () => ({
  fetchFileSettings: vi.fn<(typeof import('@/api/system'))['fetchFileSettings']>(),
  saveFileSettings: vi.fn<(typeof import('@/api/system'))['saveFileSettings']>(),
}))

function mountFilesView(fixture?: {
  files?: FileItem[]
  imgs?: ImageItem[]
  hostedPages?: HostedPage[]
}) {
  const pinia = createPinia()
  const data = useDataStore(pinia)
  vi.spyOn(data, 'refreshFiles').mockResolvedValue(true)
  vi.spyOn(data, 'refreshImages').mockResolvedValue(true)
  vi.spyOn(data, 'refreshHostedPages').mockResolvedValue(true)
  data.fileLoadState = 'loaded'
  data.loadStates.images = 'loaded'
  data.hostedPageLoadState = 'loaded'
  data.files = fixture?.files ?? []
  data.imgs = fixture?.imgs ?? []
  data.hostedPages = fixture?.hostedPages ?? []
  const wrapper = mount(FilesView, {
    attachTo: document.body,
    global: {
      plugins: [pinia],
      stubs: {
        teleport: false,
        FileSettingsModal: true,
        AssetPreviewModal: true,
        AssetReplaceModal: true,
      },
    },
  })
  return { data, wrapper }
}

function menuItems() {
  return Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menu"] [role="menuitem"]'))
}

async function clickMenuItem(label: string) {
  const item = menuItems().find((button) => button.textContent?.trim() === label)
  if (!item) {
    throw new Error(
      `Menu item "${label}" not found. Available: ${menuItems()
        .map((button) => button.textContent?.trim())
        .join(', ')}`,
    )
  }
  await new DOMWrapper(item).trigger('click')
  await flushPromises()
}

describe('FilesView 界面纯净收敛与单实例菜单零功能缩减', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    config.global.stubs = { ...config.global.stubs, teleport: false }
    route.query = {}
    sessionStorage.clear()
    vi.mocked(fetchFileSettings).mockResolvedValue({
      fileMaxMb: 200,
      imageMaxMb: 10,
      downloadCaptchaEnabled: true,
    })
  })

  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('文件列表每行仅保留 1 个主动作 + 1 个更多触发，行点击预览，更多与右键呼出单实例菜单覆盖全部次级动作', async () => {
    const fileItem: FileItem = {
      id: 'f-md-1',
      name: 'release-notes.md',
      displayName: '发版说明',
      size: '12 KB',
      byteSize: 12288,
      icon: 'ri-markdown-line',
      by: '小明',
      time: '今天 10:00',
      link: '/api/files/f-md-1/download',
    }
    const { data, wrapper } = mountFilesView({ files: [fileItem] })
    const deleteFile = vi.spyOn(data, 'deleteFile').mockResolvedValue(undefined)
    const clickAnchor = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    try {
      await flushPromises()
      const row = wrapper.get('[data-file-id="f-md-1"]')
      const actionButtons = row.findAll('.file-actions button, .file-actions a')
      expect(actionButtons).toHaveLength(2)
      expect(actionButtons[0]!.text()).toContain('复制链接')
      expect(actionButtons[1]!.attributes('aria-haspopup')).toBe('menu')
      expect(document.querySelectorAll('[role="menu"]')).toHaveLength(0)

      // 主动作复制链接不触发行预览
      await actionButtons[0]!.trigger('click')
      expect(copyText).toHaveBeenCalledWith(expect.stringContaining('f-md-1'), '已复制分享链接')
      expect(wrapper.findComponent({ name: 'AssetPreviewModal' }).exists()).toBe(false)

      // 行点击直接预览
      await row.trigger('click')
      await flushPromises()
      expect(wrapper.findComponent({ name: 'AssetPreviewModal' }).props('asset')).toEqual(
        expect.objectContaining({ kind: 'markdown', id: 'f-md-1', name: '发版说明' }),
      )
      wrapper.findComponent({ name: 'AssetPreviewModal' }).vm.$emit('close')
      await flushPromises()

      // 点击「更多」呼出单实例菜单并检查全部次级动作
      await actionButtons[1]!.trigger('click')
      await flushPromises()
      expect(document.querySelectorAll('[role="menu"]')).toHaveLength(1)
      expect(menuItems().map((item) => item.textContent?.trim())).toEqual([
        '站内预览',
        '直接下载',
        '重新上传',
        '删除文件',
      ])

      // 1) 直接下载
      await clickMenuItem('直接下载')
      expect(clickAnchor).toHaveBeenCalledTimes(1)
      expect(document.querySelectorAll('[role="menu"]')).toHaveLength(0)

      // 2) 右键呼出单实例菜单 -> 重新上传
      await row.trigger('contextmenu')
      await flushPromises()
      expect(document.querySelectorAll('[role="menu"]')).toHaveLength(1)
      await clickMenuItem('重新上传')
      expect(wrapper.findComponent({ name: 'AssetReplaceModal' }).props('target')).toEqual(
        expect.objectContaining({ kind: 'file', id: 'f-md-1', name: '发版说明' }),
      )
      wrapper.findComponent({ name: 'AssetReplaceModal' }).vm.$emit('close')
      await flushPromises()

      // 3) 站内预览
      await actionButtons[1]!.trigger('click')
      await flushPromises()
      await clickMenuItem('站内预览')
      expect(wrapper.findComponent({ name: 'AssetPreviewModal' }).props('asset')).toEqual(
        expect.objectContaining({ kind: 'markdown', id: 'f-md-1' }),
      )
      wrapper.findComponent({ name: 'AssetPreviewModal' }).vm.$emit('close')
      await flushPromises()

      // 4) 删除文件 -> 触发确认弹窗并执行删除
      await row.trigger('contextmenu')
      await flushPromises()
      await clickMenuItem('删除文件')
      expect(document.body.textContent).toContain('确认删除「发版说明」')
      const confirmDelete = document.querySelectorAll<HTMLButtonElement>('.confirmation-actions button')[1]!
      await new DOMWrapper(confirmDelete).trigger('click')
      await flushPromises()
      expect(deleteFile).toHaveBeenCalledWith('f-md-1')
    } finally {
      clickAnchor.mockRestore()
      wrapper.unmount()
    }
  })

  it('图床卡片收敛为 1 主动作 + 1 更多触发且移除角标删除，更多与右键覆盖全部次级动作', async () => {
    const imgItem: ImageItem = {
      id: 'img-1',
      name: '设计稿封面.png',
      size: '420 KB',
      byteSize: 430080,
      time: '今天 10:15',
      from: '知识库',
      url: '/api/images/img-1/raw',
      previewUrl: '/api/images/img-1/preview',
      c1: '',
      c2: '',
    }
    const { data, wrapper } = mountFilesView({ imgs: [imgItem] })
    const deleteImage = vi.spyOn(data, 'deleteImage').mockResolvedValue(undefined)
    try {
      await flushPromises()
      await wrapper.findAll('.seg-btn')[1]!.trigger('click')
      await flushPromises()

      const card = wrapper.get('.img-card')
      expect(card.find('.img-del').exists()).toBe(false)
      const actionButtons = card.findAll('.img-actions button')
      expect(actionButtons).toHaveLength(2)
      expect(actionButtons[0]!.text()).toContain('复制链接')
      expect(actionButtons[1]!.attributes('aria-haspopup')).toBe('menu')

      // 主动作复制图片链接
      await actionButtons[0]!.trigger('click')
      expect(copyText).toHaveBeenCalledWith(
        expect.stringContaining('/api/images/img-1/raw'),
        '已复制图片链接',
      )

      // 缩略图点击预览原图
      await card.get('.img-open').trigger('click')
      await flushPromises()
      expect(wrapper.findComponent({ name: 'AssetPreviewModal' }).props('asset')).toEqual({
        kind: 'image',
        name: '设计稿封面.png',
        url: '/api/images/img-1/raw',
      })
      wrapper.findComponent({ name: 'AssetPreviewModal' }).vm.$emit('close')
      await flushPromises()

      // 点击「更多」-> 复制图片
      await actionButtons[1]!.trigger('click')
      await flushPromises()
      expect(menuItems().map((item) => item.textContent?.trim())).toEqual([
        '查看原图',
        '复制图片',
        '删除图片',
      ])
      await clickMenuItem('复制图片')
      expect(copyImageWithToast).toHaveBeenCalledWith('/api/images/img-1/raw')

      // 右键卡片 -> 删除图片
      await card.trigger('contextmenu')
      await flushPromises()
      await clickMenuItem('删除图片')
      expect(document.body.textContent).toContain('确认删除「设计稿封面.png」')
      const confirmDeleteImg = document.querySelectorAll<HTMLButtonElement>('.confirmation-actions button')[1]!
      await new DOMWrapper(confirmDeleteImg).trigger('click')
      await flushPromises()
      expect(deleteImage).toHaveBeenCalledWith('img-1')
    } finally {
      wrapper.unmount()
    }
  })

  it('托管网页列表收敛按钮集群并弱化隔离技术声明为可按需展开的帮助说明', async () => {
    const pageItem: HostedPage = {
      id: 'page-1',
      slug: 'weekly-report',
      title: '周报展示页',
      fileName: 'weekly.html',
      hasIcon: false,
      updatedAt: '今天 11:00',
      url: '/api/pages/weekly-report',
      published: true,
      revision: 2,
    }
    const { data, wrapper } = mountFilesView({ hostedPages: [pageItem] })
    const deleteHostedPage = vi.spyOn(data, 'deleteHostedPage').mockResolvedValue(undefined)
    const togglePub = vi
      .spyOn(data, 'setPublication')
      .mockResolvedValue(undefined)
    try {
      await flushPromises()
      await wrapper.findAll('.seg-btn')[2]!.trigger('click')
      await flushPromises()

      // 技术隔离声明默认不直接铺在首屏文案中，仅通过克制帮助图标按需展开
      const note = wrapper.get('.page-note')
      expect(note.text()).not.toContain('页面脚本在隔离环境中运行')
      const helpBtn = note.get('button[aria-label="运行环境与安全说明"]')
      expect(helpBtn.attributes('aria-expanded')).toBe('false')
      expect(helpBtn.attributes('title')).toContain('页面脚本在隔离环境中运行')

      await helpBtn.trigger('click')
      await flushPromises()
      expect(helpBtn.attributes('aria-expanded')).toBe('true')
      expect(wrapper.get('.isolation-help-popover').text()).toContain(
        '页面脚本在隔离环境中运行，无法读取 WAO 登录态',
      )

      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      await flushPromises()
      expect(wrapper.find('.isolation-help-popover').exists()).toBe(false)

      // 托管网页行仅保留 1 主动作 + 1 更多触发
      const row = wrapper.get('.file-row')
      const actionButtons = row.findAll('.file-actions button')
      expect(actionButtons).toHaveLength(2)
      expect(actionButtons[0]!.text()).toContain('复制链接')
      expect(actionButtons[1]!.attributes('aria-haspopup')).toBe('menu')

      // 行点击直接预览
      await row.trigger('click')
      await flushPromises()
      expect(wrapper.findComponent({ name: 'AssetPreviewModal' }).props('asset')).toEqual(
        expect.objectContaining({ kind: 'html', name: '周报展示页', url: '/api/pages/weekly-report' }),
      )
      wrapper.findComponent({ name: 'AssetPreviewModal' }).vm.$emit('close')
      await flushPromises()

      // 更多菜单包含全部原次级动作
      await actionButtons[1]!.trigger('click')
      await flushPromises()
      expect(menuItems().map((item) => item.textContent?.trim())).toEqual([
        '站内预览',
        '重新上传 HTML',
        '修改网页',
        '下线',
        '删除网页',
      ])
      await clickMenuItem('下线')
      expect(document.body.textContent).toContain('下线「周报展示页」后')
      const confirmUnpublish = document.querySelectorAll<HTMLButtonElement>('.confirmation-actions button')[1]!
      await new DOMWrapper(confirmUnpublish).trigger('click')
      await flushPromises()
      expect(togglePub).toHaveBeenCalledWith(pageItem)

      // 右键菜单触发删除网页
      await row.trigger('contextmenu')
      await flushPromises()
      await clickMenuItem('删除网页')
      expect(document.body.textContent).toContain('删除「周报展示页」后')
      const confirmDeletePage = document.querySelectorAll<HTMLButtonElement>('.confirmation-actions button')[1]!
      await new DOMWrapper(confirmDeletePage).trigger('click')
      await flushPromises()
      expect(deleteHostedPage).toHaveBeenCalledWith('page-1')
    } finally {
      wrapper.unmount()
    }
  })

  it('托管网页元信息行在项目标签与 URL 之间补充 · 分隔符，且文件行改名按钮收敛至悬停/聚焦显现并保留改名能力', async () => {
    const fileItem: FileItem = {
      id: 'f-rename-1',
      name: 'spec.pdf',
      displayName: '需求规格书',
      size: '240 KB',
      byteSize: 245760,
      icon: 'ri-file-pdf-line',
      by: '小明',
      time: '今天 09:00',
      link: '/api/files/f-rename-1/download',
    }
    const pageItem: HostedPage = {
      id: 'page-proj-1',
      slug: 'proj-report',
      title: '项目周报',
      fileName: 'proj.html',
      hasIcon: false,
      updatedAt: '今天 12:00',
      url: '/api/pages/proj-report',
      projectId: 'p-1',
      published: true,
      revision: 1,
    }
    const { data, wrapper } = mountFilesView({ files: [fileItem], hostedPages: [pageItem] })
    data.projects = [{ id: 'p-1', name: '核心平台', color: '#4358d6', icon: 'ri-folder-line' } as never]
    try {
      await flushPromises()
      // 文件行改名按钮仍在 DOM 中可操作，点击可进入重命名编辑态
      const renameBtn = wrapper.get('[data-file-id="f-rename-1"] [title="修改 WAO 展示名称"]')
      await renameBtn.trigger('click')
      await flushPromises()
      expect(wrapper.find('[data-file-id="f-rename-1"] input[aria-label="文件展示名称"]').exists()).toBe(true)

      // 托管网页元信息行：蓝色项目标签与 URL 之间有 · 分隔符
      await wrapper.findAll('.seg-btn')[2]!.trigger('click')
      await flushPromises()
      const metaText = wrapper.get('.file-row .file-sub').text()
      expect(metaText).toMatch(/项目 · 核心平台\s*·\s*https?:\/\/.*\/api\/pages\/proj-report/)
    } finally {
      wrapper.unmount()
    }
  })

  it('严守性能红线：FilesView 保持单实例菜单、0 backdrop-filter、0 静态 will-change 且改名按钮按悬停/聚焦显现', () => {
    const src = readFileSync(resolve(__dirname, '../views/FilesView.vue'), 'utf8')
    expect(src.match(/<ContextActionMenu\b/g)).toHaveLength(1)
    expect(src).not.toMatch(/backdrop-filter:(?!\s*none\b)/i)
    expect(src).not.toContain('will-change:')
    expect(src).toContain('.file-row :deep(.file-display-name .name-row button)')
    expect(src).toContain('.file-row:hover :deep(.file-display-name .name-row button)')
    expect(src).toContain('.file-row:focus-within :deep(.file-display-name .name-row button)')
  })
})
