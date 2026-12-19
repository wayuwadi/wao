import { computed, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'
import {
  changeAgenda,
  fetchAgenda,
  fetchFeed,
  providers,
  type AgendaEntry,
  type AgendaFeed,
  type AgendaItem,
  type Mutation,
  type Provider,
} from '@/api/agenda'
import { atMinute, mergeFeeds, type ExternalMeeting } from '@/utils/agenda'
import type { CalendarRange } from '@/utils/calendarRange'
import { createVisibilityPoller } from '@/composables/visibilityPolling'
import { desktopHost } from '@/utils/desktopHost'

interface LocalAgendaRecord {
  id: string
  revision: number
  entry: AgendaEntry
  excluded?: string[]
}

function localStorageKey(owner: string) {
  return `wao:agenda-local:v1:${owner}`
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
  } catch { /* ignore storage quota error */ }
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
  return Math.round((Date.parse(`${toDay}T00:00:00Z`) - Date.parse(`${fromDay}T00:00:00Z`)) / 86400000)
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
        out.push({ id: rec.id, revision: rec.revision, occurrence: startDay, part: 0, entry: { ...rec.entry } })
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

export function useAgenda(owner: Ref<string>, range: Ref<CalendarRange>) {
  const items = ref<AgendaItem[]>([])
  const error = ref(''),
    loading = ref(false),
    feedback = ref(''),
    saving = ref(false)
  const unavailable = ref(false)
  const feedsLoading = ref(false)
  const feeds = ref<Partial<Record<Provider, AgendaFeed>>>({})
  const feedErrors = ref<Partial<Record<Provider, string>>>({})
  const editing = ref<AgendaItem>(),
    undo = ref<Mutation>()
  const manageFeeds = ref(false),
    preview = ref<ExternalMeeting>()
  let localUndoSnapshot: LocalAgendaRecord[] | null = null
  const meetings = computed(() => mergeFeeds(Object.values(feeds.value)))
  const incomplete = computed(
    () =>
      !!error.value ||
      !!Object.keys(feedErrors.value).length ||
      Object.values(feeds.value).some((f) => !!f?.error),
  )
  let version = 0,
    feedVersion = 0,
    epoch = 0
  let feedbackTimer: ReturnType<typeof setTimeout> | undefined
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
    if (!owner.value) return
    loading.value = true
    try {
      const next = await fetchAgenda(range.value)
      if (token === version) {
        items.value = next
        error.value = ''
        if (unavailable.value) {
          unavailable.value = false
          void refreshFeeds()
        }
      }
    } catch (ex) {
      if (token === version) {
        const is404 = (ex as { status?: number })?.status === 404
        unavailable.value = is404 && !items.value.some((i) => i.revision > 0 && !readLocalRecords(owner.value).some((r) => r.id === i.id))
        if (unavailable.value) {
          items.value = expandLocalAgenda(readLocalRecords(owner.value), range.value)
          feedErrors.value = {}
          error.value = ''
        } else {
          error.value = '个人日程读取失败，忙闲信息不完整'
        }
      }
    } finally {
      if (token === version) loading.value = false
    }
  }
  async function refreshFeeds() {
    const token = ++feedVersion
    if (!owner.value || unavailable.value) return
    feedsLoading.value = true
    await Promise.all(
      (Object.keys(providers) as Provider[]).map(async (provider) => {
        try {
          const feed = await fetchFeed(provider, range.value)
          if (token !== feedVersion) return
          if (feed) feeds.value[provider] = feed
          else delete feeds.value[provider]
          delete feedErrors.value[provider]
        } catch {
          if (token === feedVersion) feedErrors.value[provider] = '读取失败，请重试'
        }
      }),
    )
    if (token === feedVersion) feedsLoading.value = false
  }
  function updateFeed(provider: Provider, snapshot: AgendaFeed | null) {
    ++feedVersion
    delete feedErrors.value[provider]
    if (snapshot) feeds.value[provider] = snapshot
    else delete feeds.value[provider]
    preview.value = undefined
    void refreshFeeds()
  }
  const localPoll = createVisibilityPoller(refresh, () => 60000)
  const feedPoll = createVisibilityPoller(refreshFeeds, () => 900000)
  watch(
    owner,
    () => {
      epoch++
      version++
      feedVersion++
      unavailable.value = false
      localUndoSnapshot = null
      items.value = []
      feeds.value = {}
      feedErrors.value = {}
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
    },
    { flush: 'sync' },
  )
  watch(
    [owner, () => range.value.from, () => range.value.to],
    () => {
      items.value = unavailable.value ? expandLocalAgenda(readLocalRecords(owner.value), range.value) : []
      error.value = ''
      loading.value = false
      feeds.value = {}
      feedErrors.value = {}
      void refresh()
      void refreshFeeds()
    },
    { immediate: true },
  )
  const onDesktopDataChanged = () => {
    void refresh()
  }
  onMounted(() => {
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
    clearFeedbackTimer()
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
        } else if (existing.entry.repeat !== 'NONE' && change.future && change.occurrence > existing.entry.start.slice(0, 10)) {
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
    updateFeed,
    mutate,
    rollback,
  }
}
