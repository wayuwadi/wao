export type QuickOpenShortcutId =
  | 'todo'
  | 'drawing'
  | 'toggle-chat'
  | 'note'
  | 'vault'
  | 'calendar'
  | 'lookup'

export interface QuickOpenShortcutDefinition {
  readonly id: QuickOpenShortcutId
  readonly label: string
  readonly shortLabel: string
  readonly description: string
  readonly icon: string
  readonly storageKey: string
  readonly defaultShortcut: string
  readonly defaultFloating: boolean
  readonly route: string
  readonly tabKey: string
  readonly floatingHint: string
  readonly mainHint: string
}

export interface QuickOpenShortcutEntry {
  shortcut: string
  floating: boolean
}

export type QuickOpenShortcutConfig = Record<QuickOpenShortcutId, QuickOpenShortcutEntry>

export interface QuickOpenShortcutItemState extends QuickOpenShortcutDefinition {
  shortcut: string
  floating: boolean
  error?: string
}

export interface QuickOpenShortcutApplyResult {
  ok: boolean
  items: QuickOpenShortcutItemState[]
  errors: Partial<Record<QuickOpenShortcutId, string>>
  message: string
}

export interface ExtraShortcutOccupation {
  id: string
  label: string
  shortcut: string
}

export const QUICK_OPEN_CONFIG_VERSION = 5
export const QUICK_OPEN_CONFIG_STORAGE_KEY = 'wao-quick-open-config-v5'
export const QUICK_OPEN_MIGRATION_KEY = 'wao-quick-keys-v5'
export const QUICK_OPEN_CHANGED_EVENT = 'wao-quick-shortcuts-changed'

export const QUICK_OPEN_SHORTCUTS: readonly QuickOpenShortcutDefinition[] = [
  {
    id: 'todo',
    label: '任务（待办）',
    shortLabel: '任务',
    description: '快速打开待办工作台查看或记录任务',
    icon: 'ri-checkbox-line',
    storageKey: 'wao-quick-todo',
    defaultShortcut: 'CommandOrControl+Shift+T',
    defaultFloating: false,
    route: '/todo',
    tabKey: 'todo',
    floatingHint: '在置顶悬浮窗打开待办',
    mainHint: '唤起主窗口并切换到待办',
  },
  {
    id: 'drawing',
    label: '画板（草图）',
    shortLabel: '画板',
    description: '快速进入草图画板墙或悬浮画板窗口',
    icon: 'ri-artboard-line',
    storageKey: 'wao-quick-drawing',
    defaultShortcut: 'CommandOrControl+Shift+H',
    defaultFloating: false,
    route: '/drawings',
    tabKey: 'drawings',
    floatingHint: '在置顶悬浮窗弹出画板墙',
    mainHint: '唤起主窗口并切换到画板',
  },
  {
    id: 'toggle-chat',
    label: '聊天',
    shortLabel: '聊天',
    description: '快速打开消息会话或切换独立聊天窗',
    icon: 'ri-chat-3-line',
    storageKey: 'wao-toggle-chat',
    defaultShortcut: 'CommandOrControl+Shift+L',
    defaultFloating: false,
    route: '/communication',
    tabKey: 'communication',
    floatingHint: '在置顶悬浮聊天窗打开或收起',
    mainHint: '唤起主窗口并切换到聊天',
  },
  {
    id: 'note',
    label: '小记输入框',
    shortLabel: '小记输入框',
    description: '随时呼出小记输入并立即开始记录',
    icon: 'ri-quill-pen-line',
    storageKey: 'mac-quick',
    defaultShortcut: 'CommandOrControl+Shift+J',
    defaultFloating: true,
    route: '/notes',
    tabKey: 'notes',
    floatingHint: '弹出置顶快速小记输入窗',
    mainHint: '唤起主窗口并聚焦小记输入框',
  },
  {
    id: 'vault',
    label: '密码本',
    shortLabel: '密码本',
    description: '解锁工作区后快速查询密码条目（始终遵守安全校验）',
    icon: 'ri-lock-password-line',
    storageKey: 'wao-quick-vault',
    defaultShortcut: 'CommandOrControl+Shift+M',
    defaultFloating: false,
    route: '/vault',
    tabKey: 'vault',
    floatingHint: '在置顶悬浮窗打开密码本（默认隐藏明文）',
    mainHint: '唤起主窗口并切换到密码本',
  },
  {
    id: 'calendar',
    label: '日程（日历）',
    shortLabel: '日程',
    description: '快速查看日历排期与今日日程安排',
    icon: 'ri-calendar-event-line',
    storageKey: 'wao-quick-calendar',
    defaultShortcut: 'CommandOrControl+Shift+R',
    defaultFloating: false,
    route: '/calendar',
    tabKey: 'calendar',
    floatingHint: '在置顶悬浮窗打开日程',
    mainHint: '唤起主窗口并切换到日程',
  },
  {
    id: 'lookup',
    label: '查词',
    shortLabel: '查词',
    description: '快速唤起 AI 查词与划词翻译入口',
    icon: 'ri-translate-2',
    storageKey: 'wao-lookup',
    defaultShortcut: 'CommandOrControl+Shift+C',
    defaultFloating: true,
    route: '/lookup',
    tabKey: 'lookup',
    floatingHint: '弹出置顶查词悬浮窗并读取当前选区',
    mainHint: '唤起主窗口并聚焦查词输入框',
  },
] as const

const QUICK_OPEN_BY_ID = new Map<QuickOpenShortcutId, QuickOpenShortcutDefinition>(
  QUICK_OPEN_SHORTCUTS.map((item) => [item.id, item]),
)

export function isQuickOpenShortcutId(value: string): value is QuickOpenShortcutId {
  return QUICK_OPEN_BY_ID.has(value as QuickOpenShortcutId)
}

export function getQuickOpenDefinition(id: QuickOpenShortcutId): QuickOpenShortcutDefinition {
  return QUICK_OPEN_BY_ID.get(id)!
}

export function createDefaultQuickOpenConfig(): QuickOpenShortcutConfig {
  const result = {} as QuickOpenShortcutConfig
  for (const item of QUICK_OPEN_SHORTCUTS) {
    result[item.id] = {
      shortcut: item.defaultShortcut,
      floating: item.defaultFloating,
    }
  }
  return result
}

export function cloneQuickOpenConfig(config: QuickOpenShortcutConfig): QuickOpenShortcutConfig {
  const result = {} as QuickOpenShortcutConfig
  for (const item of QUICK_OPEN_SHORTCUTS) {
    const entry = config[item.id]
    result[item.id] = {
      shortcut: entry ? entry.shortcut : item.defaultShortcut,
      floating: entry ? Boolean(entry.floating) : item.defaultFloating,
    }
  }
  return result
}

function normalizeKeyToken(code: string): string {
  const lower = code.trim().toLowerCase()
  if (lower === '/' || lower === '?' || lower === 'slash') return 'slash'
  return lower
}

/**
 * Canonical conflict key that treats modifier aliases and different modifier orders as equal.
 */
export function shortcutBindingId(key: string): string {
  const trimmed = key.trim()
  if (!trimmed) return ''
  const parts = trimmed
    .split('+')
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean)
  if (!parts.length) return ''
  const code = normalizeKeyToken(parts.pop() ?? '')
  const modifiers = parts.map((part) => {
    if (['cmd', 'command', 'commandorcontrol', 'cmdorctrl', 'super', 'meta', '⌘'].includes(part)) {
      return 'cmd'
    }
    if (['control', 'ctrl', '⌃'].includes(part)) return 'ctrl'
    if (['alt', 'option', '⌥'].includes(part)) return 'alt'
    if (['shift', '⇧'].includes(part)) return 'shift'
    return part
  })
  return [...new Set(modifiers)].sort().concat(code).join('+')
}

const CANONICAL_MODIFIER_ORDER = ['CommandOrControl', 'Control', 'Alt', 'Shift'] as const

/**
 * Normalize and strictly validate a global quick-open accelerator.
 * - Empty string is allowed (disables the shortcut).
 * - Must include at least one non-Shift modifier (CommandOrControl / Control / Alt) plus a valid main key.
 * - Rejects bare letters/numbers, Shift-only keys, and reserved app-settings binding (`CommandOrControl+Comma`).
 */
export function normalizeQuickOpenShortcut(
  raw: string,
  options?: { allowFunctionKeyOnly?: boolean },
): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  const parts = trimmed
    .split('+')
    .map((part) => part.trim())
    .filter(Boolean)
  if (!parts.length) return ''

  const rawKey = parts.pop() ?? ''
  const lowerKey = rawKey.toLowerCase()
  let canonicalKey = ''
  let isFunctionKey = false
  if (/^[a-z]$/i.test(rawKey)) {
    canonicalKey = rawKey.toUpperCase()
  } else if (/^[0-9]$/.test(rawKey)) {
    canonicalKey = rawKey
  } else if (lowerKey === 'slash' || rawKey === '/' || rawKey === '?') {
    canonicalKey = 'Slash'
  } else if (/^f([1-9]|1[0-9]|20)$/i.test(rawKey)) {
    canonicalKey = rawKey.toUpperCase()
    isFunctionKey = true
  } else {
    return null
  }

  if (!parts.length) {
    return isFunctionKey && options?.allowFunctionKeyOnly ? canonicalKey : null
  }

  const modifiers = new Set<(typeof CANONICAL_MODIFIER_ORDER)[number]>()
  for (const part of parts) {
    const lower = part.toLowerCase()
    if (['commandorcontrol', 'cmdorctrl', 'command', 'cmd', 'super', 'meta', '⌘'].includes(lower)) {
      modifiers.add('CommandOrControl')
    } else if (['control', 'ctrl', '⌃'].includes(lower)) {
      modifiers.add('Control')
    } else if (['alt', 'option', '⌥'].includes(lower)) {
      modifiers.add('Alt')
    } else if (['shift', '⇧'].includes(lower)) {
      modifiers.add('Shift')
    } else {
      return null
    }
  }

  const hasNonShiftModifier =
    modifiers.has('CommandOrControl') || modifiers.has('Control') || modifiers.has('Alt')
  if (!hasNonShiftModifier) return null

  const ordered = CANONICAL_MODIFIER_ORDER.filter((mod) => modifiers.has(mod))
  return [...ordered, canonicalKey].join('+')
}

export function validateQuickOpenShortcut(raw: string): {
  valid: boolean
  normalized: string
  error: string
} {
  const trimmed = raw.trim()
  if (!trimmed) return { valid: true, normalized: '', error: '' }
  if (/\+comma$/i.test(trimmed)) {
    return { valid: false, normalized: '', error: '⌘ , 保留用于打开 WAO 设置，请选择其他组合键' }
  }
  const normalized = normalizeQuickOpenShortcut(trimmed)
  if (normalized === null) {
    return {
      valid: false,
      normalized: '',
      error: '请使用 ⌘ / ⌥ / ⌃（可搭配 ⇧）加字母、数字、/ 或功能键的组合，禁止单键或仅 ⇧ 组合',
    }
  }
  return { valid: true, normalized, error: '' }
}

export function formatQuickOpenShortcutDisplay(key: string, isMac = true): string {
  const trimmed = key.trim()
  if (!trimmed) return ''
  const parts = trimmed
    .split('+')
    .map((part) => part.trim())
    .filter(Boolean)
  const hasShift = parts.slice(0, -1).some((part) => part.toLowerCase() === 'shift')
  return parts
    .map((part, index) => {
      const isLast = index === parts.length - 1
      const lower = part.toLowerCase()
      if (isLast) {
        if (lower === 'slash' || lower === '/') return hasShift ? '?' : '/'
        if (lower === '?') return '?'
        return part.length === 1 ? part.toUpperCase() : part
      }
      if (isMac) {
        if (['commandorcontrol', 'cmdorctrl', 'command', 'cmd', 'super', 'meta'].includes(lower)) {
          return '⌘'
        }
        if (['control', 'ctrl'].includes(lower)) return '⌃'
        if (['alt', 'option'].includes(lower)) return '⌥'
        if (lower === 'shift') return '⇧'
      } else {
        if (['commandorcontrol', 'cmdorctrl', 'control', 'ctrl'].includes(lower)) return 'Ctrl'
        if (['alt', 'option'].includes(lower)) return 'Alt'
        if (lower === 'shift') return 'Shift'
      }
      return part
    })
    .join(' ')
}

export function recordQuickOpenShortcutFromEvent(event: KeyboardEvent): string | null {
  if (event.repeat || ['Meta', 'Control', 'Shift', 'Alt'].includes(event.key)) return null
  if (!(event.metaKey || event.ctrlKey || event.altKey)) return null
  let mainKey = ''
  const codeMatch = /^(?:Key([A-Z])|Digit([0-9]))$/.exec(event.code)
  if (codeMatch) mainKey = codeMatch[1] || codeMatch[2] || ''
  else if (event.code === 'Slash') mainKey = 'Slash'
  else if (/^F(?:[1-9]|1[0-9]|20)$/.test(event.code)) mainKey = event.code
  else return null
  return [
    event.metaKey && 'CommandOrControl',
    event.ctrlKey && 'Control',
    event.altKey && 'Alt',
    event.shiftKey && 'Shift',
    mainKey,
  ]
    .filter(Boolean)
    .join('+')
}

export function findQuickOpenShortcutConflicts(
  config: QuickOpenShortcutConfig,
  extraOccupied: readonly ExtraShortcutOccupation[] = [],
): Partial<Record<QuickOpenShortcutId, string>> {
  const errors: Partial<Record<QuickOpenShortcutId, string>> = {}
  const owners = new Map<string, { id: string; label: string }>()

  for (const extra of extraOccupied) {
    const bind = shortcutBindingId(extra.shortcut)
    if (!bind) continue
    owners.set(bind, { id: extra.id, label: extra.label })
  }

  for (const item of QUICK_OPEN_SHORTCUTS) {
    const shortcut = config[item.id]?.shortcut?.trim() ?? ''
    if (!shortcut) continue
    const bind = shortcutBindingId(shortcut)
    if (!bind) continue
    const existing = owners.get(bind)
    if (existing && existing.id !== item.id) {
      const display = formatQuickOpenShortcutDisplay(shortcut)
      errors[item.id] = `与「${existing.label}」快捷键（${display}）冲突`
      if (isQuickOpenShortcutId(existing.id) && !errors[existing.id]) {
        errors[existing.id] = `与「${item.label}」快捷键（${display}）冲突`
      }
    } else {
      owners.set(bind, { id: item.id, label: item.label })
    }
  }
  return errors
}

const PREVIOUS_V4_DEFAULTS: Partial<Record<QuickOpenShortcutId, readonly string[]>> = {
  note: [
    shortcutBindingId('CommandOrControl+Shift+X'),
    shortcutBindingId('CommandOrControl+Shift+J'),
    shortcutBindingId('Ctrl+Shift+J'),
  ],
  drawing: [shortcutBindingId('CommandOrControl+Alt+Shift+D')],
  lookup: [''],
}

function isOldDefaultForV5(id: QuickOpenShortcutId, savedValue: string): boolean {
  const list = PREVIOUS_V4_DEFAULTS[id]
  if (!list) return false
  if (savedValue === '' && list.includes('')) return true
  const normalized = shortcutBindingId(savedValue)
  return Boolean(normalized) && list.includes(normalized)
}

interface PersistedQuickOpenPayload {
  version: number
  items: Partial<Record<QuickOpenShortcutId, Partial<QuickOpenShortcutEntry>>>
}

function safeGetItem(storage: Storage | undefined, key: string): string | null {
  try {
    return storage?.getItem(key) ?? null
  } catch {
    return null
  }
}

function safeSetItem(storage: Storage | undefined, key: string, value: string): void {
  try {
    storage?.setItem(key, value)
  } catch {
    /* ignore storage quota / private mode failures */
  }
}

/**
 * Read and migrate the 7 quick-open shortcut configurations.
 * - Preserves user customizations from earlier versions.
 * - Migrates legacy defaults (e.g. note ⌘⇧X -> ⌘⇧J, lookup "" -> ⌘⇧C, new vault/calendar defaults,
 *   and default floating flags) cleanly on first upgrade to v5 without colliding with custom bindings.
 */
export function readQuickOpenConfig(
  storage: Storage | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
  extraOccupied: readonly ExtraShortcutOccupation[] = [],
): QuickOpenShortcutConfig {
  const defaults = createDefaultQuickOpenConfig()
  const migratedV5 = safeGetItem(storage, QUICK_OPEN_MIGRATION_KEY) === '1'
  let storedPayload: PersistedQuickOpenPayload | null = null
  const rawJson = safeGetItem(storage, QUICK_OPEN_CONFIG_STORAGE_KEY)
  if (rawJson) {
    try {
      const parsed = JSON.parse(rawJson) as PersistedQuickOpenPayload
      if (parsed && typeof parsed === 'object' && parsed.items && typeof parsed.items === 'object') {
        storedPayload = parsed
      }
    } catch {
      storedPayload = null
    }
  }

  // Gather bindings that are definitely kept (custom bindings + extra occupied shortcuts)
  // before assigning new v5 defaults so a new default never collides with a custom key.
  const kept = new Map<QuickOpenShortcutId, string | null>()
  const reserved = new Set<string>(
    extraOccupied.map((item) => shortcutBindingId(item.shortcut)).filter(Boolean),
  )

  for (const item of QUICK_OPEN_SHORTCUTS) {
    const legacyRaw = safeGetItem(storage, item.storageKey)
    const jsonEntry = storedPayload?.items?.[item.id]
    const rawValue =
      migratedV5 && typeof jsonEntry?.shortcut === 'string'
        ? jsonEntry.shortcut
        : legacyRaw

    if (rawValue === null || rawValue === undefined) {
      kept.set(item.id, null)
      continue
    }

    if (!migratedV5 && isOldDefaultForV5(item.id, rawValue)) {
      kept.set(item.id, null)
      continue
    }

    const trimmed = rawValue.trim()
    if (trimmed === '') {
      kept.set(item.id, '')
      continue
    }

    const normalized = normalizeQuickOpenShortcut(trimmed)
    if (normalized === null) {
      kept.set(item.id, null)
      continue
    }
    kept.set(item.id, trimmed)
    reserved.add(shortcutBindingId(trimmed))
  }

  const result = createDefaultQuickOpenConfig()
  for (const item of QUICK_OPEN_SHORTCUTS) {
    const chosen = kept.get(item.id)
    if (chosen !== null && chosen !== undefined) {
      result[item.id].shortcut = chosen
    } else {
      const defBind = shortcutBindingId(defaults[item.id].shortcut)
      if (!reserved.has(defBind)) {
        result[item.id].shortcut = defaults[item.id].shortcut
        reserved.add(defBind)
      } else {
        result[item.id].shortcut = ''
      }
    }

    const jsonEntry = storedPayload?.items?.[item.id]
    if (migratedV5 && typeof jsonEntry?.floating === 'boolean') {
      result[item.id].floating = jsonEntry.floating
    } else {
      result[item.id].floating = item.defaultFloating
    }
  }

  return result
}

export function writeQuickOpenConfig(
  config: QuickOpenShortcutConfig,
  storage: Storage | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
): void {
  const payload: PersistedQuickOpenPayload = {
    version: QUICK_OPEN_CONFIG_VERSION,
    items: cloneQuickOpenConfig(config),
  }
  safeSetItem(storage, QUICK_OPEN_CONFIG_STORAGE_KEY, JSON.stringify(payload))
  safeSetItem(storage, QUICK_OPEN_MIGRATION_KEY, '1')
  for (const item of QUICK_OPEN_SHORTCUTS) {
    safeSetItem(storage, item.storageKey, config[item.id].shortcut)
  }
}

export function readQuickOpenFloating(
  id: QuickOpenShortcutId,
  storage: Storage | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
): boolean {
  return readQuickOpenConfig(storage)[id].floating
}

export function buildQuickOpenItemStates(
  config: QuickOpenShortcutConfig,
  errors: Partial<Record<QuickOpenShortcutId, string>> = {},
): QuickOpenShortcutItemState[] {
  return QUICK_OPEN_SHORTCUTS.map((def) => ({
    ...def,
    shortcut: config[def.id].shortcut,
    floating: config[def.id].floating,
    ...(errors[def.id] ? { error: errors[def.id] } : {}),
  }))
}

export function notifyQuickOpenShortcutsChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(QUICK_OPEN_CHANGED_EVENT))
  }
}
