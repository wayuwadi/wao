import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import CommentImageDialog from '@/components/task/CommentImageDialog.vue'
import NoteImageNavigator from '@/components/notes/NoteImageNavigator.vue'
import MaterialPreview from '@/components/files/MaterialPreview.vue'
import type { Material } from '@/utils/materials'

const wrappers: VueWrapper[] = []

function defineMetrics(el: Element, props: Record<string, number>) {
  for (const [key, value] of Object.entries(props)) {
    Object.defineProperty(el, key, { value, configurable: true })
  }
}

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function () {
    this.open = false
  }
  vi.restoreAllMocks()
})

afterEach(() => {
  wrappers.splice(0).forEach((w) => w.unmount())
  document.body.innerHTML = ''
})

describe('CommentImageDialog 旋转交互', () => {
  it('支持左右旋转 90°、连续归零、90° 适配、快捷键与切换图片归零', async () => {
    const wrapper = mount(CommentImageDialog, {
      props: { src: '/comment-1.png', downloadName: 'comment-1.png' },
      attachTo: document.body,
    })
    wrappers.push(wrapper)
    const dialog = document.querySelector<HTMLDialogElement>('dialog.comment-image-dialog')!
    const img = dialog.querySelector('img')!
    defineMetrics(dialog, { clientWidth: 1000, clientHeight: 700 })
    defineMetrics(img, {
      offsetWidth: 800,
      offsetHeight: 400,
      naturalWidth: 1600,
      naturalHeight: 800,
    })

    const rotateLeft = dialog.querySelector<HTMLButtonElement>('[aria-label="向左旋转 90°"]')!
    const rotateRight = dialog.querySelector<HTMLButtonElement>('[aria-label="向右旋转 90°"]')!
    const resetBtn = dialog.querySelector<HTMLButtonElement>('[aria-label="重置旋转"]')!
    expect(resetBtn.disabled).toBe(true)

    rotateRight.click()
    await flushPromises()
    expect(img.dataset.rotation).toBe('90')
    expect(resetBtn.disabled).toBe(false)
    expect(img.style.transform).toContain('rotate(90deg)')
    expect(img.style.transform).toContain(`scale(${636 / 800})`)

    rotateRight.click(); rotateRight.click(); rotateRight.click()
    await flushPromises()
    expect(img.dataset.rotation).toBe('0')
    expect(resetBtn.disabled).toBe(true)

    rotateLeft.click()
    await flushPromises()
    expect(img.dataset.rotation).toBe('270')

    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: '0', bubbles: true }))
    await flushPromises()
    expect(img.dataset.rotation).toBe('0')

    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true }))
    await flushPromises()
    expect(img.dataset.rotation).toBe('90')

    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'R', shiftKey: true, bubbles: true }))
    await flushPromises()
    expect(img.dataset.rotation).toBe('0')

    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true }))
    await flushPromises()
    expect(img.dataset.rotation).toBe('90')
    await wrapper.setProps({ src: '/comment-2.png' })
    await flushPromises()
    expect(img.dataset.rotation).toBe('0')
  })
})

describe('NoteImageNavigator 旋转控件与快捷键', () => {
  it('按需渲染旋转按钮并分发旋转和归零事件', async () => {
    const wrapper = mount(NoteImageNavigator, {
      props: {
        images: [
          { src: '/a.png', alt: 'A' },
          { src: '/b.png', alt: 'B' },
        ],
        index: 0,
        rotatable: true,
        rotation: 0,
      },
      attachTo: document.body,
    })
    wrappers.push(wrapper)

    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    dialog.append(wrapper.element)
    document.body.append(dialog)

    const resetBtn = wrapper.get('[aria-label="重置旋转"]')
    expect((resetBtn.element as HTMLButtonElement).disabled).toBe(true)

    await wrapper.get('[aria-label="向左旋转 90°"]').trigger('click')
    await wrapper.get('[aria-label="向右旋转 90°"]').trigger('click')
    expect(wrapper.emitted('rotate')).toEqual([[-90], [90]])

    await wrapper.setProps({ rotation: 90 })
    expect((resetBtn.element as HTMLButtonElement).disabled).toBe(false)
    await resetBtn.trigger('click')
    expect(wrapper.emitted('reset-rotation')).toHaveLength(1)

    const leftBtn = wrapper.get('[aria-label="向左旋转 90°"]').element as HTMLButtonElement
    leftBtn.focus()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true, cancelable: true }))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'R', shiftKey: true, bubbles: true, cancelable: true }))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', bubbles: true, cancelable: true }))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '[', bubbles: true, cancelable: true }))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: ']', bubbles: true, cancelable: true }))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '0', bubbles: true, cancelable: true }))
    expect(wrapper.emitted('rotate')).toEqual([[-90], [90], [90], [-90], [-90], [-90], [90]])
    expect(wrapper.emitted('reset-rotation')).toHaveLength(2)
  })
})

describe('MaterialPreview 展开图片旋转', () => {
  const imageItem = (key: string, url: string): Material => ({
    kind: 'file',
    key,
    name: `${key}.png`,
    source: '测试',
    author: '测试员',
    time: '2026-12-19',
    stamp: 0,
    category: 'image',
    text: `${key}.png`,
    size: '1 KB',
    bytes: 1024,
    url,
    thumb: `${url}?thumb=1`,
    stable: true,
    file: { id: key, name: `${key}.png`, contentType: 'image/png', size: '1 KB', icon: 'ri-image-line', time: '2026-12-19', by: '测试员', link: url },
  })

  it('紧凑卡片不显示旋转控件，展开预览支持旋转并在切换资料时归零', async () => {
    const compact = mount(MaterialPreview, {
      props: { item: imageItem('m1', '/m1.png'), expanded: false },
      attachTo: document.body,
    })
    wrappers.push(compact)
    expect(compact.find('.image-rotate-tools').exists()).toBe(false)

    const expanded = mount(MaterialPreview, {
      props: { item: imageItem('m1', '/m1.png'), expanded: true },
      attachTo: document.body,
    })
    wrappers.push(expanded)
    expect(expanded.find('.image-rotate-tools').exists()).toBe(true)

    await expanded.get('[aria-label="向右旋转 90°"]').trigger('click')
    expect(expanded.get('img').attributes('data-rotation')).toBe('90')

    await expanded.get('[aria-label="向左旋转 90°"]').trigger('click')
    expect(expanded.get('img').attributes('data-rotation')).toBe('0')

    await expanded.get('[aria-label="向右旋转 90°"]').trigger('click')
    expect(expanded.get('img').attributes('data-rotation')).toBe('90')

    await expanded.setProps({ item: imageItem('m2', '/m2.png') })
    await flushPromises()
    expect(expanded.get('img').attributes('data-rotation')).toBe('0')
  })
})
