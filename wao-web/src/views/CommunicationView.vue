<script setup lang="ts">
import { avatarMonogram } from '@/utils/avatarMonogram'
import { plainPreview } from '@/utils/plainPreview'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { isNavigationFailure, NavigationFailureType, useRouter } from 'vue-router'
import { useSessionStore } from '@/stores/session'
import { useDataStore } from '@/stores/data'
import { useConversations, initialRoom } from '@/stores/conversations'
import { useDirectMedia } from '@/stores/directMedia'
import PresenceBadge from '@/components/chat/PresenceBadge.vue'
import TypingIndicatorDots from '@/components/chat/TypingIndicatorDots.vue'
import GroupAvatar from '@/components/chat/GroupAvatar.vue'
import ChatAvatarImage from '@/components/chat/ChatAvatarImage.vue'
import { formatTypingText } from '@/utils/chatTyping'
import {
  avatarUrl,
  filteredRooms,
  configure,
  organizeRoom,
  createRoom,
  ensureSelfRoom,
  type Participant,
  type Room,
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
  directMedia = useDirectMedia(),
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
  contacts = ref<Member[]>([]),
  selected = ref<string[]>([]),
  title = ref('')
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
  ['已完成', '已完成', actionIconArtwork('done', 'filter-done')],
] as const
const tags = computed(() => [...new Set(store.state.rooms.map(r => r.label).filter((l): l is string => !!l))])
const filterTitle = computed(() => filter.value.startsWith('tag:') ? filter.value.slice(4)
  : filter.value==='全部' ? '消息' : filter.value==='群聊' ? '群组' : filter.value)
const remoteGroups = new Map<string,'mentions'|'documents'>([['@我','mentions'],['云文档','documents']])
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
function parsePositiveQuerySeq(raw: unknown): number | undefined {
  if (typeof raw !== 'string' || !/^[1-9]\d*$/.test(raw)) return undefined
  const seq = Number(raw)
  return Number.isSafeInteger(seq) ? seq : undefined
}
function targetBranch(roomId: string): { rootSeq: number; messageSeq?: number } | undefined {
  const { room, threadRootSeq, rootSeq, messageSeq } = router.currentRoute.value.query
  if (room !== roomId) return undefined
  const effectiveRoot = parsePositiveQuerySeq(threadRootSeq) ?? parsePositiveQuerySeq(rootSeq)
  if (effectiveRoot === undefined) return undefined
  return { rootSeq: effectiveRoot, messageSeq: parsePositiveQuerySeq(messageSeq) }
}
function targetMessage(roomId: string) {
  const { room, message } = router.currentRoute.value.query
  if (room !== roomId) return undefined
  return parsePositiveQuerySeq(message) ?? targetBranch(roomId)?.rootSeq
}
const focusedRouteMessage = ref<{ roomId: string; seq: number } | null>(null)
const focusedRouteBranch = ref<{ roomId: string; rootSeq: number; messageSeq?: number } | null>(null)
const focusMessage = computed(() =>
  focusedRouteMessage.value && focusedRouteMessage.value.roomId === active.value
    ? focusedRouteMessage.value.seq
    : undefined,
)
const focusBranchRoot = computed(() =>
  focusedRouteBranch.value && focusedRouteBranch.value.roomId === active.value
    ? focusedRouteBranch.value.rootSeq
    : undefined,
)
const focusBranchMessage = computed(() =>
  focusedRouteBranch.value && focusedRouteBranch.value.roomId === active.value
    ? focusedRouteBranch.value.messageSeq
    : undefined,
)
function onLocatedMessage(seq: number) {
  if (focusedRouteMessage.value?.roomId === active.value && focusedRouteMessage.value.seq === seq) {
    focusedRouteMessage.value = null
  }
}
function onLocatedBranch(rootSeq: number) {
  if (focusedRouteBranch.value?.roomId === active.value && focusedRouteBranch.value.rootSeq === rootSeq) {
    focusedRouteBranch.value = null
  }
}
const EMPTY_PEOPLE: Participant[] = []
const peopleByRoomCache = new Map<string, Participant[]>()

function sameParticipantList(prev: Participant[] | undefined, next: Participant[]): boolean {
  if (!prev || prev.length !== next.length) return false
  for (let i = 0; i < prev.length; i++) {
    const a = prev[i]!
    const b = next[i]!
    if (
      a.memberId !== b.memberId ||
      a.roomId !== b.roomId ||
      a.name !== b.name ||
      a.joinedSeq !== b.joinedSeq ||
      a.readSeq !== b.readSeq ||
      a.groupAdmin !== b.groupAdmin ||
      a.avatarVersion !== b.avatarVersion ||
      a.clientVersion !== b.clientVersion ||
      a.clientPlatform !== b.clientPlatform ||
      a.clientOutdated !== b.clientOutdated ||
      a.lastWaterAt !== b.lastWaterAt ||
      a.lastReadyAt !== b.lastReadyAt ||
      a.lastOfflineAt !== b.lastOfflineAt ||
      a.lastMeditateAt !== b.lastMeditateAt ||
      a.meditateTodayCount !== b.meditateTodayCount
    ) {
      return false
    }
  }
  return true
}

const peopleByRoom = computed(() => {
  const grouped = new Map<string, Participant[]>()
  for (const person of store.state.people) {
    let list = grouped.get(person.roomId)
    if (!list) {
      list = []
      grouped.set(person.roomId, list)
    }
    list.push(person)
  }
  const nextMap = new Map<string, Participant[]>()
  for (const [roomId, list] of grouped) {
    const prev = peopleByRoomCache.get(roomId)
    nextMap.set(roomId, sameParticipantList(prev, list) ? prev! : list)
  }
  peopleByRoomCache.clear()
  for (const [roomId, list] of nextMap) peopleByRoomCache.set(roomId, list)
  return nextMap
})

const people = (id: string) => peopleByRoom.value.get(id) ?? EMPTY_PEOPLE
const currentPeople = computed(() => (current.value ? people(current.value.id) : EMPTY_PEOPLE))
function onThreadBack() {
  list.value = true
}
function onThreadExpandSidebar() {
  fold(false)
}
function startGroupFromCurrent() {
  if (!current.value) return
  start(
    currentPeople.value
      .map((p) => p.memberId)
      .filter((id) => id !== me.value),
    true,
  )
}
const isSelfRoom = (r: Room) =>
  Boolean(r.isSelfChat || (r.direct && !people(r.id).some((p) => p.memberId !== me.value)))
const selfDisplayName = computed(
  () =>
    store.state.people.find((p) => p.memberId === me.value)?.name ||
    session.account?.member?.name ||
    '我',
)
const selfAvatarUrl = computed(() => {
  const version = store.state.people.find((p) => p.memberId === me.value && p.avatarVersion)?.avatarVersion
  return version && me.value ? store.resolveAvatar(avatarUrl(me.value, version)) : undefined
})
const directPeer = (r: Room) => people(r.id).find((p) => p.memberId !== me.value)
const directAvatar = (r: Room) => {
  if (!r.direct) return undefined
  if (isSelfRoom(r)) {
    const selfP = people(r.id).find((p) => p.memberId === me.value)
    return selfP?.avatarVersion ? store.resolveAvatar(avatarUrl(selfP.memberId, selfP.avatarVersion)) : selfAvatarUrl.value
  }
  const p = directPeer(r)
  return p && p.avatarVersion ? store.resolveAvatar(avatarUrl(p.memberId, p.avatarVersion)) : undefined
}
const name = (r: Room) => {
  if (!r.direct) return r.title
  if (isSelfRoom(r)) return people(r.id).find((p) => p.memberId === me.value)?.name || selfDisplayName.value
  return directPeer(r)?.name || '私聊'
}
const roomTypingText = (r: Room) => {
  if (isSelfRoom(r)) return ''
  return formatTypingText(store.typingForRoom(r.id), { direct: r.direct, placement: 'list' })
}
const roomLiveCallBadge = (r: Room): { mode: 'audio' | 'video' | 'screen'; label: string } | null => {
  if (!r.direct || isSelfRoom(r)) return null
  const mode = directMedia.roomLiveCallMode(r.id)
  if (!mode) return null
  return {
    mode,
    label: mode === 'screen' ? '共享中' : mode === 'video' ? '视频中' : '语音中',
  }
}
const selfRoom = computed(() => store.state.rooms.find((r) => isSelfRoom(r)))
const openingSelf = ref(false)
const showVirtualSelfEntry = computed(() => {
  if (!store.ready || selfRoom.value || findingRooms.value) return false
  if (filter.value !== '全部' && filter.value !== '单聊') return false
  const q = query.value.trim().toLowerCase()
  if (!q) return true
  return `${selfDisplayName.value} 我 自我空间 备忘`.toLowerCase().includes(q)
})
async function openSelfChat() {
  if (selfRoom.value) {
    if (selfRoom.value.completed && filter.value !== '已完成') filter.value = '已完成'
    else if (!selfRoom.value.completed && filter.value !== '全部' && filter.value !== '单聊') filter.value = '全部'
    query.value = ''
    open(selfRoom.value.id)
    return
  }
  if (openingSelf.value) return
  const key = generation
  openingSelf.value = true
  problem.value = ''
  try {
    const id = await ensureSelfRoom()
    if (key !== generation) return
    await store.refresh()
    if (key === generation) {
      filter.value = '全部'
      query.value = ''
      open(id)
    }
  } catch (e) {
    if (key === generation) problem.value = String(e)
  } finally {
    if (key === generation) openingSelf.value = false
  }
}
const shown = computed(() =>
  store.visibleRooms.filter((r) => {
    const matchesCompletion = filter.value === '已完成' ? r.completed : !r.completed
    if (!matchesCompletion) return false
    const matchesGroup = remoteGroups.has(filter.value)
      ? matchingIds.value.has(r.id)
      : filter.value.startsWith('tag:')
        ? r.label === filter.value.slice(4)
        : filter.value === '未读'
          ? r.unread || r.manualUnread
          : filter.value === '标记'
            ? r.flagged
            : filter.value === '单聊'
              ? r.direct
              : filter.value === '群聊'
                ? !r.direct
                : true
    if (!matchesGroup) return false
    return [name(r), r.preview, r.label, ...people(r.id).map((p) => p.name)]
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
    { id: 'self-chat', label: `${selfDisplayName.value}（我）`, icon: 'ri-user-smile-line', run: () => void openSelfChat() },
  ]
  void menu.value?.openAt(event, '新建', items, event.currentTarget as HTMLElement)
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
function open(id: string, locateMessage = false, options?: { fromRoute?: boolean }) {
  const existingThread = active.value === id ? threadView.value : undefined
  if (!locateMessage) {
    focusedRouteMessage.value = null
    focusedRouteBranch.value = null
  }
  if (existingThread && !locateMessage && !options?.fromRoute && !list.value && !creating.value) {
    existingThread.openLatest()
  }
  active.value = id
  target.value = ''
  const room = store.state.rooms.find(r => r.id === id)
  const hasAnchoredViewport = !!room && store.getRoomViewport(room)?.mode === 'anchor'
  if (room && !document.hidden && (room.unread || room.manualUnread) &&
      (!hasAnchoredViewport || locateMessage) &&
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
  const branch = targetBranch(id)
  focusedRouteMessage.value = message !== undefined ? { roomId: id, seq: message } : null
  focusedRouteBranch.value = branch ? { roomId: id, rootSeq: branch.rootSeq, messageSeq: branch.messageSeq } : null
  if (repeat && message && active.value === id) threadView.value?.reopenMessage(message)
  if (repeat && branch && active.value === id) threadView.value?.reopenBranch(branch.rootSeq, branch.messageSeq)
  open(id, message !== undefined || branch !== undefined, { fromRoute: true })
  return true
}
watch([
  () => router.currentRoute.value.name,
  () => router.currentRoute.value.query.room,
  () => router.currentRoute.value.query.message,
  () => router.currentRoute.value.query.threadRootSeq,
  () => router.currentRoute.value.query.rootSeq,
  () => router.currentRoute.value.query.messageSeq,
], ([view, id]) => {
  if (view !== 'communication' && view !== 'communication-window') return
  target.value = typeof id === 'string' ? id : ''
  if (target.value) openTarget(target.value)
  else {
    focusedRouteMessage.value = null
    focusedRouteBranch.value = null
  }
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
  (_, oldValues) => {
    generation++
    ++filterRequest
    matchingIds.value = new Set()
    groupsOpen.value = preference('groupsOpen') === 'true'
    findingRooms.value = false
    filter.value = '全部'
    tagRoom.value = undefined
    menu.value?.close()
    autoAttempted = false
    active.value = ''
    if (oldValues?.length) focusedRouteMessage.value = null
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
  () => (store.error ? 5000 : 15_000),
  document,
  () => false,
  () => 60_000,
)
function resume() {
  if (router.currentRoute.value.name === 'communication' || detached.value) {
    if (current.value) list.value = false
    void poll.trigger()
  }
}
watch(() => router.currentRoute.value.fullPath, resume)
const pendingJumpLatest = ref(false)
function flushPendingJumpLatest() {
  if (!pendingJumpLatest.value) return
  if (!detached.value && !pageVisible.value) return
  if (!current.value || !threadView.value) {
    if (store.ready && !target.value && !store.state.rooms.length) {
      pendingJumpLatest.value = false
    }
    return
  }
  pendingJumpLatest.value = false
  focusedRouteMessage.value = null
  creating.value = false
  list.value = false
  threadView.value.jumpToLatest()
  void threadView.value.focusComposer({ showMessages: true })
}
function handleShortcutJumpLatest() {
  if (!detached.value && router.currentRoute.value.name !== 'communication' && !pageVisible.value) return
  delete window.waoPendingChatJumpLatest
  focusedRouteMessage.value = null
  creating.value = false
  if (current.value) list.value = false
  pendingJumpLatest.value = true
  flushPendingJumpLatest()
}
watch(
  [pendingJumpLatest, current, threadView, pageVisible, () => store.ready, () => store.state.rooms.length],
  () => flushPendingJumpLatest(),
  { flush: 'post' },
)
watch(pageVisible, (v) => {
  if (v) resume()
  else if (!detached.value) pendingJumpLatest.value = false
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
  window.addEventListener('wao-chat-jump-latest', handleShortcutJumpLatest)
  nativeOpen()
  if (window.waoPendingChatJumpLatest) handleShortcutJumpLatest()
  poll.start()
  window.addEventListener('online', resume)
})
watch(() => current.value?.id, (roomId) => {
  store.pruneChatImagesExcept(roomId)
})
onBeforeUnmount(() => {
  window.removeEventListener('wao-open-room',nativeOpen)
  window.removeEventListener('wao-chat-jump-latest', handleShortcutJumpLatest)
  stopRepeatOpen()
  generation++
  poll.stop()
  store.pruneChatImagesExcept()
  peopleByRoomCache.clear()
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
      <header class="im-row" data-tauri-drag-region="deep">
        <button class="im-row im-inbox-title" aria-label="收起分组侧栏" aria-expanded="true" aria-controls="im-groups" @click="toggleGroups"><WaoActionIcon v-bind="groupsArtwork ?? {}" />分组</button>
        <span class="im-grow" />
        <button class="im-icon" aria-label="分组设置" aria-haspopup="menu" @click="openGroupOptions"><WaoActionIcon v-bind="settingsArtwork ?? {}" /></button>
      </header>
      <button v-for="[id,label,artwork] in shortcuts" :key="id" class="im-filter" :aria-pressed="filter===id" @click="selectFilter(id)"><WaoActionIcon v-bind="artwork ?? {}" :selected="filter===id" />{{label}}</button>
      <button class="im-filter" :aria-expanded="tagsOpen" @click="tagsOpen=!tagsOpen"><WaoActionIcon v-bind="(tagsOpen ? openTagArtwork : closedTagArtwork) ?? {}" :selected="false" />标签</button>
      <template v-if="tagsOpen">
        <button v-for="label in tags" :key="label" class="im-filter" :aria-pressed="filter==='tag:'+label" @click="selectFilter('tag:'+label)"><WaoActionIcon v-bind="tagArtwork ?? {}" :selected="filter==='tag:'+label" /><span class="im-clip">{{label}}</span></button>
        <button v-for="[id,label,artwork] in categories" :key="id" class="im-filter" :aria-pressed="filter===id" @click="selectFilter(id)"><WaoActionIcon v-bind="artwork ?? {}" :selected="filter===id" />{{label}}</button>
      </template>
      <div class="im-drag-spacer" data-tauri-drag-region aria-hidden="true" />
    </nav>
    <aside id="im-inbox" class="im-inbox" aria-label="会话列表">
      <header class="im-row im-inbox-header" data-tauri-drag-region="deep">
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
            <span class="im-avatar">{{ avatarMonogram(m.initial) || avatarMonogram(m.name) }}</span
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
        <form v-if="tagRoom" class="im-row" @submit.prevent="saveTag"><input v-model="tag" class="im-field im-grow" maxlength="40" aria-label="会话标签" placeholder="标签名称" /><button>保存</button><button type="button" @click="tagRoom=undefined">取消</button></form>
        <input v-if="searchingList"
          v-model="query"
          type="search"
          class="im-field"
          placeholder="搜索会话、成员或最新消息"
          aria-label="搜索会话"
        />
        <p v-if="problem" role="alert">{{ problem }}</p>
        <div class="im-scroll im-grow im-inbox-list">
          <div v-if="findingRooms || (!store.ready && !store.error)" aria-busy="true"></div>
          <div v-else-if="store.ready && !shown.length && !showVirtualSelfEntry" class="im-inbox-empty">
            <p class="im-caption">
              {{ store.state.rooms.length ? '没有匹配的会话' : '暂无会话' }}
            </p>
            <WaoButton
              v-if="!store.state.rooms.length"
              class="im-inbox-empty-cta"
              variant="primary"
              @click="start()"
              >发起会话</WaoButton
            >
          </div>
          <button
            v-if="showVirtualSelfEntry"
            type="button"
            class="im-self-shortcut im-row im-contact-self"
            :aria-label="`${selfDisplayName}（我）`"
            :disabled="openingSelf"
            @click="openSelfChat"
          >
            <span class="im-avatar">
              <ChatAvatarImage :src="selfAvatarUrl">{{ avatarMonogram(selfDisplayName) }}</ChatAvatarImage>
            </span>
            <span class="im-grow im-contact-body">
              <span class="im-contact-head">
                <b class="im-clip im-row-title"
                  ><span class="im-clip">{{ selfDisplayName }}</span>
                  <span class="im-self-badge">我</span></b
                >
              </span>
              <span class="im-contact-foot">
                <small class="im-clip im-preview">{{ openingSelf ? '正在打开自我空间…' : '起草消息、记灵感或 @ 我的分身' }}</small>
              </span>
            </span>
          </button>
          <button
            v-for="r in shown"
            :key="r.id"
            class="im-contact im-row"
            :class="{ 'im-contact-self': isSelfRoom(r) }"
            :aria-label="isSelfRoom(r) ? `${name(r)}（我）` : undefined"
            :aria-pressed="r.id === active"
            @contextmenu.prevent="roomMenu($event,r)" @keydown.shift.f10.prevent="roomMenu($event,r)" @keydown.context-menu.prevent="roomMenu($event,r)"
            @click="open(r.id)"
          >
            <GroupAvatar v-if="!r.direct" :room="r" /><span v-else class="im-avatar">
              <ChatAvatarImage :src="directAvatar(r)">{{ avatarMonogram(name(r)) }}</ChatAvatarImage>
              <PresenceBadge v-if="!isSelfRoom(r)" dot :state="store.presenceFor(directPeer(r)?.memberId)" />
            </span>
            <span class="im-grow im-contact-body">
              <span class="im-contact-head">
                <b class="im-clip im-row-title"
                  ><span class="im-clip">{{ name(r) }}</span>
                  <span v-if="isSelfRoom(r)" class="im-self-badge">我</span>
                  <i v-if="r.flagged" class="ri-flag-line" />
                  <small v-if="r.label">{{ r.label }}</small></b
                ><span
                  v-if="roomLiveCallBadge(r)"
                  class="im-call-live-pill"
                  :data-call-mode="roomLiveCallBadge(r)!.mode"
                  data-testid="room-list-call-badge"
                >
                  <svg
                    v-if="roomLiveCallBadge(r)!.mode === 'screen'"
                    width="12"
                    height="12"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    aria-hidden="true"
                  >
                    <rect x="3" y="4.5" width="18" height="12.5" rx="2" />
                    <path d="M8.5 20h7M12 17v3" />
                  </svg>
                  <svg
                    v-else-if="roomLiveCallBadge(r)!.mode === 'video'"
                    width="12"
                    height="12"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    aria-hidden="true"
                  >
                    <rect x="3.5" y="6.5" width="12.5" height="11" rx="2.2" />
                    <path d="M16 10l4.5-2.5v9L16 14" />
                  </svg>
                  <svg
                    v-else
                    width="12"
                    height="12"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    aria-hidden="true"
                  >
                    <path
                      d="M6.5 4.5h3l1.3 3.4-1.8 1.4a11 11 0 0 0 5.7 5.7l1.4-1.8 3.4 1.3v3a1.7 1.7 0 0 1-1.8 1.7A14.5 14.5 0 0 1 4.8 6.3 1.7 1.7 0 0 1 6.5 4.5z"
                    />
                  </svg>
                  <span>{{ roomLiveCallBadge(r)!.label }}</span>
                </span>
                <small v-else class="im-time">{{ r.updatedAt.slice(11, 16) }}</small>
              </span>
              <span class="im-contact-foot">
                <small
                  v-if="roomTypingText(r)"
                  class="im-clip im-preview im-preview-typing"
                  :title="roomTypingText(r)"
                  data-testid="room-list-typing"
                >
                  <TypingIndicatorDots size="xs" class="im-preview-typing-dots" />
                  <span class="im-preview-typing-text">{{ roomTypingText(r) }}</span>
                </small>
                <small v-else class="im-clip im-preview">{{ plainPreview(store.roomPreview(r)) || (isSelfRoom(r) ? '起草消息、记灵感或 @ 我的分身' : '开始聊天吧') }}</small>
                <span v-if="r.pinned || r.muted || r.unread || r.manualUnread" class="im-status"
                  ><i
                    v-if="r.pinned"
                    class="im-flag im-flag-pin ri-pushpin-line"
                    role="img"
                    aria-label="已置顶"
                    title="已置顶"
                  /><i
                    v-if="r.muted"
                    class="im-flag im-flag-mute ri-notification-off-line"
                    role="img"
                    aria-label="消息免打扰"
                    title="消息免打扰"
                  /><strong
                    v-if="r.unread"
                    class="im-badge"
                    :class="{ 'im-badge-muted': r.muted }"
                    :aria-label="r.unread + ' 条未读'"
                    >{{ r.unread }}</strong
                  ><strong
                    v-else-if="r.manualUnread"
                    class="im-badge im-badge-dot"
                    :class="{ 'im-badge-muted': r.muted }"
                    role="img"
                    aria-label="标记为未读"
                  ></strong
                ></span>
              </span>
            </span>
          </button>
          <div class="im-drag-spacer" data-tauri-drag-region aria-hidden="true" />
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
      :people="currentPeople"
      :contacts="contacts"
      :visible="!list && !creating && pageVisible"
      :focus-message="focusMessage"
      :focus-branch-root="focusBranchRoot"
      :focus-branch-message="focusBranchMessage"
      :sidebar-collapsed="inboxFolded"
      :other-unread-count="otherUnreadCount"
      :other-muted-unread="otherMutedUnread"
      @contacts="loadContacts"
      @back="onThreadBack"
      @expand-sidebar="onThreadExpandSidebar"
      @located-message="onLocatedMessage"
      @located-branch="onLocatedBranch"
      @group="startGroupFromCurrent"
    />
    <div v-else class="im-blank">
      <p v-if="target && !store.error" role="status">正在打开会话…</p>
      <WaoEmptyState
        v-if="store.ready && !target"
        title="消息"
        icon="ri-chat-smile-3-line"
        description="选择一位成员，或邀请多人发起群聊"
        ><template #actions
          ><WaoButton variant="primary" @click="start()">发起会话</WaoButton></template
        ></WaoEmptyState
      >
    </div>
    <div v-if="store.error" role="alert" class="im-error">
      {{ store.error }} · 将自动重试 <button @click="store.refresh">重试</button>
    </div>
  </section>
</template>
