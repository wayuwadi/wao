import { computed, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'
import {
  allProviders,
  changeAgenda,
  createFeed,
  defaultFeedColor,
  deleteFeed,
  fetchAgenda,
  fetchFeed,
  fetchFeeds,
  providers,
  updateFeed as updateFeedApi,
  uploadFeedSnapshot,
  type AgendaEntry,
  type AgendaFeed,
  type AgendaItem,
  type CreateFeedPayload,
  type LegacyAgendaFeed,
  type Meeting,
  type Mutation,
  type Provider,
  type SnapshotEventPayload,
  type UpdateFeedPayload,
} from '@/api/agenda'
import { atMinute, mergeFeeds, type ExternalMeeting } from '@/utils/agenda'
import type { CalendarRange } from '@/utils/calendarRange'
import { createVisibilityPoller } from '@/composables/visibilityPolling'
import {
  desktopHost,
  type MacCalendarAuthStatus,
  type MacSystemCalendar,
  type MacSystemCalendarEvent,
} from '@/utils/desktopHost'

interface LocalAgendaRecord {
  id: string
  revision: number
  entry: AgendaEntry
  excluded?: string[]
}

export interface MacCalendarSelection {
  calendarId: string
  name: string
  color: string
  accountName: string
  enabled: boolean
  hideTitle: boolean
  remoteFeedId?: string
}

export type FeedErrorKind = 'unsupported' | 'offline' | 'timeout' | 'auth' | 'server' | 'error'

function localStorageKey(owner: string) {
  return `wao:agenda-local:v1:${owner}`
}

function macSelectionStorageKey(owner: string) {
  return `wao:mac-calendar-selections:v1:${owner}`
}

function readLocalRecords(owner: string): LocalAgendaRecord[] {
  if (!owner) return []
  try {
    const raw = JSON.parse(localStorage.getItem(localStorageKey(owner)) || '[]')
    return Array.isArray(raw) ? raw.filter((r) => r?.id && r?.entry?.start && r?.entry?.end) : []
  } catch {
    return []
  }
}

function writeLocalRecords(owner: string, records: LocalAgendaRecord[]) {
  if (!owner) return
  try {
    localStorage.setItem(localStorageKey(owner), JSON.stringify(records))
  } catch {
    /* ignore storage quota error */
  }
}

export function readMacSelections(owner: string): MacCalendarSelection[] {
  if (!owner) return []
  try {
    const raw = JSON.parse(localStorage.getItem(macSelectionStorageKey(owner)) || '[]')
    if (!Array.isArray(raw)) return []
    return raw
      .filter((r) => r && typeof r.calendarId === 'string' && r.calendarId.trim())
      .map((r) => ({
        calendarId: String(r.calendarId),
        name: typeof r.name === 'string' && r.name.trim() ? r.name.trim() : 'Mac 系统日历',
        color: typeof r.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(r.color) ? r.color : '#0E8A78',
        accountName: typeof r.accountName === 'string' ? r.accountName : '',
        enabled: r.enabled !== false,
        hideTitle: Boolean(r.hideTitle),
        remoteFeedId: typeof r.remoteFeedId === 'string' && r.remoteFeedId ? r.remoteFeedId : undefined,
      }))
  } catch {
    return []
  }
}

function writeMacSelections(owner: string, selections: MacCalendarSelection[]) {
  if (!owner) return
  try {
    localStorage.setItem(macSelectionStorageKey(owner), JSON.stringify(selections))
  } catch {
    /* ignore storage quota error */
  }
}

function addDaysIso(day: string, offset: number): string {
  const [y, m, d] = day.split('-').map(Number)
  const dt = new Date(Date.UTC(y || 2026, (m || 1) - 1, (d || 1) + offset))
  return dt.toISOString().slice(0, 10)
}

function shiftIsoDateTime(iso: string, dayOffset: number): string {
  const day = iso.slice(0, 10)
  const time = iso.slice(10)
  return addDaysIso(day, dayOffset) + time
}

function dayDiff(fromDay: string, toDay: string): number {
  return Math.round(
    (Date.parse(`${toDay}T00:00:00Z`) - Date.parse(`${fromDay}T00:00:00Z`)) / 86400000,
  )
}

function todayIso(): string {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function expandLocalAgenda(records: LocalAgendaRecord[], range: CalendarRange): AgendaItem[] {
  const out: AgendaItem[] = []
  for (const rec of records) {
    const startDay = rec.entry.start.slice(0, 10)
    const endDay = rec.entry.end.slice(0, 10)
    const spanDays = Math.max(0, dayDiff(startDay, endDay))
    const excluded = new Set(rec.excluded ?? [])
    if (rec.entry.repeat === 'NONE') {
      if (endDay >= range.from && startDay <= range.to && !excluded.has(startDay)) {
        out.push({
          id: rec.id,
          revision: rec.revision,
          occurrence: startDay,
          part: 0,
          entry: { ...rec.entry },
        })
      }
      continue
    }
    const maxDay = rec.entry.until && rec.entry.until < range.to ? rec.entry.until : range.to
    const firstCandidate = addDaysIso(range.from, -spanDays)
    let cursor = firstCandidate > startDay ? firstCandidate : startDay
    const startDow = new Date(`${startDay}T00:00:00Z`).getUTCDay()
    let guard = 0
    while (cursor <= maxDay && guard++ < 400) {
      const dow = new Date(`${cursor}T00:00:00Z`).getUTCDay()
      const matches =
        rec.entry.repeat === 'DAILY' ||
        (rec.entry.repeat === 'WORKDAY' && dow >= 1 && dow <= 5) ||
        (rec.entry.repeat === 'WEEKLY' && dow === startDow)
      if (matches && !excluded.has(cursor)) {
        const delta = dayDiff(startDay, cursor)
        out.push({
          id: rec.id,
          revision: rec.revision,
          occurrence: cursor,
          part: 0,
          entry: {
            ...rec.entry,
            start: shiftIsoDateTime(rec.entry.start, delta),
            end: shiftIsoDateTime(rec.entry.end, delta),
          },
        })
      }
      cursor = addDaysIso(cursor, 1)
    }
  }
  return out
}

export function extractHttpStatus(err: unknown): number | undefined {
  const e = err as { status?: number; response?: { status?: number } } | undefined
  return e?.response?.status ?? e?.status
}

export function classifyFeedError(err: unknown): { kind: FeedErrorKind; message: string } {
  const status = extractHttpStatus(err)
  if (status === 404) {
    return { kind: 'unsupported', message: '' }
  }
  const code = (err as { code?: string } | undefined)?.code
  const rawMessage = err instanceof Error ? err.message : ''
  if (
    code === 'OFFLINE_UNCACHED' ||
    (typeof navigator !== 'undefined' && !navigator.onLine) ||
    rawMessage.includes('离线')
  ) {
    return { kind: 'offline', message: '当前离线，云端外部日程尚未缓存到本地' }
  }
  if (code === 'ECONNABORTED' || code === 'ETIMEDOUT' || /timeout|超时/i.test(rawMessage)) {
    return { kind: 'timeout', message: '外部日程读取超时，请检查网络后重试' }
  }
  if (status === 401 || status === 403) {
    return { kind: 'auth', message: '登录态已失效，请重新登录后刷新' }
  }
  if (status && status >= 500) {
    return { kind: 'server', message: '服务端暂不可用，请稍后重试' }
  }
  return {
    kind: 'error',
    message: rawMessage.trim() || '外部日程加载失败，请稍后重试',
  }
}

function legacyToFeed(feed: LegacyAgendaFeed): AgendaFeed {
  return {
    id: `legacy:${feed.provider}`,
    provider: feed.provider,
    sourceType: feed.file ? 'ICS_FILE' : 'ICS_URL',
    name: allProviders[feed.provider],
    color: defaultFeedColor(feed.provider),
    externalKey: null,
    accountName: '',
    enabled: true,
    sortOrder: 0,
    hideTitle: false,
    revision: feed.revision,
    file: feed.file,
    syncedAt: feed.syncedAt,
    events: feed.events,
    error: feed.error,
  }
}

function maskedTitle(busy: 'BUSY' | 'FREE' | 'UNKNOWN'): string {
  if (busy === 'FREE') return '空闲'
  if (busy === 'BUSY') return '忙碌'
  return '已有日程'
}

function toMeetingFromSystemEvent(ev: MacSystemCalendarEvent, hideTitle: boolean): Meeting {
  return {
    key: `${ev.calendarId}:${ev.uid}:${ev.start}`,
    title: hideTitle ? maskedTitle(ev.busy) : ev.title || '外部日程',
    start: ev.start,
    end: ev.end,
    allDay: ev.allDay,
    location: hideTitle ? '' : ev.location || '',
    url: hideTitle ? null : ev.url || null,
    busy: ev.busy,
  }
}

function toSnapshotPayloadFromSystemEvent(
  ev: MacSystemCalendarEvent,
  hideTitle: boolean,
): SnapshotEventPayload {
  const m = toMeetingFromSystemEvent(ev, hideTitle)
  return {
    uid: ev.uid,
    key: m.key,
    title: m.title,
    start: m.start,
    end: m.end,
    allDay: m.allDay,
    location: m.location,
    url: m.url,
    busy: m.busy,
  }
}

export function useAgenda(owner: Ref<string>, range: Ref<CalendarRange>) {
  const items = ref<AgendaItem[]>([])
  const error = ref(''),
    loading = ref(false),
    feedback = ref(''),
    saving = ref(false)
  const unavailable = ref(false)
  const feedsLoading = ref(false)
  const remoteFeeds = ref<AgendaFeed[]>([])
  const localMacFeeds = ref<AgendaFeed[]>([])
  const feedErrors = ref<Record<string, string>>({})
  const feedsNotice = ref('')
  const serverFeedsUnsupported = ref(false)
  const legacyFeedsOnly = ref(false)

  // Mac EventKit 状态
  const hasMacCalendar = computed(() => Boolean(desktopHost()?.macCalendar))
  const macAuthStatus = ref<MacCalendarAuthStatus>('not_determined')
  const macCalendars = ref<MacSystemCalendar[]>([])
  const macSelections = ref<MacCalendarSelection[]>([])
  const macSyncing = ref(false)
  const macSyncStatus = ref<'idle' | 'local-only' | 'synced' | 'error'>('idle')
  const macError = ref('')

  const editing = ref<AgendaItem>(),
    undo = ref<Mutation>()
  const manageFeeds = ref(false),
    preview = ref<ExternalMeeting>()
  let localUndoSnapshot: LocalAgendaRecord[] | null = null

  // 合并本地 EventKit 日历与服务端多来源（本机勾选的 EventKit 优先渲染实时数据）
  const feeds = computed<AgendaFeed[]>(() => {
    const localByExternalKey = new Map<string, AgendaFeed>()
    for (const lf of localMacFeeds.value) {
      if (lf.externalKey) localByExternalKey.set(lf.externalKey, lf)
    }
    const result: AgendaFeed[] = []
    const usedLocalKeys = new Set<string>()
    for (const rf of remoteFeeds.value) {
      if (rf.sourceType === 'MAC_EVENTKIT' && rf.externalKey && localByExternalKey.has(rf.externalKey)) {
        const localFeed = localByExternalKey.get(rf.externalKey)!
        usedLocalKeys.add(rf.externalKey)
        result.push({
          ...localFeed,
          id: rf.id,
          revision: rf.revision,
          syncedAt: localFeed.syncedAt || rf.syncedAt,
          localOnly: false,
        })
      } else {
        result.push(rf)
      }
    }
    for (const lf of localMacFeeds.value) {
      if (lf.externalKey && usedLocalKeys.has(lf.externalKey)) continue
      result.push(lf)
    }
    return result
  })

  const meetings = computed(() => mergeFeeds(feeds.value))
  const hasFeedError = computed(
    () =>
      Object.keys(feedErrors.value).length > 0 ||
      feeds.value.some((f) => f.enabled && !!f.error),
  )
  const incomplete = computed(() => !!error.value || hasFeedError.value)

  let version = 0,
    feedVersion = 0,
    macVersion = 0,
    epoch = 0
  let feedbackTimer: ReturnType<typeof setTimeout> | undefined
  let stopMacListener: (() => void) | undefined

  function clearFeedbackTimer() {
    if (feedbackTimer) {
      clearTimeout(feedbackTimer)
      feedbackTimer = undefined
    }
  }
  function setTransientFeedback(message: string) {
    clearFeedbackTimer()
    feedback.value = message
    feedbackTimer = setTimeout(() => {
      if (feedback.value === message) feedback.value = ''
      feedbackTimer = undefined
    }, 2300)
  }

  async function refresh() {
    const token = ++version
    const ctx = epoch
    if (!owner.value) return
    loading.value = true
    try {
      const next = await fetchAgenda(range.value)
      if (token === version && ctx === epoch) {
        items.value = next
        error.value = ''
        if (unavailable.value) {
          unavailable.value = false
          serverFeedsUnsupported.value = false
          legacyFeedsOnly.value = false
          void refreshFeeds()
        }
      }
    } catch (ex) {
      if (token === version && ctx === epoch) {
        const is404 = extractHttpStatus(ex) === 404
        unavailable.value =
          is404 &&
          !items.value.some(
            (i) => i.revision > 0 && !readLocalRecords(owner.value).some((r) => r.id === i.id),
          )
        if (unavailable.value) {
          items.value = expandLocalAgenda(readLocalRecords(owner.value), range.value)
          // 防止在途的 refreshFeeds 竞态写脏错误
          ++feedVersion
          feedsLoading.value = false
          serverFeedsUnsupported.value = true
          feedErrors.value = {}
          feedsNotice.value = ''
          error.value = ''
        } else {
          const classified = classifyFeedError(ex)
          error.value =
            classified.kind === 'offline'
              ? '当前离线，个人日程可能不完整'
              : '个人日程读取失败，忙闲信息不完整'
        }
      }
    } finally {
      if (token === version && ctx === epoch) loading.value = false
    }
  }

  async function refreshLegacyFeedsFallback(token: number, ctx: number) {
    const collected: AgendaFeed[] = []
    let sawRealError = false
    await Promise.all(
      (Object.keys(providers) as Provider[]).map(async (provider) => {
        try {
          const feed = await fetchFeed(provider, range.value)
          if (token !== feedVersion || ctx !== epoch) return
          if (feed) collected.push(legacyToFeed(feed))
        } catch (ex) {
          if (token !== feedVersion || ctx !== epoch) return
          const classified = classifyFeedError(ex)
          if (classified.kind === 'unsupported') return
          if (classified.kind === 'offline') {
            feedsNotice.value = classified.message
            return
          }
          sawRealError = true
          feedErrors.value[provider] = classified.message
        }
      }),
    )
    if (token !== feedVersion || ctx !== epoch) return
    remoteFeeds.value = collected
    if (!sawRealError) {
      legacyFeedsOnly.value = true
    }
  }

  async function refreshFeeds() {
    const token = ++feedVersion
    const ctx = epoch
    if (!owner.value) return
    // 同时刷新本机 Mac EventKit 日历
    if (desktopHost()?.macCalendar) {
      void refreshMacCalendarEvents(false)
    }
    if (unavailable.value) {
      serverFeedsUnsupported.value = true
      feedErrors.value = {}
      feedsNotice.value = ''
      return
    }
    feedsLoading.value = true
    feedsNotice.value = ''
    try {
      const list = await fetchFeeds(range.value)
      if (token !== feedVersion || ctx !== epoch) return
      remoteFeeds.value = Array.isArray(list) ? list : []
      feedErrors.value = {}
      feedsNotice.value = ''
      serverFeedsUnsupported.value = false
      legacyFeedsOnly.value = false
    } catch (ex) {
      if (token !== feedVersion || ctx !== epoch) return
      const classified = classifyFeedError(ex)
      if (classified.kind === 'unsupported') {
        // 线上服务端尚未升级多来源接口：静默降级，不弹红字！
        serverFeedsUnsupported.value = true
        feedErrors.value = {}
        feedsNotice.value = ''
        if (!unavailable.value) {
          await refreshLegacyFeedsFallback(token, ctx)
        }
      } else if (classified.kind === 'offline') {
        feedErrors.value = {}
        feedsNotice.value = classified.message
      } else {
        feedErrors.value = { _global: classified.message }
      }
    } finally {
      if (token === feedVersion && ctx === epoch) feedsLoading.value = false
    }
  }

  // ---- Mac EventKit 本地优先 + 后台尽力多端快照同步 ----

  async function refreshMacAuthAndCalendars() {
    const bridge = desktopHost()?.macCalendar
    if (!bridge || !owner.value) return
    macError.value = ''
    try {
      const auth = await bridge.authStatus()
      macAuthStatus.value = auth.supported ? auth.status : 'unsupported'
      if (auth.supported && auth.status === 'authorized') {
        macCalendars.value = await bridge.listCalendars()
      } else {
        macCalendars.value = []
      }
    } catch (ex) {
      macError.value = ex instanceof Error ? ex.message : '读取系统日历状态失败'
    }
  }

  async function requestMacCalendarPermission() {
    const bridge = desktopHost()?.macCalendar
    if (!bridge) return
    macError.value = ''
    try {
      const auth = await bridge.requestAccess()
      macAuthStatus.value = auth.supported ? auth.status : 'unsupported'
      if (auth.status === 'authorized') {
        macCalendars.value = await bridge.listCalendars()
        await refreshMacCalendarEvents(true)
      }
    } catch (ex) {
      macError.value = ex instanceof Error ? ex.message : '请求系统日历授权失败'
    }
  }

  async function openMacCalendarSystemSettings() {
    const bridge = desktopHost()?.macCalendar
    if (!bridge) return
    try {
      await bridge.openSettings()
    } catch (ex) {
      macError.value = ex instanceof Error ? ex.message : '无法打开系统日历设置'
    }
  }

  async function syncMacSnapshotsToServer(
    selections: MacCalendarSelection[],
    removedRemoteIds: string[] = [],
  ) {
    const bridge = desktopHost()?.macCalendar
    if (!bridge || !owner.value || unavailable.value) {
      macSyncStatus.value = selections.length ? 'local-only' : 'idle'
      return
    }
    const ctx = epoch
    const currentOwner = owner.value

    // 先处理取消勾选来源的远程物理清理
    for (const remoteId of removedRemoteIds) {
      try {
        await deleteFeed(remoteId)
      } catch (ex) {
        if (extractHttpStatus(ex) === 404) {
          serverFeedsUnsupported.value = true
          macSyncStatus.value = selections.length ? 'local-only' : 'idle'
          return
        }
      }
    }

    const enabled = selections.filter((s) => s.enabled)
    if (!enabled.length) {
      macSyncStatus.value = 'idle'
      return
    }
    if (serverFeedsUnsupported.value) {
      macSyncStatus.value = 'local-only'
      return
    }

    try {
      const today = todayIso()
      const windowFrom = addDaysIso(today, -30)
      const windowTo = addDaysIso(today, 90)
      const wideEvents = await bridge.listEvents(
        enabled.map((s) => s.calendarId),
        windowFrom,
        windowTo,
      )
      if (ctx !== epoch) return

      const byCal = new Map<string, MacSystemCalendarEvent[]>()
      for (const ev of wideEvents) {
        const list = byCal.get(ev.calendarId) ?? []
        list.push(ev)
        byCal.set(ev.calendarId, list)
      }

      let updatedSelections = false
      const nextSelections = selections.map((s) => ({ ...s }))
      for (let i = 0; i < nextSelections.length; i++) {
        const sel = nextSelections[i]!
        if (!sel.enabled) continue
        const created = await createFeed(
          {
            provider: 'MAC_EVENTKIT',
            sourceType: 'MAC_EVENTKIT',
            name: sel.name,
            color: sel.color,
            externalKey: sel.calendarId,
            accountName: sel.accountName,
            enabled: sel.enabled,
            sortOrder: i,
            hideTitle: sel.hideTitle,
          },
          range.value,
        )
        if (ctx !== epoch) return
        if (sel.remoteFeedId !== created.id) {
          sel.remoteFeedId = created.id
          updatedSelections = true
        }
        const events = (byCal.get(sel.calendarId) ?? []).map((ev) =>
          toSnapshotPayloadFromSystemEvent(ev, sel.hideTitle),
        )
        await uploadFeedSnapshot(
          created.id,
          { windowFrom, windowTo, events },
          range.value,
        )
        if (ctx !== epoch) return
      }

      if (updatedSelections && owner.value === currentOwner) {
        macSelections.value = nextSelections
        writeMacSelections(currentOwner, nextSelections)
      }
      macSyncStatus.value = 'synced'
      serverFeedsUnsupported.value = false
    } catch (ex) {
      if (ctx !== epoch) return
      const status = extractHttpStatus(ex)
      if (status === 404) {
        // 线上服务端尚未部署新接口：静默降级为本机实时生效，不弹红字
        serverFeedsUnsupported.value = true
        macSyncStatus.value = 'local-only'
      } else {
        macSyncStatus.value = 'local-only'
      }
    }
  }

  async function refreshMacCalendarEvents(pushToServer = false, removedRemoteIds: string[] = []) {
    const bridge = desktopHost()?.macCalendar
    const token = ++macVersion
    const ctx = epoch
    if (!bridge || !owner.value) {
      localMacFeeds.value = []
      return
    }
    const selections = macSelections.value
    if (!selections.length) {
      localMacFeeds.value = []
      if (pushToServer && removedRemoteIds.length) {
        void syncMacSnapshotsToServer([], removedRemoteIds)
      }
      return
    }
    macSyncing.value = true
    macError.value = ''
    try {
      const auth = await bridge.authStatus()
      if (token !== macVersion || ctx !== epoch) return
      macAuthStatus.value = auth.supported ? auth.status : 'unsupported'
      if (!auth.supported || auth.status !== 'authorized') {
        localMacFeeds.value = []
        return
      }
      const enabledIds = selections.filter((s) => s.enabled).map((s) => s.calendarId)
      const rawEvents = enabledIds.length
        ? await bridge.listEvents(enabledIds, range.value.from, range.value.to)
        : []
      if (token !== macVersion || ctx !== epoch) return

      const byCal = new Map<string, MacSystemCalendarEvent[]>()
      for (const ev of rawEvents) {
        const list = byCal.get(ev.calendarId) ?? []
        list.push(ev)
        byCal.set(ev.calendarId, list)
      }
      const nowIso = new Date().toISOString()
      localMacFeeds.value = selections.map((sel, index) => ({
        id: sel.remoteFeedId || `mac-ek:${sel.calendarId}`,
        provider: 'MAC_EVENTKIT',
        sourceType: 'MAC_EVENTKIT',
        name: sel.name,
        color: sel.color,
        externalKey: sel.calendarId,
        accountName: sel.accountName,
        enabled: sel.enabled,
        sortOrder: index,
        hideTitle: sel.hideTitle,
        revision: sel.remoteFeedId ? 'local-synced' : 'local',
        file: false,
        syncedAt: nowIso,
        events: sel.enabled
          ? (byCal.get(sel.calendarId) ?? []).map((ev) =>
              toMeetingFromSystemEvent(ev, sel.hideTitle),
            )
          : [],
        error: null,
        localOnly: serverFeedsUnsupported.value || !sel.remoteFeedId,
      }))

      if (pushToServer) {
        void syncMacSnapshotsToServer(selections, removedRemoteIds)
      } else if (serverFeedsUnsupported.value || unavailable.value) {
        macSyncStatus.value = 'local-only'
      }
    } catch (ex) {
      if (token === macVersion && ctx === epoch) {
        macError.value = ex instanceof Error ? ex.message : '读取系统日历事件失败'
      }
    } finally {
      if (token === macVersion && ctx === epoch) macSyncing.value = false
    }
  }

  async function saveMacSelections(next: MacCalendarSelection[]) {
    if (!owner.value) return
    const prevByCalId = new Map(macSelections.value.map((s) => [s.calendarId, s]))
    const nextIds = new Set(next.map((s) => s.calendarId))
    const removedRemoteIds: string[] = []
    for (const [calId, prev] of prevByCalId) {
      if (!nextIds.has(calId) && prev.remoteFeedId) {
        removedRemoteIds.push(prev.remoteFeedId)
      }
    }
    // 保留已有的 remoteFeedId
    const merged = next.map((item) => ({
      ...item,
      remoteFeedId: item.remoteFeedId || prevByCalId.get(item.calendarId)?.remoteFeedId,
    }))
    macSelections.value = merged
    writeMacSelections(owner.value, merged)
    // 立即本机渲染 + 后台尽力同步远端
    await refreshMacCalendarEvents(true, removedRemoteIds)
  }

  // ---- 多来源 ICS / 通用来源 CRUD ----

  async function addExternalFeed(payload: CreateFeedPayload) {
    const created = await createFeed(payload, range.value)
    remoteFeeds.value = [...remoteFeeds.value.filter((f) => f.id !== created.id), created]
    delete feedErrors.value._global
    return created
  }

  async function editExternalFeed(id: string, payload: UpdateFeedPayload) {
    const updated = await updateFeedApi(id, payload, range.value)
    remoteFeeds.value = remoteFeeds.value.map((f) => (f.id === id ? updated : f))
    delete feedErrors.value[id]
    return updated
  }

  async function removeExternalFeed(id: string, revision?: string) {
    await deleteFeed(id, revision)
    remoteFeeds.value = remoteFeeds.value.filter((f) => f.id !== id)
    delete feedErrors.value[id]
    if (preview.value && preview.value.feedId === id) {
      preview.value = undefined
    }
  }

  const localPoll = createVisibilityPoller(refresh, () => 60000)
  const feedPoll = createVisibilityPoller(refreshFeeds, () => 900000)

  watch(
    owner,
    (nextOwner) => {
      epoch++
      version++
      feedVersion++
      macVersion++
      unavailable.value = false
      serverFeedsUnsupported.value = false
      legacyFeedsOnly.value = false
      localUndoSnapshot = null
      items.value = []
      remoteFeeds.value = []
      localMacFeeds.value = []
      feedErrors.value = {}
      feedsNotice.value = ''
      error.value = ''
      loading.value = false
      feedsLoading.value = false
      saving.value = false
      editing.value = undefined
      undo.value = undefined
      clearFeedbackTimer()
      feedback.value = ''
      preview.value = undefined
      manageFeeds.value = false
      macSelections.value = readMacSelections(nextOwner)
      macCalendars.value = []
      macSyncStatus.value = 'idle'
      macError.value = ''
    },
    { flush: 'sync', immediate: true },
  )

  watch(
    [owner, () => range.value.from, () => range.value.to],
    () => {
      items.value = unavailable.value
        ? expandLocalAgenda(readLocalRecords(owner.value), range.value)
        : []
      error.value = ''
      loading.value = false
      remoteFeeds.value = []
      feedErrors.value = {}
      feedsNotice.value = ''
      void refresh()
      void refreshFeeds()
    },
    { immediate: true },
  )

  const onDesktopDataChanged = () => {
    void refresh()
  }

  onMounted(() => {
    const bridge = desktopHost()?.macCalendar
    if (bridge) {
      void refreshMacAuthAndCalendars().then(() => {
        if (macSelections.value.length) {
          void refreshMacCalendarEvents(true)
        }
      })
      void bridge
        .onChanged(() => {
          void refreshMacAuthAndCalendars()
          void refreshMacCalendarEvents(true)
        })
        .then((unlisten) => {
          stopMacListener = unlisten
        })
        .catch(() => {
          /* ignore listener setup error */
        })
    }
    if (desktopHost()?.localFirst) {
      window.addEventListener('wao-data-changed', onDesktopDataChanged)
      return
    }
    localPoll.start(false)
    feedPoll.start(false)
  })

  onBeforeUnmount(() => {
    epoch++
    version++
    feedVersion++
    macVersion++
    clearFeedbackTimer()
    stopMacListener?.()
    stopMacListener = undefined
    window.removeEventListener('wao-data-changed', onDesktopDataChanged)
    localPoll.stop()
    feedPoll.stop()
  })

  function applyLocalMutation(change: Mutation) {
    const records = readLocalRecords(owner.value)
    if (change.action === 'UNDO') {
      if (localUndoSnapshot) {
        writeLocalRecords(owner.value, localUndoSnapshot)
        localUndoSnapshot = null
      }
      items.value = expandLocalAgenda(readLocalRecords(owner.value), range.value)
      return { id: change.id, revision: change.revision }
    }
    localUndoSnapshot = JSON.parse(JSON.stringify(records)) as LocalAgendaRecord[]
    const idx = records.findIndex((r) => r.id === change.id)
    const existing = idx >= 0 ? records[idx] : undefined
    let nextRevision = (existing?.revision ?? 0) + 1
    if (change.action === 'DELETE') {
      if (existing) {
        if (existing.entry.repeat !== 'NONE' && !change.future) {
          existing.excluded = [...new Set([...(existing.excluded ?? []), change.occurrence])]
          existing.revision = nextRevision
        } else if (
          existing.entry.repeat !== 'NONE' &&
          change.future &&
          change.occurrence > existing.entry.start.slice(0, 10)
        ) {
          existing.entry.until = atMinute(change.occurrence, -1).slice(0, 10)
          existing.revision = nextRevision
        } else {
          records.splice(idx, 1)
        }
      }
    } else if (existing) {
      if (existing.entry.repeat !== 'NONE' && !change.future) {
        existing.excluded = [...new Set([...(existing.excluded ?? []), change.occurrence])]
        existing.revision = nextRevision
        records.push({
          id: crypto.randomUUID(),
          revision: 1,
          entry: { ...change.entry, repeat: 'NONE', until: null },
        })
      } else {
        existing.entry = { ...change.entry }
        existing.revision = nextRevision
        if (change.future) existing.excluded = []
      }
    } else {
      nextRevision = 1
      records.push({ id: change.id, revision: 1, entry: { ...change.entry } })
    }
    writeLocalRecords(owner.value, records)
    items.value = expandLocalAgenda(records, range.value)
    return { id: change.id, revision: nextRevision }
  }

  async function mutate(change: Mutation) {
    const context = epoch
    if (!owner.value || saving.value) throw new Error('请等待当前日程保存完成')
    saving.value = true
    const previousItems = items.value.slice()
    const appliedOptimistic = !unavailable.value && change.action === 'SAVE'
    if (appliedOptimistic) {
      const idx = items.value.findIndex(
        (i) => i.id === change.id && i.occurrence === change.occurrence && i.part === change.part,
      )
      if (idx >= 0) {
        const next = items.value.slice()
        next[idx] = {
          ...next[idx]!,
          occurrence: change.entry.start.slice(0, 10),
          entry: { ...change.entry },
        }
        items.value = next
      }
    }
    try {
      const receipt = unavailable.value ? applyLocalMutation(change) : await changeAgenda(change)
      if (context !== epoch) return
      editing.value = undefined
      undo.value =
        change.action === 'UNDO'
          ? undefined
          : { ...change, ...receipt, changeId: crypto.randomUUID(), action: 'UNDO' }
      setTransientFeedback(
        change.action === 'UNDO'
          ? '已撤销'
          : change.action === 'DELETE'
            ? '已删除日程'
            : '保存成功',
      )
      if (!unavailable.value) await refresh()
    } catch (err) {
      if (context === epoch && appliedOptimistic) {
        items.value = previousItems
      }
      throw err
    } finally {
      if (context === epoch) saving.value = false
    }
  }

  async function rollback() {
    const context = epoch
    if (!undo.value) return
    try {
      await mutate(undo.value)
    } catch (e) {
      if (context === epoch) feedback.value = e instanceof Error ? e.message : '撤销失败'
    }
  }

  return {
    items,
    feeds,
    feedErrors,
    feedsNotice,
    hasFeedError,
    serverFeedsUnsupported,
    legacyFeedsOnly,
    hasMacCalendar,
    macAuthStatus,
    macCalendars,
    macSelections,
    macSyncing,
    macSyncStatus,
    macError,
    meetings,
    loading,
    feedsLoading,
    error,
    feedback,
    saving,
    incomplete,
    unavailable,
    manageFeeds,
    editing,
    preview,
    undo,
    refresh,
    refreshFeeds,
    refreshMacAuthAndCalendars,
    requestMacCalendarPermission,
    openMacCalendarSystemSettings,
    refreshMacCalendarEvents,
    saveMacSelections,
    addExternalFeed,
    editExternalFeed,
    removeExternalFeed,
    mutate,
    rollback,
  }
}
