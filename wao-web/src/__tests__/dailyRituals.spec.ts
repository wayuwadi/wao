import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import type { AuthSession } from '@/api/auth'
import * as favoritesApi from '@/api/favorites'
import * as conversationsApi from '@/api/conversations'
import DailyRitualCapsule from '@/components/overlays/DailyRitualCapsule.vue'
import DailyRitualsSettingsPanel from '@/components/settings/DailyRitualsSettingsPanel.vue'
import SideNav from '@/components/nav/SideNav.vue'
import { useDailyRitualsStore } from '@/stores/dailyRituals'
import { useDataStore } from '@/stores/data'
import { useReadyStatus } from '@/stores/readyStatus'
import { useConversations } from '@/stores/conversations'
import { useSessionStore } from '@/stores/session'
import {
  computePersonalTodoSummary,
  createDefaultDailyRitualsConfig,
  DAILY_RITUALS_CAPSULE_AUTO_FADE_MS,
  DAILY_RITUALS_LOCAL_PREFIX,
  DAILY_RITUALS_PREFERENCE_KEY,
  DAILY_RITUALS_ROUTE_DWELL_MS,
  DAILY_RITUALS_SNOOZE_MS,
  DAILY_RITUALS_TRIGGER_DELAY_MS,
  encodeDailyRitualsConfig,
  formatTodoSummaryLabel,
  isShanghaiWorkday,
  isTimeInWindow,
  mergeDailyRitualsConfigs,
  shanghaiDateString,
  shanghaiTimeMinutes,
  shanghaiTimeString,
  type DailyRitualsConfig,
} from '@/utils/dailyRituals'
import type { Task } from '@/types'

function makeSession(accountId: string, memberId: string, name: string): AuthSession {
  return {
    accountId,
    member: { id: memberId, name, initial: name.slice(0, 1), color: '#4358d6', role: '成员' },
  } as AuthSession
}

function makeTask(partial: Partial<Task> & { id: string; title: string }): Task {
  return {
    project: '',
    pr: 'P2',
    status: '待办',
    owner: 'wg',
    createdBy: 'wg',
    due: '',
    parts: [],
    desc: '',
    steps: [],
    subs: [],
    files: [],
    docs: [],
    linkTasks: [],
    comments: [],
    custom: [],
    images: [],
    activity: [],
    ...partial,
  }
}

describe('个人每日节奏（Daily Rituals）纯函数、状态机与低侵入 UI', () => {
  let fetchPrefSpy: ReturnType<typeof vi.spyOn>
  let savePrefSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    localStorage.clear()
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    vi.setSystemTime(Date.parse('2026-12-29T09:05:00+08:00')) // 周二早间 09:05 上海时间
    setActivePinia(createPinia())
    fetchPrefSpy = vi.spyOn(favoritesApi, 'fetchPreference').mockResolvedValue('')
    savePrefSpy = vi.spyOn(favoritesApi, 'savePreference').mockResolvedValue(undefined)
  })

  afterEach(() => {
    document.body.innerHTML = ''
    vi.useRealTimers()
    vi.restoreAllMocks()
    localStorage.clear()
  })

  describe('上海时区（Asia/Shanghai）时间窗口与编码体积断言', () => {
    it('精确按 UTC+8 计算日期、分钟数、工作日与跨午夜窗口', () => {
      // UTC 2026-12-28 16:30:00 => 上海 2026-12-29 00:30:00（周二）
      const earlyTue = Date.parse('2026-12-28T16:30:00Z')
      expect(shanghaiDateString(earlyTue)).toBe('2026-12-29')
      expect(shanghaiTimeString(earlyTue)).toBe('00:30')
      expect(shanghaiTimeMinutes(earlyTue)).toBe(30)
      expect(isShanghaiWorkday(earlyTue)).toBe(true)

      // 2026-12-27 周日
      const sunday = Date.parse('2026-12-27T09:00:00+08:00')
      expect(isShanghaiWorkday(sunday)).toBe(false)

      // 常规窗口 06:00-12:00
      expect(isTimeInWindow(5 * 60 + 59, '06:00', '12:00')).toBe(false)
      expect(isTimeInWindow(6 * 60, '06:00', '12:00')).toBe(true)
      expect(isTimeInWindow(12 * 60, '06:00', '12:00')).toBe(true)
      expect(isTimeInWindow(12 * 60 + 1, '06:00', '12:00')).toBe(false)

      // 跨午夜窗口 22:00-02:00
      expect(isTimeInWindow(23 * 60, '22:00', '02:00')).toBe(true)
      expect(isTimeInWindow(60, '22:00', '02:00')).toBe(true)
      expect(isTimeInWindow(12 * 60, '22:00', '02:00')).toBe(false)
    })

    it('5 条满载长文本配置编码严格小于 4000 字符并裁剪过期状态', () => {
      const cfg: DailyRitualsConfig = {
        version: 1,
        items: Array.from({ length: 5 }, (_, idx) => ({
          id: `custom-ritual-long-identifier-${idx}`,
          title: '很长的个人每日节奏标题测试上限字符串'.repeat(3),
          message: '这是一条非常温和但也故意写得很长的提醒文案用于验证字符裁剪和编码上限保护机制'.repeat(3),
          enabled: true,
          startTime: '06:00',
          endTime: '12:00',
          trigger: 'active-or-ready',
          target: '/todo',
          workdaysOnly: true,
        })),
        states: {
          'custom-ritual-long-identifier-0': {
            lastDoneDate: '2026-12-29',
            snoozedDate: '2026-12-28',
            snoozedUntil: 123456,
          },
          'deleted-orphan-id': { lastDoneDate: '2026-12-29' },
        },
      }
      const encoded = encodeDailyRitualsConfig(cfg, '2026-12-29')
      expect(encoded.length).toBeLessThan(4000)
      expect(encoded).not.toContain('deleted-orphan-id')
      expect(encoded).not.toContain('2026-12-28')
    })

    it('轻量个人待办数字摘要精确区分昨日遗留与今日，零数据返回空串', () => {
      const tasks: Task[] = [
        makeTask({ id: 't1', title: '逾期1', owner: 'wg', due: '2026-12-28' }),
        makeTask({ id: 't2', title: '逾期2', owner: 'wg', due: '2026-12-27' }),
        makeTask({ id: 't3', title: '今日1', owner: 'wg', due: '2026-12-29' }),
        makeTask({ id: 't4', title: '今日2', owner: 'wg', start: '2026-12-29' }),
        makeTask({ id: 't5', title: '已完成不计', owner: 'wg', due: '2026-12-29', status: '已完成' }),
        makeTask({ id: 't6', title: '他人任务不计', owner: 'wd', due: '2026-12-29' }),
      ]
      const summary = computePersonalTodoSummary(tasks, 'wg', '2026-12-29')
      expect(summary).toEqual({ overdue: 2, today: 2 })
      expect(formatTodoSummaryLabel(summary)).toBe('昨日遗留 2 · 今日 2')
      expect(formatTodoSummaryLabel({ overdue: 0, today: 0 })).toBe('')
    })
  })

  describe('双触发、1.5s 延迟 + 输入法顺延、12s 退隐暂停与 30m 单次延后', () => {
    it('早间首次活跃延迟 1.5s 浮现；中文输入法 isComposing 与全屏弹窗期间顺延至空闲瞬间', async () => {
      useSessionStore().account = makeSession('acc-1', 'wg', '娃哥')
      const store = useDailyRitualsStore()
      await flushPromises()
      store.syncRoute('/communication', false)

      store.setComposing(true)
      store.notifyDesktopActivity(Date.now())
      await vi.advanceTimersByTimeAsync(DAILY_RITUALS_TRIGGER_DELAY_MS)
      // 正在输入法组词，顺延不浮现
      expect(store.activeRitual).toBeNull()

      // 组词结束，立即可见
      store.setComposing(false)
      expect(store.activeRitual?.id).toBe('morning-todo')

      // 验证全屏弹窗期间同样顺延
      store.skipActive()
      // 重置到明天再次测试弹窗顺延
      vi.setSystemTime(Date.parse('2026-12-30T09:05:00+08:00'))
      const modal = document.createElement('div')
      modal.setAttribute('role', 'dialog')
      modal.setAttribute('aria-modal', 'true')
      document.body.appendChild(modal)

      store.notifyDesktopActivity(Date.now())
      await vi.advanceTimersByTimeAsync(DAILY_RITUALS_TRIGGER_DELAY_MS)
      expect(store.activeRitual).toBeNull()

      // 隐藏父容器下的 v-show="false" 弹窗（如桌面端隐藏的 MobileShellMenu）绝不误判为阻塞弹窗
      const hiddenParent = document.createElement('div')
      hiddenParent.style.display = 'none'
      const hiddenDialog = document.createElement('section')
      hiddenDialog.setAttribute('role', 'dialog')
      hiddenDialog.setAttribute('aria-modal', 'true')
      hiddenParent.appendChild(hiddenDialog)
      document.body.appendChild(hiddenParent)

      modal.remove()
      await vi.advanceTimersByTimeAsync(450)
      expect(store.activeRitual?.id).toBe('morning-todo')
      hiddenParent.remove()
    })

    it('readyStatus 点击「我就位了」成功后联动触发早间节奏', async () => {
      useSessionStore().account = makeSession('acc-1', 'wg', '娃哥')
      const rituals = useDailyRitualsStore()
      const stop = rituals.startRuntimeListeners()
      await flushPromises()
      rituals.syncRoute('/communication', false)

      const room: conversationsApi.Room = {
        id: 'room-1',
        title: '娃弟',
        direct: true,
        ownerId: 'wd',
        joinedSeq: 0,
        readSeq: 0,
        lastSeq: 1,
        updatedAt: '2026-12-29T01:00:00Z',
        unread: 0,
        muted: false,
        pinned: false,
        preview: null,
      }
      vi.spyOn(conversationsApi, 'recordReady').mockResolvedValue(Date.now())
      vi.spyOn(conversationsApi, 'send').mockResolvedValue(1)
      vi.spyOn(useConversations(), 'refresh').mockResolvedValue()

      const ready = useReadyStatus()
      await ready.checkIn(room, null, null)
      await flushPromises()

      expect(rituals.activeRitual).toBeNull()
      await vi.advanceTimersByTimeAsync(DAILY_RITUALS_TRIGGER_DELAY_MS)
      expect(rituals.activeRitual?.id).toBe('morning-todo')
      stop()
    })

    it('12s 自动退隐为侧栏微呼吸点，鼠标悬停与焦点分别暂停倒计时', async () => {
      useSessionStore().account = makeSession('acc-1', 'wg', '娃哥')
      const store = useDailyRitualsStore()
      await flushPromises()
      store.syncRoute('/communication', false)

      store.notifyDesktopActivity(Date.now())
      await vi.advanceTimersByTimeAsync(DAILY_RITUALS_TRIGGER_DELAY_MS)
      expect(store.activeRitual?.id).toBe('morning-todo')

      await vi.advanceTimersByTimeAsync(4000)
      store.pauseCapsule('pointer', true)
      await vi.advanceTimersByTimeAsync(20_000)
      expect(store.activeRitual?.id).toBe('morning-todo')

      store.pauseCapsule('focus', true)
      store.pauseCapsule('pointer', false)
      await vi.advanceTimersByTimeAsync(20_000)
      expect(store.activeRitual?.id).toBe('morning-todo')

      store.pauseCapsule('focus', false)
      await vi.advanceTimersByTimeAsync(DAILY_RITUALS_CAPSULE_AUTO_FADE_MS - 4000 - 100)
      expect(store.activeRitual?.id).toBe('morning-todo')

      await vi.advanceTimersByTimeAsync(200)
      expect(store.activeRitual).toBeNull()
      expect(store.recededRitual?.id).toBe('morning-todo')
      expect(store.recededNavId).toBe('todo')
    })

    it('点击「稍后」30 分钟后最多再轻提 1 次，当日不无限重复', async () => {
      useSessionStore().account = makeSession('acc-1', 'wg', '娃哥')
      const store = useDailyRitualsStore()
      await flushPromises()
      store.syncRoute('/communication', false)

      store.notifyDesktopActivity(Date.now())
      await vi.advanceTimersByTimeAsync(DAILY_RITUALS_TRIGGER_DELAY_MS)
      expect(store.activeCanSnooze).toBe(true)

      await store.snoozeActive(Date.now())
      expect(store.activeRitual).toBeNull()
      expect(savePrefSpy).toHaveBeenCalledWith(DAILY_RITUALS_PREFERENCE_KEY, expect.any(String))

      // 29 分钟内不会再弹
      await vi.advanceTimersByTimeAsync(DAILY_RITUALS_SNOOZE_MS - 60_000)
      store.notifyDesktopActivity(Date.now())
      await vi.advanceTimersByTimeAsync(DAILY_RITUALS_TRIGGER_DELAY_MS)
      expect(store.activeRitual).toBeNull()

      // 到满 30 分钟 + 1.5s 温和浮现
      await vi.advanceTimersByTimeAsync(60_000 + DAILY_RITUALS_TRIGGER_DELAY_MS)
      expect(store.activeRitual?.id).toBe('morning-todo')
      // 当日已使用过延后，不能再次延后
      expect(store.activeCanSnooze).toBe(false)
    })
  })

  describe('自消退、跨端去重、账号隔离与边界屏蔽', () => {
    it('主动访问 /todo >= 3s 或在 data store 新建/勾选待办，静默标今日完成并消除胶囊微点', async () => {
      useSessionStore().account = makeSession('acc-1', 'wg', '娃哥')
      const rituals = useDailyRitualsStore()
      const stop = rituals.startRuntimeListeners()
      await flushPromises()
      rituals.syncRoute('/communication', false)

      // 场景 1：停留 /todo >= 3s 自动完成
      rituals.syncRoute('/todo', false)
      await vi.advanceTimersByTimeAsync(DAILY_RITUALS_ROUTE_DWELL_MS - 100)
      expect(rituals.config.states['morning-todo']?.lastDoneDate).toBeUndefined()
      await vi.advanceTimersByTimeAsync(200)
      expect(rituals.config.states['morning-todo']?.lastDoneDate).toBe('2026-12-29')

      // 场景 2：次日操作个人待办直接静默完成并清除激活胶囊
      vi.setSystemTime(Date.parse('2026-12-30T09:10:00+08:00'))
      rituals.syncRoute('/communication', false)
      rituals.presentCapsule('morning-todo', Date.now())
      expect(rituals.activeRitual?.id).toBe('morning-todo')

      const data = useDataStore()
      data.tasks = [makeTask({ id: 't-own', title: '整理今日任务', owner: 'wg', due: '2026-12-30' })]
      data.toggleComplete('t-own')
      await flushPromises()

      expect(rituals.activeRitual).toBeNull()
      expect(rituals.recededRitual).toBeNull()
      expect(rituals.config.states['morning-todo']?.lastDoneDate).toBe('2026-12-30')
      stop()
    })

    it('跨端偏好合并保留最新完成/跳过日期，账号切换与登出严格隔离无串味', async () => {
      const doneConfig = createDefaultDailyRitualsConfig()
      doneConfig.states['morning-todo'] = { lastDoneDate: '2026-12-29' }
      fetchPrefSpy.mockResolvedValueOnce(encodeDailyRitualsConfig(doneConfig, '2026-12-29'))

      const session = useSessionStore()
      session.account = makeSession('acc-1', 'wg', '娃哥')
      const rituals = useDailyRitualsStore()
      await flushPromises()

      rituals.syncRoute('/communication', false)
      rituals.notifyDesktopActivity(Date.now())
      await vi.advanceTimersByTimeAsync(DAILY_RITUALS_TRIGGER_DELAY_MS)
      // 云端已标记今日完成，Mac/Web 跨端绝不重复弹窗
      expect(rituals.activeRitual).toBeNull()
      expect(localStorage.getItem(`${DAILY_RITUALS_LOCAL_PREFIX}wg`)).toContain('2026-12-29')

      // 切换到成员 wd：立即清空内存态，读取 wd 独立偏好，绝不读取 wg 的完成状态
      fetchPrefSpy.mockResolvedValueOnce('')
      session.account = makeSession('acc-2', 'wd', '娃弟')
      await flushPromises()
      expect(rituals.activeRitual).toBeNull()
      expect(rituals.recededRitual).toBeNull()
      expect(rituals.config.states['morning-todo']?.lastDoneDate).toBeUndefined()

      rituals.notifyDesktopActivity(Date.now())
      await vi.advanceTimersByTimeAsync(DAILY_RITUALS_TRIGGER_DELAY_MS)
      expect(rituals.activeRitual?.id).toBe('morning-todo')

      // 登出立即清空激活胶囊与微点
      session.account = null
      await flushPromises()
      expect(rituals.activeRitual).toBeNull()
      expect(rituals.recededRitual).toBeNull()

      // 校验纯合并函数保留较晚日期
      const merged = mergeDailyRitualsConfigs(
        { ...createDefaultDailyRitualsConfig(), states: { 'morning-todo': { lastDoneDate: '2026-12-28' } } },
        { ...createDefaultDailyRitualsConfig(), states: { 'morning-todo': { lastDoneDate: '2026-12-29' } } },
      )
      expect(merged.states['morning-todo']?.lastDoneDate).toBe('2026-12-29')
    })

    it('移动端、孤立路由、独立聊天窗与登录恢复态绝不触发', async () => {
      const session = useSessionStore()
      session.account = makeSession('acc-1', 'wg', '娃哥')
      const rituals = useDailyRitualsStore()
      await flushPromises()

      // 1. 孤立路由屏蔽
      rituals.syncRoute('/login', true)
      rituals.notifyDesktopActivity(Date.now())
      await vi.advanceTimersByTimeAsync(DAILY_RITUALS_TRIGGER_DELAY_MS)
      expect(rituals.activeRitual).toBeNull()

      // 2. 独立聊天窗屏蔽
      rituals.syncRoute('/communication/window', false)
      rituals.notifyDesktopActivity(Date.now())
      await vi.advanceTimersByTimeAsync(DAILY_RITUALS_TRIGGER_DELAY_MS)
      expect(rituals.activeRitual).toBeNull()

      // 3. 登录恢复态屏蔽
      rituals.syncRoute('/communication', false)
      session.recoveryRequired = true
      await flushPromises()
      rituals.notifyDesktopActivity(Date.now())
      await vi.advanceTimersByTimeAsync(DAILY_RITUALS_TRIGGER_DELAY_MS)
      expect(rituals.activeRitual).toBeNull()
      session.recoveryRequired = false
      await flushPromises()

      // 4. 移动端 User-Agent 屏蔽
      const uaSpy = vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile')
      rituals.notifyDesktopActivity(Date.now())
      await vi.advanceTimersByTimeAsync(DAILY_RITUALS_TRIGGER_DELAY_MS)
      expect(rituals.activeRitual).toBeNull()
      uaSpy.mockRestore()
    })
  })

  describe('UI 组件：零抢焦胶囊、SideNav 微呼吸点与设置页 5 条上限 CRUD', () => {
    it('DailyRitualCapsule 弹出时不抢占聊天输入框焦点，展示轻量数字摘要并支持跳转与齿轮直达设置', async () => {
      const session = useSessionStore()
      session.account = makeSession('acc-1', 'wg', '娃哥')
      const data = useDataStore()
      data.taskSnapshotReady = true
      data.loadStates.tasks = 'loaded'
      data.tasks = [
        makeTask({ id: 'o1', title: '昨日1', owner: 'wg', due: '2026-12-28' }),
        makeTask({ id: 'o2', title: '昨日2', owner: 'wg', due: '2026-12-27' }),
        makeTask({ id: 'd1', title: '今日1', owner: 'wg', due: '2026-12-29' }),
        makeTask({ id: 'd2', title: '今日2', owner: 'wg', due: '2026-12-29' }),
        makeTask({ id: 'd3', title: '今日3', owner: 'wg', due: '2026-12-29' }),
        makeTask({ id: 'd4', title: '今日4', owner: 'wg', due: '2026-12-29' }),
      ]

      const router = createRouter({
        history: createMemoryHistory(),
        routes: [
          { path: '/communication', component: { template: '<div />' } },
          { path: '/todo', component: { template: '<div />' } },
          { path: '/settings', component: { template: '<div />' } },
        ],
      })
      await router.push('/communication')
      await router.isReady()

      // 模拟聊天输入框已聚焦
      const chatInput = document.createElement('textarea')
      document.body.appendChild(chatInput)
      chatInput.focus()
      expect(document.activeElement).toBe(chatInput)

      const wrapper = mount(DailyRitualCapsule, {
        attachTo: document.body,
        global: { plugins: [router] },
      })
      const rituals = useDailyRitualsStore()
      await flushPromises()
      rituals.syncRoute('/communication', false)
      rituals.presentCapsule('morning-todo', Date.now())
      await flushPromises()

      // 零抢焦铁律：焦点仍在聊天输入框
      expect(document.activeElement).toBe(chatInput)
      const capsule = document.body.querySelector('[data-testid="daily-ritual-capsule"]')
      expect(capsule).not.toBeNull()
      expect(document.body.querySelector('[data-testid="daily-ritual-summary"]')?.textContent?.trim()).toBe(
        '昨日遗留 2 · 今日 4',
      )

      // 点击齿轮直达「设置 → 通知与提醒」节奏区
      ;(document.body.querySelector('[data-testid="daily-ritual-settings"]') as HTMLButtonElement).click()
      await flushPromises()
      expect(router.currentRoute.value.fullPath).toBe('/settings?tab=reminders&field=daily-rituals')

      // 点击「去整理」跳转今日待办并标记今日完成
      rituals.presentCapsule('morning-todo', Date.now())
      await flushPromises()
      ;(document.body.querySelector('[data-testid="daily-ritual-go"]') as HTMLButtonElement).click()
      await flushPromises()
      expect(router.currentRoute.value.fullPath).toBe('/todo?scope=today')
      expect(rituals.activeRitual).toBeNull()
      expect(rituals.config.states['morning-todo']?.lastDoneDate).toBe('2026-12-29')

      wrapper.unmount()
    })

    it('SideNav 退隐态在「待办」旁呈现暖色微呼吸点，点击进入待办后立即消除', async () => {
      const session = useSessionStore()
      session.account = makeSession('acc-1', 'wg', '娃哥')
      const router = createRouter({
        history: createMemoryHistory(),
        routes: [
          { path: '/', component: { template: '<div />' }, meta: { module: 'home' } },
          { path: '/communication', component: { template: '<div />' }, meta: { module: 'communication' } },
          { path: '/todo', component: { template: '<div />' }, meta: { module: 'todo' } },
          { path: '/knowledge', component: { template: '<div />' }, meta: { module: 'knowledge' } },
          { path: '/files', component: { template: '<div />' }, meta: { module: 'files' } },
          { path: '/vault', component: { template: '<div />' }, meta: { module: 'vault' } },
          { path: '/calendar', component: { template: '<div />' }, meta: { module: 'calendar' } },
          { path: '/navigation', component: { template: '<div />' }, meta: { module: 'navigation' } },
          { path: '/lookup', component: { template: '<div />' }, meta: { module: 'lookup' } },
        ],
      })
      await router.push('/communication')
      await router.isReady()

      const wrapper = mount(SideNav, {
        global: {
          plugins: [router],
          stubs: {
            WaoTimeStatusPill: true,
            NavChatPreviewPopover: true,
            NavCapturePopover: true,
            AllInWaoEasterEgg: true,
            UserAccountMenu: true,
          },
        },
      })
      const rituals = useDailyRitualsStore()
      await flushPromises()
      rituals.recededRitualId = 'morning-todo'
      await flushPromises()

      expect(wrapper.find('[data-testid="side-ritual-dot"]').exists()).toBe(true)
      const todoBtn = wrapper.findAll('button.item').find((btn) => btn.text().includes('待办'))!
      expect(todoBtn.find('[data-testid="side-ritual-dot"]').exists()).toBe(true)

      await todoBtn.trigger('click')
      await flushPromises()
      expect(wrapper.find('[data-testid="side-ritual-dot"]').exists()).toBe(false)
      expect(rituals.recededRitualId).toBeNull()
      wrapper.unmount()
    })

    it('设置页展示 3 条预置（仅开晨间）并支持增删改开关，严格限制 5 条上限', async () => {
      const session = useSessionStore()
      session.account = makeSession('acc-1', 'wg', '娃哥')
      const rituals = useDailyRitualsStore()
      await flushPromises()

      const wrapper = mount(DailyRitualsSettingsPanel)
      expect(wrapper.get('[data-testid="rituals-quota"]').text()).toBe('3 / 5')
      expect((wrapper.get('[data-testid="ritual-switch-morning-todo"]').element as HTMLInputElement).checked).toBe(true)
      expect((wrapper.get('[data-testid="ritual-switch-afternoon-check"]').element as HTMLInputElement).checked).toBe(false)
      expect((wrapper.get('[data-testid="ritual-switch-evening-wrap"]').element as HTMLInputElement).checked).toBe(false)

      // 切换预置开关与编辑
      await wrapper.get('[data-testid="ritual-switch-afternoon-check"]').setValue(true)
      await flushPromises()
      expect(rituals.config.items.find((i) => i.id === 'afternoon-check')?.enabled).toBe(true)

      await wrapper.get('[data-testid="ritual-edit-morning-todo"]').trigger('click')
      await wrapper.get('[data-testid="ritual-input-message"]').setValue('早安，先花 2 分钟整理今日待办吧')
      await wrapper.get('[data-testid="ritual-editor-form"]').trigger('submit')
      await flushPromises()
      expect(rituals.config.items.find((i) => i.id === 'morning-todo')?.message).toBe('早安，先花 2 分钟整理今日待办吧')

      // 新增第 4 条
      await wrapper.get('[data-testid="rituals-add-btn"]').trigger('click')
      await wrapper.get('[data-testid="ritual-input-title"]').setValue('午间小记 · 沉淀想法')
      await wrapper.get('[data-testid="ritual-input-message"]').setValue('午间顺手写 3 行小记？')
      await wrapper.get('[data-testid="ritual-editor-form"]').trigger('submit')
      await flushPromises()
      expect(wrapper.get('[data-testid="rituals-quota"]').text()).toBe('4 / 5')

      // 新增第 5 条
      await wrapper.get('[data-testid="rituals-add-btn"]').trigger('click')
      await wrapper.get('[data-testid="ritual-input-title"]').setValue('下班核对 · 看一眼明日日程')
      await wrapper.get('[data-testid="ritual-editor-form"]').trigger('submit')
      await flushPromises()
      expect(wrapper.get('[data-testid="rituals-quota"]').text()).toBe('5 / 5')
      expect(wrapper.get('[data-testid="rituals-add-btn"]').attributes('disabled')).toBeDefined()
      expect(wrapper.get('[data-testid="rituals-limit-hint"]').text()).toContain('已达 5 条上限')

      // 编程式超限写入同样被拦截
      expect(
        rituals.upsertRitual({
          title: '第 6 条应被拦截',
          message: '超限',
          enabled: true,
          startTime: '10:00',
          endTime: '11:00',
          trigger: 'active',
          target: 'none',
          workdaysOnly: false,
        }).ok,
      ).toBe(false)

      // 删除自定义条目恢复名额
      const customItem = rituals.config.items.find((item) => !item.preset)!
      await wrapper.get(`[data-testid="ritual-delete-${customItem.id}"]`).trigger('click')
      await flushPromises()
      expect(wrapper.get('[data-testid="rituals-quota"]').text()).toBe('4 / 5')
      expect(wrapper.get('[data-testid="rituals-add-btn"]').attributes('disabled')).toBeUndefined()

      wrapper.unmount()
    })
  })
})
