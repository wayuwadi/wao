<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { isNavigationFailure, NavigationFailureType, useRouter } from 'vue-router'
import { useSessionStore } from '@/stores/session'
import { useConversations, initialRoom } from '@/stores/conversations'
import { avatarUrl, configure, organizeRoom, createRoom, type Room } from '@/api/conversations'
import { contacts as fetchMembers } from '@/api/conversations'
import { createVisibilityPoller } from '@/composables/visibilityPolling'
import { useTheme } from '@/composables/theme'
import ContextActionMenu from '@/components/ui/ContextActionMenu.vue'
import type { ContextAction } from '@/types/contextAction'
import WaoEmptyState from '@/components/ui/WaoEmptyState.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import PersonalAvatar from '@/components/chat/PersonalAvatar.vue'
import RoomThread from '@/components/chat/RoomThread.vue'
import ConversationSky from '@/components/chat/ConversationSky.vue'
import type { Member } from '@/types'
import '@/styles/communication.css'

const session = useSessionStore(),
  store = useConversations(),
  router = useRouter()
const { effective, setTheme, mode: useMode } = useTheme()
const me = computed(() => session.userId)
const webPermission = ref(typeof Notification !== 'undefined' ? Notification.permission : undefined)
const browserNotifications = !('__TAURI_INTERNALS__' in window) && !!webPermission.value
async function enableNotifications() {
  try { webPermission.value = await Notification.requestPermission() } catch { webPermission.value = 'denied' }
}
const detached = computed(() => router.currentRoute.value.name === 'communication-window')
const folded = ref(false)
function fold(value: boolean) {
  folded.value = value
  preference('folded', String(value))
}
const active = ref(''),
  list = ref(false),
  creating = ref(false),
  appearance = ref(false)
const query = ref(''),
  filter = ref('全部'),
  contacts = ref<Member[]>([]),
  selected = ref<string[]>([]),
  title = ref('')
const groupMode = ref(false), searchingList = ref(false)
const menu = ref<InstanceType<typeof ContextActionMenu>>()
const tagRoom = ref<Room>(), tag = ref('')
const loading = ref(false),
  problem = ref(''),
  nonce = ref(''),
  root = ref<HTMLElement>()
const skin = ref('经典'),
  fx = ref(2),
  skins = ['经典', '极光', '冰川', '纸墨', '森林', '星云']
const sky = ref<InstanceType<typeof ConversationSky>>()
const current = computed(() => store.state.rooms.find((r) => r.id === active.value))
const people = (id: string) => store.state.people.filter((p) => p.roomId === id)
const directAvatar = (r: Room) => {
  const p = r.direct && people(r.id).find(p => p.memberId !== me.value)
  return p && p.avatarVersion ? avatarUrl(p.memberId,p.avatarVersion) : undefined
}
const name = (r: Room) =>
  r.direct ? people(r.id).find((p) => p.memberId !== me.value)?.name || '私聊' : r.title
const shown = computed(() =>
  store.state.rooms.filter(
    (r) =>
      (filter.value === '已完成' ? r.completed : !r.completed) &&
      (filter.value === '未读' ? (r.unread || r.manualUnread) : filter.value === '标记' ? r.flagged : filter.value === '群聊' ? !r.direct : true) &&
      [name(r), r.preview, r.label, ...people(r.id).map((p) => p.name)]
        .join(' ')
        .toLowerCase()
        .includes(query.value.trim().toLowerCase()),
  ),
)
async function updateRoom(fn: () => Promise<void>) {
  try { await fn(); await store.refresh() }
  catch (e) { problem.value = String(e) }
}
function selectFilter(value: string) {
  filter.value = value
  if (!shown.value.some(r => r.id === active.value)) active.value = shown.value[0]?.id || ''
}
function listMenu(event: MouseEvent) {
  const items: ContextAction[] = ['全部','未读','群聊','标记','已完成'].map(label => ({
    id:label,label,checked:label === filter.value,run:() => selectFilter(label),
  }))
  items.push({id:'new',label:'发起会话',icon:'ri-chat-new-line',separatorBefore:true,run:() => start()},
    {id:'group',label:'创建群聊',icon:'ri-group-line',run:() => start([],true)},
    {id:'search',label:'搜索会话',icon:'ri-search-line',run:() => { searchingList.value = !searchingList.value; query.value = '' }})
  if (browserNotifications && webPermission.value === 'default')
    items.push({id:'notify',label:'开启桌面通知',icon:'ri-notification-line',run:enableNotifications})
  if (current.value) items.push({id:'fold',label:'收起会话列表',icon:'ri-sidebar-fold-line',run:() => fold(true)})
  void menu.value?.openAt(event,'消息',items,event.currentTarget as HTMLElement)
}
async function externalRoom(r: Room) {
  if (window.waoDesktop?.openCommunication) await window.waoDesktop.openCommunication(r.id)
  else window.open(router.resolve({name:'communication-window',query:{room:r.id}}).href,'_blank','noopener,popup,width=1040,height=760')
}
function roomMenu(event: MouseEvent | KeyboardEvent, r: Room) {
  const unread = !!(r.unread || r.manualUnread)
  const items: ContextAction[] = [
    {id:'pin',label:r.pinned?'取消置顶':'置顶',icon:'ri-skip-up-line',run:() => updateRoom(() => configure(r.id,{pinned:!r.pinned}))},
    {id:'unread',label:unread?'标为已读':'标为未读',icon:'ri-chat-unread-line',run:() => updateRoom(() => organizeRoom(r.id,{unread:!unread}))},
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
  try {
    const k = 'wao.im.' + me.value + '.' + key
    if (value !== undefined) localStorage.setItem(k, value)
    return localStorage.getItem(k)
  } catch {
    return null
  }
}
const threadView = ref<InstanceType<typeof RoomThread>>()
function open(id: string) {
  if (active.value === id && !list.value && !creating.value) threadView.value?.openLatest()
  active.value = id
  const room = store.state.rooms.find(r => r.id === id)
  if (room?.manualUnread) void updateRoom(() => organizeRoom(id,{unread:false}))
  list.value = false
  creating.value = false
  appearance.value = false
  problem.value = ''
  preference('last', id)
}
let target = ''
watch(() => router.currentRoute.value.query.room, (id) => {
  target = typeof id === 'string' ? id : ''
  if (target && store.state.rooms.some(r => r.id === target)) { open(target); target = '' }
}, { immediate: true })
// A tray click may repeat the same URL after a manual switch to another room.
const stopRepeatOpen = router.afterEach((to, _from, failure) => {
  if (to.name === 'communication' && typeof to.query.room === 'string' &&
      isNavigationFailure(failure, NavigationFailureType.duplicated) &&
      store.state.rooms.some(r => r.id === to.query.room)) open(to.query.room)
})
function restore() {
  if (target && store.state.rooms.some(r => r.id === target)) { open(target); target = ''; return }
  if (!store.ready || (current.value && !!current.value.completed === (filter.value === '已完成'))) return
  const first = initialRoom(store.state.rooms.filter(r => !!r.completed === (filter.value === '已完成')), preference('last'))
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
    filter.value = '全部'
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
    appearance.value = false
    folded.value = preference('folded') === 'true'
    const value = preference('skin')
    skin.value = value && skins.includes(value) ? value : '经典'
    fx.value = Number(preference('fx') ?? 2)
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
    if (root.value?.getClientRects().length && navigator.onLine) await store.refresh()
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
function nativeOpen(event: Event) {
  const room = (event as CustomEvent<string>).detail
  if (room) void router.push({ name:'communication-window', query:{room} })
}
onMounted(() => {
  window.addEventListener('wao-open-room', nativeOpen)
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
    :class="{ 'im-list': list || !current || creating, 'im-no-fx': !fx, 'im-folded': folded && !!current && !creating, 'im-detached': detached }"
    :data-skin="skin"
    @keydown.esc="
      () => {
        appearance = false
        creating = false
      }
    "
  >
    <ConversationSky
      v-if="skin === '极光' && fx"
      ref="sky"
      :dynamic="fx === 2"
      :dark="effective === 'dark'"
    />
    <div v-if="folded && current && !creating" class="im-list-rail">
      <button class="im-icon" title="展开会话列表" aria-label="展开会话列表" @click="fold(false)"><i class="ri-sidebar-unfold-line" /></button>
    </div>
    <aside class="im-inbox">
      <header class="im-row">
        <button class="im-row im-inbox-title" aria-label="消息菜单" aria-haspopup="menu" @click="listMenu"><i class="ri-menu-unfold-line" />{{ creating ? '发起会话' : filter === '全部' ? '消息' : filter }}</button>
        <span class="im-grow" />
        <PersonalAvatar v-if="!creating" :key="me" />
        <button v-if="!creating" class="im-icon" title="搜索会话" aria-label="切换搜索" @click="searchingList = !searchingList; query = ''"><i class="ri-search-line" /></button>
        <button
          class="im-icon"
          :aria-label="creating ? '取消' : '发起会话'"
          @click="creating ? (creating = false) : start()"
        >
          <i :class="creating ? 'ri-close-line' : 'ri-add-line'" />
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
          <p v-if="!store.ready && !store.error" role="status">正在连接…</p>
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
            :aria-pressed="r.id === active"
            @contextmenu.prevent="roomMenu($event,r)" @keydown.shift.f10.prevent="roomMenu($event,r)" @keydown.context-menu.prevent="roomMenu($event,r)"
            @click="open(r.id)"
          >
            <span class="im-avatar" :class="{ 'im-group': !r.direct }"
              ><img v-if="directAvatar(r)" :src="directAvatar(r)" alt="" /><i v-else-if="!r.direct" class="ri-group-line" /><template v-else>{{
                name(r).slice(0, 1)
              }}</template></span
            >
            <span class="im-grow"
              ><b class="im-clip">{{ name(r) }} <i v-if="r.flagged" class="ri-flag-line" /> <small v-if="r.label">{{ r.label }}</small></b
              ><small class="im-clip">{{
                store.state.calls.some((c) => c.roomId === r.id)
                  ? '通话中 · 点击进入'
                  : store.roomPreview(r) || '开始聊天吧'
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
      :visible="!list && !creating"
      @contacts="loadContacts"
      @back="list = true"
      @appearance="appearance = !appearance"
      @group="
        () => {
          start(
            people(current!.id)
              .map((p) => p.memberId)
              .filter((id) => id !== me), true,
          )
        }
      "
      @shine="sky?.play()"
    />
    <div v-else class="im-blank">
      <WaoEmptyState
        v-if="store.ready"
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
    <template v-if="appearance">
      <button class="im-shade" aria-label="关闭外观" @click="appearance = false" />
      <section class="im-pop im-look">
        <header class="im-row">
          <b class="im-grow">消息外观</b
          ><button aria-label="关闭" class="im-icon" @click="appearance = false">
            <i class="ri-close-line" />
          </button>
        </header>
        <div class="im-skins">
          <button
            v-for="s in skins"
            :key="s"
            :data-skin="s"
            :aria-pressed="s === skin"
            @click="
              () => {
                skin = s
                preference('skin', s)
              }
            "
          >
            <span />{{ s }}
          </button>
        </div>
        <div class="im-row im-tabs">
          <button
            v-for="v in ['light', 'dark', 'system'] as const"
            :key="v"
            :aria-pressed="useMode === v"
            @click="setTheme(v)"
          >
            {{ v === 'light' ? '日间' : v === 'dark' ? '夜间' : '跟随系统' }}
          </button>
        </div>
        <div class="im-row im-tabs">
          <button
            v-for="(label, index) in ['关闭', '柔光', '动态']"
            :key="label"
            :aria-pressed="fx === index"
            @click="
              () => {
                fx = index
                preference('fx', String(index))
              }
            "
          >
            {{ label }}
          </button>
          <button
            v-if="skin === '极光' && fx === 2"
            @click="
              () => {
                appearance = false
                sky?.play()
              }
            "
          >
            追光
          </button>
        </div>
      </section>
    </template>
  </section>
</template>
