import { afterEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import HomeTwinStage from '@/components/home/HomeTwinStage.vue'
import {
  HOME_DAY_QUOTES,
  HOME_NIGHT_QUOTES,
  dailyQuoteSeed,
  pickHomeQuote,
  randomHomeQuoteIndex,
} from '@/components/home/homeQuotes'

describe('首页开源通用语录与双生舞台', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('日夜语录均不包含特定成员私密称呼，换一句不重复当前条目', () => {
    const allQuotes = [...HOME_DAY_QUOTES, ...HOME_NIGHT_QUOTES]
    for (const quote of allQuotes) {
      expect(quote).not.toMatch(/大娃|二娃|娃弟|娃哥/)
    }

    const seed = dailyQuoteSeed('2026-12-18')
    expect(pickHomeQuote(false, seed)).toBe(pickHomeQuote(false, seed))
    const nextDay = randomHomeQuoteIndex(false, 0)
    expect(nextDay).not.toBe(0)
    const nextNight = randomHomeQuoteIndex(true, 0)
    expect(nextNight).not.toBe(0)
  })

  it('双生舞台随昼夜与主题切换图片可见态，支持点击气泡与 Escape 关闭', async () => {
    const wrapper = mount(HomeTwinStage, {
      props: { darkVisual: false, waoTime: false },
    })

    expect(wrapper.get('.twin-image-day').classes()).toContain('visible')
    expect(wrapper.get('.twin-image-night').classes()).not.toContain('visible')

    await wrapper.setProps({ darkVisual: true, waoTime: true })
    expect(wrapper.get('.twin-image-day').classes()).not.toContain('visible')
    expect(wrapper.get('.twin-image-night').classes()).toContain('visible')

    await wrapper.get('.twin-figure-button').trigger('click')
    expect(wrapper.emitted('interact')).toHaveLength(1)
    expect(wrapper.get('.twin-bubble').text().length).toBeGreaterThan(0)

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.twin-bubble').exists()).toBe(false)

    wrapper.unmount()
  })
})
