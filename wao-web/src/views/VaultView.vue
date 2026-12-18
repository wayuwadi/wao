<script setup lang="ts">
import { vScrollIndicator } from '@/utils/scrollbar'
import { vDialogFocus } from '@/utils/dialogFocus'
import ConfirmActionDialog from '@/components/ui/ConfirmActionDialog.vue'
import { useConfirmAction } from '@/composables/confirmAction'
const { confirmation, confirmAction, dismissConfirmation } = useConfirmAction()
import { useOverlayDismiss } from '@/composables/overlayDismiss'
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { copyText } from '@/utils/clipboard'
import { toast } from '@/composables/toast'
import { useNarrowWorkspace } from '@/composables/viewport'
import { useClientPagination } from '@/composables/clientPagination'
import PaneResizeHandle from '@/components/ui/PaneResizeHandle.vue'
import WaoPagination from '@/components/ui/WaoPagination.vue'
import WaoEmptyState from '@/components/ui/WaoEmptyState.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoSelect from '@/components/ui/WaoSelect.vue'
import type { VaultItem } from '@/types'

const data = useDataStore()
const session = useSessionStore()
const workspace = ref<HTMLElement | null>(null)
const isMobile = useNarrowWorkspace(workspace)
const groupWidth = ref(200)
const detailWidth = ref(340)
const cardMode = ref(true)
const copiedBadge = ref('')
let copiedTimer: number | null = null
let inlineSavedTimer: number | null = null
const groupId = ref('all')
const selId = ref<string | null>(null)
const newGroupOpen = ref(false)
const newGroupName = ref('')
const managingGroups = ref(false)
const renamingGroupId = ref<string | null>(null)
const draggedGroupId = ref<string | null>(null)
const draggedItemId = ref<string | null>(null)
const dropTargetId = ref<string | null>(null)
const movingItem = ref(false)
const failedMove = ref<{ itemId: string; targetId: string } | null>(null)

interface FlatItem extends VaultItem {
  groupId: string
  groupName: string
}

const items = computed<FlatItem[]>(() =>
  data.vault.flatMap((g) => g.items.map((it) => ({ ...it, groupId: g.id, groupName: g.group }))),
)
const query = ref('')
const filtered = computed(() => items.value.filter((item) =>
  (groupId.value === 'all' || item.groupId === groupId.value) &&
  `${item.name} ${item.user} ${item.site} ${item.note ?? ''}`.toLocaleLowerCase().includes(query.value.trim().toLocaleLowerCase()),
))
const activeGroupLabel = computed(() => groups.value.find((g) => g.id === groupId.value)?.label ?? '全部')

function itemVisual(item: Pick<VaultItem, 'name' | 'user' | 'site' | 'icon'>): { icon: string; tone: string } {
  const text = `${item.name} ${item.user} ${item.site}`.toLowerCase()
  if (/wi-?fi|宽带|路由/.test(text)) return { icon: 'ri-wifi-line', tone: 'tone-teal' }
  if (/邮箱|mail|@/.test(text)) return { icon: 'ri-mail-line', tone: 'tone-blue' }
  if (/服务器|server|ssh|root|跳板|linux|db|sql|mysql|redis|内网|\b\d{1,3}(?:\.\d{1,3}){3}\b/.test(text)) {
    return { icon: 'ri-server-line', tone: 'tone-amber' }
  }
  if (/银行|卡|支付|财务|报销/.test(text)) return { icon: 'ri-bank-card-line', tone: 'tone-rose' }
  if (/https?:\/\//i.test(item.site || '')) return { icon: 'ri-global-line', tone: 'tone-indigo' }
  return { icon: item.icon || 'ri-key-2-line', tone: 'tone-default' }
}

function siteHost(raw?: string): string {
  if (!raw?.trim()) return ''
  try {
    const normalized = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`
    return new URL(normalized).host || raw.trim()
  } catch {
    return raw.trim()
  }
}

function openSite(raw?: string) {
  if (!raw?.trim()) return
  const normalized = /^https?:\/\//i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`
  try {
    const url = new URL(normalized)
    if (!/^https?:$/.test(url.protocol)) return
    if (window.waoOpenExternalLink) {
      void window.waoOpenExternalLink(url.href)
      return
    }
    window.open(url.href, '_blank', 'noopener,noreferrer')
  } catch { /* 非法网址不跳转 */ }
}

function flashCopied(key: string) {
  copiedBadge.value = key
  if (copiedTimer != null) window.clearTimeout(copiedTimer)
  copiedTimer = window.setTimeout(() => {
    if (copiedBadge.value === key) copiedBadge.value = ''
    copiedTimer = null
  }, 1500)
}

onBeforeUnmount(() => {
  if (copiedTimer != null) window.clearTimeout(copiedTimer)
  if (inlineSavedTimer != null) window.clearTimeout(inlineSavedTimer)
  void commitInlineEdit()
})

function quickCopyUser(item: FlatItem) {
  if (!item.user) {
    toast('该条目未填写用户名', 'ri-information-line')
    return
  }
  void copyText(item.user, '已复制用户名')
  flashCopied(`u:${item.id}`)
}

async function quickCopyPassword(item: FlatItem) {
  if (!item.hasSecret) {
    toast('该条目未设置密码', 'ri-lock-line')
    return
  }
  const secret = sel.value?.id === item.id && revealed.value != null
    ? revealed.value
    : await data.revealVaultItem(item.id)
  if (secret == null) {
    toast('未能获取密码', 'ri-error-warning-line')
    return
  }
  void copyText(secret, '已复制密码')
  flashCopied(`p:${item.id}`)
}
const { page: vaultPage, pageCount: vaultPageCount, visible: visibleItems } = useClientPagination(filtered, [groupId, query])
watch(vaultPage, () => { selId.value = null })
watch(query, () => { selId.value = null })
const sel = computed(() => visibleItems.value.find((i) => i.id === selId.value) ?? visibleItems.value[0] ?? null)

/**
 * 手机上详情是一页盖屏的抽屉，只有显式点过条目才打开。
 *
 * <p>桌面三栏并排，详情默认落在第一条上；手机屏幕放不下三栏，详情栏被前两栏挤出可视区，
 * 「查看」「复制」两个按钮就等于不存在了。所以手机改成「列表 → 点条目进详情页 → 返回」，
 * 并且不沿用桌面「默认选中第一条」的行为，免得一进密码库就盖着一个没人点开的详情页。
 */
const detailOpen = computed(() => !isMobile.value || (selId.value != null && sel.value != null))

/**
 * 默认分组按后端给的 isDefault 认，不按名字认：名字是用户的，改完名它还是同一个默认分组（见 ADR-036）。
 */
const groups = computed(() =>
  [
    { id: 'all', label: '全部', isDefault: false },
    ...data.vault.map((g) => ({ id: g.id, label: g.group, isDefault: !!g.isDefault })),
  ].map((g) => ({
    ...g,
    count: g.id === 'all' ? items.value.length : items.value.filter((i) => i.groupId === g.id).length,
    on: groupId.value === g.id,
    fixed: g.isDefault,
  })),
)
/** 新建条目时的默认落点：自己的默认分组，没有就用第一个分组。 */
const defaultGroupId = computed(
  () => data.vault.find((g) => g.isDefault)?.id ?? data.vault[0]?.id ?? '',
)
/** 默认落点的现名，用于新建条目弹窗的提示文案——默认分组改过名时提示也要跟着改。 */
const defaultGroupName = computed(
  () => data.vault.find((g) => g.id === defaultGroupId.value)?.group ?? '未分组',
)

const retrying = ref(false)
async function retryLoad() {
  retrying.value = true
  const ok = await data.reloadVault()
  retrying.value = false
  toast(ok ? '密码库已恢复' : '还是读不出来，稍后再试')
}

function pickGroup(id: string) {
  groupId.value = id
  selId.value = null
}
function commitGroupName(id: string, event: Event) {
  const name = (event.target as HTMLInputElement).value.trim()
  if (name) data.renameVaultGroup(id, name)
  renamingGroupId.value = null
}
async function removeGroup(id: string) {
  const group = data.vault.find((g) => g.id === id)
  if (!group || group.isDefault) return
  confirmAction({ title: '删除密码库分组', description: `确认删除「${group.group}」及其中 ${group.items.length} 个条目？此操作不可恢复。`, run: async () => {
    await data.deleteVaultGroup(id)
    if (groupId.value === id) groupId.value = 'all'
  } })
}
async function dropGroup(targetId: string) {
  const sourceId = draggedGroupId.value
  draggedGroupId.value = null
  if (!sourceId || sourceId === targetId) return
  const ids = data.vault.map((g) => g.id)
  const sourceIndex = ids.indexOf(sourceId)
  const targetIndex = ids.indexOf(targetId)
  if (sourceIndex < 0 || targetIndex < 0) return
  ids.splice(sourceIndex, 1)
  ids.splice(targetIndex, 0, sourceId)
  await data.reorderVaultGroups(ids)
}
function startItemDrag(event: DragEvent, id: string) {
  if (movingItem.value || managingGroups.value) { event.preventDefault(); return }
  draggedItemId.value = id
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', 'wao-vault-item')
  }
}
function endItemDrag() {
  draggedItemId.value = null
  dropTargetId.value = null
}
function overItemGroup(event: DragEvent, targetId: string) {
  const item = items.value.find((entry) => entry.id === draggedItemId.value)
  if (!item || targetId === 'all' || item.groupId === targetId || movingItem.value) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  dropTargetId.value = targetId
}
async function moveItem(itemId: string, targetId: string) {
  const item = items.value.find((entry) => entry.id === itemId)
  if (movingItem.value || !item || item.groupId === targetId || !data.vault.some((group) => group.id === targetId)) return
  movingItem.value = true
  failedMove.value = null
  try {
    const ok = await data.updateVaultItem(itemId, { groupId: targetId })
    if (!ok) failedMove.value = { itemId, targetId }
    else toast('已移动到目标分组')
  } finally { movingItem.value = false }
}
function dropItem(targetId: string) {
  const itemId = draggedItemId.value
  endItemDrag()
  if (itemId && targetId !== 'all') void moveItem(itemId, targetId)
}
const savingGroup = ref(false), groupError = ref('')
async function createGroup() {
  if (!newGroupName.value.trim() || savingGroup.value) return
  savingGroup.value = true; groupError.value = ''
  try {
  const g = await data.addVaultGroup(newGroupName.value.trim())
  newGroupOpen.value = false
  newGroupName.value = ''
  groupId.value = g.id
  } catch { groupError.value = '保存分组失败，名称已保留，请重试。' }
  finally { savingGroup.value = false }
}

// ---- 查看 / 复制密码 & 右侧直接编辑自动保存 ----
const revealed = ref<string | null>(null)
const revealing = ref(false)
const draftId = ref<string | null>(null)
const draftName = ref('')
const draftGroupId = ref('')
const draftUser = ref('')
const draftSite = ref('')
const draftNote = ref('')
const draftSecret = ref('')
const secretModified = ref(false)
const inlineSaving = ref(false)
const inlineSaved = ref(false)
const inlineError = ref('')

function syncDraftFromItem(entry: FlatItem | null) {
  draftId.value = entry?.id ?? null
  draftName.value = entry?.name ?? ''
  draftGroupId.value = entry?.groupId ?? ''
  draftUser.value = entry?.user ?? ''
  draftSite.value = entry?.site ?? ''
  draftNote.value = entry?.note ?? ''
  draftSecret.value = ''
  secretModified.value = false
  inlineError.value = ''
}

const draftTarget = computed(() =>
  draftId.value ? items.value.find((entry) => entry.id === draftId.value) ?? null : null,
)
const draftDirty = computed(() => {
  const target = draftTarget.value
  if (!target) return false
  return (
    draftName.value.trim() !== target.name ||
    draftGroupId.value !== target.groupId ||
    draftUser.value.trim() !== target.user ||
    draftSite.value.trim() !== target.site ||
    draftNote.value.trim() !== target.note ||
    (secretModified.value && draftSecret.value.length > 0)
  )
})

function flashInlineSaved() {
  inlineSaved.value = true
  if (inlineSavedTimer != null) window.clearTimeout(inlineSavedTimer)
  inlineSavedTimer = window.setTimeout(() => {
    inlineSaved.value = false
    inlineSavedTimer = null
  }, 1600)
}

async function commitInlineEdit(explicitTargetId?: string) {
  const targetId = explicitTargetId ?? draftId.value
  if (!targetId || inlineSaving.value) return
  const target = items.value.find((entry) => entry.id === targetId)
  if (!target) return
  const nextName = draftName.value.trim()
  const nextUser = draftUser.value.trim()
  const nextSite = draftSite.value.trim()
  const nextNote = draftNote.value.trim()
  const nextGroup = draftGroupId.value || target.groupId
  const nextSecret = secretModified.value && draftSecret.value ? draftSecret.value : undefined
  const changed =
    nextName !== target.name ||
    nextGroup !== target.groupId ||
    nextUser !== target.user ||
    nextSite !== target.site ||
    nextNote !== target.note ||
    nextSecret !== undefined
  if (!changed) {
    inlineError.value = ''
    return
  }
  if (!nextName) {
    inlineError.value = '名称不能为空'
    return
  }
  inlineSaving.value = true
  inlineError.value = ''
  const groupChanged = nextGroup !== target.groupId
  try {
    const ok = await data.updateVaultItem(targetId, {
      name: nextName,
      user: nextUser,
      site: nextSite,
      note: nextNote,
      groupId: nextGroup,
      secret: nextSecret,
    })
    if (!ok) {
      inlineError.value = '保存失败，改动已保留，请重试'
      return
    }
    if (draftId.value === targetId) {
      secretModified.value = false
      if (nextSecret !== undefined) {
        if (revealed.value != null) revealed.value = nextSecret
        else draftSecret.value = ''
      }
      if (groupChanged) {
        groupId.value = nextGroup
        query.value = ''
        await nextTick()
        selId.value = targetId
      }
    }
    flashInlineSaved()
  } catch {
    inlineError.value = '保存失败，改动已保留，请重试'
  } finally {
    inlineSaving.value = false
  }
}

function onSecretInput(event: Event) {
  draftSecret.value = (event.target as HTMLInputElement).value
  secretModified.value = true
}

function toggleReveal() {
  if (revealed.value == null) {
    void reveal()
  } else {
    revealed.value = null
    if (!secretModified.value) draftSecret.value = ''
  }
}

watch(
  () => sel.value?.id,
  (nextId, prevId) => {
    if (prevId && prevId !== nextId && draftId.value === prevId && draftDirty.value) {
      void commitInlineEdit(prevId)
    }
    revealed.value = null
    syncDraftFromItem(sel.value)
  },
  { immediate: true },
)

watch(
  () => sel.value && [sel.value.name, sel.value.groupId, sel.value.user, sel.value.site, sel.value.note],
  () => {
    if (sel.value && sel.value.id === draftId.value && !draftDirty.value && !inlineSaving.value) {
      syncDraftFromItem(sel.value)
    }
  },
)

async function reveal() {
  if (!sel.value || revealing.value) return
  if (!sel.value.hasSecret) {
    toast('该条目未设置密码', 'ri-lock-line')
    return
  }
  const requestedId = sel.value.id
  revealing.value = true
  try {
    const secret = await data.revealVaultItem(requestedId)
    if (sel.value?.id !== requestedId) return
    revealed.value = secret
    if (secret != null && !secretModified.value) draftSecret.value = secret
    if (revealed.value == null) toast('未能获取密码', 'ri-error-warning-line')
  } finally {
    revealing.value = false
  }
}
async function copyPassword() {
  if (!sel.value) return
  if (secretModified.value && draftSecret.value) {
    copyText(draftSecret.value, '已复制密码')
    return
  }
  const requestedId = sel.value.id
  if (revealed.value == null) await reveal()
  if (sel.value?.id === requestedId && revealed.value != null) copyText(revealed.value, '已复制密码')
}
function copyUser() {
  const value = draftUser.value.trim() || sel.value?.user || ''
  if (value) copyText(value, '已复制用户名')
}

// ---- 新建 / 编辑条目 ----
const itemOpen = ref(false)
const editingId = ref<string | null>(null)
const formGroupId = ref('')
const formName = ref('')
const formUser = ref('')
const formSite = ref('')
const formNote = ref('')
const formSecret = ref('')
const itemSnapshot = () => JSON.stringify([formGroupId.value, formName.value, formUser.value, formSite.value, formNote.value, formSecret.value])
const itemOriginal = ref('')

const nameInput = ref<HTMLInputElement | null>(null)
const savingItem = ref(false)
const itemError = ref('')

async function openNewItem() {
  editingId.value = null
  formGroupId.value = groupId.value === 'all' ? defaultGroupId.value : groupId.value
  formName.value = ''
  formUser.value = ''
  formSite.value = ''
  formNote.value = ''
  formSecret.value = ''
  itemError.value = ''
  itemOriginal.value = itemSnapshot()
  itemOpen.value = true
  await nextTick()
  nameInput.value?.focus()
}
async function saveItem() {
  if (!formName.value.trim() || savingItem.value) return
  savingItem.value = true
  itemError.value = ''
  try {
    if (editingId.value) {
      const updated = await data.updateVaultItem(editingId.value, {
        name: formName.value.trim(), user: formUser.value.trim(), site: formSite.value.trim(),
        note: formNote.value.trim(), secret: formSecret.value || undefined, groupId: formGroupId.value,
      })
      if (!updated) throw new Error('保存失败')
      groupId.value = formGroupId.value
      query.value = ''
      // Filtering and pagination watchers clear the selection on the next tick.
      // Select the edited item only after those resets have finished.
      await nextTick()
      selId.value = editingId.value
      revealed.value = null
    } else {
      const item = await data.addVaultItem({
        groupId: formGroupId.value, name: formName.value.trim(), user: formUser.value.trim(),
        site: formSite.value.trim(), note: formNote.value.trim(), secret: formSecret.value || undefined,
      })
      if (!item) throw new Error('保存失败，请重试')
      groupId.value = formGroupId.value
      query.value = ''
      await nextTick()
      selId.value = item.id
    }
    itemOpen.value = false
    formSecret.value = ''
  } catch {
    itemError.value = '保存失败，输入已保留，请重试。'
  } finally { savingItem.value = false }
}
async function deleteItem() {
  if (!sel.value) return
  const id = sel.value.id
  confirmAction({ title: '删除密码库条目', description: `确认删除「${sel.value.name}」？此操作不可恢复。`, run: async () => {
    await data.deleteVaultItem(id)
    if (selId.value === id) selId.value = null
  } })
}
async function closeItem() {
  if (savingItem.value) return
  if (itemSnapshot() !== itemOriginal.value) {
    if (!formName.value.trim()) { itemError.value = '请填写名称后保存，输入已保留。'; return }
    await saveItem()
  } else itemOpen.value = false
}
async function closeNewGroup() {
  if (savingGroup.value) return
  if (newGroupName.value.trim()) await createGroup()
  else newGroupOpen.value = false
}
useOverlayDismiss(() => itemOpen.value, closeItem)
useOverlayDismiss(() => newGroupOpen.value, closeNewGroup)
</script>

<template>
  <ConfirmActionDialog v-if="confirmation" :action="confirmation" @close="dismissConfirmation" />
  <div ref="workspace" class="vault wao-page-frame">
    <div class="vault-workspace">
    <div class="group-col" :class="{ managing: managingGroups }" :style="isMobile ? undefined : { width: `${groupWidth}px` }">
      <div v-scroll-indicator class="group-scroll">
        <div class="vault-heading"><div class="vtitle">密码库</div><button class="group-manage" :class="{ on: managingGroups }" @click="managingGroups = !managingGroups"><i class="ri-settings-4-line"></i>{{ managingGroups ? '完成分组管理' : '分组管理' }}</button></div>
        <div class="col-label">分组</div>
        <template v-for="g in groups" :key="g.id">
          <button v-if="g.id === 'all' || !managingGroups" class="group-btn" :class="{ on: g.on, 'drop-target': dropTargetId === g.id }" @click="pickGroup(g.id)" @dragover="overItemGroup($event, g.id)" @dragleave="dropTargetId = null" @drop.prevent="dropItem(g.id)">
            <i class="gb-icon" :class="g.id === 'all' ? 'ri-shield-keyhole-line' : 'ri-folder-3-line'" aria-hidden="true" />
            <span class="gb-label">{{ g.label }}</span><span class="gb-count wao-tabular">{{ g.count }}</span>
          </button>
          <div
            v-else
            class="group-edit-row"
            draggable="true"
            @dragstart="draggedGroupId = g.id"
            @dragover.prevent
            @drop.prevent="dropGroup(g.id)"
          >
            <i class="ri-draggable drag"></i>
            <input
              v-if="renamingGroupId === g.id"
              :value="g.label"
              class="group-name-input"
              autofocus
              @keydown.enter="commitGroupName(g.id, $event)"
              @blur="commitGroupName(g.id, $event)"
            />
            <span v-else class="gb-label">{{ g.label }}</span>
            <button class="group-action" title="重命名" @click="renamingGroupId = g.id"><i class="ri-edit-line"></i></button>
            <button class="group-action danger" :disabled="g.fixed" title="删除" @click="removeGroup(g.id)"><i class="ri-delete-bin-line"></i></button>
          </div>
        </template>
        <button class="group-add" @click="newGroupOpen = true"><i class="ri-add-line"></i>新建分组</button>
      </div>
      <PaneResizeHandle
        v-if="!isMobile"
        :storage-key="`wao:vault-group-width:${session.currentUser.id}`"
        label="调整密码库分组栏宽度"
        :default-width="200"
        :min="152"
        :max="340"
        @resize="groupWidth = $event"
      />
    </div>

    <div class="vault-main">
    <div class="vtop">
      <div class="vtop-title">
        <h2>{{ activeGroupLabel }}</h2>
        <span class="vtop-count wao-tabular">{{ filtered.length }} 条</span>
      </div>
      <div class="spacer"></div>
      <div class="vault-search-box">
        <i class="ri-search-line" aria-hidden="true" />
        <input v-model="query" class="vault-search f-input" type="search" aria-label="搜索密码条目" placeholder="搜索名称、账号、网址或备注" />
      </div>
      <div class="view-switch" role="group" aria-label="密码本视图切换">
        <button type="button" :class="{ on: cardMode }" title="卡片墙视图" aria-label="卡片墙视图" @click="cardMode = true"><i class="ri-layout-grid-line" aria-hidden="true" /></button>
        <button type="button" :class="{ on: !cardMode }" title="列表视图" aria-label="列表视图" @click="cardMode = false"><i class="ri-list-check" aria-hidden="true" /></button>
      </div>
      <button class="btn-primary" @click="openNewItem"><i class="ri-add-line"></i>添加条目</button>
    </div>

    <div v-if="data.vaultError" class="banner error">
      <i class="ri-error-warning-line"></i>
      <span>{{ data.vault.length ? '密码库读取失败，以下为上次读取结果。请重试获取最新内容。' : '密码库读取失败，请检查连接后重试。' }}</span>
      <button class="retry" :disabled="retrying" @click="retryLoad">{{ retrying ? '重试中…' : '重试' }}</button>
    </div>
    <div v-if="failedMove" class="banner error" role="alert">
      <span>移动失败，条目仍在原分组。</span>
      <button class="retry" :disabled="movingItem" @click="moveItem(failedMove.itemId, failedMove.targetId)">重试</button>
      <button class="retry" @click="failedMove = null">关闭</button>
    </div>

    <div class="cols">

      <div class="item-col" :class="{ 'is-cards': cardMode }">
        <div v-scroll-indicator class="item-scroll">
        <div class="item-list-wrap" :class="{ 'card-grid': cardMode }">
          <div
            v-for="it in visibleItems"
            :key="it.id"
            role="button"
            tabindex="0"
            class="item-btn"
            :class="{ on: sel?.id === it.id, dragging: draggedItemId === it.id, 'is-card': cardMode }"
            :draggable="!managingGroups && !movingItem"
            title="点击查看详情，拖到左侧分组可移动条目"
            @dragstart="startItemDrag($event, it.id)"
            @dragend="endItemDrag"
            @click="selId = it.id"
            @keydown.enter.prevent="selId = it.id"
            @keydown.space.prevent="selId = it.id"
          >
            <div class="item-card-top">
              <div class="item-icon" :class="itemVisual(it).tone"><i :class="itemVisual(it).icon" aria-hidden="true"></i></div>
              <div class="item-main">
                <div class="item-title-row">
                  <div class="item-name">{{ it.name }}</div>
                  <span v-if="groupId === 'all' && cardMode" class="item-group-pill">{{ it.groupName }}</span>
                </div>
                <div class="item-user wao-mono">{{ it.user || siteHost(it.site) || '未填写账号' }}</div>
                <div v-if="cardMode && it.site && it.user" class="item-host">{{ siteHost(it.site) }}</div>
              </div>
              <i class="ri-arrow-right-s-line item-go"></i>
            </div>
            <div v-if="cardMode" class="item-quick-bar" @click.stop>
              <button
                type="button"
                class="quick-copy-btn"
                :class="{ copied: copiedBadge === `u:${it.id}` }"
                :disabled="!it.user"
                title="一键复制用户名"
                @click="quickCopyUser(it)"
              >
                <i :class="copiedBadge === `u:${it.id}` ? 'ri-check-line' : 'ri-user-line'" aria-hidden="true" />
                <span>{{ copiedBadge === `u:${it.id}` ? '已复制' : '账号' }}</span>
              </button>
              <button
                type="button"
                class="quick-copy-btn"
                :class="{ copied: copiedBadge === `p:${it.id}` }"
                :disabled="!it.hasSecret"
                title="一键复制密码"
                @click="quickCopyPassword(it)"
              >
                <i :class="copiedBadge === `p:${it.id}` ? 'ri-check-line' : 'ri-key-2-line'" aria-hidden="true" />
                <span>{{ copiedBadge === `p:${it.id}` ? '已复制' : '密码' }}</span>
              </button>
              <button
                v-if="it.site"
                type="button"
                class="quick-copy-icon"
                title="在浏览器打开网址"
                aria-label="在浏览器打开网址"
                @click="openSite(it.site)"
              >
                <i class="ri-external-link-line" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
        <div v-if="!items.length && data.loadStates.vault === 'loading'" class="wao-read-placeholder" aria-busy="true"></div>
        <WaoEmptyState v-else-if="filtered.length === 0 && !data.vaultError" :title="query.trim() ? '没有匹配的条目' : '这个分组还没有条目'" :description="query.trim() ? '试试其他名称、账号或网址。' : '添加条目后，可以在这里查看和复制。'">
          <template #actions>
            <WaoButton v-if="query.trim()" @click="query = ''">清除搜索</WaoButton>
            <WaoButton v-else variant="primary" @click="openNewItem">添加第一个条目</WaoButton>
          </template>
        </WaoEmptyState>
        <WaoPagination v-if="vaultPageCount > 1" v-model:page="vaultPage" :page-count="vaultPageCount" :total="filtered.length" aria-label="密码条目查询结果分页" />
        </div>
      </div>

      <div
        v-if="detailOpen"
        class="detail-col"
        :class="{ 'detail-page': isMobile }"
        :style="isMobile ? undefined : { width: `${detailWidth}px` }"
        @mouseleave="commitInlineEdit()"
      >
        <PaneResizeHandle
          v-if="!isMobile"
          side="left"
          :storage-key="`wao:vault-detail-width:${session.currentUser.id}`"
          label="调整密码条目区与详情区宽度"
          :default-width="340"
          :min="280"
          :max="560"
          @resize="detailWidth = $event"
        />
        <div v-scroll-indicator class="detail-scroll">
        <div v-if="isMobile" class="dp-head">
          <button class="dp-back" title="返回列表" @click="selId = null"><i class="ri-arrow-left-line"></i></button>
          <div class="dp-title">{{ sel?.name ?? '条目详情' }}</div>
        </div>
        <template v-if="sel">
          <div class="d-head">
            <div class="d-icon" :class="itemVisual({ ...sel, name: draftName || sel.name, user: draftUser, site: draftSite }).tone">
              <i :class="itemVisual({ ...sel, name: draftName || sel.name, user: draftUser, site: draftSite }).icon"></i>
            </div>
            <div class="d-title-block">
              <span class="d-name sr-only-name">{{ sel.name }}</span>
              <input
                v-model="draftName"
                class="d-name-input"
                aria-label="条目名称"
                placeholder="填写名称"
                @blur="commitInlineEdit()"
                @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
              />
              <div class="d-sub">
                <WaoSelect
                  v-model="draftGroupId"
                  size="compact"
                  aria-label="所属分组"
                  :options="data.vault.map((g) => ({ value: g.id, label: g.group }))"
                  @change="commitInlineEdit()"
                />
                <span v-if="inlineSaving" class="inline-status">保存中…</span>
                <span v-else-if="inlineSaved" class="inline-status saved"><i class="ri-check-line" aria-hidden="true" />已保存</span>
                <span v-else class="d-updated">更新于 {{ sel.updated }}</span>
              </div>
            </div>
            <button class="f-icon danger" title="删除" @click="deleteItem"><i class="ri-delete-bin-line"></i></button>
          </div>
          <div v-if="inlineError" class="inline-error" role="alert">
            <span>{{ inlineError }}</span>
            <button type="button" class="retry-inline" @click="commitInlineEdit()">重试</button>
          </div>
          <div class="fields">
            <div class="field-row">
              <span class="f-key">用户名</span>
              <input
                v-model="draftUser"
                class="f-inline-input wao-mono"
                name="vault-inline-user"
                autocomplete="off"
                aria-label="用户名"
                placeholder="点击填写账号"
                @blur="commitInlineEdit()"
                @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
              />
              <button class="f-btn" @click="copyUser">复制</button>
            </div>
            <div class="field-row">
              <span class="f-key">密码</span>
              <input
                :value="draftSecret"
                :type="revealed != null ? 'text' : 'password'"
                class="f-inline-input f-pass"
                :class="{ mono: revealed != null || secretModified }"
                name="vault-inline-secret"
                autocomplete="new-password"
                aria-label="密码"
                :placeholder="sel.hasSecret ? '••••••••••' : '点击设置密码'"
                @input="onSecretInput"
                @blur="commitInlineEdit()"
                @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
              />
              <button class="f-icon" :title="revealed == null ? '查看' : '隐藏'" @click="toggleReveal">
                <i :class="revealed == null ? 'ri-eye-off-line' : 'ri-eye-line'"></i>
              </button>
              <button class="f-btn" @click="copyPassword">复制</button>
            </div>
            <div class="field-row">
              <span class="f-key">网址</span>
              <input
                v-model="draftSite"
                class="f-inline-input f-site"
                name="vault-inline-site"
                autocomplete="off"
                aria-label="网址"
                placeholder="https:// 选填"
                @blur="commitInlineEdit()"
                @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
              />
              <button v-if="draftSite.trim()" class="f-icon" title="在浏览器打开" aria-label="在浏览器打开" @click="openSite(draftSite)"><i class="ri-external-link-line" /></button>
              <button v-if="draftSite.trim()" class="f-btn" @click="copyText(draftSite.trim(), '已复制网址')">复制</button>
            </div>
          </div>
          <div class="note">
            <i class="ri-sticky-note-line" aria-hidden="true"></i>
            <textarea
              v-model="draftNote"
              class="note-input"
              rows="3"
              aria-label="备注"
              placeholder="添加备注，移开或失焦后自动保存"
              @blur="commitInlineEdit()"
            />
          </div>
        </template>
        <div v-else class="empty">选择左侧条目查看或修改</div>
        </div>
      </div>
    </div>

    </div>
    </div>
    <!-- 新建 / 编辑条目弹层 -->
    <template v-if="itemOpen">
      <div class="modal-mask" @click="closeItem()"></div>
      <div class="modal">
        <div class="modal-head">
          <div class="modal-title">{{ editingId ? '编辑条目' : '新建条目' }}</div>
          <div class="spacer"></div>
          <button class="icon-btn" @click="closeItem()"><i class="ri-close-line"></i></button>
        </div>
        <fieldset class="modal-body" :disabled="savingItem" style="border: 0; margin: 0; min-width: 0">
          <label class="f-label">分组 <span class="optional">点选分组；全部视图默认放入“{{ defaultGroupName }}”</span></label>
          <div class="group-choices" role="group" aria-label="条目分组"><button v-for="g in data.vault" :key="g.id" type="button" :aria-pressed="formGroupId === g.id" :class="{ on: formGroupId === g.id }" @click="formGroupId = g.id">{{ g.group }}</button></div>
          <label class="f-label">名称</label>
          <input ref="nameInput" v-model="formName" class="f-input" placeholder="例如「家庭 Wi-Fi」" />
          <label class="f-label">用户名</label>
          <input v-model="formUser" name="vault-user" autocomplete="off" class="f-input" placeholder="选填" />
          <label class="f-label">网址</label>
          <input v-model="formSite" name="vault-site" autocomplete="off" class="f-input" placeholder="选填" />
          <label class="f-label">密码</label>
          <input v-model="formSecret" type="password" name="vault-secret" autocomplete="new-password" class="f-input" :placeholder="editingId ? '留空则不修改' : '选填'" />
          <label class="f-label">备注</label>
          <textarea v-model="formNote" class="f-textarea" rows="2" placeholder="选填"></textarea>
        </fieldset>
        <div class="modal-foot">
          <div class="spacer"></div>
          <span v-if="itemError" role="alert">{{ itemError }}</span><button class="btn-primary" :disabled="!formName.trim() || savingItem" @click="saveItem">{{ savingItem ? '保存中…' : '保存' }}</button>
        </div>
      </div>
    </template>

    <!-- 新建分组弹层 -->
    <template v-if="newGroupOpen">
      <div class="modal-mask" @click="closeNewGroup"></div>
      <div v-dialog-focus class="modal narrow" role="dialog" aria-modal="true"><p v-if="groupError" role="alert">{{ groupError }}</p>
        <div class="modal-head">
          <div class="modal-title">新建分组</div>
          <div class="spacer"></div>
          <button class="icon-btn" @click="closeNewGroup"><i class="ri-close-line"></i></button>
        </div>
        <div class="modal-body">
          <input v-model="newGroupName" :disabled="savingGroup" class="f-input" placeholder="分组名称" @keydown.enter="createGroup" />
        </div>
        <div class="modal-foot">
          <div class="spacer"></div>
          <button class="btn-primary" :disabled="!newGroupName.trim() || savingGroup" @click="createGroup">创建</button>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.vault-workspace { display:flex; flex:1; min-height:0; min-width:0; }
.vault-main { display:flex; flex:1; flex-direction:column; min-width:0; min-height:0; }
.vault-heading { display:flex; align-items:center; justify-content:space-between; min-height:40px; gap:var(--wao-space-1); padding:0 var(--wao-space-1); }
.vault { height: 100%; min-height: 0; display: flex; flex-direction: column; box-sizing: border-box; overflow: hidden; }
.vtop, .banner { flex-shrink: 0; }
.vault .cols { flex: 1; min-height: 0; }
.group-col, .item-col, .detail-col { min-height: 0; display: flex; flex-direction: column; overflow: hidden; }
.group-scroll, .item-scroll, .detail-scroll { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; scrollbar-gutter: stable; }

.vault-search { max-width: 260px; }
.group-choices { display: flex; flex-wrap: wrap; gap: 8px; }
.group-choices button { border: 1px solid var(--wao-line); border-radius: 7px; background: var(--wao-bg-card); color: var(--wao-text); padding: 7px 12px; cursor: pointer; }
.group-choices button.on { color: var(--wao-primary-text); border-color: var(--wao-primary); background: var(--wao-primary-soft); }
@container app-main (max-width: 760px) { .vtop { flex-wrap: wrap; } .vault-search { max-width: none; flex: 1; min-width: 140px; } }
.vault {
  padding: 16px 24px 40px;
  max-width: var(--wao-content-max);
  margin: 0 auto;
  animation: waoFadeUp 0.25s ease;
}
.spacer {
  flex: 1;
}
.vtop {
  min-height: 48px;
  padding: 6px var(--wao-space-2);
  display: flex;
  align-items: center;
  gap: 10px;
  background: var(--wao-bg-card);
}
.vtop-title {
  display: inline-flex;
  align-items: center;
  gap: var(--wao-space-1);
  min-width: 0;
}
.vtop-title h2 {
  margin: 0;
  font-size: var(--wao-font-section);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
  white-space: nowrap;
}
.vtop-count {
  padding: 2px 8px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-sub);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.vault-search-box {
  position: relative;
  display: inline-flex;
  align-items: center;
  width: min(260px, 100%);
}
.vault-search-box > i {
  position: absolute;
  left: 10px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-body);
  pointer-events: none;
}
.vtop .vault-search {
  min-height: 32px;
  padding: 4px 10px 4px 30px;
  background: var(--wao-bg-sub);
}
.view-switch {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
}
.view-switch button {
  display: inline-grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border: 0;
  border-radius: var(--wao-radius-checkbox);
  background: transparent;
  color: var(--wao-text-3);
  cursor: pointer;
}
.view-switch button.on {
  background: var(--wao-bg-card);
  color: var(--wao-text);
  box-shadow: var(--wao-shadow-card-hover);
}
.vtitle {
  font-size: var(--wao-font-card-title);
  font-weight: var(--wao-weight-heading);
  line-height: var(--wao-line-heading);
}
.group-manage {
  border: 0;
  background: transparent;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-weak);
  cursor: pointer;
  border-radius: 6px;
  padding: 5px 7px;
}
.group-manage:hover,
.group-manage.on {
  color: var(--wao-primary-text);
  background: var(--wao-primary-soft);
}
.btn-ghost {
  height: 32px;
  padding: 0 13px;
  border: 1px solid var(--wao-line-strong);
  background: var(--wao-bg-card);
  border-radius: 8px;
  font-size: var(--wao-font-body);
  color: var(--wao-text-2);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.btn-ghost:hover {
  background: var(--wao-bg-hover);
}
.btn-ghost i {
  font-size: 14px;
}
.banner {
  margin-top: 12px;
  background: var(--wao-warning-bg);
  border: 1px solid #f0e3c4;
  border-radius: 12px;
  padding: 11px 16px;
  display: flex;
  gap: 10px;
  font-size: var(--wao-font-caption);
  color: #8a5b10;
  line-height: 1.7;
}
.banner i {
  font-size: 15px;
  flex-shrink: 0;
  margin-top: 2px;
}
.banner.error {
  background: var(--wao-danger-bg);
  border-color: #f3d2d2;
  color: #a4302e;
  align-items: center;
}
.banner.error .retry {
  margin-left: auto;
  flex-shrink: 0;
  border: 1px solid #e6b7b6;
  background: var(--wao-bg-card);
  color: #a4302e;
  border-radius: 8px;
  padding: 4px 12px;
  font-size: var(--wao-font-help);
  cursor: pointer;
}
.banner.error .retry:disabled {
  cursor: default;
  opacity: 0.6;
}

.cols {
  margin-top: 0;
  display: flex;
  background: var(--wao-bg-card);
  border-top: 1px solid var(--wao-line);
  border-radius: 0;
  overflow: hidden;
  min-height: 420px;
}
.group-col {
  position: relative;
  width: 200px;
  flex-shrink: 0;
  border-right: 1px solid var(--wao-line);
  background: var(--wao-bg-tab);
}
.group-scroll {
  padding: 4px var(--wao-space-1) var(--wao-space-2);
}
.gb-icon {
  flex: none;
  font-size: var(--wao-font-body);
  color: var(--wao-text-3);
}
.group-btn.on .gb-icon {
  color: var(--wao-primary-text);
}
.col-label {
  padding: 2px 8px 6px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-weak);
  letter-spacing: 1.5px;
}
.group-btn {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 7px;
  border: none;
  border-radius: 7px;
  padding: 5px var(--wao-space-1);
  overflow-wrap: anywhere;
  cursor: pointer;
  background: transparent;
  color: var(--wao-text-2);
  font-size: var(--wao-font-body);
}
.group-btn:hover {
  background: var(--wao-bg-hover);
}
.group-btn.on {
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-weight: 600;
}
.group-btn.drop-target { outline: 2px solid var(--wao-primary); outline-offset: -2px; background: var(--wao-primary-soft); }
.group-edit-row {
  min-height: 32px;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 3px 4px;
  border-radius: 7px;
}
.group-edit-row:hover { background: var(--wao-bg-tab); }
.drag { color: var(--wao-text-faint); cursor: grab; }
.group-name-input { min-width: 0; flex: 1; border: 1px solid var(--wao-line-control); border-radius: 5px; padding: 3px 5px; }
.group-action { width: 22px; height: 22px; border: 0; background: transparent; border-radius: 5px; cursor: pointer; color: var(--wao-text-weak); }
.group-action:hover { background: var(--wao-bg-card); color: var(--wao-text); }
.group-action.danger:hover { color: var(--wao-danger-strong); }
.group-action:disabled { opacity: .25; cursor: not-allowed; }
.optional { color: var(--wao-text-faint); font-weight: 400; }
.gb-label {
  flex: 1;
  text-align: left;
}
.gb-count {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-faint);
}
.group-add {
  width: 100%;
  margin-top: 8px;
  display: flex;
  align-items: center;
  gap: 6px;
  border: 0;
  border-radius: var(--wao-radius-control);
  padding: 6px var(--wao-space-1);
  cursor: pointer;
  background: transparent;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
}
.group-add:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.item-col {
  position: relative;
  flex: 1;
  min-width: 300px;
  container: vault-items / inline-size;
  border-right: 1px solid var(--wao-line);
  background: var(--wao-bg-page);
}
.item-scroll {
  padding: 12px;
}
.item-col:not(.is-cards) .item-scroll {
  padding: 6px;
}
.item-list-wrap {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.item-list-wrap.card-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}
@container vault-items (max-width: 680px) {
  .item-list-wrap.card-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@container vault-items (max-width: 420px) {
  .item-list-wrap.card-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
@container vault-items (max-width: 560px) {
  .item-col :deep(.wao-pagination) { padding-block: var(--wao-space-1); }
  .item-col :deep(.wao-pagination__direction span),
  .item-col :deep(.wao-pagination__pages) { display: none; }
  .item-col :deep(.wao-pagination__compact) { display: block; }
  .item-col :deep(.wao-pagination__navigation),
  .item-col :deep(.wao-pagination__meta) { width: 100%; justify-content: space-between; flex-wrap: wrap; }
  .item-col :deep(.wao-pagination__direction) { justify-content: center; }
}
.item-btn {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 8px;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control);
  padding: 6px var(--wao-space-1);
  cursor: pointer;
  background: transparent;
  text-align: left;
  transition: background-color 0.14s ease, border-color 0.14s ease, box-shadow 0.14s ease;
}
.item-btn.is-card {
  padding: 12px;
  border-color: var(--wao-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
}
.item-btn:hover {
  background: var(--wao-bg-hover);
}
.item-btn.is-card:hover {
  background: var(--wao-bg-card);
  border-color: var(--wao-line-strong);
  box-shadow: var(--wao-shadow-card-hover);
}
.item-btn.on {
  background: var(--wao-primary-soft);
}
.item-btn.is-card.on {
  background: var(--wao-bg-card);
  border-color: var(--wao-primary);
  box-shadow: var(--wao-shadow-card-hover);
}
.item-btn.dragging { opacity: .5; }
.item-card-top {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.item-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.item-group-pill {
  flex: none;
  padding: 1px 6px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-sub);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  white-space: nowrap;
}
.item-host {
  margin-top: 2px;
  font-size: var(--wao-font-caption);
  color: var(--wao-link);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.item-quick-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding-top: 8px;
  border-top: 1px solid var(--wao-divider);
}
.quick-copy-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 8px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font: inherit;
  font-size: var(--wao-font-caption);
  cursor: pointer;
}
.quick-copy-btn:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
  border-color: var(--wao-line-strong);
}
.quick-copy-btn.copied {
  border-color: var(--wao-note-save);
  color: var(--wao-note-save);
}
.quick-copy-btn:disabled {
  opacity: .4;
  cursor: not-allowed;
}
.quick-copy-icon {
  display: inline-grid;
  place-items: center;
  width: 26px;
  height: 26px;
  margin-left: auto;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-3);
  cursor: pointer;
}
.quick-copy-icon:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-link);
}
.item-icon {
  width: 34px;
  height: 34px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.item-icon i {
  font-size: var(--wao-font-section);
  color: var(--wao-text-3);
}
.item-icon.tone-blue, .d-icon.tone-blue { background: var(--wao-primary-soft); color: var(--wao-primary-text); }
.item-icon.tone-blue i, .d-icon.tone-blue i { color: var(--wao-primary-text); }
.item-icon.tone-amber, .d-icon.tone-amber { background: var(--wao-warning-bg); }
.item-icon.tone-amber i, .d-icon.tone-amber i { color: var(--wao-warning-strong); }
.item-icon.tone-teal, .d-icon.tone-teal { background: var(--wao-success-bg); }
.item-icon.tone-teal i, .d-icon.tone-teal i { color: var(--wao-success-strong); }
.item-icon.tone-rose, .d-icon.tone-rose { background: var(--wao-danger-bg); }
.item-icon.tone-rose i, .d-icon.tone-rose i { color: var(--wao-danger-strong); }
.item-icon.tone-indigo, .d-icon.tone-indigo { background: var(--wao-primary-soft); }
.item-icon.tone-indigo i, .d-icon.tone-indigo i { color: var(--wao-link); }
.item-main {
  flex: 1;
  min-width: 0;
}
.item-name {
  font-size: var(--wao-font-body);
  font-weight: 600;
  color: var(--wao-text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.item-user {
  margin-top: 1px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-weak);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.detail-col {
  position: relative;
  flex: none;
  width: 340px;
  background: var(--wao-bg-card);
  overflow-wrap: anywhere;
}
.detail-scroll {
  padding: var(--wao-space-3) var(--wao-space-2);
}
.sr-only-name {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
.d-title-block {
  flex: 1;
  min-width: 0;
}
.d-name-input {
  width: 100%;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control);
  background: transparent;
  padding: 2px 6px;
  margin: -2px -6px 0;
  font-size: var(--wao-font-card-title);
  font-weight: 700;
  color: var(--wao-text);
  outline: none;
}
.d-name-input:hover {
  background: var(--wao-bg-hover);
}
.d-name-input:focus {
  background: var(--wao-bg-sub);
  border-color: var(--wao-primary);
}
.d-sub {
  margin-top: 6px;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-weak);
}
.d-updated {
  white-space: nowrap;
}
.inline-status {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.inline-status.saved {
  color: var(--wao-note-save);
}
.inline-error {
  margin-top: 10px;
  padding: 6px 10px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: var(--wao-font-caption);
}
.retry-inline {
  border: 1px solid var(--wao-danger-strong);
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: inherit;
  padding: 2px 8px;
  font-size: var(--wao-font-caption);
  cursor: pointer;
}
.f-inline-input {
  flex: 1;
  min-width: 0;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-checkbox);
  background: transparent;
  padding: 4px 6px;
  margin: 0 -6px;
  font-size: var(--wao-font-body);
  color: var(--wao-text);
  outline: none;
}
.f-inline-input::placeholder {
  color: var(--wao-text-faint);
}
.f-inline-input:hover {
  background: var(--wao-bg-hover);
}
.f-inline-input:focus {
  background: var(--wao-bg-sub);
  border-color: var(--wao-primary);
}
.f-site {
  flex: 1;
  min-width: 0;
  font-size: var(--wao-font-body);
  color: var(--wao-link);
}
.note {
  margin-top: 12px;
  padding: 8px 10px;
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  display: flex;
  align-items: flex-start;
  gap: 6px;
  font-size: var(--wao-font-help);
  color: var(--wao-text-2);
}
.note:focus-within {
  border-color: var(--wao-primary);
}
.note-input {
  flex: 1;
  min-width: 0;
  border: 0;
  background: transparent;
  color: var(--wao-text-2);
  font: inherit;
  line-height: 1.6;
  resize: vertical;
  outline: none;
  padding: 0;
}
.note-input::placeholder {
  color: var(--wao-text-faint);
}
.d-head {
  display: flex;
  align-items: center;
  gap: 12px;
}
.d-icon {
  flex-shrink: 0;
  width: 36px;
  height: 36px;
  border-radius: 11px;
  background: var(--wao-bg-tab);
  display: flex;
  align-items: center;
  justify-content: center;
}
.d-icon i {
  font-size: 19px;
  color: var(--wao-text-3);
}
.d-name {
  font-size: var(--wao-font-card-title);
  font-weight: 700;
}
.fields {
  margin-top: 10px;
  border: 1px solid var(--wao-divider);
  border-radius: 10px;
  overflow: hidden;
}
.field-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 10px;
  min-height: 38px;
  border-bottom: 1px solid var(--wao-divider-2);
}
.field-row:last-child {
  border-bottom: none;
}
.f-key {
  width: 56px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-weak);
  flex-shrink: 0;
}
.f-val {
  flex: 1;
  font-size: var(--wao-font-body);
  color: var(--wao-text);
}
.f-pass {
  flex: 1;
  font-size: var(--wao-font-body);
  color: var(--wao-text-faint);
  letter-spacing: 2px;
}
.f-pass.mono {
  font-family: var(--wao-font-mono, monospace);
  letter-spacing: 0.5px;
  color: var(--wao-text);
}
.f-btn, .f-icon { flex-shrink: 0; }
.f-btn {
  height: 26px;
  padding: 0 10px;
  border: 1px solid var(--wao-line-strong);
  background: var(--wao-bg-card);
  border-radius: 7px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-2);
  cursor: pointer;
}
.f-btn:hover {
  background: var(--wao-bg-hover);
}
.f-icon {
  width: 26px;
  height: 26px;
  border: 1px solid var(--wao-line-strong);
  background: var(--wao-bg-card);
  border-radius: 7px;
  cursor: pointer;
  color: var(--wao-text-weak);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.f-icon:hover {
  background: var(--wao-bg-hover);
}
.f-icon i {
  font-size: 13px;
}
.f-icon.danger {
  color: #bc4141;
  border-color: #f0c9c9;
}
.f-icon.danger:hover {
  background: var(--wao-danger-bg);
}
.empty {
  padding: 40px 12px;
  text-align: center;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
}
.note i {
  font-size: var(--wao-font-body);
  flex-shrink: 0;
  margin-top: 2px;
  color: var(--wao-text-3);
}

.btn-primary {
  height: 32px;
  padding: 0 13px;
  background: var(--wao-primary);
  color: #fff;
  border: none;
  border-radius: 8px;
  font-size: var(--wao-font-body);
  font-weight: 500;
  cursor: pointer;
}
.btn-primary:hover {
  background: var(--wao-primary-hover);
}
.btn-primary:disabled {
  background: var(--wao-line-strong);
  cursor: not-allowed;
}

.modal-mask {
  position: fixed;
  inset: 0;
  background: rgba(23, 25, 35, 0.32);
  z-index: 100;
  animation: waoFade 0.15s ease;
}
.modal {
  position: fixed;
  top: 9vh;
  left: 0;
  right: 0;
  margin-inline: auto;
  width: min(440px, calc(100vw - 40px));
  max-height: 80vh;
  overflow-y: auto;
  background: var(--wao-bg-card);
  border-radius: 14px;
  z-index: 101;
  box-shadow: var(--wao-shadow-modal);
  animation: waoPop 0.16s ease;
}
.modal.narrow {
  width: min(320px, calc(100vw - 40px));
}
.modal-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 16px 20px;
  border-bottom: 1px solid var(--wao-divider);
}
.modal-title {
  font-size: var(--wao-font-body);
  font-weight: 600;
}
.icon-btn {
  width: 30px;
  height: 30px;
  border: none;
  background: none;
  border-radius: 7px;
  cursor: pointer;
  color: var(--wao-text-3);
}
.icon-btn:hover {
  background: var(--wao-bg-hover-2);
}
.modal-body {
  padding: 16px 20px;
}
.f-label {
  display: block;
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
  margin: 12px 0 6px;
}
.f-label:first-child {
  margin-top: 0;
}
.f-input,
.f-textarea {
  width: 100%;
  border: 1px solid var(--wao-line-control);
  border-radius: 8px;
  padding: 8px 10px;
  font-size: var(--wao-font-body);
  color: var(--wao-text);
  outline: none;
  background: var(--wao-bg-card);
}
.f-input:focus,
.f-textarea:focus {
  border-color: var(--wao-primary);
  box-shadow: 0 0 0 3px rgba(67, 88, 214, 0.12);
}
.f-textarea {
  resize: vertical;
}
.modal-foot {
  display: flex;
  align-items: center;
  padding: 14px 20px;
  border-top: 1px solid var(--wao-divider);
}

.item-go {
  display: none;
  flex-shrink: 0;
  font-size: var(--wao-font-section);
  color: var(--wao-text-faint);
}

/* 手机上的条目详情：盖住整屏的一页，自带返回顶栏 */
.detail-page {
  position: fixed;
  inset: 0;
  width: auto !important;
  z-index: 82;
  background: var(--wao-bg-card);
  animation: waoVaultPage 0.16s ease;
}
.detail-page .detail-scroll {
  padding: 0 16px calc(24px + env(safe-area-inset-bottom));
}
.tab-page-window.floating .vault { position: relative; }
.tab-page-window.floating .detail-page {
  position: absolute;
  padding-bottom: var(--wao-space-2);
}
@keyframes waoVaultPage {
  from {
    transform: translateX(14px);
    opacity: 0.4;
  }
}
.dp-head {
  position: sticky;
  top: 0;
  z-index: 1;
  margin: 0 -16px 4px;
  padding: 0 8px;
  height: 52px;
  display: flex;
  align-items: center;
  gap: 6px;
  background: var(--wao-bg-card);
  border-bottom: 1px solid var(--wao-line);
}
.dp-back {
  width: 40px;
  height: 40px;
  border: none;
  background: none;
  border-radius: 8px;
  cursor: pointer;
  color: var(--wao-text-2);
  flex-shrink: 0;
}
.dp-back i {
  font-size: 20px;
}
.dp-title {
  min-width: 0;
  font-size: var(--wao-font-body);
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

@media (max-width: 760px) {
  .modal { top: 12px; width: calc(100vw - 24px); max-height: calc(100dvh - 24px); }
}
@container app-main (max-width: 760px) {
  .vault { padding: 16px 12px 28px; }
  /* 三栏并排在手机上放不下：分组变成横向胶囊，条目占满整宽，详情走盖屏页 */
  .vault-workspace { flex-direction:column; }
  .vault-heading { min-height:44px; flex-shrink:0; white-space:nowrap; gap:4px; padding:0; }
  .vtop { padding:4px var(--wao-space-1); }
  .vtop .spacer { display:none; }
  .cols { flex-direction: column; min-height: 0; }
  .group-col {
    width: auto;
    border-right: 0;
    border-bottom: 1px solid var(--wao-divider);
  }
  .group-scroll {
    padding: 4px var(--wao-space-1);
  }
  .group-col:not(.managing) .group-scroll {
    display: flex;
    align-items: center;
    gap: 6px;
    overflow-x: auto;
    overflow-y: hidden;
    scrollbar-width: none;
  }
  .group-col:not(.managing) .group-scroll::-webkit-scrollbar { display: none; }
  .group-col:not(.managing) .col-label { display: none; }
  .group-col:not(.managing) .group-btn,
  .group-col:not(.managing) .group-add {
    width: auto;
    flex: 0 0 auto;
    min-height: 34px;
    margin-top: 0;
    white-space: nowrap;
  }
  .group-edit-row { min-height: 40px; }
  .group-action { width: 34px; height: 34px; }

  .item-col { width: auto; max-width: none; border-right: 0; }
  .item-scroll { padding: 6px 6px 10px; }
  .item-btn { min-height: 50px; }
  .item-go { display: block; }

  /* 名字已经写在顶栏上，滚动时也一直看得见，正文里不再重复一遍 */
  .d-head { padding-top: 8px; }
  .detail-page .d-name,
  .detail-page .d-name-input { display: none; }
  .detail-page .d-sub { margin-top: 0; }

  /* 键名单独一行，值可以换行，「查看」「复制」保持 40px 触控高度 */
  .field-row { flex-wrap: wrap; row-gap: 8px; padding: 12px 14px; }
  .f-key { width: 100%; }
  .f-val,
  .f-pass,
  .f-site {
    flex: 1 1 55%;
    min-width: 0;
    word-break: break-all;
  }
  .f-btn { height: 40px; padding: 0 16px; font-size: var(--wao-font-body); }
  .f-icon { width: 40px; height: 40px; }
  .f-icon i { font-size: 16px; }
}
@container app-main (max-width: 760px) { .vault .group-col { flex: 0 0 auto; max-height: 25%; } .vault .item-col { flex: 1; min-height: 0; } }
@media (max-width: 760px), (hover: none), (pointer: coarse) {
  .group-action, .f-icon, .f-btn, .dp-back, .icon-btn, .group-manage, .btn-primary, .retry {
    min-width: 44px;
    min-height: 44px;
  }
  .group-edit-row { flex-wrap: wrap; }
}
</style>
