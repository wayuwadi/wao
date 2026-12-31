import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ReleaseGuideDialog from '@/components/release/ReleaseGuideDialog.vue'
import AssetPreviewModal from '@/components/files/AssetPreviewModal.vue'
import AssetReplaceModal from '@/components/files/AssetReplaceModal.vue'
import MaterialShareDialog from '@/components/files/MaterialShareDialog.vue'
import QuoteDialog from '@/components/reader/QuoteDialog.vue'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { createShare } from '@/api/materials'
import { copyText } from '@/utils/clipboard'
import type { Material } from '@/utils/materials'

vi.mock('@/api/materials', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/materials')>()),
  createShare: vi.fn(),
}))

vi.mock('@/utils/clipboard', () => ({
  copyText: vi.fn(async () => {}),
}))

const TARGET_FILES = [
  'components/release/ReleaseGuideDialog.vue',
  'components/files/AssetPreviewModal.vue',
  'components/files/AssetReplaceModal.vue',
  'components/files/MaterialShareDialog.vue',
  'components/reader/QuoteDialog.vue',
] as const

const readComponent = (rel: string) => readFileSync(resolve(__dirname, '../../..', rel), 'utf8')
const wrappers: VueWrapper[] = []

function makePrivateMaterial(name = '设计定案.pdf'): Material {
  return {
    kind: 'private',
    key: `private:${name}`,
    name,
    size: '1.2 MB',
    updated: '2026-12-31',
    personal: {
      id: 'a'.repeat(32),
      name,
      revision: 3,
      byteSize: 1200000,
      updatedAt: '2026-12-31T10:00:00',
      trashed: false,
    },
  } as unknown as Material
}

beforeEach(() => {
  vi.clearAllMocks()
  setActivePinia(createPinia())
})

afterEach(() => {
  for (const w of wrappers.splice(0)) w.unmount()
  document.body.innerHTML = ''
  document.body.style.overflow = ''
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('E55 文件素材、引文与更新引导弹窗组纯净度与交互门禁', () => {
  it('静态守卫：5 枚弹窗彻底清零 backdrop-filter、will-change 与无限循环动画', () => {
    for (const rel of TARGET_FILES) {
      const src = readComponent(rel)
      expect(src, `${rel} 严禁 backdrop-filter`).not.toMatch(/backdrop-filter/i)
      expect(src, `${rel} 严禁 will-change`).not.toMatch(/will-change\s*:/i)
      expect(src, `${rel} 严禁无限循环动画`).not.toMatch(/animation\s*:[^;]*\binfinite\b/i)
      expect(src, `${rel} 严禁 @keyframes 动画`).not.toMatch(/@keyframes\b/i)
    }

    const releaseSrc = readComponent('components/release/ReleaseGuideDialog.vue')
    expect(releaseSrc).toContain('background: var(--wao-mask-bg);')
    expect(releaseSrc).toContain('background: var(--wao-bg-card);')
    expect(releaseSrc).toContain('variant="primary"')
  })

  it('ReleaseGuideDialog：纯色实底卡片、单焦点品牌蓝主按钮且支持 Esc 关闭', async () => {
    const wrapper = mount(ReleaseGuideDialog, {
      props: {
        editionId: 'e55-test',
        item: {
          featureId: 'notes',
          eyebrow: '小记',
          title: '记录更轻快',
          summary: '直接开始记录。',
          points: [],
          steps: ['打开小记', '输入正文'],
        },
      },
      attachTo: document.body,
    })
    wrappers.push(wrapper)
    await flushPromises()

    expect(document.querySelectorAll('.guide-window .wao-button--primary')).toHaveLength(1)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('AssetPreviewModal：顶部单行精炼元信息条、单焦点品牌蓝主按钮且支持 Esc 关闭', async () => {
    const wrapper = mount(AssetPreviewModal, {
      props: {
        asset: {
          kind: 'image',
          id: 'img-1',
          name: '封面图.png',
          mediaType: 'image/png',
          url: '/cover.png',
        },
      },
      attachTo: document.body,
      global: { stubs: { teleport: true } },
    })
    wrappers.push(wrapper)
    await wrapper.get('.image-preview img').trigger('load')
    await flushPromises()

    expect(wrapper.get('.preview-meta-text').text()).toBe('图片 · image/png')
    expect(wrapper.findAll('.wao-button--primary')).toHaveLength(1)

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('AssetReplaceModal：去除冗余文案、单焦点品牌蓝、支持 Esc 关闭与 Ctrl+Enter 快捷提交', async () => {
    const data = useDataStore()
    const replaceSpy = vi.spyOn(data, 'replaceFile').mockResolvedValue({} as never)
    const wrapper = mount(AssetReplaceModal, {
      props: {
        target: { kind: 'file', id: 'f-1', name: '方案.pdf', url: '/api/files/f-1/download' },
      },
      attachTo: document.body,
      global: { stubs: { teleport: true } },
    })
    wrappers.push(wrapper)
    await flushPromises()

    expect(wrapper.text()).not.toContain('原访问地址、项目归属和自定义名称保持不变')
    expect(wrapper.findAll('.wao-button--primary')).toHaveLength(1)

    const file = new File(['v2'], '方案v2.pdf', { type: 'application/pdf' })
    await wrapper.get('.file-picker').trigger('drop', { dataTransfer: { files: [file] } })
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }))
    await flushPromises()
    expect(replaceSpy).toHaveBeenCalledExactlyOnceWith('f-1', file)
    expect(wrapper.emitted('saved')).toHaveLength(1)

    const wrapper2 = mount(AssetReplaceModal, {
      props: {
        target: { kind: 'file', id: 'f-2', name: '方案2.pdf', url: '/api/files/f-2/download' },
      },
      attachTo: document.body,
      global: { stubs: { teleport: true } },
    })
    wrappers.push(wrapper2)
    await flushPromises()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(wrapper2.emitted('close')).toHaveLength(1)
  })

  it('MaterialShareDialog：去噪、单行链接与复制反馈、卸载清理定时器且支持 Esc 关闭', async () => {
    vi.useFakeTimers()
    vi.mocked(createShare).mockResolvedValue('tok123456')
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout')

    const wrapper = mount(MaterialShareDialog, {
      props: { items: [makePrivateMaterial()] },
      attachTo: document.body,
      global: { stubs: { teleport: true } },
    })
    wrappers.push(wrapper)
    await flushPromises()

    expect(wrapper.text()).not.toContain('已下载的副本无法收回')
    expect(wrapper.findAll('.wao-button--primary')).toHaveLength(1)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }))
    await flushPromises()
    expect(createShare).toHaveBeenCalledTimes(1)
    expect(wrapper.find('.share-link-row').exists()).toBe(true)
    expect(wrapper.findAll('.wao-button--primary')).toHaveLength(1)

    await wrapper.get('.share-link-row .wao-button--primary').trigger('click')
    await flushPromises()
    expect(copyText).toHaveBeenCalledTimes(1)
    expect(wrapper.get('.share-link-row .wao-button--primary').text()).toContain('已复制')

    // 卸载前存在活跃的复制反馈定时器，卸载时必须 clearTimeout 防泄漏
    wrapper.unmount()
    wrappers.splice(wrappers.indexOf(wrapper), 1)
    expect(clearTimeoutSpy).toHaveBeenCalled()

    const wrapper2 = mount(MaterialShareDialog, {
      props: { items: [makePrivateMaterial('手册.pdf')] },
      attachTo: document.body,
      global: { stubs: { teleport: true } },
    })
    wrappers.push(wrapper2)
    await flushPromises()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(wrapper2.emitted('close')).toHaveLength(1)
  })

  it('QuoteDialog：去噪、单焦点品牌蓝、支持 Esc 关闭与 Cmd+Enter 快捷提交', async () => {
    const session = useSessionStore()
    session.accept({
      accountId: 'acc-quote',
      member: { id: 'wg', name: '娃哥', initial: '娃', color: '#4358d6', role: '' },
      identities: [],
      createdAt: '2026-12-31T00:00:00Z',
    })
    const data = useDataStore()
    const addNoteSpy = vi.spyOn(data, 'addNote').mockResolvedValue('note-1' as never)

    const wrapper = mount(QuoteDialog, {
      props: {
        name: 'spec.md',
        range: { start: 10, end: 12, text: '关键结论' },
        source: { asset: 'asset-1' },
      },
      attachTo: document.body,
      global: { stubs: { teleport: true } },
    })
    wrappers.push(wrapper)
    await flushPromises()

    expect(wrapper.text()).not.toContain('原文件路径只保留在本机')
    expect(wrapper.findAll('.wao-button--primary')).toHaveLength(1)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }))
    await flushPromises()
    expect(addNoteSpy).toHaveBeenCalledTimes(1)
    expect(wrapper.emitted('close')).toHaveLength(1)

    const wrapper2 = mount(QuoteDialog, {
      props: {
        name: 'spec2.md',
        range: { start: 1, end: 2, text: '测试引文' },
      },
      attachTo: document.body,
      global: { stubs: { teleport: true } },
    })
    wrappers.push(wrapper2)
    await flushPromises()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(wrapper2.emitted('close')).toHaveLength(1)
  })
})
