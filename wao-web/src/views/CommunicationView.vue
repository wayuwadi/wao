<script setup lang="ts">
import { avatarMonogram } from '@/utils/avatarMonogram'
import { plainPreview } from '@/utils/plainPreview'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { isNavigationFailure, NavigationFailureType, useRouter } from 'vue-router'
import { useSessionStore } from '@/stores/session'
import { useDataStore } from '@/stores/data'
import { useConversations, initialRoom } from '@/stores/conversations'
import { useDirectMedia } from '@/stores/directMedia'
import { toast } from '@/composables/toast'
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
  type ThreadInboxItem,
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
  ['分支', '分支', { icon: 'ri-git-branch-line' }],
  ['未读', '未读', actionIconArtwork('chat-unread', 'filter-unread')],
  ['标记', '标记', actionIconArtwork('flag', 'filter-flagged')],
  ['@我', '@我', actionIconArtwork('mention', 'filter-mention')],
] as const
const branchScope = ref<'related' | 'all'>('related')
const completedFoldOpen = ref(false)
const activeBranch = ref<{ roomId: string; rootSeq: number } | null>(null)
const branchDraftTick = ref(0)
const renamingThread = ref<ThreadInboxItem | null>(null)
const renameTitle = ref('')
const renameSaving = ref(false)
const renameError = ref('')
const renameInputRef = ref<HTMLInputElement>()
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
const otherUnreadCount = computed(() => {
  const roomCount = store.visibleRooms.reduce((sum, r) => {
    if (r.id === current.value?.id || r.completed || r.muted) return sum
    return sum + (r.unread > 0 ? r.unread : r.manualUnread ? 1 : 0)
  }, 0)
  const threadCount = store.threads.reduce((sum, t) => {
    if (t.completed || t.archived || t.muted) return sum
    if (activeBranch.value && activeBranch.value.roomId === t.roomId && activeBranch.value.rootSeq === t.rootSeq) {
      return sum
    }
    return sum + (t.unread > 0 ? t.unread : t.manualUnread ? 1 : 0)
  }, 0)
  return roomCount + threadCount
})
const otherMutedUnread = computed(() =>
  otherUnreadCount.value === 0 &&
  (store.visibleRooms.some(
    (r) =>
      r.id !== current.value?.id &&
      !r.completed &&
      r.muted &&
      (r.unread > 0 || !!r.manualUnread),
  ) ||
    store.threads.some(
      (t) =>
        !(activeBranch.value && activeBranch.value.roomId === t.roomId && activeBranch.value.rootSeq === t.rootSeq) &&
        !t.completed &&
        !t.archived &&
        t.muted &&
        (t.unread > 0 || !!t.manualUnread),
    )),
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
type InboxEntry =
  | { kind: 'room'; key: string; pinned: boolean; updatedAt: string; room: Room }
  | { kind: 'thread'; key: string; pinned: boolean; updatedAt: string; thread: ThreadInboxItem }

const roomById = computed(() => {
  const map = new Map<string, Room>()
  for (const r of store.visibleRooms) map.set(r.id, r)
  return map
})

function formatInboxTime(iso?: string): string {
  if (!iso) return ''
  const ts = Date.parse(iso)
  if (Number.isFinite(ts)) {
    const d = new Date(ts)
    const hh = d.getHours() < 10 ? '0' + d.getHours() : String(d.getHours())
    const mm = d.getMinutes() < 10 ? '0' + d.getMinutes() : String(d.getMinutes())
    return `${hh}:${mm}`
  }
  return iso.slice(11, 16)
}

function parseSortableTime(iso?: string): number {
  if (!iso) return 0
  const ts = Date.parse(iso)
  return Number.isFinite(ts) ? ts : 0
}

function sortInboxEntries(entries: InboxEntry[]): InboxEntry[] {
  return entries.slice().sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
    const diff = parseSortableTime(b.updatedAt) - parseSortableTime(a.updatedAt)
    if (diff !== 0) return diff
    return (b.updatedAt || '').localeCompare(a.updatedAt || '')
  })
}

function parentRoomForThread(t: ThreadInboxItem): Room | undefined {
  return roomById.value.get(t.roomId)
}

function threadRoomTitle(t: ThreadInboxItem): string {
  const parent = parentRoomForThread(t)
  if (parent) return name(parent)
  return t.roomTitle || '会话'
}

function threadDisplayTitle(t: ThreadInboxItem): string {
  const custom = t.title?.trim()
  if (custom) return custom
  const rootText = plainPreview(t.rootPreview)
  return rootText || '分支讨论'
}

function threadDraftText(t: ThreadInboxItem): string {
  void branchDraftTick.value
  if (!me.value || typeof localStorage === 'undefined') return ''
  try {
    return (localStorage.getItem(`wao.im.branchDraft.${me.value}.${t.roomId}.${t.rootSeq}`) ?? '').trim()
  } catch {
    return ''
  }
}

function threadSubtitleText(t: ThreadInboxItem): string {
  const roomLabel = threadRoomTitle(t)
  const preview = plainPreview(t.latestPreview) || '暂无新回复'
  const sender = t.latestSenderName?.trim()
  return sender ? `${roomLabel} · ${sender}: ${preview}` : `${roomLabel} · ${preview}`
}

function isThreadSelected(t: ThreadInboxItem): boolean {
  return activeBranch.value?.roomId === t.roomId && activeBranch.value?.rootSeq === t.rootSeq
}

function threadMatchesDefaultInbox(t: ThreadInboxItem): boolean {
  if (t.roomDirect) return t.replyCount >= 1
  return Boolean(t.relatedToMe || t.pinned || t.flagged || t.manualUnread)
}

function threadMatchesQuery(t: ThreadInboxItem, q: string): boolean {
  if (!q) return true
  return [
    t.title,
    t.rootPreview,
    t.latestPreview,
    t.roomTitle,
    threadRoomTitle(t),
    t.latestSenderName,
    t.rootAuthor,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
    .includes(q)
}

const shown = computed(() => {
  if (filter.value === '分支') return [] as Room[]
  const q = query.value.trim().toLowerCase()
  return store.visibleRooms.filter((r) => {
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
    if (!q) return true
    return [name(r), r.preview, r.label, ...people(r.id).map((p) => p.name)]
      .join(' ')
      .toLowerCase()
      .includes(q)
  })
})

const shownThreads = computed(() => {
  const q = query.value.trim().toLowerCase()
  if (remoteGroups.has(filter.value) || filter.value.startsWith('tag:')) return [] as ThreadInboxItem[]
  return store.threads.filter((t) => {
    const isDone = Boolean(t.completed || t.archived)
    if (filter.value === '已完成') {
      return isDone && threadMatchesQuery(t, q)
    }
    if (isDone) return false
    if (filter.value === '分支') {
      const visibleInBranchTab =
        branchScope.value === 'all'
          ? t.replyCount >= 1 || t.pinned || t.flagged || t.manualUnread
          : threadMatchesDefaultInbox(t)
      return visibleInBranchTab && threadMatchesQuery(t, q)
    }
    if (!threadMatchesDefaultInbox(t)) return false
    const matchesGroup =
      filter.value === '未读'
        ? t.unread > 0 || t.manualUnread
        : filter.value === '标记'
          ? t.flagged
          : filter.value === '单聊'
            ? t.roomDirect
            : filter.value === '群聊'
              ? !t.roomDirect
              : true
    return matchesGroup && threadMatchesQuery(t, q)
  })
})

const shownEntries = computed<InboxEntry[]>(() => {
  const roomEntries: InboxEntry[] = shown.value.map((room) => ({
    kind: 'room',
    key: `room:${room.id}`,
    pinned: Boolean(room.pinned),
    updatedAt: room.updatedAt || '',
    room,
  }))
  const threadEntries: InboxEntry[] = shownThreads.value.map((thread) => ({
    kind: 'thread',
    key: `thread:${thread.roomId}:${thread.rootSeq}`,
    pinned: Boolean(thread.pinned),
    updatedAt: thread.updatedAt || '',
    thread,
  }))
  return sortInboxEntries([...roomEntries, ...threadEntries])
})

const completedEntries = computed<InboxEntry[]>(() => {
  const roomEntries: InboxEntry[] = store.visibleRooms
    .filter((r) => r.completed)
    .map((room) => ({
      kind: 'room',
      key: `done-room:${room.id}`,
      pinned: Boolean(room.pinned),
      updatedAt: room.updatedAt || '',
      room,
    }))
  const threadEntries: InboxEntry[] = store.threads
    .filter((t) => t.completed || t.archived)
    .map((thread) => ({
      kind: 'thread',
      key: `done-thread:${thread.roomId}:${thread.rootSeq}`,
      pinned: Boolean(thread.pinned),
      updatedAt: thread.updatedAt || '',
      thread,
    }))
  return sortInboxEntries([...roomEntries, ...threadEntries])
})

const showCompletedFold = computed(
  () =>
    completedEntries.value.length > 0 &&
    filter.value !== '已完成' &&
    !query.value.trim() &&
    !findingRooms.value,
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
  if (value !== '分支' && !shown.value.some(r => r.id === active.value)) {
    active.value = shown.value[0]?.id || ''
  }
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
function startRenameThread(t: ThreadInboxItem) {
  tagRoom.value = undefined
  renamingThread.value = t
  renameTitle.value = t.title ?? ''
  renameError.value = ''
  void nextTick(() => {
    renameInputRef.value?.focus()
    renameInputRef.value?.select()
  })
}
function cancelRenameThread() {
  renamingThread.value = null
  renameTitle.value = ''
  renameError.value = ''
}
async function submitRenameThread() {
  if (!renamingThread.value || renameSaving.value) return
  const targetThread = renamingThread.value
  const trimmed = renameTitle.value.trim()
  if (trimmed.length > 40) {
    renameError.value = '分支标题不能超过 40 字'
    return
  }
  renameSaving.value = true
  renameError.value = ''
  try {
    await store.updateThreadMeta(targetThread.roomId, targetThread.rootSeq, trimmed ? trimmed : null)
    cancelRenameThread()
  } catch (e) {
    renameError.value = e instanceof Error ? e.message : '重命名分支失败'
  } finally {
    renameSaving.value = false
  }
}
async function runThreadOrganize(
  t: ThreadInboxItem,
  patch: Parameters<typeof store.organizeThread>[2],
) {
  try {
    await store.organizeThread(t.roomId, t.rootSeq, patch)
  } catch (e) {
    problem.value = e instanceof Error ? e.message : String(e)
  }
}
async function toggleThreadCompleteWithUndo(t: ThreadInboxItem) {
  const nextCompleted = !t.completed
  try {
    await store.organizeThread(t.roomId, t.rootSeq, {
      completed: nextCompleted,
      ...(nextCompleted ? {} : { archived: false }),
    })
    if (nextCompleted) {
      const roomId = t.roomId
      const rootSeq = t.rootSeq
      toast('分支已标记完成', 'ri-check-line', {
        key: `branch-org:${roomId}:${rootSeq}`,
        duration: 4000,
        action: {
          label: '撤销',
          run: () => store.organizeThread(roomId, rootSeq, { completed: false }),
        },
      })
    }
  } catch (e) {
    problem.value = e instanceof Error ? e.message : String(e)
  }
}
async function toggleThreadArchiveWithUndo(t: ThreadInboxItem) {
  const nextArchived = !t.archived
  try {
    await store.organizeThread(t.roomId, t.rootSeq, { archived: nextArchived })
    if (nextArchived) {
      const roomId = t.roomId
      const rootSeq = t.rootSeq
      toast('分支已归档', 'ri-inbox-archive-line', {
        key: `branch-org:${roomId}:${rootSeq}`,
        duration: 4000,
        action: {
          label: '撤销',
          run: () => store.organizeThread(roomId, rootSeq, { archived: false }),
        },
      })
    }
  } catch (e) {
    problem.value = e instanceof Error ? e.message : String(e)
  }
}
function openThreadItem(t: ThreadInboxItem) {
  activeBranch.value = { roomId: t.roomId, rootSeq: t.rootSeq }
  focusedRouteMessage.value = null
  focusedRouteBranch.value = { roomId: t.roomId, rootSeq: t.rootSeq }
  const sameRoom = active.value === t.roomId
  active.value = t.roomId
  target.value = ''
  list.value = false
  creating.value = false
  problem.value = ''
  preference('last', t.roomId)
  if (sameRoom) {
    threadView.value?.reopenBranch(t.rootSeq)
  }
}
function locateThreadRootInMain(t: ThreadInboxItem) {
  activeBranch.value = null
  focusedRouteBranch.value = null
  focusedRouteMessage.value = { roomId: t.roomId, seq: t.rootSeq }
  const sameRoom = active.value === t.roomId
  active.value = t.roomId
  target.value = ''
  list.value = false
  creating.value = false
  problem.value = ''
  preference('last', t.roomId)
  if (sameRoom) {
    threadView.value?.closeBranch()
    threadView.value?.reopenMessage(t.rootSeq)
  }
}
function onRoomBranchChange(rootSeq: number | null) {
  if (rootSeq === null) {
    activeBranch.value = null
    branchDraftTick.value++
  } else if (current.value) {
    activeBranch.value = { roomId: current.value.id, rootSeq }
  }
}
function threadMenu(event: MouseEvent | KeyboardEvent, t: ThreadInboxItem) {
  const isUnread = t.unread > 0 || t.manualUnread
  const items: ContextAction[] = [
    {
      id: 'pin',
      label: t.pinned ? '取消置顶' : '置顶',
      icon: 'ri-skip-up-line',
      run: () => runThreadOrganize(t, { pinned: !t.pinned }),
    },
    {
      id: 'unread',
      label: isUnread ? '标为已读' : '标为未读',
      icon: 'ri-chat-unread-line',
      run: () =>
        isUnread
          ? store.markThreadRead(t.roomId, t.rootSeq, Math.max(t.lastSeq, t.rootSeq)).catch((e) => {
              problem.value = e instanceof Error ? e.message : String(e)
            })
          : runThreadOrganize(t, { unread: true }),
    },
    {
      id: 'flag',
      label: t.flagged ? '取消标记' : '标记',
      icon: 'ri-flag-line',
      run: () => runThreadOrganize(t, { flagged: !t.flagged }),
    },
    {
      id: 'mute',
      label: t.muted ? '取消免打扰' : '消息免打扰',
      icon: 'ri-notification-off-line',
      run: () => runThreadOrganize(t, { muted: !t.muted }),
    },
    {
      id: 'rename',
      label: '重命名分支',
      icon: 'ri-edit-line',
      run: () => startRenameThread(t),
    },
    {
      id: 'done',
      label: t.completed ? '恢复分支' : '完成分支',
      icon: t.completed ? 'ri-arrow-go-back-line' : 'ri-check-line',
      run: () => toggleThreadCompleteWithUndo(t),
    },
    {
      id: 'archive',
      label: t.archived ? '取消归档' : '归档',
      icon: 'ri-inbox-archive-line',
      run: () => toggleThreadArchiveWithUndo(t),
    },
    {
      id: 'locate-root',
      label: '定位到主聊原消息',
      icon: 'ri-corner-up-left-line',
      separatorBefore: true,
      run: () => locateThreadRootInMain(t),
    },
  ]
  void menu.value?.openAt(event, threadDisplayTitle(t), items)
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
    activeBranch.value = null
    existingThread?.closeBranch()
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
  if (filter.value === '分支') return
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
    branchScope.value = 'related'
    completedFoldOpen.value = false
    activeBranch.value = null
    tagRoom.value = undefined
    renamingThread.value = null
    renameTitle.value = ''
    renameError.value = ''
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
function refreshBranchDrafts() {
  branchDraftTick.value++
}
onMounted(() => {
  window.addEventListener('wao-open-room', nativeOpen)
  window.addEventListener('wao-chat-jump-latest', handleShortcutJumpLatest)
  window.addEventListener('storage', refreshBranchDrafts)
  window.addEventListener('focus', refreshBranchDrafts)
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
  window.removeEventListener('storage', refreshBranchDrafts)
  window.removeEventListener('focus', refreshBranchDrafts)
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
        <form
          v-if="renamingThread"
          class="im-thread-rename-form"
          data-testid="thread-rename-form"
          @submit.prevent="submitRenameThread"
          @keydown.esc.prevent.stop="cancelRenameThread"
        >
          <div class="im-row">
            <input
              ref="renameInputRef"
              v-model="renameTitle"
              class="im-field im-grow"
              maxlength="40"
              aria-label="重命名分支"
              placeholder="分支标题（≤40 字，留空恢复自动摘要）"
              data-testid="thread-rename-input"
              :disabled="renameSaving"
            />
            <button type="submit" class="im-thread-rename-btn" :disabled="renameSaving">保存</button>
            <button type="button" class="im-thread-rename-btn" :disabled="renameSaving" @click="cancelRenameThread">取消</button>
          </div>
          <p v-if="renameError" class="im-thread-rename-error" role="alert">{{ renameError }}</p>
        </form>
        <div
          v-if="filter === '分支'"
          class="im-branch-scope-bar"
          role="tablist"
          aria-label="分支筛选范围"
          data-testid="branch-scope-switcher"
        >
          <button
            type="button"
            role="tab"
            class="im-branch-scope-tab"
            :aria-selected="branchScope === 'related'"
            :class="{ 'is-active': branchScope === 'related' }"
            data-testid="branch-scope-related"
            @click="branchScope = 'related'"
          >与我相关</button>
          <button
            type="button"
            role="tab"
            class="im-branch-scope-tab"
            :aria-selected="branchScope === 'all'"
            :class="{ 'is-active': branchScope === 'all' }"
            data-testid="branch-scope-all"
            @click="branchScope = 'all'"
          >全部群分支</button>
        </div>
        <input v-if="searchingList"
          v-model="query"
          type="search"
          class="im-field"
          placeholder="搜索会话、分支、成员或最新消息"
          aria-label="搜索会话"
        />
        <p v-if="problem" role="alert">{{ problem }}</p>
        <div class="im-scroll im-grow im-inbox-list">
          <div v-if="findingRooms || (!store.ready && !store.error)" aria-busy="true"></div>
          <div
            v-else-if="store.ready && !shownEntries.length && !showVirtualSelfEntry"
            class="im-inbox-empty"
            :data-testid="filter === '分支' ? 'branch-filter-empty' : 'inbox-empty'"
          >
            <template v-if="filter === '分支' && !query.trim()">
              <p class="im-branch-empty-title">暂无进行中的分支讨论</p>
              <p class="im-branch-empty-hint">在任意消息上点「分支回复」即可展开专项讨论</p>
            </template>
            <template v-else>
              <p class="im-caption">
                {{ store.state.rooms.length || store.threads.length ? '没有匹配的会话或分支' : '暂无会话' }}
              </p>
              <WaoButton
                v-if="!store.state.rooms.length && !store.threads.length"
                class="im-inbox-empty-cta"
                variant="primary"
                @click="start()"
                >发起会话</WaoButton
              >
            </template>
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
          <template v-for="entry in shownEntries" :key="entry.key">
            <button
              v-if="entry.kind === 'room'"
              class="im-contact im-row"
              :class="{ 'im-contact-self': isSelfRoom(entry.room) }"
              :aria-label="isSelfRoom(entry.room) ? `${name(entry.room)}（我）` : undefined"
              :aria-pressed="entry.room.id === active && !activeBranch"
              :data-room-id="entry.room.id"
              @contextmenu.prevent="roomMenu($event, entry.room)"
              @keydown.shift.f10.prevent="roomMenu($event, entry.room)"
              @keydown.context-menu.prevent="roomMenu($event, entry.room)"
              @click="open(entry.room.id)"
            >
              <GroupAvatar v-if="!entry.room.direct" :room="entry.room" /><span v-else class="im-avatar">
                <ChatAvatarImage :src="directAvatar(entry.room)">{{ avatarMonogram(name(entry.room)) }}</ChatAvatarImage>
                <PresenceBadge v-if="!isSelfRoom(entry.room)" dot :state="store.presenceFor(directPeer(entry.room)?.memberId)" />
              </span>
              <span class="im-grow im-contact-body">
                <span class="im-contact-head">
                  <b class="im-clip im-row-title"
                    ><span class="im-clip">{{ name(entry.room) }}</span>
                    <span v-if="isSelfRoom(entry.room)" class="im-self-badge">我</span>
                    <i v-if="entry.room.flagged" class="ri-flag-line" />
                    <small v-if="entry.room.label">{{ entry.room.label }}</small></b
                  ><span
                    v-if="roomLiveCallBadge(entry.room)"
                    class="im-call-live-pill"
                    :data-call-mode="roomLiveCallBadge(entry.room)!.mode"
                    data-testid="room-list-call-badge"
                  >
                    <svg
                      v-if="roomLiveCallBadge(entry.room)!.mode === 'screen'"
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
                      v-else-if="roomLiveCallBadge(entry.room)!.mode === 'video'"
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
                    <span>{{ roomLiveCallBadge(entry.room)!.label }}</span>
                  </span>
                  <small v-else class="im-time">{{ formatInboxTime(entry.room.updatedAt) }}</small>
                </span>
                <span class="im-contact-foot">
                  <small
                    v-if="roomTypingText(entry.room)"
                    class="im-clip im-preview im-preview-typing"
                    :title="roomTypingText(entry.room)"
                    data-testid="room-list-typing"
                  >
                    <TypingIndicatorDots size="xs" class="im-preview-typing-dots" />
                    <span class="im-preview-typing-text">{{ roomTypingText(entry.room) }}</span>
                  </small>
                  <small v-else class="im-clip im-preview">{{ plainPreview(store.roomPreview(entry.room)) || (isSelfRoom(entry.room) ? '起草消息、记灵感或 @ 我的分身' : '开始聊天吧') }}</small>
                  <span v-if="entry.room.pinned || entry.room.muted || entry.room.unread || entry.room.manualUnread" class="im-status"
                    ><i
                      v-if="entry.room.pinned"
                      class="im-flag im-flag-pin ri-pushpin-line"
                      role="img"
                      aria-label="已置顶"
                      title="已置顶"
                    /><i
                      v-if="entry.room.muted"
                      class="im-flag im-flag-mute ri-notification-off-line"
                      role="img"
                      aria-label="消息免打扰"
                      title="消息免打扰"
                    /><strong
                      v-if="entry.room.unread"
                      class="im-badge"
                      :class="{ 'im-badge-muted': entry.room.muted }"
                      :aria-label="entry.room.unread + ' 条未读'"
                      >{{ entry.room.unread }}</strong
                    ><strong
                      v-else-if="entry.room.manualUnread"
                      class="im-badge im-badge-dot"
                      :class="{ 'im-badge-muted': entry.room.muted }"
                      role="img"
                      aria-label="标记为未读"
                    ></strong
                  ></span>
                </span>
              </span>
            </button>
            <button
              v-else
              class="im-contact im-contact-thread im-row"
              :aria-pressed="isThreadSelected(entry.thread)"
              :data-thread-key="`${entry.thread.roomId}:${entry.thread.rootSeq}`"
              data-testid="inbox-thread-item"
              @contextmenu.prevent="threadMenu($event, entry.thread)"
              @keydown.shift.f10.prevent="threadMenu($event, entry.thread)"
              @keydown.context-menu.prevent="threadMenu($event, entry.thread)"
              @click="openThreadItem(entry.thread)"
            >
              <span class="im-avatar-wrap">
                <GroupAvatar
                  v-if="parentRoomForThread(entry.thread) && !parentRoomForThread(entry.thread)!.direct"
                  :room="parentRoomForThread(entry.thread)!"
                />
                <span v-else class="im-avatar">
                  <ChatAvatarImage
                    :src="parentRoomForThread(entry.thread) ? directAvatar(parentRoomForThread(entry.thread)!) : undefined"
                  >{{ avatarMonogram(threadRoomTitle(entry.thread)) }}</ChatAvatarImage>
                </span>
                <span class="im-branch-avatar-badge" aria-hidden="true">
                  <i class="ri-git-branch-line" />
                </span>
              </span>
              <span class="im-grow im-contact-body">
                <span class="im-contact-head">
                  <b class="im-clip im-row-title"
                    ><span class="im-clip">{{ threadDisplayTitle(entry.thread) }}</span>
                    <span
                      v-if="entry.thread.archived"
                      class="im-thread-archived-tag"
                      data-testid="thread-archived-tag"
                    >已归档</span></b
                  >
                  <small class="im-time">{{ formatInboxTime(entry.thread.updatedAt) }}</small>
                </span>
                <span class="im-contact-foot">
                  <small v-if="threadDraftText(entry.thread)" class="im-clip im-preview">
                    <span class="im-preview-draft-tag">[草稿]</span> {{ threadDraftText(entry.thread) }}
                  </small>
                  <small v-else class="im-clip im-preview">{{ threadSubtitleText(entry.thread) }}</small>
                  <span
                    v-if="entry.thread.pinned || entry.thread.flagged || entry.thread.muted || entry.thread.unread || entry.thread.manualUnread"
                    class="im-status"
                  >
                    <i
                      v-if="entry.thread.pinned"
                      class="im-flag im-flag-pin ri-pushpin-line"
                      role="img"
                      aria-label="已置顶"
                      title="已置顶"
                    />
                    <i
                      v-if="entry.thread.flagged"
                      class="im-flag im-flag-marked ri-flag-line"
                      role="img"
                      aria-label="已标记"
                      title="已标记"
                    />
                    <i
                      v-if="entry.thread.muted"
                      class="im-flag im-flag-mute ri-notification-off-line"
                      role="img"
                      aria-label="消息免打扰"
                      title="消息免打扰"
                    />
                    <strong
                      v-if="entry.thread.unread"
                      class="im-badge"
                      :class="{ 'im-badge-muted': entry.thread.muted }"
                      :aria-label="entry.thread.unread + ' 条未读'"
                      >{{ entry.thread.unread }}</strong
                    >
                    <strong
                      v-else-if="entry.thread.manualUnread"
                      class="im-badge im-badge-dot"
                      :class="{ 'im-badge-muted': entry.thread.muted }"
                      role="img"
                      aria-label="标记为未读"
                    />
                  </span>
                </span>
              </span>
            </button>
          </template>
          <div v-if="showCompletedFold" class="im-completed-fold" data-testid="inbox-completed-fold">
            <button
              type="button"
              class="im-completed-fold-toggle"
              :aria-expanded="completedFoldOpen"
              data-testid="inbox-completed-fold-toggle"
              @click="completedFoldOpen = !completedFoldOpen"
            >
              <span>已完成（{{ completedEntries.length }}）</span>
              <span class="im-completed-fold-caret" aria-hidden="true">{{ completedFoldOpen ? '▾' : '▸' }}</span>
            </button>
            <div v-if="completedFoldOpen" class="im-completed-fold-list" data-testid="inbox-completed-fold-list">
              <template v-for="entry in completedEntries" :key="entry.key">
                <button
                  v-if="entry.kind === 'room'"
                  class="im-contact im-contact-done im-row"
                  :aria-pressed="entry.room.id === active && !activeBranch"
                  :data-room-id="entry.room.id"
                  @contextmenu.prevent="roomMenu($event, entry.room)"
                  @keydown.shift.f10.prevent="roomMenu($event, entry.room)"
                  @keydown.context-menu.prevent="roomMenu($event, entry.room)"
                  @click="open(entry.room.id)"
                >
                  <GroupAvatar v-if="!entry.room.direct" :room="entry.room" /><span v-else class="im-avatar">
                    <ChatAvatarImage :src="directAvatar(entry.room)">{{ avatarMonogram(name(entry.room)) }}</ChatAvatarImage>
                  </span>
                  <span class="im-grow im-contact-body">
                    <span class="im-contact-head">
                      <b class="im-clip im-row-title"><span class="im-clip">{{ name(entry.room) }}</span></b>
                      <small class="im-time">{{ formatInboxTime(entry.room.updatedAt) }}</small>
                    </span>
                    <span class="im-contact-foot">
                      <small class="im-clip im-preview">{{ plainPreview(store.roomPreview(entry.room)) || '已完成会话' }}</small>
                    </span>
                  </span>
                </button>
                <button
                  v-else
                  class="im-contact im-contact-thread im-contact-done im-row"
                  :aria-pressed="isThreadSelected(entry.thread)"
                  :data-thread-key="`${entry.thread.roomId}:${entry.thread.rootSeq}`"
                  data-testid="inbox-completed-thread-item"
                  @contextmenu.prevent="threadMenu($event, entry.thread)"
                  @keydown.shift.f10.prevent="threadMenu($event, entry.thread)"
                  @keydown.context-menu.prevent="threadMenu($event, entry.thread)"
                  @click="openThreadItem(entry.thread)"
                >
                  <span class="im-avatar-wrap">
                    <GroupAvatar
                      v-if="parentRoomForThread(entry.thread) && !parentRoomForThread(entry.thread)!.direct"
                      :room="parentRoomForThread(entry.thread)!"
                    />
                    <span v-else class="im-avatar">
                      <ChatAvatarImage
                        :src="parentRoomForThread(entry.thread) ? directAvatar(parentRoomForThread(entry.thread)!) : undefined"
                      >{{ avatarMonogram(threadRoomTitle(entry.thread)) }}</ChatAvatarImage>
                    </span>
                    <span class="im-branch-avatar-badge" aria-hidden="true">
                      <i class="ri-git-branch-line" />
                    </span>
                  </span>
                  <span class="im-grow im-contact-body">
                    <span class="im-contact-head">
                      <b class="im-clip im-row-title"
                        ><span class="im-clip">{{ threadDisplayTitle(entry.thread) }}</span>
                        <span
                          v-if="entry.thread.archived"
                          class="im-thread-archived-tag"
                          data-testid="thread-archived-tag"
                        >已归档</span></b
                      >
                      <small class="im-time">{{ formatInboxTime(entry.thread.updatedAt) }}</small>
                    </span>
                    <span class="im-contact-foot">
                      <small class="im-clip im-preview">{{ threadSubtitleText(entry.thread) }}</small>
                    </span>
                  </span>
                </button>
              </template>
            </div>
          </div>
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
      @branch-change="onRoomBranchChange"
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
