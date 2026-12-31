import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import AutomationView from '@/views/AutomationView.vue'
import { useDataStore } from '@/stores/data'
import type { AutomationJob } from '@/types'

function makeJob(overrides: Partial<AutomationJob> = {}): AutomationJob {
  return {
    id: 'job-1',
    name: '每日早报汇总',
    icon: 'ri-sun-line',
    schedule: '每日 08:30',
    status: '正常',
    last: '今天 08:30',
    desc: '汇总核心指标并发送早报',
    source: '工作区指标',
    target: '飞书群',
    steps: ['拉取数据', '推送消息'],
    handler: 'morning-brief',
    runs: [
      {
        time: '8月26日 08:30',
        executor: '定时任务',
        result: '成功 · 已推送 12 条',
        runAt: '2026-08-26T08:30:00',
        durationMs: 3200,
      },
    ],
    ...overrides,
  }
}

function mountView(autos: AutomationJob[]) {
  const pinia = createPinia()
  const data = useDataStore(pinia)
  data.autos = autos
  data.loadStates.automation = 'loaded'
  return mount(AutomationView, {
    attachTo: document.body,
    global: {
      plugins: [pinia],
      stubs: {
        ConversationArchiveEntry: { template: '<button class="archive-stub">WAO 双人私聊备份</button>' },
        HttpPerformanceConfigModal: { template: '<div class="http-config-stub"></div>' },
      },
    },
  })
}

describe('AutomationView 去教学横幅减噪与快筛升级 (E12)', () => {
  it('彻底移除 DemoBanner 与冗余副标题，顶栏保留紧凑标题、条数角标与右侧入口', () => {
    const wrapper = mountView([
      makeJob({ id: 'j1', name: '每日早报汇总' }),
      makeJob({ id: 'j2', name: '周度项目复盘', status: '已暂停' }),
    ])

    expect(wrapper.find('.demo-banner').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('让记录自己发生')
    expect(wrapper.text()).not.toContain('查看定时任务是否启用，以及每次运行发生了什么')
    expect(wrapper.get('.atitle').text()).toBe('自动化')
    expect(wrapper.get('.acount').text()).toBe('2')
    expect(wrapper.find('.archive-stub').exists()).toBe(true)
    expect(wrapper.text()).toContain('飞书 @ 任务收集')
    wrapper.unmount()
  })

  it('任务列表支持状态分段筛选（全部/已启用/已暂停）与关键词快搜及清空重置', async () => {
    const wrapper = mountView([
      makeJob({ id: 'j1', name: '每日早报汇总', status: '正常', schedule: '每日 08:30' }),
      makeJob({ id: 'j2', name: '周度项目复盘', status: '已暂停', schedule: '每周五 18:00' }),
      makeJob({ id: 'j3', name: '夜间库存巡检', status: '正常', schedule: '每日 23:00' }),
    ])

    const segs = wrapper.findAll('.status-seg .seg-btn')
    expect(segs.map((b) => b.text())).toEqual(['全部', '已启用', '已暂停'])
    expect(wrapper.findAll('.grid-jobs.row')).toHaveLength(3)

    await segs[1]!.trigger('click')
    expect(wrapper.findAll('.grid-jobs.row')).toHaveLength(2)
    expect(wrapper.get('.acount').text()).toBe('2/3')

    await segs[2]!.trigger('click')
    expect(wrapper.findAll('.grid-jobs.row')).toHaveLength(1)
    expect(wrapper.get('.job-link').text()).toBe('周度项目复盘')

    await segs[0]!.trigger('click')
    await wrapper.get('.search-input').setValue('库存')
    expect(wrapper.findAll('.grid-jobs.row')).toHaveLength(1)
    expect(wrapper.get('.job-link').text()).toBe('夜间库存巡检')

    await wrapper.get('.search-input').setValue('不存在的关键词')
    expect(wrapper.findAll('.grid-jobs.row')).toHaveLength(0)
    expect(wrapper.get('.empty-state').text()).toContain('没有匹配的定时任务')

    await wrapper.get('.empty-reset').trigger('click')
    expect(wrapper.findAll('.grid-jobs.row')).toHaveLength(3)
    wrapper.unmount()
  })

  it('运行记录支持状态筛选（全部/成功/失败）与关键词快搜', async () => {
    const wrapper = mountView([
      makeJob({
        id: 'j1',
        name: '每日早报汇总',
        runs: [
          {
            time: '8月26日 08:30',
            executor: '定时任务',
            result: '成功 · 已发送',
            runAt: '2026-08-26T08:30:00',
            durationMs: 2100,
          },
          {
            time: '8月25日 08:30',
            executor: '手动触发',
            result: '失败 · 令牌已过期',
            runAt: '2026-08-25T08:30:00',
            durationMs: 900,
          },
        ],
      }),
    ])

    await wrapper.findAll('.tab')[1]!.trigger('click')
    const segs = wrapper.findAll('.status-seg .seg-btn')
    expect(segs.map((b) => b.text())).toEqual(['全部', '成功', '失败'])
    expect(wrapper.findAll('.grid-runs.row')).toHaveLength(2)

    await segs[1]!.trigger('click')
    expect(wrapper.findAll('.grid-runs.row')).toHaveLength(1)
    expect(wrapper.get('.grid-runs.row').text()).toContain('成功 · 已发送')

    await segs[2]!.trigger('click')
    expect(wrapper.findAll('.grid-runs.row')).toHaveLength(1)
    expect(wrapper.get('.grid-runs.row').text()).toContain('失败 · 令牌已过期')

    await segs[0]!.trigger('click')
    await wrapper.get('.search-input').setValue('令牌')
    expect(wrapper.findAll('.grid-runs.row')).toHaveLength(1)
    expect(wrapper.get('.grid-runs.row').text()).toContain('失败 · 令牌已过期')
    wrapper.unmount()
  })

  it('支持非输入态 / 聚焦搜索、Esc 清空/返回详情，且卸载时彻底清理全局 keydown 监听', async () => {
    const addSpy = vi.spyOn(window, 'addEventListener')
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    const wrapper = mountView([makeJob()])

    const inputEl = wrapper.get('.search-input').element as HTMLInputElement
    expect(document.activeElement).not.toBe(inputEl)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true }))
    expect(document.activeElement).toBe(inputEl)

    await wrapper.get('.search-input').setValue('早报')
    await wrapper.get('.search-input').trigger('keydown', { key: 'Escape' })
    expect(inputEl.value).toBe('')

    // 进入详情页后按 Esc 返回列表
    await wrapper.get('.job-name').trigger('click')
    expect(wrapper.text()).toContain('任务详情')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.job-name').exists()).toBe(true)

    const keydownAdds = addSpy.mock.calls.filter(([type]) => type === 'keydown')
    wrapper.unmount()
    const keydownRemoves = removeSpy.mock.calls.filter(([type]) => type === 'keydown')
    expect(keydownAdds.length).toBeGreaterThanOrEqual(1)
    expect(keydownRemoves.length).toBeGreaterThanOrEqual(keydownAdds.length)

    addSpy.mockRestore()
    removeSpy.mockRestore()
  })

  it('ISO 时间戳按本地时区准确展示，无 UTC/+8h 偏移', async () => {
    const localDate = new Date(2026, 7, 26, 9, 5, 0)
    const pad = (n: number) => String(n).padStart(2, '0')
    const expectedHm = `${pad(localDate.getHours())}:${pad(localDate.getMinutes())}`
    const wrapper = mountView([
      makeJob({
        last: localDate.toISOString(),
        runs: [
          {
            time: '',
            executor: '定时任务',
            result: '成功 · 正常',
            runAt: localDate.toISOString(),
            durationMs: 1500,
          },
        ],
      }),
    ])

    expect(wrapper.get('.latest-result').text()).toContain(expectedHm)
    await wrapper.findAll('.tab')[1]!.trigger('click')
    expect(wrapper.get('.grid-runs.row').text()).toContain(expectedHm)
    wrapper.unmount()
  })

  it('源码严守无 DemoBanner、无 backdrop-filter、无 infinite 无限动画红线', () => {
    const source = readFileSync(resolve(process.cwd(), 'src/views/AutomationView.vue'), 'utf8')
    expect(source).not.toContain('DemoBanner')
    expect(source).not.toMatch(/backdrop-filter/i)
    expect(source).not.toMatch(/\binfinite\b/i)
  })
})
