import { afterEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { defineComponent, ref } from 'vue'
import { agendaDays, mergeFeeds, moveAgenda, newAgenda, overlaps } from '@/utils/agenda'
import { fetchAgenda, fetchFeed, type AgendaFeed, type Mutation } from '@/api/agenda'
import { useAgenda } from '@/composables/useAgenda'
import AgendaEditor from '@/components/calendar/AgendaEditor.vue'

vi.mock('@/api/agenda', async (original) => ({
  ...(await original<typeof import('@/api/agenda')>()),
  fetchAgenda: vi.fn(async () => []),
  fetchFeed: vi.fn(async () => null),
}))

enableAutoUnmount(afterEach)
afterEach(() => {
  localStorage.clear()
  vi.clearAllMocks()
})
const day = '2026-12-16'
const next = '2026-12-17'
const period = { from: day, to: next }

describe('个人日程与外部会议', () => {
  it('跨午夜分段，拖动续段保留原时长，零点结束不占次日', () => {
    const item = newAgenda(day, 1410, 1485)
    expect(agendaDays(item.entry, period)).toEqual([
      { date: day, time: '23:30', endTime: '24:00' },
      { date: next, time: '00:00', endTime: '00:45' },
    ])
    expect(moveAgenda(item, next, next, 60).entry).toMatchObject({
      start: next + 'T00:30',
      end: next + 'T01:45',
    })
    expect(agendaDays(newAgenda(day, 1380, 1440).entry, period)).toHaveLength(1)
  })
  it('旧服务端未升级时保留原排期，接口可用后恢复本人日程', async () => {
    vi.mocked(fetchAgenda).mockRejectedValueOnce(
      Object.assign(new Error('接口不存在'), { status: 404 }),
    )
    const page = mount(
      defineComponent({
        setup() {
          return useAgenda(ref('user'), ref(period))
        },
        template: '<main />',
      }),
    )
    await flushPromises()
    expect(page.vm.unavailable).toBe(true)
    await page.vm.refresh()
    expect(page.vm.unavailable).toBe(false)
    expect(fetchFeed).toHaveBeenCalledTimes(6)
  })
  it('相邻不冲突，编辑跳过当前实例但保留系列内其他实例', () => {
    const slot = { ...newAgenda(day, 540).entry, id: 'same' }
    const other = { ...slot, id: 'other' }
    expect(overlaps([slot, other], day + 'T09:59', day + 'T11:00', 'same')).toEqual([other])
    expect(overlaps([slot], day + 'T10:00', day + 'T11:00')).toEqual([])
  })
  it('只合并同一标识和时间的会议，同名或改期疑似重复仍可查看', () => {
    const event = {
      ...newAgenda(day, 540).entry,
      title: '周会',
      key: 'a',
      busy: 'BUSY' as const,
      url: null,
    }
    const source: AgendaFeed = {
      provider: 'FEISHU',
      revision: '1',
      file: true,
      syncedAt: null,
      events: [event],
      error: null,
    }
    const merged = mergeFeeds([
      source,
      { ...source, provider: 'WECOM', events: [{ ...event, busy: 'FREE' }] },
      {
        ...source,
        provider: 'MICROSOFT',
        events: [
          { ...event, key: 'b' },
          { ...event, start: day + 'T09:30' },
        ],
      },
    ])
    expect(merged).toHaveLength(3)
    expect(merged[0]).toMatchObject({
      busy: 'UNKNOWN',
      providers: ['FEISHU', 'WECOM'],
      duplicate: true,
    })
    expect(merged[2]?.duplicate).toBe(true)
  })
  it('同范围不重复拉订阅，切换成员后迟到的结果不会回填', async () => {
    const user = ref('first'),
      range = ref({ ...period })
    let resolve!: (items: ReturnType<typeof newAgenda>[]) => void
    vi.mocked(fetchAgenda).mockReturnValueOnce(
      new Promise((done) => {
        resolve = done
      }),
    )
    const page = mount(
      defineComponent({
        setup() {
          return useAgenda(user, range)
        },
        template: '<main />',
      }),
    )
    range.value = { ...period }
    await flushPromises()
    expect(fetchFeed).toHaveBeenCalledTimes(3)
    user.value = 'second'
    resolve([newAgenda(day)])
    await flushPromises()
    expect(page.vm.items).toEqual([])
    expect(fetchFeed).toHaveBeenCalledTimes(6)
  })
  it('离线后草稿按成员和起始时段隔离，同一提交重试保留标识，修改后重新生成', async () => {
    const item = newAgenda(day)
    const save = vi.fn(async (_change: Mutation) => {
      throw new Error('保存失败')
    })
    const editor = (start = item, identity = 'a') =>
      mount(AgendaEditor, {
        props: { item: start, save, identity, slots: [], saving: false, incomplete: () => false },
        global: { stubs: { teleport: true } },
      })
    const page = editor()
    await page.get('input[autofocus]').setValue('保留草稿')
    await page.get('form').trigger('submit')
    await flushPromises()
    expect(page.text()).toContain('保存失败')
    page.unmount()
    expect(editor(newAgenda(next)).text()).not.toContain('已恢复')
    expect(editor(item, 'b').text()).not.toContain('已恢复')
    const again = editor()
    expect(again.text()).toContain('已恢复')
    await again.get('form').trigger('submit')
    await flushPromises()
    expect(save.mock.calls[1]?.[0].changeId).toBe(save.mock.calls[0]?.[0].changeId)
    await again.get('input[autofocus]').setValue('另一份安排')
    await again.get('form').trigger('submit')
    expect(save.mock.calls[2]?.[0].changeId).not.toBe(save.mock.calls[0]?.[0].changeId)
  })
  it('旧版本保留输入且禁止覆盖，用户可重新读取', async () => {
    const item = { ...newAgenda(day), revision: 1 }
    const save = vi.fn(async () => {
      throw Object.assign(new Error('版本冲突'), { status: 409 })
    })
    const page = mount(AgendaEditor, {
      props: { item, save, identity: 'a', slots: [], saving: false, incomplete: () => false },
      global: { stubs: { teleport: true } },
    })
    await page.get('input[autofocus]').setValue('编辑中')
    await page.get('form').trigger('submit')
    await flushPromises()
    expect(page.get('[role=alert]').text()).toContain('版本冲突')
    expect(page.get('button[type=submit]').attributes('disabled')).toBeDefined()
    expect(localStorage.getItem('wao:agenda:a:' + item.id + ':0:' + day)).toContain('编辑中')
    await page.get('[role=alert] button').trigger('click')
    expect(page.emitted('reload')).toHaveLength(1)
  })
})
