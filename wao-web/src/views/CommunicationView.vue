<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { isNavigationFailure, NavigationFailureType, useRouter } from 'vue-router'
import { useSessionStore } from '@/stores/session'
import { useConversations, initialRoom } from '@/stores/conversations'
import { createRoom, type Room } from '@/api/conversations'
import { contacts as fetchMembers } from '@/api/conversations'
import { createVisibilityPoller } from '@/composables/visibilityPolling'
import { useTheme } from '@/composables/theme'
import { useUiStore } from '@/stores/ui'
import WaoEmptyState from '@/components/ui/WaoEmptyState.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import RoomThread from '@/components/chat/RoomThread.vue'
import ConversationSky from '@/components/chat/ConversationSky.vue'
import type { Member } from '@/types'
import '@/styles/communication.css'

const session = useSessionStore(),
  store = useConversations(),
  router = useRouter(),
  ui = useUiStore()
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
const name = (r: Room) =>
  r.direct ? people(r.id).find((p) => p.memberId !== me.value)?.name || '私聊' : r.title
const shown = computed(() =>
  store.state.rooms.filter(
    (r) =>
      (filter.value === '全部' || (filter.value === '未读' ? r.unread : !r.direct)) &&
      [name(r), r.preview, ...people(r.id).map((p) => p.name)]
        .join(' ')
        .toLowerCase()
        .includes(query.value.trim().toLowerCase()),
  ),
)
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
  if (!store.ready || current.value) return
  const first = initialRoom(store.state.rooms, preference('last'))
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
function start(ids: string[] = []) {
  fold(false)
  selected.value = ids
  creating.value = true
  title.value = ''
  nonce.value = crypto.randomUUID()
  problem.value = ''
  void loadContacts()
}
watch([selected, title], () => { nonce.value = crypto.randomUUID() })
async function create() {
  if (loading.value || !selected.value.length) return
  const key = generation
  loading.value = true
  try {
    const id = await createRoom(selected.value, title.value, nonce.value)
    if (key !== generation) return
    await store.refresh()
    if (key === generation) open(id)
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
onMounted(() => {
  poll.start()
  window.addEventListener('online', resume)
})
onBeforeUnmount(() => {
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
        <h2 class="im-grow">{{ creating ? '发起会话' : '消息' }}</h2>
        <button v-if="current && !creating" class="im-icon im-fold" aria-label="收起会话列表" title="收起会话列表" @click="fold(true)"><i class="ri-sidebar-fold-line" /></button>
        <button class="im-icon" aria-label="外观" @click="appearance = !appearance">
          <i class="ri-palette-line" />
        </button>
        <button
          class="im-icon"
          :aria-label="creating ? '取消' : '发起会话'"
          @click="creating ? (creating = false) : start()"
        >
          <i :class="creating ? 'ri-close-line' : 'ri-edit-box-line'" />
        </button>
      </header>
      <template v-if="creating">
        <p class="im-caption">选择一人私聊，选择多人创建群聊</p>
        <input
          v-if="selected.length > 1"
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
          :disabled="!selected.length"
          variant="primary"
          @click="create"
          >{{ selected.length > 1 ? '创建群聊' : '开始聊天' }}</WaoButton
        >
      </template>
      <template v-else>
        <button v-if="browserNotifications && webPermission === 'default'" class="im-row im-notification-optin" @click="enableNotifications"><i class="ri-notification-3-line" />开启桌面通知</button>
        <small v-else-if="browserNotifications && webPermission === 'denied'" class="im-caption">浏览器已关闭桌面通知，可在网站权限中开启。</small>
        <input
          v-model="query"
          type="search"
          class="im-field"
          placeholder="搜索会话、成员或最新消息"
          aria-label="搜索会话"
        />
        <div v-if="store.state.rooms.length" class="im-recent" aria-label="最近会话">
          <button v-for="r in store.state.rooms.slice(0, 4)" :key="r.id" :title="name(r)" :aria-label="'打开' + name(r)" @click="open(r.id)">
            <span class="im-avatar">{{ name(r).slice(0, 1) }}</span><small>{{ name(r) }}</small>
          </button>
        </div>
        <p v-if="problem" role="alert">{{ problem }}</p>
        <div class="im-row im-tabs">
          <button
            v-for="item in ['全部', '未读', '群聊']"
            :key="item"
            :aria-pressed="item === filter"
            @click="filter = item"
          >
            {{ item }}
          </button>
        </div>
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
            @click="open(r.id)"
          >
            <span class="im-avatar" :class="{ 'im-group': !r.direct }"
              ><i v-if="!r.direct" class="ri-group-line" /><template v-else>{{
                name(r).slice(0, 1)
              }}</template></span
            >
            <span class="im-grow"
              ><b class="im-clip">{{ name(r) }}</b
              ><small class="im-clip">{{
                store.state.calls.some((c) => c.roomId === r.id)
                  ? '通话中 · 点击进入'
                  : store.roomPreview(r) || '开始聊天吧'
              }}</small></span
            >
            <span class="im-end"
              ><small>{{ r.updatedAt.slice(11, 16) }}</small
              ><strong v-if="r.unread" class="im-badge">{{ r.unread }}</strong
              ><i
                v-else-if="r.pinned || r.muted"
                :class="r.pinned ? 'ri-pushpin-line' : 'ri-notification-off-line'"
            /></span>
          </button>
        </div>
        <button v-if="!detached" class="im-row im-legacy" @click="ui.openChat()">
          <i class="ri-archive-line" />组织共享聊天与复盘<i class="ri-arrow-right-s-line" />
        </button>
      </template>
    </aside>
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
              .filter((id) => id !== me),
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
