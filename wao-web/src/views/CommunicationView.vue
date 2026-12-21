<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { isNavigationFailure, NavigationFailureType, useRouter } from 'vue-router'
import { useSessionStore } from '@/stores/session'
import { useDataStore } from '@/stores/data'
import { useConversations, initialRoom } from '@/stores/conversations'
import PresenceBadge from '@/components/chat/PresenceBadge.vue'
import GroupAvatar from '@/components/chat/GroupAvatar.vue'
import ChatAvatarImage from '@/components/chat/ChatAvatarImage.vue'
import {
  avatarUrl,
  filteredRooms,
  configure,
  isTopicRoom,
  organizeRoom,
  createRoom,
  type Room,
  type TopicDetailDto,
  type TopicStatus,
} from '@/api/conversations'
import { contacts as fetchMembers } from '@/api/conversations'
import { createVisibilityPoller } from '@/composables/visibilityPolling'
import { usePageVisibility } from '@/composables/pageVisibility'
import ContextActionMenu from '@/components/ui/ContextActionMenu.vue'
import type { ContextAction } from '@/types/contextAction'
import WaoEmptyState from '@/components/ui/WaoEmptyState.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoActionIcon from '@/components/ui/WaoActionIcon.vue'
import { actionIconArtwork } from '@/config/actionIcons'
import RoomThread from '@/components/chat/RoomThread.vue'
import TopicCreateDialog from '@/components/chat/TopicCreateDialog.vue'
import type { Member } from '@/types'
import '@/styles/communication.css'

const tagArtwork = actionIconArtwork('tag', 'filter-tag')
const groupsArtwork = actionIconArtwork('fold-groups', 'filter-collapse')
const settingsArtwork = actionIconArtwork('settings')
const openTagArtwork = actionIconArtwork('caret-down', 'filter-tag-expanded')
const closedTagArtwork = actionIconArtwork('caret-right', 'filter-tag-collapsed')

const session = useSessionStore(),
  data = useDataStore(),
  store = useConversations(),
  router = useRouter(),
  pageVisible = usePageVisibility()
const me = computed(() => session.userId)
const webPermission = ref(typeof Notification !== 'undefined' ? Notification.permission : undefined)
const browserNotifications =
  !('__TAURI_INTERNALS__' in window) && window.location.protocol !== 'waochat:' && !!webPermission.value
async function enableNotifications() {
  try { webPermission.value = await Notification.requestPermission() } catch { webPermission.value = 'denied' }
}
const detached = computed(() => router.currentRoute.value.name === 'communication-window')
watch(
  () => [detached.value, session.authed] as const,
  ([isDetached, authed]) => {
    if (isDetached && authed) data.apiLive = true
  },
  { immediate: true },
)
watch(
  () => [detached.value, store.unread] as const,
  ([isDetached, count]) => {
    if (isDetached) window.waoChatSetBadge?.(count)
  },
  { immediate: true },
)
const folded = ref(false)
function fold(value: boolean) {
  folded.value = value
  preference('folded', String(value))
}
const active = ref(''),
  list = ref(false),
  creating = ref(false)
const query = ref(''),
  filter = ref('全部'),
  topicStatusFilter = ref<'all' | TopicStatus>('all'),
  topicDialogOpen = ref(false),
  contacts = ref<Member[]>([]),
  selected = ref<string[]>([]),
  title = ref('')
const TOPIC_STATUS_FILTERS: ReadonlyArray<{ id: 'all' | TopicStatus; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'open', label: '进行中' },
  { id: 'needs_user', label: '待确认' },
  { id: 'resolved', label: '已完成' },
]
const TOPIC_STATUS_LABELS: Record<TopicStatus, string> = {
  open: '进行中',
  needs_user: '待确认',
  resolved: '已完成',
}
const groupMode = ref(false), searchingList = ref(false)
const groupsOpen = ref(false), tagsOpen = ref(true)
const shortcuts = [
  ['全部', '消息', actionIconArtwork('chat-inbox', 'filter-messages')],
  ['未读', '未读', actionIconArtwork('chat-unread', 'filter-unread')],
  ['标记', '标记', actionIconArtwork('flag', 'filter-flagged')],
  ['@我', '@我', actionIconArtwork('mention', 'filter-mention')],
] as const
const categories = [
  ['单聊', '单聊', actionIconArtwork('person', 'filter-person')],
  ['群聊', '群组', actionIconArtwork('group', 'filter-group')],
  ['云文档', '云文档', actionIconArtwork('cloud-document', 'filter-documents')],
  ['话题', '话题', actionIconArtwork('thread', 'filter-topic')],
  ['已完成', '已完成', actionIconArtwork('done', 'filter-done')],
] as const
const tags = computed(() => [...new Set(store.state.rooms.map(r => r.label).filter((l): l is string => !!l))])
const filterTitle = computed(() => filter.value.startsWith('tag:') ? filter.value.slice(4)
  : filter.value==='全部' ? '消息' : filter.value==='群聊' ? '群组' : filter.value)
const remoteGroups = new Map<string,'mentions'|'documents'|'topics'>([['@我','mentions'],['云文档','documents'],['话题','topics']])
const matchingIds = ref(new Set<string>()), findingRooms = ref(false)
let filterRequest = 0
const menu = ref<InstanceType<typeof ContextActionMenu>>()
const tagRoom = ref<Room>(), tag = ref('')
const loading = ref(false),
  problem = ref(''),
  nonce = ref(''),
  root = ref<HTMLElement>()
const target = ref('')
const current = computed(() => target.value ? undefined : store.state.rooms.find((r) => r.id === active.value))
const canFoldInbox = computed(() => !detached.value && !!current.value && !creating.value)
const inboxFolded = computed(() => folded.value && canFoldInbox.value && !list.value)
const otherUnreadCount = computed(() =>
  store.visibleRooms.reduce((sum, r) => {
    if (r.id === current.value?.id || r.completed || r.muted) return sum
    return sum + (r.unread > 0 ? r.unread : r.manualUnread ? 1 : 0)
  }, 0),
)
const otherMutedUnread = computed(() =>
  otherUnreadCount.value === 0 &&
  store.visibleRooms.some(
    (r) =>
      r.id !== current.value?.id &&
      !r.completed &&
      r.muted &&
      (r.unread > 0 || !!r.manualUnread),
  ),
)
function targetMessage(roomId: string) {
  const { room, message } = router.currentRoute.value.query
  if (room !== roomId || typeof message !== 'string' || !/^[1-9]\d*$/.test(message)) return undefined
  const seq = Number(message)
  return Number.isSafeInteger(seq) ? seq : undefined
}
const focusMessage = computed(() => targetMessage(active.value))
const people = (id: string) => store.state.people.filter((p) => p.roomId === id)
const directPeer = (r: Room) => people(r.id).find(p => p.memberId !== me.value)
const directAvatar = (r: Room) => {
  const p = r.direct && directPeer(r)
  return p && p.avatarVersion ? store.resolveAvatar(avatarUrl(p.memberId,p.avatarVersion)) : undefined
}
const topicStatusOf = (r: Room): TopicStatus => r.topic?.status ?? (r.completed ? 'resolved' : 'open')
const topicRowSummary = (r: Room): string => {
  const preview = store.roomPreview(r)?.trim() || ''
  const origin = r.topic?.parentRoomTitle?.trim() ? `来自「${r.topic.parentRoomTitle.trim()}」` : ''
  if (origin && preview) return `${origin} · ${preview}`
  if (origin) return `${origin} · 暂无回复`
  return preview || '进入话题继续讨论'
}
const name = (r: Room) =>
  r.direct && !isTopicRoom(r) ? directPeer(r)?.name || '私聊' : r.title
const shown = computed(() =>
  store.visibleRooms.filter((r) => {
    const isTopic = isTopicRoom(r)
    const matchesCompletion =
      filter.value === '话题'
        ? topicStatusFilter.value === 'all'
          ? true
          : topicStatusFilter.value === 'resolved'
            ? topicStatusOf(r) === 'resolved' || Boolean(r.completed)
            : topicStatusFilter.value === 'needs_user'
              ? topicStatusOf(r) === 'needs_user'
              : topicStatusOf(r) === 'open' && !r.completed
        : filter.value === '已完成'
          ? r.completed
          : !r.completed
    if (!matchesCompletion) return false
    const matchesGroup =
      filter.value === '话题'
        ? isTopic || matchingIds.value.has(r.id)
        : remoteGroups.has(filter.value)
          ? matchingIds.value.has(r.id)
          : filter.value.startsWith('tag:')
            ? r.label === filter.value.slice(4)
            : filter.value === '未读'
              ? r.unread || r.manualUnread
              : filter.value === '标记'
                ? r.flagged
                : filter.value === '单聊'
                  ? r.direct && !isTopic
                  : filter.value === '群聊'
                    ? !r.direct && !isTopic
                    : true
    if (!matchesGroup) return false
    return [
      name(r),
      r.preview,
      r.label,
      r.topic?.parentRoomTitle,
      r.topic?.orcaBotName,
      ...people(r.id).map((p) => p.name),
    ]
      .join(' ')
      .toLowerCase()
      .includes(query.value.trim().toLowerCase())
  }),
)
async function updateRoom(fn: () => Promise<void>) {
  try { await fn(); await store.refresh() }
  catch (e) { problem.value = String(e) }
}
async function selectFilter(value: string) {
  const request = ++filterRequest
  const remote = remoteGroups.get(value)
  filter.value = value
  findingRooms.value = !!remote
  problem.value = ''
  if (remote) {
    matchingIds.value = new Set()
    try {
      const ids = await filteredRooms(remote)
      if (request !== filterRequest) return
      matchingIds.value = new Set(ids)
    } catch (e) {
      if (request !== filterRequest) return
      problem.value = String(e)
    } finally { if (request === filterRequest) findingRooms.value = false }
  }
  if (!shown.value.some(r => r.id === active.value)) active.value = shown.value[0]?.id || ''
}
function openGroupOptions(event: MouseEvent) {
  const items: ContextAction[] = [
    { id: 'create', label: '创建群聊', icon: 'ri-group-line', run: () => start([], true) },
    { id: 'create-topic', label: '新建话题', icon: 'ri-hashtag', run: () => { topicDialogOpen.value = true } },
  ]
  if (browserNotifications && webPermission.value === 'default') {
    items.push({ id: 'notifications', label: '开启桌面通知', icon: 'ri-notification-line', run: enableNotifications })
  }
  if (canFoldInbox.value) items.push({ id: 'fold', label: '收起会话列表', icon: 'ri-side-bar-line', run: () => fold(true) })
  void menu.value?.openAt(event, '分组设置', items, event.currentTarget as HTMLElement)
}
function openCreateMenu(event: MouseEvent) {
  if (creating.value) {
    creating.value = false
    return
  }
  const items: ContextAction[] = [
    { id: 'new-chat', label: '发起聊天', icon: 'ri-chat-new-line', run: () => start([], false) },
    { id: 'new-group', label: '创建群聊', icon: 'ri-group-line', run: () => start([], true) },
    { id: 'new-topic', label: '新建话题', icon: 'ri-hashtag', separatorBefore: true, run: () => { topicDialogOpen.value = true } },
  ]
  void menu.value?.openAt(event, '新建', items, event.currentTarget as HTMLElement)
}
async function onTopicCreated(detail: TopicDetailDto) {
  topicDialogOpen.value = false
  if (detail.topic) store.applyTopicMeta(detail.roomId, detail.topic, detail.title)
  await store.refresh()
  if (filter.value !== '话题') filter.value = '全部'
  else topicStatusFilter.value = 'all'
  query.value = ''
  await router.push({
    name: detached.value ? 'communication-window' : 'communication',
    query: { room: detail.roomId },
  })
  open(detail.roomId)
}
function toggleGroups() {
  if (folded.value) fold(false)
  groupsOpen.value = !groupsOpen.value
  preference('groupsOpen', String(groupsOpen.value))
}
async function externalRoom(r: Room) {
  if (window.waoDesktop?.openCommunication) await window.waoDesktop.openCommunication(r.id)
  else window.open(router.resolve({name:'communication-window',query:{room:r.id}}).href,'_blank','noopener,popup,width=1040,height=760')
}
function roomMenu(event: MouseEvent | KeyboardEvent, r: Room) {
  const unread = !!(r.unread || r.manualUnread)
  const items: ContextAction[] = [
    {id:'pin',label:r.pinned?'取消置顶':'置顶',icon:'ri-skip-up-line',run:() => updateRoom(() => configure(r.id,{pinned:!r.pinned}))},
    {id:'unread',label:unread?'标为已读':'标为未读',icon:'ri-chat-unread-line',run:() => unread ? store.markRoomRead(r) : updateRoom(() => organizeRoom(r.id,{unread:true}))},
    {id:'flag',label:r.flagged?'取消标记':'标记',icon:'ri-flag-line',run:() => updateRoom(() => organizeRoom(r.id,{flagged:!r.flagged}))},
    {id:'tag',label:r.label?'编辑标签':'新建标签',icon:'ri-price-tag-3-line',run:() => { tagRoom.value=r; tag.value=r.label || '' }},
    {id:'mute',label:r.muted?'关闭免打扰':'消息免打扰',icon:'ri-notification-off-line',run:() => updateRoom(() => configure(r.id,{muted:!r.muted}))},
    {id:'done',label:r.completed?'恢复会话':'完成',icon:'ri-check-line',run:() => updateRoom(() => organizeRoom(r.id,{completed:!r.completed}))},
    {id:'open',label:'在导航栏打开',icon:'ri-layout-left-line',separatorBefore:true,run:async () => { await router.push({name:'communication',query:{room:r.id}}); open(r.id) }},
    {id:'window',label:'在独立窗口打开',icon:'ri-window-2-line',run:() => externalRoom(r).catch(e => { problem.value=String(e) })},
  ]
  void menu.value?.openAt(event,name(r),items)
}
async function saveTag() {
  if (!tagRoom.value) return
  try { await organizeRoom(tagRoom.value.id,{label:tag.value}); tagRoom.value=undefined; await store.refresh() }
  catch (e) { problem.value=String(e) }
}
function preference(key: string, value?: string) {
  if (!me.value) return null
  try {
    const k = 'wao.im.' + me.value + '.' + key
    if (value !== undefined) localStorage.setItem(k, value)
    return localStorage.getItem(k)
  } catch {
    return null
  }
}
const threadView = ref<InstanceType<typeof RoomThread>>()
function open(id: string, locateMessage = false) {
  const existingThread = active.value === id ? threadView.value : undefined
  if (existingThread && !locateMessage && !list.value && !creating.value) existingThread.openLatest()
  active.value = id
  target.value = ''
  const room = store.state.rooms.find(r => r.id === id)
  if (room && !document.hidden && (room.unread || room.manualUnread) &&
      (!locateMessage || targetMessage(id) === (room.latestUnreadSeq ?? room.lastSeq))) {
    store.markRoomRead(room)
  }
  list.value = false
  creating.value = false
  problem.value = ''
  preference('last', id)
  if (existingThread) void existingThread.focusComposer({ showMessages: true, revealMessage: locateMessage })
}
function openTarget(id: string, repeat = false) {
  const room = store.state.rooms.find(r => r.id === id)
  if (!room) return false
  if (!shown.value.some(r => r.id === id)) {
    ++filterRequest
    findingRooms.value = false
    filter.value = room.completed ? '已完成' : '全部'
    query.value = ''
  }
  const message = targetMessage(id)
  if (repeat && message && active.value === id) threadView.value?.reopenMessage(message)
  open(id, message !== undefined)
  return true
}
watch([
  () => router.currentRoute.value.name,
  () => router.currentRoute.value.query.room,
  () => router.currentRoute.value.query.message,
], ([view, id]) => {
  if (view !== 'communication' && view !== 'communication-window') return
  target.value = typeof id === 'string' ? id : ''
  if (target.value) openTarget(target.value)
}, { immediate: true })
// A notification may repeat the same URL after a manual switch to another room.
const stopRepeatOpen = router.afterEach((to, _from, failure) => {
  if (to.name === (detached.value ? 'communication-window' : 'communication') &&
      typeof to.query.room === 'string' &&
      isNavigationFailure(failure, NavigationFailureType.duplicated)) openTarget(to.query.room, true)
})
function restore() {
  if (target.value) { openTarget(target.value); return }
  if (!store.ready || (current.value && !!current.value.completed === (filter.value === '已完成'))) return
  const first = initialRoom(shown.value, preference('last'))
  active.value = first?.id || ''
  if (first) preference('last', first.id)
}
watch(() => store.state, restore, { immediate: true })
let generation = 0,
  autoAttempted = false
watch([() => store.ready, contacts], () => {
  const one = contacts.value[0]
  if (
    !autoAttempted &&
    store.ready &&
    !store.state.rooms.length &&
    contacts.value.length === 1 &&
    one &&
    !creating.value
  ) {
    autoAttempted = true
    selected.value = [one.id]
    nonce.value = crypto.randomUUID()
    void create()
  }
})
async function loadContacts() {
  const key = generation
  try {
    const members = await fetchMembers()
    if (key === generation) contacts.value = members.filter((m) => m.id !== me.value)
  } catch (e) {
    if (key === generation) problem.value = String(e)
  }
}
watch(
  [() => session.account?.accountId, me],
  () => {
    generation++
    ++filterRequest
    matchingIds.value = new Set()
    groupsOpen.value = preference('groupsOpen') === 'true'
    findingRooms.value = false
    filter.value = '全部'
    topicStatusFilter.value = 'all'
    topicDialogOpen.value = false
    tagRoom.value = undefined
    menu.value?.close()
    autoAttempted = false
    active.value = ''
    contacts.value = []
    creating.value = false
    selected.value = []
    list.value = false
    loading.value = false
    query.value = ''
    title.value = ''
    problem.value = ''
    folded.value = preference('folded') === 'true'
    if (me.value) restore()
  },
  { immediate: true },
)
watch([() => store.ready, () => store.state.rooms.length, me], ([ready, count, member]) => {
  if (ready && !count && member) void loadContacts()
}, { immediate: true })
function start(ids: string[] = [], group = false) {
  fold(false)
  groupMode.value = group
  selected.value = ids
  creating.value = true
  title.value = ''
  nonce.value = crypto.randomUUID()
  problem.value = ''
  void loadContacts()
}
watch([selected, title], () => { nonce.value = crypto.randomUUID() })
async function create() {
  if (loading.value || (!selected.value.length && !groupMode.value)) return
  const key = generation
  loading.value = true
  try {
    const id = await createRoom(selected.value, title.value, nonce.value, groupMode.value)
    if (key !== generation) return
    await store.refresh()
    if (key === generation) { filter.value = '全部'; query.value = ''; open(id) }
  } catch (e) {
    if (key === generation) problem.value = String(e)
  } finally {
    if (key === generation) loading.value = false
  }
}
const poll = createVisibilityPoller(
  async () => {
    if (!root.value?.getClientRects().length || !navigator.onLine) return
    const requestedRoom = target.value, requestedGeneration = generation
    await store.refresh()
    if (requestedRoom && requestedRoom === target.value && requestedGeneration === generation && store.ready && !store.error) {
      if (openTarget(requestedRoom)) return
      target.value = ''
      restore()
      problem.value = '会话已不可用'
    }
  },
  () => (store.error ? 5000 : 1200),
)
function resume() {
  if (router.currentRoute.value.name === 'communication' || detached.value) {
    if (current.value) list.value = false
    void poll.trigger()
  }
}
watch(() => router.currentRoute.value.fullPath, resume)
watch(pageVisible, (v) => {
  if (v) resume()
})
function nativeOpen(event?: Event) {
  const room = window.waoPendingChatRoom ?? (event as CustomEvent<string> | undefined)?.detail
  if (!detached.value || typeof room !== 'string') return
  const message = window.waoPendingChatMessage
  delete window.waoPendingChatRoom
  delete window.waoPendingChatMessage
  if (room) void router.push({ name:'communication-window', query:{room, message} })
  else if (active.value) open(active.value)
}
onMounted(() => {
  window.addEventListener('wao-open-room', nativeOpen)
  nativeOpen()
  poll.start()
  window.addEventListener('online', resume)
})
onBeforeUnmount(() => {
  window.removeEventListener('wao-open-room',nativeOpen)
  stopRepeatOpen()
  generation++
  poll.stop()
  window.removeEventListener('online', resume)
})
</script>

<template>
  <section
    ref="root"
    class="bounded-workspace im"
    :class="{ 'im-list': list || !current || creating, 'im-folded': inboxFolded, 'im-detached': detached }"
    @keydown.esc="creating = false"
  >
    <nav v-if="groupsOpen && !creating && !inboxFolded" id="im-groups" class="im-groups im-scroll" aria-label="消息分组">
      <header class="im-row">
        <button class="im-row im-inbox-title im-grow" aria-label="收起分组侧栏" aria-expanded="true" aria-controls="im-groups" @click="toggleGroups"><WaoActionIcon v-bind="groupsArtwork ?? {}" />分组</button>
        <button class="im-icon" aria-label="分组设置" aria-haspopup="menu" @click="openGroupOptions"><WaoActionIcon v-bind="settingsArtwork ?? {}" /></button>
      </header>
      <button v-for="[id,label,artwork] in shortcuts" :key="id" class="im-filter" :aria-pressed="filter===id" @click="selectFilter(id)"><WaoActionIcon v-bind="artwork ?? {}" :selected="filter===id" />{{label}}</button>
      <button class="im-filter" :aria-expanded="tagsOpen" @click="tagsOpen=!tagsOpen"><WaoActionIcon v-bind="(tagsOpen ? openTagArtwork : closedTagArtwork) ?? {}" :selected="false" />标签</button>
      <template v-if="tagsOpen">
        <button v-for="label in tags" :key="label" class="im-filter" :aria-pressed="filter==='tag:'+label" @click="selectFilter('tag:'+label)"><WaoActionIcon v-bind="tagArtwork ?? {}" :selected="filter==='tag:'+label" /><span class="im-clip">{{label}}</span></button>
        <button v-for="[id,label,artwork] in categories" :key="id" class="im-filter" :aria-pressed="filter===id" @click="selectFilter(id)"><WaoActionIcon v-bind="artwork ?? {}" :selected="filter===id" />{{label}}</button>
      </template>
    </nav>
    <aside id="im-inbox" class="im-inbox" aria-label="会话列表">
      <header class="im-row im-inbox-header">
        <button v-if="!creating" type="button" class="im-row im-inbox-title" :aria-label="groupsOpen?'收起消息分组':'展开消息分组'" :aria-expanded="groupsOpen" aria-controls="im-groups" @click="toggleGroups"><WaoActionIcon v-if="!groupsOpen" icon="ri-menu-unfold-2-line" /><span class="im-clip">{{ filterTitle }}</span></button>
        <b v-else>发起会话</b>
        <span class="im-grow" />
        <button v-if="!creating" type="button" class="im-icon" title="搜索会话" aria-label="切换搜索" @click="searchingList = !searchingList; query = ''"><WaoActionIcon icon="ri-search-2-line" /></button>
        <button
          type="button"
          class="im-icon"
          :title="creating ? '取消' : '发起会话或新建话题'"
          :aria-label="creating ? '取消' : '发起会话'"
          :aria-haspopup="creating ? undefined : 'menu'"
          @click="openCreateMenu($event)"
        >
          <WaoActionIcon :icon="creating ? 'ri-close-line' : 'ri-add-circle-line'" :tone="creating ? 'neutral' : 'accent'" />
        </button>
        <button
          v-if="canFoldInbox"
          type="button"
          class="im-icon im-fold"
          title="收起会话列表"
          aria-label="收起会话列表"
          aria-controls="im-inbox"
          :aria-expanded="true"
          @click="fold(true)"
        >
          <WaoActionIcon icon="ri-side-bar-line" />
        </button>
      </header>
      <template v-if="creating">
        <label class="im-row"><input v-model="groupMode" type="checkbox" />创建群聊</label>
        <small>{{ groupMode ? '可以稍后邀请成员' : '选择一位成员私聊，或选择多人建群' }}</small>
        <input
          v-if="groupMode || selected.length > 1"
          v-model="title"
          maxlength="80"
          placeholder="群名"
          class="im-field"
        />
        <div class="im-scroll">
          <label v-for="m in contacts" :key="m.id" class="im-contact im-row">
            <input v-model="selected" type="checkbox" :value="m.id" :disabled="loading" />
            <span class="im-avatar">{{ m.initial || m.name.slice(0, 1) }}</span
            >{{ m.name }}
          </label>
          <p v-if="!contacts.length" class="im-caption">暂无其他可联系的成员</p>
        </div>
        <p v-if="problem" role="alert">{{ problem }}</p>
        <WaoButton
          :loading="loading"
          :disabled="!groupMode && !selected.length"
          variant="primary"
          @click="create"
          >{{ groupMode || selected.length > 1 ? '创建群聊' : '开始聊天' }}</WaoButton
        >
      </template>
      <template v-else>
        <div class="im-inbox-quick-filters" role="tablist" aria-label="快捷筛选">
          <button
            type="button"
            class="im-quick-filter-pill"
            :class="{ active: filter === '全部' }"
            role="tab"
            :aria-selected="filter === '全部'"
            @click="selectFilter('全部')"
          >
            全部
          </button>
          <button
            type="button"
            class="im-quick-filter-pill"
            :class="{ active: filter === '话题' }"
            role="tab"
            :aria-selected="filter === '话题'"
            @click="selectFilter('话题')"
          >
            <i class="ri-hashtag" aria-hidden="true" />
            话题
          </button>
        </div>
        <div
          v-if="filter === '话题'"
          class="im-topic-status-filters"
          role="group"
          aria-label="话题状态筛选"
        >
          <button
            v-for="item in TOPIC_STATUS_FILTERS"
            :key="item.id"
            type="button"
            class="im-topic-status-pill"
            :class="{ active: topicStatusFilter === item.id }"
            :aria-pressed="topicStatusFilter === item.id"
            @click="topicStatusFilter = item.id"
          >
            {{ item.label }}
          </button>
        </div>
        <form v-if="tagRoom" class="im-row" @submit.prevent="saveTag"><input v-model="tag" class="im-field im-grow" maxlength="40" aria-label="会话标签" placeholder="标签名称" /><button>保存</button><button type="button" @click="tagRoom=undefined">取消</button></form>
        <input v-if="searchingList"
          v-model="query"
          type="search"
          class="im-field"
          placeholder="搜索会话、成员或最新消息"
          aria-label="搜索会话"
        />
        <p v-if="problem" role="alert">{{ problem }}</p>
        <div class="im-scroll im-grow">
          <div v-if="findingRooms || (!store.ready && !store.error)" aria-busy="true"></div>
          <p v-else-if="store.ready && !shown.length" class="im-caption">
            {{ store.state.rooms.length ? '没有匹配的会话' : '和通讯录里的成员开始聊天' }}
          </p>
          <WaoButton v-if="store.ready && !store.state.rooms.length" @click="start()"
            >发起会话</WaoButton
          >
          <button
            v-for="r in shown"
            :key="r.id"
            class="im-contact im-row"
            :class="{ 'is-topic-row': isTopicRoom(r) }"
            :aria-pressed="r.id === active"
            @contextmenu.prevent="roomMenu($event,r)" @keydown.shift.f10.prevent="roomMenu($event,r)" @keydown.context-menu.prevent="roomMenu($event,r)"
            @click="open(r.id)"
          >
            <span v-if="isTopicRoom(r)" class="im-avatar im-topic-avatar" aria-hidden="true">
              <i class="ri-hashtag" />
              <span v-if="r.topic?.orcaBotName" class="im-topic-orca-dot" title="已关联 Orca Bot">
                <i class="ri-flashlight-fill" />
              </span>
            </span>
            <GroupAvatar v-else-if="!r.direct" :room="r" /><span v-else class="im-avatar">
              <ChatAvatarImage :src="directAvatar(r)">{{ name(r).slice(0, 1) }}</ChatAvatarImage>
              <PresenceBadge dot :state="store.presenceFor(directPeer(r)?.memberId)" />
            </span>
            <span class="im-grow"
              ><b class="im-clip im-row-title"
                ><span class="im-clip">{{ name(r) }}</span>
                <span
                  v-if="isTopicRoom(r) && topicStatusOf(r) !== 'open'"
                  class="im-topic-status-badge"
                  :class="`is-${topicStatusOf(r)}`"
                >{{ TOPIC_STATUS_LABELS[topicStatusOf(r)] }}</span>
                <i v-if="r.flagged" class="ri-flag-line" />
                <small v-if="r.label">{{ r.label }}</small></b
              ><small v-if="isTopicRoom(r)" class="im-clip im-topic-summary">{{
                topicRowSummary(r)
              }}</small
              ><small v-else class="im-clip">{{
                store.roomPreview(r) || '开始聊天吧'
              }}</small></span
            >
            <span class="im-end"
              ><small>{{ r.updatedAt.slice(11, 16) }}</small
              ><strong v-if="r.unread || r.manualUnread" class="im-badge">{{ r.unread || '•' }}</strong
              ><i
                v-else-if="r.pinned || r.muted"
                :class="r.pinned ? 'ri-pushpin-line' : 'ri-notification-off-line'"
            /></span>
          </button>
        </div>

      </template>
    </aside>
    <ContextActionMenu ref="menu" />
    <RoomThread
      ref="threadView"
      v-if="current"
      :key="session.account?.accountId + ':' + me + ':' + current.id + ':' + current.joinedSeq"
      :room="current"
      :title="name(current)"
      :people="people(current.id)"
      :contacts="contacts"
      :visible="!list && !creating && pageVisible"
      :focus-message="focusMessage"
      :sidebar-collapsed="inboxFolded"
      :other-unread-count="otherUnreadCount"
      :other-muted-unread="otherMutedUnread"
      @contacts="loadContacts"
      @back="list = true"
      @expand-sidebar="fold(false)"
      @group="
        () => {
          start(
            people(current!.id)
              .map((p) => p.memberId)
              .filter((id) => id !== me), true,
          )
        }
      "
    />
    <div v-else class="im-blank">
      <p v-if="target && !store.error" role="status">正在打开会话…</p>
      <WaoEmptyState
        v-if="store.ready && !target"
        title="消息"
        icon="ri-chat-smile-3-line"
        description="选择一位成员，或邀请多人发起群聊"
        ><template #actions
          ><WaoButton @click="start()">发起会话</WaoButton></template
        ></WaoEmptyState
      >
    </div>
    <div v-if="store.error" role="alert" class="im-error">
      {{ store.error }} · 将自动重试 <button @click="store.refresh">重试</button>
    </div>
    <TopicCreateDialog
      v-if="topicDialogOpen"
      @close="topicDialogOpen = false"
      @created="onTopicCreated"
    />
  </section>
</template>
