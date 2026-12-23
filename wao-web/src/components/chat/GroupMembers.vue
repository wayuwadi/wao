<script setup lang="ts">
import { avatarMonogram } from '@/utils/avatarMonogram'
import { computed, ref } from 'vue'
import {
  configure,
  setGroupAdmin,
  removeMembers,
  avatarUrl,
  type Room,
  type Participant,
} from '@/api/conversations'
import { useSessionStore } from '@/stores/session'
import { useConversations } from '@/stores/conversations'
import type { Member } from '@/types'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
const props = defineProps<{
  room: Room
  people: Participant[]
  contacts: Member[]
  owner: boolean
  canManage: boolean
}>()
const emit = defineEmits<{ saved: [] }>()
const rolesOpen = ref(false)
const mode = ref<'' | 'add' | 'remove'>(''),
  query = ref(''),
  search = ref(''),
  selected = ref<string[]>([]),
  busy = ref(false),
  error = ref('')
const shown = computed(() =>
  props.people.filter((p) => p.name.toLowerCase().includes(search.value.trim().toLowerCase())),
)
const candidates = computed(() =>
  mode.value === 'remove'
    ? props.people
        .filter((p) => p.memberId !== props.room.ownerId && (props.owner || !p.groupAdmin))
        .map((p) => ({ id: p.memberId, name: p.name }))
    : props.contacts.filter((m) => !props.people.some((p) => p.memberId === m.id)),
)
const store = useConversations()
const source = ref(''),
  bulk = ref(false),
  bulkText = ref('')
const session = useSessionStore()
const groups = computed(() =>
  store.state.rooms.filter(
    (r) => !r.direct && r.id !== props.room.id && (r.ownerId === session.userId || store.state.people.some(
      p => p.roomId === r.id && p.memberId === session.userId && p.groupAdmin,
    )),
  ),
)
const sourceMembers = computed(() => {
  if (mode.value === 'remove' || query.value.trim() || source.value === 'contacts')
    return candidates.value
  const ids = new Set(
    store.state.people.filter((p) => p.roomId === source.value).map((p) => p.memberId),
  )
  return candidates.value.filter((m) => ids.has(m.id))
})
function applyBulk() {
  const terms = bulkText.value
    .trim()
    .split(/[\s,，、]+/u)
    .filter(Boolean)
  const ids = new Set(selected.value)
  for (const term of terms) {
    const matches = candidates.value.filter((m) => m.id === term || m.name === term)
    if (matches.length !== 1) {
      error.value = '请核对「' + term + '」，同名成员可输入成员 ID。'
      return
    }
    ids.add(matches[0]!.id)
  }
  selected.value = [...ids]
  bulk.value = false
  error.value = ''
}
const filtered = computed(() =>
  sourceMembers.value.filter((m) =>
    (m.name + ' ' + m.id).toLowerCase().includes(query.value.trim().toLowerCase()),
  ),
)
function open(type: 'add' | 'remove') {
  mode.value = type
  source.value = ''
  bulk.value = false
  bulkText.value = ''
  query.value = ''
  selected.value = []
  error.value = ''
}
async function toggleAdmin(person: Participant) {
  if (!props.owner || busy.value) return
  busy.value = true
  error.value = ''
  try {
    await setGroupAdmin(props.room.id, person.memberId, !person.groupAdmin)
    await store.refresh()
  } catch (e) {
    error.value = String(e)
  } finally {
    busy.value = false
  }
}
async function save() {
  if (!selected.value.length || busy.value) return
  busy.value = true
  try {
    if (mode.value === 'add') await configure(props.room.id, { invite: selected.value })
    else await removeMembers(props.room.id, selected.value)
    emit('saved')
    mode.value = ''
  } catch (e) {
    error.value = String(e)
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <section class="im-pref-section">
    <b
      >群成员 <small>{{ people.length }}</small></b
    >
    <input
      v-model="search"
      type="search"
      class="im-field"
      placeholder="搜索群成员"
      aria-label="搜索群成员"
    />
    <div class="im-member-strip">
      <span
        v-for="p in shown"
        :key="p.memberId"
        class="im-avatar"
        :title="p.name + (p.memberId === room.ownerId ? ' · 群主' : p.groupAdmin ? ' · 管理员' : '')"
        :aria-label="p.name"
        ><img
          v-if="p.avatarVersion"
          :src="store.resolveAvatar(avatarUrl(p.memberId, p.avatarVersion))"
          alt=""
        /><template v-else>{{ avatarMonogram(p.name) }}</template></span
      >
      <button
        v-if="canManage"
        class="im-round"
        aria-label="添加群成员"
        title="添加群成员"
        @click="open('add')"
      >
        <i class="ri-add-line" />
      </button>
      <button
        v-if="canManage"
        class="im-round"
        aria-label="移除群成员"
        title="移除群成员"
        @click="open('remove')"
      >
        <i class="ri-subtract-line" />
      </button>
    </div>
    <WaoButton v-if="owner" @click="rolesOpen = true; error = ''; search = ''">设置群管理员</WaoButton>
  </section>
  <SettingsDialogShell v-if="rolesOpen && owner" title="设置群管理员" width="480px"
    :close-disabled="busy" @close="rolesOpen = false">
    <p>管理员可管理机器人、群资料和普通成员。</p>
    <input v-model="search" type="search" class="im-field" placeholder="搜索群成员" aria-label="搜索可设置的成员" />
    <div v-for="p in shown" :key="p.memberId" class="im-row">
      <span class="im-grow">{{ p.name }}</span>
      <small>{{ p.memberId === room.ownerId ? '群主' : p.groupAdmin ? '管理员' : '成员' }}</small>
      <WaoButton v-if="p.memberId !== room.ownerId" :disabled="busy" @click="toggleAdmin(p)">
        {{ p.groupAdmin ? '取消管理员' : '设为管理员' }}
      </WaoButton>
    </div>
    <p v-if="error" role="alert">{{ error }}</p>
  </SettingsDialogShell>
  <SettingsDialogShell
    v-if="mode"
    :title="mode === 'add' ? '添加群成员' : '移除群成员'"
    width="620px"
    height="min(580px,85dvh)"
    :close-disabled="busy"
    @close="mode = ''"
  >
    <div
      class="im-member-dialog"
      @keydown.ctrl.enter.prevent="save"
      @keydown.meta.enter.prevent="save"
    >
      <div>
        <input
          v-model="query"
          type="search"
          placeholder="搜索"
          aria-label="搜索可选成员"
        /><template v-if="bulk">
          <label
            >输入成员姓名或 ID<textarea
              v-model="bulkText"
              rows="5"
              placeholder="可用空格、换行或逗号分隔"
            /></label
          ><WaoButton :disabled="!bulkText.trim()" @click="applyBulk">加入已选</WaoButton>
        </template>
        <template v-else-if="mode === 'add' && !query.trim() && !source">
          <button aria-label="组织内联系人" @click="source = 'contacts'">
            <i class="ri-organization-chart" />组织内联系人 <i class="ri-arrow-right-s-line" />
          </button>
          <button aria-label="我管理的群组" @click="source = 'groups'">
            <i class="ri-group-line" />我管理的群组 <i class="ri-arrow-right-s-line" />
          </button>
        </template>
        <template v-else-if="mode === 'add' && !query.trim() && source === 'groups'">
          <button @click="source = ''">‹ 我管理的群组</button
          ><button v-for="r in groups" :key="r.id" @click="source = r.id">{{ r.title }}</button
          ><small v-if="!groups.length">没有其他群组</small> </template
        ><template v-else>
          <button
            v-if="source && !query.trim()"
            @click="source = source === 'contacts' ? '' : 'groups'"
          >
            ‹
            {{
              source === 'contacts' ? '组织内联系人' : groups.find((r) => r.id === source)?.title
            }}
          </button>
          <label v-for="m in filtered" :key="m.id"
            ><input v-model="selected" type="checkbox" :value="m.id" :disabled="busy" />{{
              m.name
            }}</label
          >
          <small v-if="!filtered.length">没有匹配的成员</small></template
        >
      </div>
      <div>
        <b>已选：{{ selected.length }} 人</b
        ><button
          v-for="m in candidates.filter((m) => selected.includes(m.id))"
          :key="m.id"
          :disabled="busy"
          @click="selected = selected.filter((id) => id !== m.id)"
        >
          {{ m.name }} <i class="ri-close-line" />
        </button>
      </div>
    </div>
    <p v-if="error" role="alert">{{ error }}</p>
    <template #footer
      ><div class="im-dialog-actions">
        <WaoButton
          v-if="mode === 'add'"
          class="im-push-start"
          :disabled="busy"
          @click="() => {
            bulk = !bulk
            error = ''
          }"
          >{{ bulk ? '返回选择' : '批量导入' }}</WaoButton
        ><WaoButton :disabled="busy" @click="mode = ''">取消</WaoButton
        ><WaoButton
          :variant="mode === 'add' ? 'primary' : 'danger'"
          :loading="busy"
          :disabled="!selected.length"
          @click="save"
          >{{ mode === 'add' ? '确定' : '确认移除' }}</WaoButton
        >
      </div></template
    >
  </SettingsDialogShell>
</template>
