import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { nextTick } from 'vue'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSessionStore } from '@/stores/session'
import TextPolishView from '@/views/TextPolishView.vue'
import {
  fetchTextPolishWorkspace,
  runTextPolish,
  saveTextPolishPrompt,
  type TextPolishRecord,
} from '@/api/textPolish'

vi.mock('@/stores/session', async () => {
  const { reactive } = await import('vue')
  const session = reactive({ userId: 'member-e8' })
  return { useSessionStore: () => session }
})

vi.mock('@/api/textPolish', () => ({
  fetchTextPolishWorkspace:
    vi.fn<(typeof import('@/api/textPolish'))['fetchTextPolishWorkspace']>(),
  runTextPolish: vi.fn<(typeof import('@/api/textPolish'))['runTextPolish']>(),
  saveTextPolishPrompt: vi.fn<(typeof import('@/api/textPolish'))['saveTextPolishPrompt']>(),
}))

enableAutoUnmount(afterEach)

const defaultPrompt = '先给结论，表达简洁自然。'
const sampleRecord: TextPolishRecord = {
  id: 'tp-e8-1',
  promptSnapshot: defaultPrompt,
  originalText: '这个事情吧现在大概就是进度有点慢。',
  polishedText: '当前进度偏慢，建议先明确阻塞项再推进。',
  createdAt: '2026-12-31T18:00:00',
}

describe('TextPolishView E8 purity & quick workflow', () => {
  beforeEach(() => {
    ;(useSessionStore() as unknown as { userId: string }).userId = 'member-e8'
    localStorage.clear()
    vi.mocked(fetchTextPolishWorkspace).mockReset().mockResolvedValue({
      prompt: defaultPrompt,
      records: [],
    })
    vi.mocked(saveTextPolishPrompt).mockReset().mockResolvedValue(defaultPrompt)
    vi.mocked(runTextPolish).mockReset().mockResolvedValue(sampleRecord)
  })

  it('清除 eyebrow、副标题、privacy-note、start-hint 与常驻草稿恢复提示，并收敛为单行栏头', async () => {
    localStorage.setItem('wao-text-polish-original-draft-v2:member-e8', '本机已恢复草稿')
    const wrapper = mount(TextPolishView)
    await flushPromises()

    // 草稿默默恢复，不弹常驻提示条
    expect(wrapper.get('[aria-label="待润色原文"]').element).toHaveProperty(
      'value',
      '本机已恢复草稿',
    )
    expect(wrapper.find('.eyebrow').exists()).toBe(false)
    expect(wrapper.find('.privacy-note').exists()).toBe(false)
    expect(wrapper.find('.start-hint').exists()).toBe(false)
    expect(wrapper.find('.draft-notice').exists()).toBe(false)

    const text = wrapper.text()
    expect(text).not.toContain('WRITING TOOL')
    expect(text).not.toContain('提示词、历史与本机草稿按当前账号隔离')
    expect(text).not.toContain('已恢复当前账号的本机草稿')
    expect(text).not.toContain('粘贴原文后即可开始')
    expect(text).not.toContain('粘贴或输入原文')
    expect(text).not.toContain('可直接使用的结果')

    // 极简顶栏与单行栏头
    expect(wrapper.get('.page-header h1').text()).toContain('润色')
    expect(wrapper.find('.header-action').exists()).toBe(true)
    expect(wrapper.get('.editor-card .pane-title').text()).toBe('润色前')
    expect(wrapper.get('.result-card .pane-title').text()).toBe('润色后')
  })

  it('settingsOnly 嵌入态无冗余说明且保留保存润色方法能力', async () => {
    const wrapper = mount(TextPolishView, { props: { settingsOnly: true } })
    await flushPromises()

    expect(wrapper.find('.page-header').exists()).toBe(false)
    expect(wrapper.find('.start-hint').exists()).toBe(false)
    expect(wrapper.find('.method-help').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('保存本人润色方法，下一次工作台润色生效')
    expect(wrapper.text()).not.toContain('希望怎样表达')

    await wrapper.get('[aria-label="润色提示词"]').setValue('直接给要点，控制三句以内。')
    await wrapper.get('.secondary-button').trigger('click')
    await flushPromises()
    expect(saveTextPolishPrompt).toHaveBeenCalledWith('直接给要点，控制三句以内。')
  })

  it('原文支持一键清空并聚焦，无内容时不显示清空按钮', async () => {
    const wrapper = mount(TextPolishView, { attachTo: document.body })
    await flushPromises()

    expect(wrapper.find('.clear-button').exists()).toBe(false)

    const textarea = wrapper.get('[aria-label="待润色原文"]')
    await textarea.setValue('待清空的草稿内容')
    expect(wrapper.find('.clear-button').exists()).toBe(true)

    await wrapper.get('.clear-button').trigger('click')
    await nextTick()
    expect(textarea.element).toHaveProperty('value', '')
    expect(wrapper.find('.clear-button').exists()).toBe(false)
    expect(document.activeElement).toBe(textarea.element)
  })

  it('原文聚焦时支持 Ctrl/Cmd + Enter 直接触发润色，不满足 canRun 时不触发', async () => {
    const wrapper = mount(TextPolishView)
    await flushPromises()

    const textarea = wrapper.get('[aria-label="待润色原文"]')
    // 空内容时按 Ctrl+Enter 不触发
    await textarea.trigger('keydown', { key: 'Enter', ctrlKey: true })
    await flushPromises()
    expect(runTextPolish).not.toHaveBeenCalled()

    // 有内容时按 Ctrl+Enter 触发
    await textarea.setValue(sampleRecord.originalText)
    await textarea.trigger('keydown', { key: 'Enter', ctrlKey: true })
    await flushPromises()
    expect(runTextPolish).toHaveBeenCalledTimes(1)

    // 再测 Cmd+Enter
    await textarea.setValue('第二段待润色文本')
    await textarea.trigger('keydown', { key: 'Enter', metaKey: true })
    await flushPromises()
    expect(runTextPolish).toHaveBeenCalledTimes(2)
  })

  it('润色完成后提供「填入原文继续改」并回填结果且聚焦原文输入框', async () => {
    const wrapper = mount(TextPolishView, { attachTo: document.body })
    await flushPromises()

    const textarea = wrapper.get('[aria-label="待润色原文"]')
    await textarea.setValue(sampleRecord.originalText)
    await wrapper.get('.run-button').trigger('click')
    await flushPromises()

    expect(wrapper.find('.refill-button').exists()).toBe(true)
    expect(wrapper.find('.copy-button').exists()).toBe(true)

    await wrapper.get('.refill-button').trigger('click')
    await nextTick()
    expect(textarea.element).toHaveProperty('value', sampleRecord.polishedText)
    expect(document.activeElement).toBe(textarea.element)
  })

  it('源码严守零 backdrop-filter 与单焦点品牌蓝主按钮红线', () => {
    const sfc = readFileSync(
      resolve(import.meta.dirname, '../views/TextPolishView.vue'),
      'utf8',
    )
    expect(sfc).not.toMatch(/backdrop-filter/i)
    const primaryBgMatches = sfc.match(/background:\s*var\(--wao-primary\)/g) ?? []
    expect(primaryBgMatches).toHaveLength(1)
  })
})
