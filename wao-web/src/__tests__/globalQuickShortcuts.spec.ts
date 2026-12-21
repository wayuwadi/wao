import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import {
  QUICK_OPEN_CONFIG_STORAGE_KEY,
  QUICK_OPEN_MIGRATION_KEY,
  QUICK_OPEN_SHORTCUTS,
  buildQuickOpenItemStates,
  createDefaultQuickOpenConfig,
  findQuickOpenShortcutConflicts,
  formatQuickOpenShortcutDisplay,
  readQuickOpenConfig,
  recordQuickOpenShortcutFromEvent,
  validateQuickOpenShortcut,
  writeQuickOpenConfig,
  type QuickOpenShortcutConfig,
} from '@/utils/globalQuickShortcuts'
import {
  connectFloatingModuleWindow,
  filterForwardableHeaders,
  isFloatingModuleApiAllowed,
} from '@/components/floating/floatingModuleBridge'
import { useFloatingModuleWindow } from '@/stores/floatingModuleWindow'
import { useSessionStore } from '@/stores/session'
import { useDataStore } from '@/stores/data'
import { http } from '@/api/http'
import GlobalQuickShortcutsPanel from '@/components/settings/GlobalQuickShortcutsPanel.vue'

beforeEach(() => {
  localStorage.clear()
  delete window.waoDesktop
})

afterEach(() => {
  vi.restoreAllMocks()
  delete window.waoDesktop
  localStorage.clear()
})

describe('7 项全局快捷打开默认配置、校验与版本迁移', () => {
  it('默认配置与 7 项需求键位和悬浮状态完全一致', () => {
    const cfg = createDefaultQuickOpenConfig()
    expect(QUICK_OPEN_SHORTCUTS).toHaveLength(7)
    expect(cfg).toEqual({
      todo: { shortcut: 'CommandOrControl+Shift+T', floating: false },
      drawing: { shortcut: 'CommandOrControl+Shift+H', floating: false },
      'toggle-chat': { shortcut: 'CommandOrControl+Shift+L', floating: false },
      note: { shortcut: 'CommandOrControl+Shift+J', floating: true },
      vault: { shortcut: 'CommandOrControl+Shift+M', floating: false },
      calendar: { shortcut: 'CommandOrControl+Shift+R', floating: false },
      lookup: { shortcut: 'CommandOrControl+Shift+C', floating: true },
    })
    expect(formatQuickOpenShortcutDisplay('CommandOrControl+Shift+J', true)).toBe('⌘ ⇧ J')
    expect(formatQuickOpenShortcutDisplay('CommandOrControl+Shift+C', true)).toBe('⌘ ⇧ C')
    expect(formatQuickOpenShortcutDisplay('Alt+Control+Shift+M', true)).toBe('⌥ ⌃ ⇧ M')
  })

  it('严格校验合法性并拦截单键、仅 Shift 与保留键', () => {
    expect(validateQuickOpenShortcut('')).toEqual({ valid: true, normalized: '', error: '' })
    expect(validateQuickOpenShortcut('shift+cmd+m')).toEqual({
      valid: true,
      normalized: 'CommandOrControl+Shift+M',
      error: '',
    })
    expect(validateQuickOpenShortcut('T').valid).toBe(false)
    expect(validateQuickOpenShortcut('5').valid).toBe(false)
    expect(validateQuickOpenShortcut('Shift+T').valid).toBe(false)
    expect(validateQuickOpenShortcut('CommandOrControl+Comma').valid).toBe(false)

    expect(
      recordQuickOpenShortcutFromEvent(
        new KeyboardEvent('keydown', { code: 'KeyJ', key: 'j', metaKey: true, shiftKey: true }),
      ),
    ).toBe('CommandOrControl+Shift+J')
    expect(
      recordQuickOpenShortcutFromEvent(
        new KeyboardEvent('keydown', { code: 'KeyJ', key: 'J', shiftKey: true }),
      ),
    ).toBeNull()
  })

  it('检测 7 项之间及与其他桌面快捷键的冲突（兼容别名与顺序）', () => {
    const cfg = createDefaultQuickOpenConfig()
    cfg.calendar.shortcut = 'Shift+Cmd+T'
    const internalConflicts = findQuickOpenShortcutConflicts(cfg)
    expect(internalConflicts.calendar).toContain('任务（待办）')
    expect(internalConflicts.todo).toContain('日程（日历）')

    const cfg2 = createDefaultQuickOpenConfig()
    cfg2.vault.shortcut = 'Cmd+Shift+U'
    const externalConflicts = findQuickOpenShortcutConflicts(cfg2, [
      { id: 'task', label: '添加任务', shortcut: 'CommandOrControl+Shift+U' },
    ])
    expect(externalConflicts.vault).toContain('添加任务')
  })

  it('从旧版 v4 升级至 v5 时迁移旧默认键，同时保留自定义键并避免冲突', () => {
    localStorage.setItem('wao-quick-keys-v4', '1')
    localStorage.setItem('mac-quick', 'CommandOrControl+Shift+X')
    localStorage.setItem('wao-lookup', '')
    localStorage.setItem('wao-quick-drawing', 'CommandOrControl+Alt+Shift+D')

    const migrated = readQuickOpenConfig(localStorage)
    expect(migrated.note).toEqual({ shortcut: 'CommandOrControl+Shift+J', floating: true })
    expect(migrated.lookup).toEqual({ shortcut: 'CommandOrControl+Shift+C', floating: true })
    expect(migrated.drawing).toEqual({ shortcut: 'CommandOrControl+Shift+H', floating: false })
    expect(migrated.vault).toEqual({ shortcut: 'CommandOrControl+Shift+M', floating: false })
    expect(migrated.calendar).toEqual({ shortcut: 'CommandOrControl+Shift+R', floating: false })

    // 老用户把小记自定义为 ⌘⇧M、查词自定义为 ⌘⌥L：升级保留自定义，且密码本不抢占 ⌘⇧M
    localStorage.clear()
    localStorage.setItem('wao-quick-keys-v4', '1')
    localStorage.setItem('mac-quick', 'Cmd+Shift+M')
    localStorage.setItem('wao-lookup', 'CommandOrControl+Alt+L')
    const customMigrated = readQuickOpenConfig(localStorage)
    expect(customMigrated.note.shortcut).toBe('Cmd+Shift+M')
    expect(customMigrated.lookup.shortcut).toBe('CommandOrControl+Alt+L')
    expect(customMigrated.vault.shortcut).toBe('')

    // v5 保存后，显式停用与自定义悬浮设置均永久保留
    customMigrated.lookup.shortcut = ''
    customMigrated.todo.floating = true
    writeQuickOpenConfig(customMigrated, localStorage)
    expect(localStorage.getItem(QUICK_OPEN_MIGRATION_KEY)).toBe('1')
    expect(localStorage.getItem(QUICK_OPEN_CONFIG_STORAGE_KEY)).toBeTruthy()
    const reloaded = readQuickOpenConfig(localStorage)
    expect(reloaded.lookup.shortcut).toBe('')
    expect(reloaded.todo.floating).toBe(true)
  })
})

describe('GlobalQuickShortcutsPanel 设置交互与浏览器降级', () => {
  it('桌面端支持录制暂停、合法性校验、冲突检测、悬浮开关切换、单项与一键恢复默认及系统失败提示', async () => {
    let currentConfig: QuickOpenShortcutConfig = createDefaultQuickOpenConfig()
    const setRecordingPaused = vi.fn(async () => {})
    const save = vi.fn(async (next: QuickOpenShortcutConfig) => {
      if (next.lookup.shortcut === 'CommandOrControl+Alt+K') {
        return {
          ok: false,
          items: buildQuickOpenItemStates(currentConfig, {
            lookup: '查词快捷键（⌘ ⌥ K）无效或已被系统/其他应用占用，已保留原快捷键',
          }),
          errors: { lookup: '查词快捷键（⌘ ⌥ K）无效或已被系统/其他应用占用，已保留原快捷键' },
          message: '查词快捷键（⌘ ⌥ K）无效或已被系统/其他应用占用，已保留原快捷键',
        }
      }
      currentConfig = next
      return {
        ok: true,
        items: buildQuickOpenItemStates(currentConfig),
        errors: {},
        message: '',
      }
    })
    const resetAll = vi.fn(async () => {
      currentConfig = createDefaultQuickOpenConfig()
      return {
        ok: true,
        items: buildQuickOpenItemStates(currentConfig),
        errors: {},
        message: '',
      }
    })

    window.waoDesktop = {
      last: '',
      status: '',
      details: vi.fn(),
      update: { phase: 'idle', version: '', notes: '', message: '' },
      restartUpdate: vi.fn(),
      bindUpdateGuard: vi.fn(),
      open: vi.fn(),
      taskRecord: vi.fn(),
      quickShortcuts: {
        read: () => buildQuickOpenItemStates(currentConfig),
        extraOccupied: () => [{ id: 'task', label: '添加任务', shortcut: 'CommandOrControl+Shift+U' }],
        save,
        resetAll,
        setRecordingPaused,
      },
    }

    const wrapper = mount(GlobalQuickShortcutsPanel, { attachTo: document.body })
    await flushPromises()
    expect(wrapper.findAll('.shortcut-item')).toHaveLength(7)

    // 录制期间暂停全局快捷键，Esc 取消并恢复
    const todoRecordBtn = wrapper.get('[aria-label="录制任务（待办）快捷键"]')
    expect(todoRecordBtn.text()).toContain('⌘ ⇧ T')
    await todoRecordBtn.trigger('click')
    expect(setRecordingPaused).toHaveBeenCalledWith(true)
    await todoRecordBtn.trigger('keydown', { key: 'Escape' })
    expect(setRecordingPaused).toHaveBeenCalledWith(false)

    // 录制单键拒绝提示，录制冲突键拒绝，录制合法键保存生效
    await todoRecordBtn.trigger('click')
    await todoRecordBtn.trigger('keydown', { code: 'KeyA', key: 'a' })
    expect(wrapper.text()).toContain('请按住 ⌘、⌥ 或 ⌃')
    await todoRecordBtn.trigger('keydown', { code: 'KeyU', key: 'u', metaKey: true, shiftKey: true })
    expect(wrapper.text()).toContain('与「添加任务」快捷键')
    await todoRecordBtn.trigger('keydown', { code: 'KeyB', key: 'b', metaKey: true, shiftKey: true })
    await flushPromises()
    expect(save).toHaveBeenCalled()
    expect(currentConfig.todo.shortcut).toBe('CommandOrControl+Shift+B')

    // 切换任务悬浮开关，立即生效
    const todoSwitch = wrapper.get<HTMLInputElement>('[aria-label="任务（待办）悬浮打开"]')
    expect(todoSwitch.element.checked).toBe(false)
    await todoSwitch.setValue(true)
    await flushPromises()
    expect(currentConfig.todo.floating).toBe(true)

    // 系统级占用错误优雅展示且不影响其他项
    const lookupRecordBtn = wrapper.get('[aria-label="录制查词快捷键"]')
    await lookupRecordBtn.trigger('click')
    await lookupRecordBtn.trigger('keydown', { code: 'KeyK', key: 'k', metaKey: true, altKey: true })
    await flushPromises()
    expect(wrapper.text()).toContain('已被系统/其他应用占用')
    expect(currentConfig.todo.shortcut).toBe('CommandOrControl+Shift+B')

    // 一键恢复默认
    const resetAllBtn = wrapper.findAll('button').find((b) => b.text().includes('一键恢复默认'))!
    await resetAllBtn.trigger('click')
    await flushPromises()
    expect(resetAll).toHaveBeenCalledOnce()
    expect(currentConfig.todo).toEqual({ shortcut: 'CommandOrControl+Shift+T', floating: false })

    // P1-3 / P0-1 回归：window.blur、visibilitychange(hidden) 与 save 抛错均恢复全局热键暂停态
    setRecordingPaused.mockClear()
    await todoRecordBtn.trigger('click')
    expect(setRecordingPaused).toHaveBeenLastCalledWith(true)
    window.dispatchEvent(new Event('blur'))
    await flushPromises()
    expect(setRecordingPaused).toHaveBeenLastCalledWith(false)

    setRecordingPaused.mockClear()
    await todoRecordBtn.trigger('click')
    expect(setRecordingPaused).toHaveBeenLastCalledWith(true)
    const hiddenSpy = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()
    hiddenSpy.mockRestore()
    expect(setRecordingPaused).toHaveBeenLastCalledWith(false)

    setRecordingPaused.mockClear()
    save.mockRejectedValueOnce(new Error('IPC 通道异常'))
    await todoRecordBtn.trigger('click')
    await todoRecordBtn.trigger('keydown', { code: 'KeyD', key: 'd', metaKey: true, shiftKey: true })
    await flushPromises()
    expect(wrapper.text()).toContain('IPC 通道异常')
    expect(setRecordingPaused).toHaveBeenLastCalledWith(false)

    // 跨行清空/恢复默认时，无条件退出当前录制中的其他项
    await todoRecordBtn.trigger('click')
    expect(todoRecordBtn.text()).toContain('请按组合键')
    await wrapper.get('[aria-label="清空密码本快捷键"]').trigger('click')
    await flushPromises()
    expect(todoRecordBtn.text()).not.toContain('请按组合键')

    await todoRecordBtn.trigger('click')
    expect(todoRecordBtn.text()).toContain('请按组合键')
    await wrapper.get('[aria-label="恢复密码本默认"]').trigger('click')
    await flushPromises()
    expect(todoRecordBtn.text()).not.toContain('请按组合键')

    wrapper.unmount()
  })

  it('Web 浏览器端（无 waoDesktop）优雅降级，不报错且支持配置持久化', async () => {
    const wrapper = mount(GlobalQuickShortcutsPanel)
    await flushPromises()
    expect(wrapper.text()).toContain('WAO Mac 桌面版')
    expect(wrapper.findAll('.shortcut-item')).toHaveLength(7)

    const vaultSwitch = wrapper.get<HTMLInputElement>('[aria-label="密码本悬浮打开"]')
    await vaultSwitch.setValue(true)
    await flushPromises()
    expect(readQuickOpenConfig(localStorage).vault.floating).toBe(true)

    const clearVault = wrapper.get('[aria-label="清空密码本快捷键"]')
    await clearVault.trigger('click')
    await flushPromises()
    expect(readQuickOpenConfig(localStorage).vault.shortcut).toBe('')

    const resetVault = wrapper.get('[aria-label="恢复密码本默认"]')
    await resetVault.trigger('click')
    await flushPromises()
    expect(readQuickOpenConfig(localStorage).vault).toEqual({
      shortcut: 'CommandOrControl+Shift+M',
      floating: false,
    })
    wrapper.unmount()
  })
})

describe('统一悬浮模块桥接接口权限隔离与生命周期', () => {
  it('密码本、待办与日程悬浮窗各自严格限制可访问接口、放行真实业务接口并按白名单透传安全请求头', () => {
    // Vault 最小白名单
    expect(isFloatingModuleApiAllowed('vault', 'get', '/api/vault')).toBe(true)
    expect(isFloatingModuleApiAllowed('vault', 'post', '/api/vault/items/123/reveal')).toBe(true)
    expect(isFloatingModuleApiAllowed('vault', 'get', '/api/preferences/todo-display-v1')).toBe(true)
    expect(isFloatingModuleApiAllowed('vault', 'get', '/api/members')).toBe(true)
    expect(isFloatingModuleApiAllowed('vault', 'get', '/api/tasks')).toBe(false)
    expect(isFloatingModuleApiAllowed('vault', 'get', '/api/areas')).toBe(false)
    expect(isFloatingModuleApiAllowed('vault', 'get', '/api/projects')).toBe(false)
    expect(isFloatingModuleApiAllowed('vault', 'get', '/api/kbs')).toBe(false)
    expect(isFloatingModuleApiAllowed('vault', 'post', '/api/auth/logout')).toBe(false)
    expect(isFloatingModuleApiAllowed('vault', 'get', '/api/vault/../tasks')).toBe(false)

    // Todo 核心路径（含 TodoDayView / routines / focus / templates / nl）
    expect(isFloatingModuleApiAllowed('todo', 'get', '/api/areas')).toBe(true)
    expect(isFloatingModuleApiAllowed('todo', 'get', '/api/tasks')).toBe(true)
    expect(isFloatingModuleApiAllowed('todo', 'get', '/api/todo/days/2026-12-21')).toBe(true)
    expect(isFloatingModuleApiAllowed('todo', 'put', '/api/todo/note-operations/op-1')).toBe(true)
    expect(isFloatingModuleApiAllowed('todo', 'get', '/api/todo/routines')).toBe(true)
    expect(isFloatingModuleApiAllowed('todo', 'get', '/api/routines')).toBe(true)
    expect(isFloatingModuleApiAllowed('todo', 'get', '/api/focus')).toBe(true)
    expect(isFloatingModuleApiAllowed('todo', 'delete', '/api/task-templates/tpl-1')).toBe(true)
    expect(isFloatingModuleApiAllowed('todo', 'get', '/api/vault')).toBe(false)

    // Calendar 核心路径（移除不存在的 /api/dates /api/countdowns /api/holidays）
    expect(isFloatingModuleApiAllowed('calendar', 'get', '/api/calendar/agenda')).toBe(true)
    expect(isFloatingModuleApiAllowed('calendar', 'get', '/api/calendar/holidays')).toBe(true)
    expect(isFloatingModuleApiAllowed('calendar', 'get', '/api/workday-rhythm/dashboard')).toBe(true)
    expect(isFloatingModuleApiAllowed('calendar', 'get', '/api/attendance')).toBe(true)
    expect(isFloatingModuleApiAllowed('calendar', 'get', '/api/routines/calendar-dates')).toBe(true)
    expect(isFloatingModuleApiAllowed('calendar', 'get', '/api/schedule')).toBe(true)
    expect(isFloatingModuleApiAllowed('calendar', 'get', '/api/todo/days/2026-12-21')).toBe(true)
    expect(isFloatingModuleApiAllowed('calendar', 'get', '/api/weather/forecast')).toBe(true)
    expect(isFloatingModuleApiAllowed('calendar', 'get', '/api/dates')).toBe(false)
    expect(isFloatingModuleApiAllowed('calendar', 'get', '/api/countdowns')).toBe(false)
    expect(isFloatingModuleApiAllowed('calendar', 'get', '/api/holidays')).toBe(false)
    expect(isFloatingModuleApiAllowed('calendar', 'get', '/api/vault')).toBe(false)

    // 安全请求头白名单过滤
    expect(
      filterForwardableHeaders({
        'X-WAO-Account-Id': 'acc-1',
        'Idempotency-Key': 'idem-1',
        Authorization: 'Bearer secret',
        Cookie: 'sid=abc',
      }),
    ).toEqual({
      'X-WAO-Account-Id': 'acc-1',
      'Idempotency-Key': 'idem-1',
    })
  })

  it('P1-2 回归：密码本悬浮窗刷新仅调用 /api/vault，绝不触发 EAGER_DATA_DOMAINS 拉取', async () => {
    setActivePinia(createPinia())
    useSessionStore().accept({
      accountId: 'acc-1',
      member: { id: 'm1', name: '测试', initial: '测', color: '#4358D6', role: 'member' },
      identities: [],
      createdAt: '',
    })
    const requestedUrls: string[] = []
    vi.spyOn(http, 'get').mockImplementation(async (url: string) => {
      requestedUrls.push(url)
      return { data: { code: 0, data: [] } }
    })
    const data = useDataStore()
    data.apiLive = true
    await data.reloadVault()
    expect(requestedUrls).toEqual(['/api/vault'])
  })

  it('P1-4 回归：前端会话清空（如 401 登出）时 resetAll 主动关闭原生悬浮窗', async () => {
    setActivePinia(createPinia())
    const session = useSessionStore()
    session.accept({
      accountId: 'acc-1',
      member: { id: 'm1', name: '测试', initial: '测', color: '#4358D6', role: 'member' },
      identities: [],
      createdAt: '',
    })
    const peers: Array<ReturnType<typeof connectFloatingModuleWindow>> = []
    let openedToken = ''
    const control = vi.fn(async (mod: string, op: string, token: string) => {
      if (op === 'open') {
        openedToken = token
        const peer = connectFloatingModuleWindow(mod as 'vault', token, vi.fn())
        peers.push(peer)
        await peer.context()
        peer.signal({ type: 'ready' })
      }
    })
    window.waoDesktop = {
      last: '',
      status: '',
      details: vi.fn(),
      update: { phase: 'idle', version: '', notes: '', message: '' },
      restartUpdate: vi.fn(),
      bindUpdateGuard: vi.fn(),
      open: vi.fn(),
      taskRecord: vi.fn(),
      floatingModuleWindow: control,
    }
    const store = useFloatingModuleWindow()
    try {
      await store.open('vault', true)
      expect(store.opened.vault).toBe(true)
      expect(openedToken).toBeTruthy()

      // 模拟 401 前端会话清空，应立即调用原生 close 关闭密码本悬浮窗
      session.account = null
      await flushPromises()
      expect(store.opened.vault).toBe(false)
      expect(control).toHaveBeenCalledWith('vault', 'close', openedToken)
    } finally {
      for (const peer of peers) peer.close()
    }
  })
})
