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
import WaoField from '@/components/ui/WaoField.vue'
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
  adminSearch = ref(''),
  selected = ref<string[]>([]),
  busy = ref(false),
  error = ref('')
const shown = computed(() =>
  props.people.filter((p) => p.name.toLowerCase().includes(search.value.trim().toLowerCase())),
)
const adminShown = computed(() =>
  props.people.filter((p) => p.name.toLowerCase().includes(adminSearch.value.trim().toLowerCase())),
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
    <WaoButton v-if="owner" @click="rolesOpen = true; error = ''; adminSearch = ''">设置群管理员</WaoButton>
  </section>
  <SettingsDialogShell
    v-if="rolesOpen && owner"
    title="设置群管理员"
    description="管理员可管理机器人、群资料和普通成员。"
    icon="ri-shield-user-line"
    width="480px"
    height="auto"
    :close-disabled="busy"
    @close="rolesOpen = false"
  >
    <div class="group-admin-dialog">
      <WaoField label="搜索群成员">
        <template #default="{ id }">
          <input
            :id="id"
            v-model="adminSearch"
            type="search"
            class="group-search-input"
            placeholder="输入成员姓名筛选"
            aria-label="搜索可设置的成员"
          />
        </template>
      </WaoField>
      <div class="group-admin-list">
        <div v-for="p in adminShown" :key="p.memberId" class="group-admin-row">
          <span class="group-mini-avatar" aria-hidden="true">
            <img
              v-if="p.avatarVersion"
              :src="store.resolveAvatar(avatarUrl(p.memberId, p.avatarVersion))"
              alt=""
            />
            <template v-else>{{ avatarMonogram(p.name) }}</template>
          </span>
          <span class="group-admin-name" :title="p.name">{{ p.name }}</span>
          <span
            class="group-role-badge"
            :class="{
              'is-owner': p.memberId === room.ownerId,
              'is-admin': p.memberId !== room.ownerId && p.groupAdmin,
            }"
            >{{ p.memberId === room.ownerId ? '群主' : p.groupAdmin ? '管理员' : '成员' }}</span
          >
          <WaoButton
            v-if="p.memberId !== room.ownerId"
            class="group-admin-action"
            :variant="p.groupAdmin ? 'secondary' : 'primary'"
            :disabled="busy"
            @click="toggleAdmin(p)"
          >
            {{ p.groupAdmin ? '取消管理员' : '设为管理员' }}
          </WaoButton>
        </div>
        <p v-if="!adminShown.length" class="group-empty-hint">没有匹配的群成员</p>
      </div>
      <p v-if="error" class="group-dialog-error" role="alert">{{ error }}</p>
    </div>
  </SettingsDialogShell>
  <SettingsDialogShell
    v-if="mode"
    :title="mode === 'add' ? '添加群成员' : '移除群成员'"
    :icon="mode === 'add' ? 'ri-user-add-line' : 'ri-user-unfollow-line'"
    width="640px"
    height="min(580px,85dvh)"
    :close-disabled="busy"
    @close="mode = ''"
  >
    <div class="group-member-wrap">
      <div
        class="group-member-dialog"
        @keydown.ctrl.enter.prevent="save"
        @keydown.meta.enter.prevent="save"
      >
        <div class="group-member-pane">
          <input
            v-model="query"
            type="search"
            class="group-search-input"
            placeholder="搜索成员姓名或 ID"
            aria-label="搜索可选成员"
          />
          <template v-if="bulk">
            <WaoField label="输入成员姓名或 ID" hint="可用空格、换行或逗号分隔">
              <template #default="{ id }">
                <textarea
                  :id="id"
                  v-model="bulkText"
                  rows="5"
                  placeholder="例如：张三, 李四"
                />
              </template>
            </WaoField>
            <WaoButton :disabled="!bulkText.trim()" @click="applyBulk">加入已选</WaoButton>
          </template>
          <template v-else-if="mode === 'add' && !query.trim() && !source">
            <button type="button" class="group-nav-btn" aria-label="组织内联系人" @click="source = 'contacts'">
              <i class="ri-organization-chart group-nav-icon" aria-hidden="true" />
              <span class="group-nav-label">组织内联系人</span>
              <i class="ri-arrow-right-s-line group-nav-chevron" aria-hidden="true" />
            </button>
            <button type="button" class="group-nav-btn" aria-label="我管理的群组" @click="source = 'groups'">
              <i class="ri-group-line group-nav-icon" aria-hidden="true" />
              <span class="group-nav-label">我管理的群组</span>
              <i class="ri-arrow-right-s-line group-nav-chevron" aria-hidden="true" />
            </button>
          </template>
          <template v-else-if="mode === 'add' && !query.trim() && source === 'groups'">
            <button type="button" class="group-back-btn" @click="source = ''">
              <i class="ri-arrow-left-s-line" aria-hidden="true" />
              <span>我管理的群组</span>
            </button>
            <button
              v-for="r in groups"
              :key="r.id"
              type="button"
              class="group-nav-btn"
              @click="source = r.id"
            >
              <i class="ri-group-line group-nav-icon" aria-hidden="true" />
              <span class="group-nav-label">{{ r.title }}</span>
              <i class="ri-arrow-right-s-line group-nav-chevron" aria-hidden="true" />
            </button>
            <p v-if="!groups.length" class="group-empty-hint">没有其他群组</p>
          </template>
          <template v-else>
            <button
              v-if="source && !query.trim()"
              type="button"
              class="group-back-btn"
              @click="source = source === 'contacts' ? '' : 'groups'"
            >
              <i class="ri-arrow-left-s-line" aria-hidden="true" />
              <span>{{
                source === 'contacts' ? '组织内联系人' : groups.find((r) => r.id === source)?.title
              }}</span>
            </button>
            <label
              v-for="m in filtered"
              :key="m.id"
              class="group-pick-row"
              :class="{ 'is-checked': selected.includes(m.id) }"
            >
              <input v-model="selected" type="checkbox" class="group-pick-check" :value="m.id" :disabled="busy" />
              <span class="group-mini-avatar" aria-hidden="true">{{ avatarMonogram(m.name) }}</span>
              <span class="group-pick-name">{{ m.name }}</span>
            </label>
            <p v-if="!filtered.length" class="group-empty-hint">没有匹配的成员</p>
          </template>
        </div>
        <div class="group-member-pane group-selected-pane">
          <div class="group-selected-head">
            <b>已选：{{ selected.length }} 人</b>
          </div>
          <div v-if="selected.length" class="group-selected-list">
            <button
              v-for="m in candidates.filter((m) => selected.includes(m.id))"
              :key="m.id"
              type="button"
              class="group-selected-chip"
              :disabled="busy"
              @click="selected = selected.filter((id) => id !== m.id)"
            >
              <span class="group-mini-avatar" aria-hidden="true">{{ avatarMonogram(m.name) }}</span>
              <span class="group-selected-name">{{ m.name }}</span>
              <i class="ri-close-line group-selected-remove" aria-hidden="true" />
            </button>
          </div>
          <p v-else class="group-empty-hint">请从左侧选择成员</p>
        </div>
      </div>
      <p v-if="error" class="group-dialog-error" role="alert">{{ error }}</p>
    </div>
    <template #footer>
      <div class="group-dialog-actions">
        <WaoButton
          v-if="mode === 'add'"
          class="group-push-start"
          :disabled="busy"
          @click="() => {
            bulk = !bulk
            error = ''
          }"
          >{{ bulk ? '返回选择' : '批量导入' }}</WaoButton
        >
        <WaoButton :disabled="busy" @click="mode = ''">取消</WaoButton>
        <WaoButton
          :variant="mode === 'add' ? 'primary' : 'danger'"
          :loading="busy"
          :disabled="!selected.length"
          @click="save"
          >{{ mode === 'add' ? '确定' : '确认移除' }}</WaoButton
        >
      </div>
    </template>
  </SettingsDialogShell>
</template>

<style scoped>
.group-admin-dialog {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-2);
  padding: var(--wao-space-2) var(--wao-space-3) var(--wao-space-3);
  color: var(--wao-text);
}

.group-admin-list {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-1);
  max-height: min(360px, 50dvh);
  overflow-y: auto;
}

.group-admin-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
}

.group-mini-avatar {
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 30px;
  height: 30px;
  overflow: hidden;
  border-radius: 50%;
  border: 1px solid var(--wao-primary-line);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
}

.group-mini-avatar img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.group-admin-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--wao-font-body);
  color: var(--wao-text);
}

.group-role-badge {
  flex: none;
  padding: 2px 8px;
  border-radius: var(--wao-radius-pill);
  border: 1px solid var(--wao-line);
  background: var(--wao-bg-card);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  line-height: 1.4;
  white-space: nowrap;
}

.group-role-badge.is-owner {
  border-color: var(--wao-warning-line);
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
}

.group-role-badge.is-admin {
  border-color: var(--wao-primary-line);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}

.group-admin-action {
  flex: none;
  min-height: 32px;
  padding: 4px 12px;
  font-size: var(--wao-font-help);
  white-space: nowrap;
}

.group-member-wrap {
  display: flex;
  flex-direction: column;
  gap: 10px;
  flex: 1;
  min-height: 0;
  padding: var(--wao-space-2) var(--wao-space-3);
  color: var(--wao-text);
}

.group-member-dialog {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  flex: 1;
  min-height: 260px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
  overflow: hidden;
}

.group-member-pane {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: var(--wao-space-1);
  min-width: 0;
  min-height: 0;
  padding: 14px;
  overflow-y: auto;
}

.group-selected-pane {
  border-inline-start: 1px solid var(--wao-line);
  background: var(--wao-bg-sub);
}

.group-selected-head {
  font-size: var(--wao-font-help);
  color: var(--wao-text-2);
}

.group-search-input {
  width: 100%;
  min-width: 0;
  min-height: 36px;
  padding: 6px 12px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font: inherit;
  font-size: var(--wao-font-body);
}

.group-search-input:focus-visible {
  border-color: var(--wao-primary);
  box-shadow: var(--wao-focus-ring);
  outline: none;
}

.group-nav-btn,
.group-back-btn {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  width: 100%;
  min-height: 40px;
  padding: 8px 10px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text);
  font: inherit;
  font-size: var(--wao-font-body);
  text-align: left;
  cursor: pointer;
  transition: background-color 0.14s ease, border-color 0.14s ease;
}

.group-back-btn {
  border-color: transparent;
  background: transparent;
  color: var(--wao-primary-text);
  font-size: var(--wao-font-help);
  min-height: 34px;
  padding: 4px 6px;
}

.group-nav-btn:hover,
.group-back-btn:hover {
  background: var(--wao-bg-hover);
  border-color: var(--wao-line-strong);
}

.group-back-btn:hover {
  border-color: transparent;
}

.group-nav-icon {
  flex: none;
  color: var(--wao-primary-text);
  font-size: var(--wao-font-section);
}

.group-nav-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.group-nav-chevron {
  flex: none;
  color: var(--wao-text-3);
  font-size: var(--wao-font-section);
}

.group-pick-row {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 40px;
  padding: 6px 10px;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control);
  color: var(--wao-text);
  cursor: pointer;
  transition: background-color 0.14s ease, border-color 0.14s ease;
}

.group-pick-row:hover {
  background: var(--wao-bg-hover);
}

.group-pick-row.is-checked {
  border-color: var(--wao-primary-line);
  background: var(--wao-primary-tint);
}

.group-pick-check {
  flex: none;
  width: 16px;
  height: 16px;
  margin: 0;
  accent-color: var(--wao-primary);
  cursor: pointer;
}

.group-pick-name,
.group-selected-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--wao-font-body);
}

.group-selected-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.group-selected-chip {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  width: 100%;
  min-height: 38px;
  padding: 5px 10px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color 0.14s ease, border-color 0.14s ease;
}

.group-selected-chip:hover:not(:disabled) {
  border-color: var(--wao-danger-line);
  background: var(--wao-danger-bg);
}

.group-selected-chip:hover:not(:disabled) .group-selected-remove {
  color: var(--wao-danger-strong);
}

.group-selected-remove {
  flex: none;
  color: var(--wao-text-3);
  font-size: var(--wao-font-section);
}

.group-empty-hint {
  margin: var(--wao-space-2) 0;
  text-align: center;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
}

.group-dialog-error {
  margin: 0;
  padding: 8px 12px;
  border: 1px solid var(--wao-danger-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-help);
  overflow-wrap: anywhere;
}

.group-dialog-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: var(--wao-space-1);
  width: 100%;
}

.group-push-start {
  margin-inline-end: auto;
}

@media (max-width: 650px) {
  .group-admin-dialog,
  .group-member-wrap {
    padding: var(--wao-space-2);
  }
  .group-member-dialog {
    grid-template-columns: minmax(0, 1fr);
  }
  .group-selected-pane {
    border-inline-start: 0;
    border-top: 1px solid var(--wao-line);
  }
}
</style>
