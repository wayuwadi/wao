import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import NavIcon, { type NavIconName } from '@/components/nav/NavIcon.vue'
import { FIXED_NAV_IDS } from '@/config/nav'

const ALL_NAV_ICONS: NavIconName[] = ['search', ...FIXED_NAV_IDS]

describe('NavIcon 侧栏双层立体图标', () => {
  it('为 search 与所有固定主菜单项渲染无 text 的无障碍 SVG 图标', () => {
    for (const name of ALL_NAV_ICONS) {
      const wrapper = mount(NavIcon, { props: { name } })
      const svg = wrapper.get('svg')
      expect(svg.attributes('aria-hidden')).toBe('true')
      expect(svg.attributes('data-icon')).toBe(name)
      expect(svg.find('text').exists()).toBe(false)
      expect(svg.find('linearGradient').exists()).toBe(true)
      wrapper.unmount()
    }
  })

  it('同一应用内多个图标实例的 linearGradient id 彼此唯一', () => {
    const host = mount({
      components: { NavIcon },
      template: '<div><NavIcon name="home" /><NavIcon name="home" /></div>',
    })
    const ids = host.findAll('linearGradient').map((node) => node.attributes('id'))
    expect(ids).toHaveLength(2)
    expect(ids[0]).toBeTruthy()
    expect(ids[1]).toBeTruthy()
    expect(ids[0]).not.toBe(ids[1])
    host.unmount()
  })

  it('active 属性正确切换 is-active 样式类', async () => {
    const wrapper = mount(NavIcon, { props: { name: 'communication', active: false } })
    expect(wrapper.get('svg').classes()).not.toContain('is-active')
    await wrapper.setProps({ active: true })
    expect(wrapper.get('svg').classes()).toContain('is-active')
    wrapper.unmount()
  })

  it('本地图案只在选中时渲染彩色版本', async () => {
    const wrapper = mount(NavIcon, {
      props: { name: 'communication', artwork: { asset: '/filled.svg', colorAsset: '/color.svg' } },
    })
    expect(wrapper.get('.wao-action-glyph').classes()).not.toContain('has-color-artwork')
    await wrapper.setProps({ active: true })
    expect(wrapper.get('.wao-action-glyph').classes()).toContain('has-color-artwork')
    wrapper.unmount()
  })
})
