import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  fetchNotificationCenter,
  markNotificationCenterRead,
  resetNotificationCenterEtag,
  type NotificationCenterSnapshot,
  type NotificationEvent,
} from '@/api/notificationCenter'
import { createVisibilityPoller } from '@/composables/visibilityPolling'
import { hasDesktopToolbar } from '@/utils/desktopToolbar'
import { useSessionStore } from '@/stores/session'
import { useDataStore } from '@/stores/data'
import { useUiStore } from '@/stores/ui'
import { publishNotificationSnapshot, notificationSnapshot } from '@/composables/notificationSnapshot'
import { playNotificationSound } from '@/utils/notificationSound'

export const NOTIFICATION_EVENT_META: Record<
  NotificationEvent['type'],
  { icon: string; label: string }
> = {
  INTERNAL: { icon: 'ri-notification-3-line', label: 'WAO 通知' },
  TASK_CREATED: { icon: 'ri-add-circle-line', label: '新建任务' },
  TASK_COMPLETED: { icon: 'ri-checkbox-circle-line', label: '任务完成' },
  AI_RUN: { icon: 'ri-robot-2-line', label: 'AI 运行' },
  LOGIN: { icon: 'ri-login-circle-line', label: '成员登录' },
}

export function formatNotificationRelativeTime(value: string | null, nowMs = Date.now()): string {
  if (!value) return '尚未记录'
  const time = new Date(value)
  const timestamp = time.getTime()
  if (Number.isNaN(timestamp)) return '时间不可用'
  const diffSec = Math.floor((nowMs - timestamp) / 1000)
  if (diffSec >= 0 && diffSec < 60) return '刚刚'
  if (diffSec >= 60 && diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`
  if (diffSec >= 3600 && diffSec < 86400) {
    const nowDate = new Date(nowMs)
    if (
      nowDate.getFullYear() === time.getFullYear() &&
      nowDate.getMonth() === time.getMonth() &&
      nowDate.getDate() === time.getDate()
    ) {
      return `${Math.floor(diffSec / 3600)} 小时前`
    }
  }
  const nowDate = new Date(nowMs)
  const yesterday = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate() - 1)
  const hhmm = new Intl.DateTimeFormat('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(time)
  if (
    time.getFullYear() === yesterday.getFullYear() &&
    time.getMonth() === yesterday.getMonth() &&
    time.getDate() === yesterday.getDate()
  ) {
    return `昨天 ${hhmm}`
  }
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(time)
}

export function formatNotificationFullTime(value: string | null): string {
  if (!value) return '尚未记录'
  const time = new Date(value)
  if (Number.isNaN(time.getTime())) return '时间不可用'
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(time)
}

export function normalizeNotificationTargetPath(path: string | null): string | null {
  if (!path) return null
  const trimmed = path.trim()
  if (!trimmed) return null
  if (!trimmed.startsWith('/?')) return trimmed
  try {
    const parsed = new URL(trimmed, 'https://wao.local')
    if (
      parsed.pathname !== '/' ||
      parsed.searchParams.get('chat') !== '1' ||
      parsed.searchParams.get('review')
    ) {
      return trimmed
    }
    const room = parsed.searchParams.get('room')?.trim()
    if (!room) return '/communication'
    const next = new URLSearchParams({ room })
    const message = parsed.searchParams.get('message')?.trim()
    if (message && /^[1-9]\d*$/.test(message)) {
      next.set('message', message)
    }
    return `/communication?${next.toString()}`
  } catch {
    return trimmed
  }
}

export function useNotificationCenter(options: { onNavigate?: () => void } = {}) {
  const router = useRouter()
  const route = useRoute()
  const session = useSessionStore()
  const data = useDataStore()
  const ui = useUiStore()

  const snapshot = ref<NotificationCenterSnapshot | null>(null)
  const loading = ref(false)
  const refreshing = ref(false)
  const markingRead = ref(false)
  const loadError = ref('')
  const readError = ref('')
  const localReadIds = ref<Set<string>>(new Set())
  let loadPromise: Promise<boolean> | null = null

  const serverUnreadIds = computed<Set<string>>(() => {
    const snap = snapshot.value
    if (!snap || snap.unreadCount <= 0 || !snap.events.length) return new Set()
    const readAtMs = snap.readAt ? Date.parse(snap.readAt) : Number.NaN
    if (!Number.isNaN(readAtMs)) {
      const byTime = snap.events.filter((event) => {
        const ms = Date.parse(event.occurredAt)
        return !Number.isNaN(ms) && ms > readAtMs
      })
      if (byTime.length > 0) return new Set(byTime.map((event) => event.id))
    }
    return new Set(snap.events.slice(0, snap.unreadCount).map((event) => event.id))
  })

  function isEventUnread(event: NotificationEvent): boolean {
    return serverUnreadIds.value.has(event.id) && !localReadIds.value.has(event.id)
  }

  const unreadEvents = computed(() =>
    (snapshot.value?.events ?? []).filter((event) => isEventUnread(event)),
  )

  const unreadCount = computed(() => {
    const snap = snapshot.value
    if (!snap || snap.unreadCount <= 0) return 0
    if (!snap.events.length) return snap.unreadCount
    let localConsumed = 0
    for (const id of localReadIds.value) {
      if (serverUnreadIds.value.has(id)) localConsumed++
    }
    return Math.max(0, snap.unreadCount - localConsumed)
  })

  const unreadLabel = computed(() => {
    const count = unreadCount.value
    return count > 99 ? '99+' : String(count)
  })

  const hasUnread = computed(() => unreadCount.value > 0)

  async function load(silent = false): Promise<boolean> {
    if (loadPromise) return loadPromise
    if (silent && snapshot.value) refreshing.value = true
    else loading.value = !snapshot.value
    loadError.value = ''
    const member = session.currentUser.id
    loadPromise = fetchNotificationCenter(Boolean(snapshot.value))
      .then((value) => {
        if (session.currentUser.id !== member) return false
        if (value === null) return true
        const previous = snapshot.value
        if (previous) {
          const seen = new Set(previous.events.map((event) => event.id))
          const newest = previous.events[0]?.occurredAt
          if (
            value.events.some(
              (event) =>
                event.id.startsWith('mention-') &&
                event.id.includes('comment:') &&
                !seen.has(event.id) &&
                event.occurredAt &&
                (!newest || event.occurredAt >= newest) &&
                (!value.readAt || event.occurredAt > value.readAt),
            )
          ) {
            if (window.waoDesktop?.notifyCommentMention) {
              void window.waoDesktop.notifyCommentMention().catch(() => {})
            } else {
              void playNotificationSound()
            }
          }
        }
        if (previous && value.readAt !== previous.readAt) {
          localReadIds.value = new Set()
        }
        snapshot.value = value
        publishNotificationSnapshot(member, value)
        return true
      })
      .catch((cause: unknown) => {
        loadError.value = cause instanceof Error ? cause.message : '通知中心读取失败，请重试'
        return false
      })
      .finally(() => {
        loading.value = false
        refreshing.value = false
        loadPromise = null
      })
    return loadPromise
  }

  async function markAllRead(): Promise<boolean> {
    if ((snapshot.value?.unreadCount ?? 0) <= 0 || markingRead.value) return true
    const member = session.currentUser.id
    readError.value = ''
    markingRead.value = true
    try {
      const readAt = await markNotificationCenterRead()
      if (member !== session.currentUser.id) return false
      localReadIds.value = new Set()
      if (snapshot.value) {
        snapshot.value = { ...snapshot.value, unreadCount: 0, readAt }
        publishNotificationSnapshot(member, snapshot.value)
      }
      return true
    } catch (cause) {
      readError.value =
        cause instanceof Error ? cause.message : '已读状态同步失败，请稍后重试'
      return false
    } finally {
      markingRead.value = false
    }
  }

  function markEventRead(event: NotificationEvent) {
    if (!isEventUnread(event)) return
    const next = new Set(localReadIds.value)
    next.add(event.id)
    localReadIds.value = next
    if (unreadCount.value === 0 || unreadEvents.value.length === 0) {
      void markAllRead()
    }
  }

  async function refresh() {
    await load(true)
  }

  async function navigate(path: string | null) {
    const resolvedPath = normalizeNotificationTargetPath(path)
    if (!resolvedPath) return
    const target = router.resolve(resolvedPath)
    const previousPath = route.fullPath
    const identity = `${session.account?.accountId}:${session.currentUser.id}`
    options.onNavigate?.()
    await router.push(resolvedPath)
    // A repeated task link does not change the query, so the layout's query watcher cannot reopen it.
    const id = target.query.task
    if (
      typeof id === 'string' &&
      route.fullPath === previousPath &&
      route.query.task === id &&
      route.query.sub === target.query.sub &&
      identity === `${session.account?.accountId}:${session.currentUser.id}` &&
      data.taskById(id)
    ) {
      ui.openTask(id, typeof target.query.sub === 'string' ? target.query.sub : undefined)
    }
  }

  async function openEvent(event: NotificationEvent) {
    markEventRead(event)
    if (event.targetPath) {
      await navigate(event.targetPath)
    }
  }

  const polling = createVisibilityPoller(
    refresh,
    () => (document.hidden ? 180_000 : 60_000),
    document,
    () => !!window.waoDesktop || hasDesktopToolbar(),
    () => 180_000,
  )

  watch(
    () => session.currentUser.id,
    () => {
      resetNotificationCenterEtag()
      snapshot.value = null
      localReadIds.value = new Set()
      notificationSnapshot.value = null
      loadError.value = ''
      readError.value = ''
    },
  )

  onMounted(() => {
    void load()
    polling.start(false)
  })

  onBeforeUnmount(() => {
    polling.stop()
  })

  return {
    snapshot,
    loading,
    refreshing,
    markingRead,
    loadError,
    readError,
    unreadCount,
    unreadLabel,
    hasUnread,
    unreadEvents,
    isEventUnread,
    load,
    refresh,
    markAllRead,
    markEventRead,
    navigate,
    openEvent,
  }
}
