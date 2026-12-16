import { computed, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'
import {
  changeAgenda,
  fetchAgenda,
  fetchFeed,
  providers,
  type AgendaFeed,
  type AgendaItem,
  type Mutation,
  type Provider,
} from '@/api/agenda'
import { mergeFeeds, type ExternalMeeting } from '@/utils/agenda'
import type { CalendarRange } from '@/utils/calendarRange'
import { createVisibilityPoller } from '@/composables/visibilityPolling'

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
        unavailable.value = (ex as { status?: number })?.status === 404 && !items.value.length
        error.value = '个人日程读取失败，忙闲信息不完整'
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
      items.value = []
      feeds.value = {}
      feedErrors.value = {}
      error.value = ''
      loading.value = false
      feedsLoading.value = false
      saving.value = false
      editing.value = undefined
      undo.value = undefined
      feedback.value = ''
      preview.value = undefined
      manageFeeds.value = false
    },
    { flush: 'sync' },
  )
  watch(
    [owner, () => range.value.from, () => range.value.to],
    () => {
      items.value = []
      error.value = ''
      loading.value = false
      feeds.value = {}
      feedErrors.value = {}
      void refresh()
      void refreshFeeds()
    },
    { immediate: true },
  )
  onMounted(() => {
    localPoll.start(false)
    feedPoll.start(false)
  })
  onBeforeUnmount(() => {
    epoch++
    version++
    feedVersion++
    localPoll.stop()
    feedPoll.stop()
  })

  async function mutate(change: Mutation) {
    const context = epoch
    if (!owner.value || saving.value) throw new Error('请等待当前日程保存完成')
    saving.value = true
    try {
      const receipt = await changeAgenda(change)
      if (context !== epoch) return
      editing.value = undefined
      undo.value =
        change.action === 'UNDO'
          ? undefined
          : { ...change, ...receipt, changeId: crypto.randomUUID(), action: 'UNDO' }
      feedback.value =
        change.action === 'UNDO'
          ? '已撤销'
          : change.action === 'DELETE'
            ? '已删除日程'
            : '日程已保存'
      await refresh()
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
