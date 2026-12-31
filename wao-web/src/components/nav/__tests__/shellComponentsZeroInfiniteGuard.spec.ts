import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import WaoButton from '@/components/ui/WaoButton.vue'

const TARGET_FILES = [
  '../SideNav.vue',
  '../../task/ProjectTaskRow.vue',
  '../../ui/ArticleImageAction.vue',
  '../../ui/WaoButton.vue',
  '../../drawings/DrawioCanvas.vue',
] as const

function readSource(relativePath: string): string {
  return readFileSync(resolve(__dirname, relativePath), 'utf8')
}

describe('E89 常驻侧栏呼吸动画与高频基础组件 5 处无限动画清零防回退守卫', () => {
  it.each(TARGET_FILES)('%s 源码严格满足 0 infinite、0 backdrop-filter 与 0 will-change', (rel) => {
    const source = readSource(rel)
    expect(source, `${rel} 不得包含 infinite 动画`).not.toMatch(/\binfinite\b/i)
    expect(source, `${rel} 不得包含 backdrop-filter`).not.toMatch(/backdrop-filter/i)
    expect(source, `${rel} 不得包含 will-change`).not.toMatch(/will-change/i)
  })

  it('已彻底清除 5 处历史无限动画 keyframes 定义', () => {
    expect(readSource('../SideNav.vue')).not.toContain('sideRitualBreathe')
    expect(readSource('../../task/ProjectTaskRow.vue')).not.toContain('@keyframes spin')
    expect(readSource('../../ui/ArticleImageAction.vue')).not.toContain('article-image-spin')
    expect(readSource('../../ui/WaoButton.vue')).not.toContain('wao-button-spin')
    expect(readSource('../../drawings/DrawioCanvas.vue')).not.toContain('drawioSpin')
  })

  it('SideNav 仪式圆点保持静态柔和光环提示，无动画声明', () => {
    const sideNav = readSource('../SideNav.vue')
    expect(sideNav).toContain('.side-ritual-dot::after')
    expect(sideNav).toContain('var(--wao-ritual-dot)')
  })

  it('WaoButton 加载态维持 aria-busy 与静态图标提示', () => {
    const wrapper = mount(WaoButton, {
      props: { loading: true, variant: 'primary' },
      slots: { default: '保存中' },
    })
    const btn = wrapper.get('button.wao-button')
    expect(btn.attributes('aria-busy')).toBe('true')
    expect(btn.attributes('disabled')).toBeDefined()
    expect(btn.find('i.ri-loader-4-line').exists()).toBe(true)
    expect(btn.text()).toBe('保存中')
    wrapper.unmount()
  })
})
