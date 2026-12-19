import { computed, inject, onBeforeUnmount, provide, ref, watch, type InjectionKey } from 'vue'
import { useSessionStore } from '@/stores/session'
import { useDataStore } from '@/stores/data'
import { useUiStore } from '@/stores/ui'
import { desktopHost } from '@/utils/desktopHost'
import { playNotificationSound } from '@/utils/notificationSound'
import { toast, dismissToast } from './toast'

type Items = Record<string, number>
type Change = { key: string; expected: number; at: number; title: string; child: boolean }
const alarms: InjectionKey<ReturnType<typeof createAlarms>> = Symbol('taskAlarms')
export const useTaskAlarms = () => inject(alarms, null)
export function provideTaskAlarms() {
  const host = createAlarms()
  provide(alarms, host)
  return host
}
export const alarmKey = (taskId: string, subId?: string | null) => JSON.stringify([taskId, subId || null])
export function localMinute(time: number) {
  const date = new Date(time)
  return new Date(time - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}

function browserItems(scope: string): Items {
  const items = JSON.parse(localStorage.getItem(scope) ?? '{}')
  if (!items || Array.isArray(items) || typeof items !== 'object' ||
      Object.entries(items).some(([key, at]) => {
        const pair = JSON.parse(key)
        return !Array.isArray(pair) || typeof pair[0] !== 'string' ||
          (pair[1] !== null && typeof pair[1] !== 'string') || !Number.isSafeInteger(at) || Number(at) < 1 || Number(at) > 8640000000000000
      })) throw Error('本机闹钟读取失败')
  return items
}

function createAlarms() {
  const session = useSessionStore(), data = useDataStore(), ui = useUiStore()
  const native = desktopHost()?.taskAlarm
  const scope = computed(() => session.account?.accountId && session.userId
    ? 'wao-alarms:' + JSON.stringify([session.account.accountId, session.userId]) : '')
  const items = ref<Items>({})
  // Older PC builds stored reminders in the webview. Keep delivering these
  // in-app until the user explicitly replaces or removes them.
  let legacy: Items = {}
  const editor = ref<{ key: string; expected: number; value: string }>()
  const error = ref(''), busy = ref(false), ready = ref(false)
  const drafts = new Map<string, { expected: number; value: string }>()
  const notices = new Set<number>()
  let generation = 0
  let queue = Promise.resolve()
  function target(key: string) {
    const [taskId, subId] = JSON.parse(key) as [string, string | null]
    const task = data.taskById(taskId)
    const sub = subId ? data.subById(taskId, subId) : undefined
    const closed = !task || task.status === '已完成' || task.status === '已放弃' ||
      (!!subId && (!sub || sub.done || sub.status === '已放弃'))
    return { taskId, subId, closed, title: subId ? sub?.text : task?.title }
  }
  function update(change?: Change) {
    const epoch = generation, storage = scope.value
    const operation = queue.then(async () => {
      if (!storage || epoch !== generation) return false
      if (native) {
        const prior = browserItems(storage)
        const replacing = change && legacy[change.key] !== undefined
        if (replacing && prior[change.key] !== change.expected) throw Error('闹钟已变化，请重新打开后确认')
        const result = await native(session.account!.accountId, session.userId,
          replacing ? { ...change, expected: 0 } : change)
        if (epoch !== generation) return false
        if (result.items) {
          const keys = Object.keys(prior)
          for (const key of keys) {
            if (result.items[key] || (replacing && change.key === key && !result.error)) delete prior[key]
          }
          if (keys.length !== Object.keys(prior).length) localStorage.setItem(storage, JSON.stringify(prior))
          legacy = prior
          items.value = { ...prior, ...result.items }
        }
        if (result.error) throw Error(result.error)
      } else {
        const apply = () => {
          if (epoch !== generation) return false
          const next = browserItems(storage)
          if (change) {
            if ((next[change.key] || 0) !== change.expected) {
              items.value = next
              throw Error('闹钟已变化，请重新打开后确认')
            }
            if (change.at) next[change.key] = change.at
            else delete next[change.key]
            localStorage.setItem(storage, JSON.stringify(next))
          }
          items.value = next
          return true
        }
        return navigator.locks ? navigator.locks.request(storage, apply) : apply()
      }
      return true
    })
    queue = operation.then(() => {}, () => {})
    return operation
  }
  async function refresh() {
    const epoch = generation
    try {
      if (await update()) {
        if (!ready.value && editor.value) {
          const edit = editor.value
          edit.expected = items.value[edit.key] || 0
          if (edit.expected) edit.value = localMinute(edit.expected)
        }
        ready.value = true
        error.value = ''
      }
    } catch {
      if (epoch === generation) { ready.value = false; error.value = '读取闹钟失败，请重试' }
    }
  }
  function reset() {
    generation++
    editor.value = undefined
    legacy = {}
    items.value = {}
    busy.value = ready.value = false
    error.value = ''
    drafts.clear()
    notices.forEach(dismissToast)
    notices.clear()
  }
  watch(scope, () => { reset(); if (scope.value) void refresh() }, { immediate: true, flush: 'sync' })
  function show(key: string) {
    error.value = ''
    const expected = items.value[key] || 0
    const draft = drafts.get(key)
    editor.value = { key, expected, value: draft && draft.expected === expected ? draft.value :
      localMinute(expected || Date.now() + 10 * 60000) }
    if (!ready.value) void refresh()
  }
  function close() {
    if (busy.value) return
    if (editor.value && error.value) drafts.set(editor.value.key, { ...editor.value })
    editor.value = undefined
  }
  async function scheduleFromTask(taskId: string, subId: string | null, alarmAt: string) {
    const key = alarmKey(taskId, subId)
    const { title, closed } = target(key)
    const at = Date.parse(alarmAt + ':00+08:00')
    if (!Number.isFinite(at) || at <= Date.now()) throw Error('提醒时间无效或已过')
    if (closed) throw Error('任务已结束或尚未加载')
    if (items.value[key] === at) return
    if (items.value[key]) throw Error('已保留原闹钟，请在任务中手动调整')
    if (!await update({ key, expected: 0, at, child: !!subId, title: (title || '未命名任务').slice(0, 240) })) {
      throw Error('账号已切换，未设置闹钟')
    }
  }

  async function save(remove = false) {
    const edit = editor.value
    if (!edit || busy.value || !ready.value) return
    const at = remove ? 0 : Date.parse(edit.value)
    const { title, subId, closed } = target(edit.key)
    if (!remove && closed) { error.value = '任务已结束或不存在'; return }
    if (!remove && (!Number.isFinite(at) || at <= Date.now() || localMinute(at) !== edit.value)) {
      error.value = '请选择未来的有效时间'
      return
    }
    busy.value = true
    error.value = ''
    try {
      if (!await update({ key: edit.key, expected: edit.expected, at, child: !!subId,
        title: (title || '未命名任务').slice(0, 240) })) return
      drafts.delete(edit.key)
      editor.value = undefined
      toast(remove ? '已取消闹钟' : '已设置闹钟 · ' + localMinute(at).replace('T', ' '), 'ri-alarm-line')
    } catch (e) {
      if (editor.value === edit) error.value = e instanceof Error ? e.message : '闹钟保存失败，请重试'
    } finally { if (editor.value === edit || !editor.value) busy.value = false }
  }

  // Only prune after the full task list arrives. Offline previews can omit entire tasks.
  const pending = computed(() => data.loadStates.tasks === 'loaded'
    ? Object.entries(items.value).map(([key, at]) => ({ key, at, ...target(key) })) : [])
  let timer: number | undefined
  const removing = new Set<string>()
  function check() {
    clearTimeout(timer)
    const now = Date.now()
    let next = Infinity
    for (const item of pending.value) {
      const { key, at, closed, taskId, subId, title } = item
      if (!closed && at > now) { next = Math.min(next, at); continue }
      const systemAlarm = native && legacy[key] === undefined
      if (systemAlarm && at <= now) {
        // The OS delivers independently, even while the app is quit.
        delete items.value[key]
        continue
      }
      const token = JSON.stringify([generation, key, at])
      if (removing.has(token)) continue
      removing.add(token)
      void update({ key, at: 0, expected: at, title: '', child: !!subId }).then(done => {
        if (done && !closed && !systemAlarm && !target(key).closed) {
          void playNotificationSound()
          notices.add(toast('闹钟 · ' + title, 'ri-alarm-line', {
            duration: 0, action: { label: '打开任务', run: () => ui.openTask(taskId, subId ?? undefined) },
          }))
        }
      }).catch(() => {
        if (items.value[key] === at) {
          clearTimeout(timer)
          timer = window.setTimeout(check, 30000)
        }
      }).finally(() => removing.delete(token))
    }
    if (next < Infinity) timer = window.setTimeout(check, Math.min(next - now, 2147483647))
  }
  watch(pending, check)
  function storageChanged(e: StorageEvent) { if (e.key === scope.value) void refresh() }
  if (!native) window.addEventListener('storage', storageChanged)
  window.addEventListener('focus', check)
  onBeforeUnmount(() => {
    reset()
    clearTimeout(timer)
    window.removeEventListener('storage', storageChanged)
    window.removeEventListener('focus', check)
  })
  return { items, editor, busy, ready, error, native: !!native, target, show, close, save, refresh, scheduleFromTask }
}
