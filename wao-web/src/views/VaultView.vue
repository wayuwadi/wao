<script setup lang="ts">
import { vScrollIndicator } from '@/utils/scrollbar'
import { vDialogFocus } from '@/utils/dialogFocus'
import ConfirmActionDialog from '@/components/ui/ConfirmActionDialog.vue'
import { useConfirmAction } from '@/composables/confirmAction'
const { confirmation, confirmAction, dismissConfirmation } = useConfirmAction()
import { useOverlayDismiss } from '@/composables/overlayDismiss'
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { copyText } from '@/utils/clipboard'
import { toast } from '@/composables/toast'
import { useNarrowWorkspace } from '@/composables/viewport'
import { useClientPagination } from '@/composables/clientPagination'
import PaneResizeHandle from '@/components/ui/PaneResizeHandle.vue'
import ContextActionMenu from '@/components/ui/ContextActionMenu.vue'
import WaoPagination from '@/components/ui/WaoPagination.vue'
import WaoEmptyState from '@/components/ui/WaoEmptyState.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoSelect from '@/components/ui/WaoSelect.vue'
import type { ContextAction } from '@/types/contextAction'
import type { VaultItem } from '@/types'

const VAULT_PAGE_SIZE = 9
const MAX_VAULT_SITE_LENGTH = 2048
const REVEAL_AUTO_HIDE_MS = 30_000
const STRONG_PASSWORD_LENGTH = 16

function randomInt(max: number): number {
  const buf = new Uint32Array(1)
  const limit = Math.floor(0x100000000 / max) * max
  let value = 0
  do {
    crypto.getRandomValues(buf)
    value = buf[0]!
  } while (value >= limit)
  return value % max
}

function generateStrongPassword(length = STRONG_PASSWORD_LENGTH): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
  const lower = 'abcdefghijkmnopqrstuvwxyz'
  const digits = '23456789'
  const symbols = '!@#$%^&*_-+=?'
  const all = upper + lower + digits + symbols
  const chars = [
    upper[randomInt(upper.length)]!,
    lower[randomInt(lower.length)]!,
    digits[randomInt(digits.length)]!,
    symbols[randomInt(symbols.length)]!,
  ]
  while (chars.length < length) {
    chars.push(all[randomInt(all.length)]!)
  }
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1)
    const tmp = chars[i]!
    chars[i] = chars[j]!
    chars[j] = tmp
  }
  return chars.join('')
}

function textField(value: string | null | undefined): string {
  return typeof value === 'string' ? value : ''
}

const data = useDataStore()
const session = useSessionStore()
const workspace = ref<HTMLElement | null>(null)
const isMobile = useNarrowWorkspace(workspace)
const groupWidth = ref(200)
const cardMode = ref(true)
const copiedBadge = ref('')
let copiedTimer: number | null = null
const savedTimers = new Map<string, number>()
const revealTimers = new Map<string, number>()
const revealGenerations = new Map<string, number>()
const cardMenu = ref<InstanceType<typeof ContextActionMenu> | null>(null)
const searchInput = ref<HTMLInputElement | null>(null)
const groupId = ref('all')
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

interface CardDraft {
  name: string
  groupId: string
  user: string
  site: string
  note: string
  secret: string
  secretModified: boolean
  revealed: string | null
  revealing: boolean
  saving: boolean
  saved: boolean
  error: string
}

const cardDrafts = reactive<Record<string, CardDraft>>({})
const expandedSiteIds = reactive<Record<string, boolean>>({})

async function openSiteField(id: string) {
  expandedSiteIds[id] = true
  await nextTick()
  const field = workspace.value?.querySelector<HTMLTextAreaElement>(`.vault-card[data-vault-id="${id}"] .vc-site`)
  field?.focus()
}

function handleSiteBlur(id: string) {
  void commitCardEdit(id)
  if (!textField(cardDrafts[id]?.site).trim()) {
    delete expandedSiteIds[id]
  }
}

const items = computed<FlatItem[]>(() =>
  (data.vault ?? []).flatMap((g) =>
    (g.items ?? []).map((it) => ({
      ...it,
      name: textField(it.name),
      icon: textField(it.icon) || 'ri-key-2-line',
      user: textField(it.user),
      site: textField(it.site),
      note: textField(it.note),
      updated: textField(it.updated),
      groupId: g.id,
      groupName: textField(g.group),
    })),
  ),
)
const query = ref('')
const filtered = computed(() => items.value.filter((item) =>
  (groupId.value === 'all' || item.groupId === groupId.value) &&
  `${item.name} ${item.user} ${item.site} ${item.note}`.toLocaleLowerCase().includes(query.value.trim().toLocaleLowerCase()),
))
const activeGroupLabel = computed(() => groups.value.find((g) => g.id === groupId.value)?.label ?? '全部')
const groupOptions = computed(() => (data.vault ?? []).map((g) => ({ value: g.id, label: textField(g.group) })))

function itemVisual(item: Pick<VaultItem, 'name' | 'user' | 'site' | 'icon'>): { icon: string; tone: string } {
  const name = textField(item.name)
  const user = textField(item.user)
  const site = textField(item.site)
  const icon = textField(item.icon)
  const text = `${name} ${user} ${site}`.toLowerCase()
  if (/wi-?fi|宽带|路由/.test(text)) return { icon: 'ri-wifi-line', tone: 'tone-teal' }
  if (/邮箱|mail|@/.test(text)) return { icon: 'ri-mail-line', tone: 'tone-blue' }
  if (/服务器|server|ssh|root|跳板|linux|db|sql|mysql|redis|内网|\b\d{1,3}(?:\.\d{1,3}){3}\b/.test(text)) {
    return { icon: 'ri-server-line', tone: 'tone-amber' }
  }
  if (/银行|卡|支付|财务|报销/.test(text)) return { icon: 'ri-bank-card-line', tone: 'tone-rose' }
  if (/https?:\/\//i.test(site)) return { icon: 'ri-global-line', tone: 'tone-indigo' }
  return { icon: icon || 'ri-key-2-line', tone: 'tone-default' }
}

function openSite(raw?: string | null) {
  const trimmed = textField(raw).trim()
  if (!trimmed) return
  const normalized = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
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

function flashCardSaved(id: string) {
  const draft = cardDrafts[id]
  if (!draft) return
  draft.saved = true
  const prev = savedTimers.get(id)
  if (prev != null) window.clearTimeout(prev)
  savedTimers.set(id, window.setTimeout(() => {
    const current = cardDrafts[id]
    if (current) current.saved = false
    savedTimers.delete(id)
  }, 1600))
}

function ensureDraft(entry: FlatItem): CardDraft {
  let draft = cardDrafts[entry.id]
  if (!draft) {
    draft = {
      name: textField(entry.name),
      groupId: entry.groupId,
      user: textField(entry.user),
      site: textField(entry.site),
      note: textField(entry.note),
      secret: '',
      secretModified: false,
      revealed: null,
      revealing: false,
      saving: false,
      saved: false,
      error: '',
    }
    cardDrafts[entry.id] = draft
  }
  return draft
}

function isCardDirty(entry: FlatItem): boolean {
  const draft = cardDrafts[entry.id]
  if (!draft) return false
  return (
    textField(draft.name).trim() !== textField(entry.name) ||
    draft.groupId !== entry.groupId ||
    textField(draft.user).trim() !== textField(entry.user) ||
    textField(draft.site).trim() !== textField(entry.site) ||
    textField(draft.note).trim() !== textField(entry.note) ||
    (draft.secretModified && textField(draft.secret).length > 0)
  )
}

function syncDraftFromItem(entry: FlatItem) {
  const draft = cardDrafts[entry.id]
  if (!draft) {
    ensureDraft(entry)
    return
  }
  if (draft.saving || isCardDirty(entry)) return
  draft.name = textField(entry.name)
  draft.groupId = entry.groupId
  draft.user = textField(entry.user)
  draft.site = textField(entry.site)
  draft.note = textField(entry.note)
  if (!draft.secretModified && draft.revealed == null) {
    draft.secret = ''
  }
}

function clearRevealTimer(id: string) {
  const timer = revealTimers.get(id)
  if (timer != null) {
    window.clearTimeout(timer)
    revealTimers.delete(id)
  }
}

function clearAllRevealTimers() {
  for (const timer of revealTimers.values()) window.clearTimeout(timer)
  revealTimers.clear()
}

function hideCardReveal(id: string) {
  clearRevealTimer(id)
  revealGenerations.set(id, (revealGenerations.get(id) ?? 0) + 1)
  const draft = cardDrafts[id]
  if (!draft) return
  draft.revealing = false
  if (draft.revealed != null) {
    draft.revealed = null
    if (!draft.secretModified) draft.secret = ''
  }
}

function scheduleRevealAutoHide(id: string) {
  clearRevealTimer(id)
  revealTimers.set(id, window.setTimeout(() => {
    revealTimers.delete(id)
    hideCardReveal(id)
  }, REVEAL_AUTO_HIDE_MS))
}

function resetHiddenReveals(visibleIds: Set<string>) {
  for (const id of Object.keys(cardDrafts)) {
    if (visibleIds.has(id)) continue
    hideCardReveal(id)
  }
}

function commitAllDirtyDrafts() {
  for (const entry of items.value) {
    if (isCardDirty(entry)) {
      void commitCardEdit(entry.id)
    }
  }
}

function hideAllRevealedSecrets() {
  resetHiddenReveals(new Set())
}

function onVaultVisibilityChange() {
  if (document.hidden) hideAllRevealedSecrets()
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return target.matches('input, textarea, select, [contenteditable], [contenteditable="true"]')
    || Boolean(target.closest('[contenteditable="true"]'))
}

function onVaultKeydown(event: KeyboardEvent) {
  if (event.isComposing || itemOpen.value || newGroupOpen.value || confirmation.value) return
  const isCmdF = (event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'f'
  const isSlash = event.key === '/' && !event.metaKey && !event.ctrlKey && !event.altKey && !isEditableElement(event.target)
  if (isCmdF || isSlash) {
    event.preventDefault()
    searchInput.value?.focus()
    searchInput.value?.select()
  }
}

function clearSearchAndBlur() {
  query.value = ''
  searchInput.value?.blur()
}

async function copyFirstFilteredSecret(event: KeyboardEvent) {
  if (event.isComposing) return
  const first = filtered.value[0]
  if (!first) return
  const draft = ensureDraft(first)
  const label = draft.name.trim() || first.name || '条目'
  if (draft.secretModified && draft.secret) {
    void copyText(draft.secret, `已复制「${label}」密码`)
    flashCopied(`p:${first.id}`)
    return
  }
  if (first.hasSecret) {
    const secret = draft.revealed != null ? draft.revealed : await data.revealVaultItem(first.id)
    if (secret == null) {
      toast('未能获取密码', 'ri-error-warning-line')
      return
    }
    void copyText(secret, `已复制「${label}」密码`)
    flashCopied(`p:${first.id}`)
    return
  }
  const user = textField(draft.user).trim() || textField(first.user).trim()
  if (user) {
    void copyText(user, `已复制「${label}」账号`)
    flashCopied(`u:${first.id}`)
    return
  }
  toast(`「${label}」未设置密码或账号`, 'ri-information-line')
}

onMounted(() => {
  document.addEventListener('visibilitychange', onVaultVisibilityChange)
  window.addEventListener('blur', hideAllRevealedSecrets)
  window.addEventListener('pagehide', hideAllRevealedSecrets)
  window.addEventListener('keydown', onVaultKeydown)
})

onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', onVaultVisibilityChange)
  window.removeEventListener('blur', hideAllRevealedSecrets)
  window.removeEventListener('pagehide', hideAllRevealedSecrets)
  window.removeEventListener('keydown', onVaultKeydown)
  hideAllRevealedSecrets()
  clearAllRevealTimers()
  if (copiedTimer != null) window.clearTimeout(copiedTimer)
  for (const timer of savedTimers.values()) window.clearTimeout(timer)
  savedTimers.clear()
  commitAllDirtyDrafts()
})

const { page: vaultPage, pageCount: vaultPageCount, visible: visibleItems } = useClientPagination(filtered, [groupId, query], VAULT_PAGE_SIZE)

watch(
  items,
  (list) => {
    const alive = new Set(list.map((entry) => entry.id))
    for (const id of Object.keys(cardDrafts)) {
      if (!alive.has(id)) {
        clearRevealTimer(id)
        delete cardDrafts[id]
        revealGenerations.delete(id)
        const timer = savedTimers.get(id)
        if (timer != null) {
          window.clearTimeout(timer)
          savedTimers.delete(id)
        }
      }
    }
    for (const entry of list) {
      syncDraftFromItem(entry)
    }
  },
  { immediate: true, deep: true },
)

watch(
  visibleItems,
  (list, prev) => {
    const nextIds = new Set(list.map((entry) => entry.id))
    if (prev) {
      for (const oldEntry of prev) {
        if (!nextIds.has(oldEntry.id) && isCardDirty(oldEntry)) {
          void commitCardEdit(oldEntry.id)
        }
      }
    }
    for (const entry of list) ensureDraft(entry)
    resetHiddenReveals(nextIds)
  },
  { immediate: true },
)

/**
 * 默认分组按后端给的 isDefault 认，不按名字认：名字是用户的，改完名它还是同一个默认分组（见 ADR-036）。
 */
const groups = computed(() =>
  [
    { id: 'all', label: '全部', isDefault: false },
    ...(data.vault ?? []).map((g) => ({ id: g.id, label: textField(g.group), isDefault: !!g.isDefault })),
  ].map((g) => ({
    ...g,
    count: g.id === 'all' ? items.value.length : items.value.filter((i) => i.groupId === g.id).length,
    on: groupId.value === g.id,
    fixed: g.isDefault,
  })),
)
/** 新建条目时的默认落点：自己的默认分组，没有就用第一个分组。 */
const defaultGroupId = computed(
  () => (data.vault ?? []).find((g) => g.isDefault)?.id ?? data.vault?.[0]?.id ?? '',
)

const retrying = ref(false)
async function retryLoad() {
  retrying.value = true
  const ok = await data.reloadVault()
  retrying.value = false
  toast(ok ? '密码库已恢复' : '还是读不出来，稍后再试')
}

function pickGroup(id: string) {
  commitAllDirtyDrafts()
  groupId.value = id
}
function commitGroupName(id: string, event: Event) {
  const name = (event.target as HTMLInputElement).value.trim()
  if (name) data.renameVaultGroup(id, name)
  renamingGroupId.value = null
}
async function removeGroup(id: string) {
  const group = (data.vault ?? []).find((g) => g.id === id)
  if (!group || group.isDefault) return
  confirmAction({ title: '删除密码库分组', description: `确认删除「${textField(group.group)}」及其中 ${(group.items ?? []).length} 个条目？此操作不可恢复。`, run: async () => {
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
  const target = event.target as HTMLElement | null
  if (
    movingItem.value ||
    managingGroups.value ||
    target?.closest('input, textarea, select, button')
  ) {
    event.preventDefault()
    return
  }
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
    else {
      const draft = cardDrafts[itemId]
      if (draft) draft.groupId = targetId
      toast('已移动到目标分组')
    }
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

// ---- 卡片内直接查看 / 复制 / 就地编辑自动保存 ----
function blurTarget(event: Event) {
  ;(event.target as HTMLElement | null)?.blur()
}

function onSingleLineEnter(event: KeyboardEvent) {
  if (event.isComposing) return
  event.preventDefault()
  blurTarget(event)
}

function mirrorText(value: string | null | undefined): string {
  const text = textField(value)
  if (!text) return '\u00a0'
  return text.endsWith('\n') ? `${text}\u00a0` : text
}

function sanitizeSingleLineField(entry: FlatItem, field: 'name' | 'user' | 'site') {
  const draft = ensureDraft(entry)
  const raw = textField(draft[field])
  if (!/[\r\n]/.test(raw)) {
    if (draft[field] !== raw) draft[field] = raw
    return
  }
  draft[field] = raw.replace(/[\r\n]+/g, field === 'name' ? ' ' : '')
}

function onCardSecretInput(entry: FlatItem, event: Event) {
  const draft = ensureDraft(entry)
  const target = event.target as HTMLInputElement | HTMLTextAreaElement
  const cleaned = target.value.replace(/[\r\n]+/g, '')
  if (cleaned !== target.value) target.value = cleaned
  draft.secret = cleaned
  draft.secretModified = true
}

async function revealCard(entry: FlatItem) {
  const draft = ensureDraft(entry)
  if (draft.revealing) return
  if (!entry.hasSecret) {
    toast('该条目未设置密码', 'ri-lock-line')
    return
  }
  const gen = (revealGenerations.get(entry.id) ?? 0) + 1
  revealGenerations.set(entry.id, gen)
  draft.revealing = true
  try {
    const secret = await data.revealVaultItem(entry.id)
    if (revealGenerations.get(entry.id) !== gen) return
    if (!visibleItems.value.some((it) => it.id === entry.id)) return
    draft.revealed = secret
    if (secret != null) {
      if (!draft.secretModified) draft.secret = secret
      scheduleRevealAutoHide(entry.id)
    } else {
      toast('未能获取密码', 'ri-error-warning-line')
    }
  } finally {
    if (revealGenerations.get(entry.id) === gen) {
      draft.revealing = false
    }
  }
}

function toggleCardReveal(entry: FlatItem) {
  const draft = ensureDraft(entry)
  if (draft.revealed == null) {
    void revealCard(entry)
  } else {
    hideCardReveal(entry.id)
  }
}

function generateCardSecret(entry: FlatItem) {
  const draft = ensureDraft(entry)
  const generated = generateStrongPassword()
  draft.secret = generated
  draft.secretModified = true
  draft.revealed = generated
  draft.revealing = false
  scheduleRevealAutoHide(entry.id)
}

function copyCardFull(entry: FlatItem) {
  const draft = ensureDraft(entry)
  const user = textField(draft.user).trim() || textField(entry.user).trim()
  const site = textField(draft.site).trim() || textField(entry.site).trim()
  const lines: string[] = []
  if (user) lines.push(`账号：${user}`)
  if (site) lines.push(`网址：${site}`)
  if (!lines.length) {
    toast('该条目未填写账号和网址', 'ri-information-line')
    return
  }
  void copyText(lines.join('\n'), '已复制完整条目')
}

function openCardMenu(event: MouseEvent, entry: FlatItem) {
  const draft = ensureDraft(entry)
  const hasSite = Boolean(textField(draft.site).trim() || expandedSiteIds[entry.id])
  const hasUserOrSite = Boolean(
    textField(draft.user).trim() || textField(entry.user).trim() ||
    textField(draft.site).trim() || textField(entry.site).trim(),
  )
  const actions: ContextAction[] = []
  if (!hasSite) {
    actions.push({
      id: 'add-site',
      label: '补充网址',
      icon: 'ri-link',
      run: () => openSiteField(entry.id),
    })
  }
  actions.push({
    id: 'copy-full',
    label: '复制完整条目',
    icon: 'ri-file-copy-2-line',
    disabled: !hasUserOrSite,
    run: () => copyCardFull(entry),
  })
  actions.push({
    id: 'delete',
    label: '删除条目',
    icon: 'ri-delete-bin-line',
    danger: true,
    separatorBefore: true,
    run: () => deleteItem(entry),
  })
  const anchor = event.currentTarget instanceof HTMLElement ? event.currentTarget : undefined
  void cardMenu.value?.openAt(event, draft.name.trim() || entry.name || '条目', actions, anchor)
}

function copyCardUser(entry: FlatItem) {
  const value = textField(ensureDraft(entry).user).trim() || textField(entry.user)
  if (!value) {
    toast('该条目未填写用户名', 'ri-information-line')
    return
  }
  void copyText(value, '已复制用户名')
  flashCopied(`u:${entry.id}`)
}

function copyCardSite(entry: FlatItem) {
  const value = textField(ensureDraft(entry).site).trim() || textField(entry.site)
  if (!value) return
  void copyText(value, '已复制网址')
  flashCopied(`s:${entry.id}`)
}

async function copyCardPassword(entry: FlatItem) {
  const draft = ensureDraft(entry)
  if (draft.secretModified && draft.secret) {
    void copyText(draft.secret, '已复制密码')
    flashCopied(`p:${entry.id}`)
    return
  }
  if (!entry.hasSecret) {
    toast('该条目未设置密码', 'ri-lock-line')
    return
  }
  const secret = draft.revealed != null ? draft.revealed : await data.revealVaultItem(entry.id)
  if (secret == null) {
    toast('未能获取密码', 'ri-error-warning-line')
    return
  }
  void copyText(secret, '已复制密码')
  flashCopied(`p:${entry.id}`)
}

async function commitCardEdit(targetId: string) {
  const draft = cardDrafts[targetId]
  const target = items.value.find((entry) => entry.id === targetId)
  if (!draft || !target || draft.saving) return
  const nextName = textField(draft.name).trim()
  const nextUser = textField(draft.user).trim()
  const nextSite = textField(draft.site).trim()
  const nextNote = textField(draft.note).trim()
  const nextGroup = draft.groupId || target.groupId
  const nextSecret = draft.secretModified && draft.secret ? draft.secret : undefined
  const changed =
    nextName !== textField(target.name) ||
    nextGroup !== target.groupId ||
    nextUser !== textField(target.user) ||
    nextSite !== textField(target.site) ||
    nextNote !== textField(target.note) ||
    nextSecret !== undefined
  if (!changed) {
    draft.error = ''
    return
  }
  if (!nextName) {
    draft.error = '名称不能为空'
    return
  }
  if (nextSite.length > MAX_VAULT_SITE_LENGTH) {
    draft.error = `网址长度不能超过 ${MAX_VAULT_SITE_LENGTH} 个字符`
    return
  }
  draft.saving = true
  draft.error = ''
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
      draft.error = '保存失败，改动已保留，请重试'
      return
    }
    draft.secretModified = false
    if (nextSecret !== undefined) {
      if (draft.revealed != null) draft.revealed = nextSecret
      else draft.secret = ''
    }
    if (groupChanged && (groupId.value !== 'all' || query.value.trim())) {
      groupId.value = nextGroup
      query.value = ''
      await nextTick()
    }
    flashCardSaved(targetId)
  } catch {
    draft.error = '保存失败，改动已保留，请重试'
  } finally {
    draft.saving = false
  }
}

// ---- 新建条目 ----
const itemOpen = ref(false)
const formGroupId = ref('')
const formName = ref('')
const formUser = ref('')
const formSite = ref('')
const formNote = ref('')
const formSecret = ref('')
const formSecretVisible = ref(false)
const itemSnapshot = () => JSON.stringify([formGroupId.value, formName.value, formUser.value, formSite.value, formNote.value, formSecret.value])
const itemOriginal = ref('')

const nameInput = ref<HTMLInputElement | null>(null)
const savingItem = ref(false)
const itemError = ref('')

function generateFormSecret() {
  formSecret.value = generateStrongPassword()
  formSecretVisible.value = true
}

async function openNewItem() {
  cardMenu.value?.close()
  formGroupId.value = groupId.value === 'all' ? defaultGroupId.value : groupId.value
  formName.value = ''
  formUser.value = ''
  formSite.value = ''
  formNote.value = ''
  formSecret.value = ''
  formSecretVisible.value = false
  itemError.value = ''
  itemOriginal.value = itemSnapshot()
  itemOpen.value = true
  await nextTick()
  nameInput.value?.focus()
}
async function saveItem() {
  if (!formName.value.trim() || savingItem.value) return
  const trimmedSite = formSite.value.trim()
  if (trimmedSite.length > MAX_VAULT_SITE_LENGTH) {
    itemError.value = `网址长度不能超过 ${MAX_VAULT_SITE_LENGTH} 个字符`
    return
  }
  savingItem.value = true
  itemError.value = ''
  try {
    const item = await data.addVaultItem({
      groupId: formGroupId.value, name: formName.value.trim(), user: formUser.value.trim(),
      site: trimmedSite, note: formNote.value.trim(), secret: formSecret.value || undefined,
    })
    if (!item) throw new Error('保存失败，请重试')
    groupId.value = formGroupId.value
    query.value = ''
    await nextTick()
    itemOpen.value = false
    formSecret.value = ''
    formSecretVisible.value = false
  } catch {
    itemError.value = '保存失败，输入已保留，请重试。'
  } finally { savingItem.value = false }
}
async function deleteItem(entry: FlatItem) {
  confirmAction({ title: '删除密码库条目', description: `确认删除「${entry.name}」？此操作不可恢复。`, run: async () => {
    await data.deleteVaultItem(entry.id)
  } })
}
async function closeItem() {
  if (savingItem.value) return
  if (itemSnapshot() !== itemOriginal.value) {
    if (!formName.value.trim()) { itemError.value = '请填写名称后保存，输入已保留。'; return }
    await saveItem()
  } else {
    itemOpen.value = false
    formSecretVisible.value = false
  }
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
  <ContextActionMenu ref="cardMenu" />
  <div ref="workspace" class="vault wao-page-frame">
    <div class="vault-workspace">
    <div class="group-col" :class="{ managing: managingGroups }" :style="isMobile ? undefined : { width: `${groupWidth}px` }">
      <div v-scroll-indicator class="group-scroll">
        <div class="vault-heading" data-tauri-drag-region="deep"><div class="vtitle">密码库</div><button class="group-manage" :class="{ on: managingGroups }" @click="managingGroups = !managingGroups"><i class="ri-settings-4-line"></i>{{ managingGroups ? '完成分组管理' : '分组管理' }}</button></div>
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
    <div class="vtop" data-tauri-drag-region="deep">
      <div class="vtop-title">
        <h2>{{ activeGroupLabel }}</h2>
        <span class="vtop-count wao-tabular">{{ filtered.length }} 条</span>
      </div>
      <div class="spacer"></div>
      <div class="vault-search-box">
        <i class="ri-search-line" aria-hidden="true" />
        <input
          ref="searchInput"
          v-model="query"
          class="vault-search f-input"
          type="search"
          aria-label="搜索密码条目"
          placeholder="搜索名称、账号或网址（/）"
          @keydown.escape.prevent="clearSearchAndBlur"
          @keydown.enter.prevent="copyFirstFilteredSecret($event)"
        />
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
          <article
            v-for="it in visibleItems"
            :key="it.id"
            :data-vault-id="it.id"
            class="vault-card"
            :class="{
              dragging: draggedItemId === it.id,
              'is-card': cardMode,
              'is-list': !cardMode,
              'is-dirty': isCardDirty(it),
            }"
            :draggable="!managingGroups && !movingItem"
            @dragstart="startItemDrag($event, it.id)"
            @dragend="endItemDrag"
            @mouseleave="commitCardEdit(it.id)"
          >
            <div class="vc-head">
              <div
                class="item-icon"
                :class="itemVisual({ ...it, name: ensureDraft(it).name || it.name, user: ensureDraft(it).user, site: ensureDraft(it).site }).tone"
                title="拖到左侧分组可移动条目"
              >
                <i
                  :class="itemVisual({ ...it, name: ensureDraft(it).name || it.name, user: ensureDraft(it).user, site: ensureDraft(it).site }).icon"
                  aria-hidden="true"
                />
              </div>
              <div class="vc-title-wrap">
                <div class="vc-grow-wrap vc-name-wrap">
                  <div class="vc-grow-mirror" aria-hidden="true">{{ mirrorText(ensureDraft(it).name) }}</div>
                  <textarea
                    v-model="ensureDraft(it).name"
                    class="vc-grow-textarea vc-name-input"
                    rows="1"
                    aria-label="条目名称"
                    placeholder="填写名称"
                    @input="sanitizeSingleLineField(it, 'name')"
                    @blur="commitCardEdit(it.id)"
                    @keydown.enter="onSingleLineEnter($event)"
                  />
                </div>
                <div class="vc-meta">
                  <WaoSelect
                    v-model="ensureDraft(it).groupId"
                    size="compact"
                    aria-label="所属分组"
                    :options="groupOptions"
                    @change="commitCardEdit(it.id)"
                  />
                  <span v-if="ensureDraft(it).saving" class="inline-status">保存中…</span>
                  <span v-else-if="ensureDraft(it).saved" class="inline-status saved">
                    <i class="ri-check-line" aria-hidden="true" />已保存
                  </span>
                  <span v-else class="vc-updated">{{ it.updated }}</span>
                </div>
              </div>
              <div class="vc-head-actions">
                <button
                  type="button"
                  class="vc-more-btn"
                  title="更多操作"
                  aria-label="更多操作"
                  aria-haspopup="menu"
                  @click.stop="openCardMenu($event, it)"
                >
                  <i class="ri-more-fill" aria-hidden="true" />
                </button>
              </div>
            </div>

            <div v-if="ensureDraft(it).error" class="inline-error" role="alert">
              <span>{{ ensureDraft(it).error }}</span>
              <button type="button" class="retry-inline" @click="commitCardEdit(it.id)">重试</button>
            </div>

            <div class="vc-fields">
              <div class="vc-row">
                <span class="vc-label">账号</span>
                <div class="vc-grow-wrap wao-mono">
                  <div class="vc-grow-mirror" aria-hidden="true">{{ mirrorText(ensureDraft(it).user) }}</div>
                  <textarea
                    v-model="ensureDraft(it).user"
                    class="vc-grow-textarea"
                    rows="1"
                    autocomplete="off"
                    spellcheck="false"
                    aria-label="用户名"
                    placeholder="点击填写账号"
                    @input="sanitizeSingleLineField(it, 'user')"
                    @blur="commitCardEdit(it.id)"
                    @keydown.enter="onSingleLineEnter($event)"
                  />
                </div>
                <div class="vc-acts">
                  <button
                    type="button"
                    class="vc-act"
                    :class="{ copied: copiedBadge === `u:${it.id}` }"
                    :disabled="!textField(ensureDraft(it).user).trim()"
                    title="复制用户名"
                    aria-label="复制用户名"
                    @click="copyCardUser(it)"
                  >
                    <i :class="copiedBadge === `u:${it.id}` ? 'ri-check-line' : 'ri-file-copy-line'" aria-hidden="true" />
                  </button>
                </div>
              </div>

              <div class="vc-row">
                <span class="vc-label">密码</span>
                <div v-if="ensureDraft(it).revealed != null" class="vc-grow-wrap wao-mono">
                  <div class="vc-grow-mirror" aria-hidden="true">{{ mirrorText(ensureDraft(it).secret) }}</div>
                  <textarea
                    :value="ensureDraft(it).secret"
                    class="vc-grow-textarea vc-pass-revealed"
                    rows="1"
                    autocomplete="off"
                    spellcheck="false"
                    aria-label="密码"
                    :placeholder="it.hasSecret ? '••••••••••' : '点击设置密码'"
                    @input="onCardSecretInput(it, $event)"
                    @blur="commitCardEdit(it.id)"
                    @keydown.enter="onSingleLineEnter($event)"
                  />
                </div>
                <input
                  v-else
                  :value="ensureDraft(it).secret"
                  type="password"
                  class="vc-input vc-pass"
                  :class="{ mono: ensureDraft(it).secretModified }"
                  autocomplete="new-password"
                  aria-label="密码"
                  :placeholder="it.hasSecret ? '••••••••••' : '点击设置密码'"
                  @input="onCardSecretInput(it, $event)"
                  @blur="commitCardEdit(it.id)"
                  @keydown.enter="onSingleLineEnter($event)"
                />
                <div class="vc-acts">
                  <button
                    type="button"
                    class="vc-act"
                    :title="ensureDraft(it).revealed == null ? '查看密码' : '隐藏密码'"
                    :aria-label="ensureDraft(it).revealed == null ? '查看密码' : '隐藏密码'"
                    :disabled="ensureDraft(it).revealing"
                    @click="toggleCardReveal(it)"
                  >
                    <i :class="ensureDraft(it).revealed == null ? 'ri-eye-off-line' : 'ri-eye-line'" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    class="vc-act"
                    title="生成 16 位强密码"
                    aria-label="生成 16 位强密码"
                    @click="generateCardSecret(it)"
                  >
                    <i class="ri-magic-line" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    class="vc-act"
                    :class="{ copied: copiedBadge === `p:${it.id}` }"
                    :disabled="!it.hasSecret && !(ensureDraft(it).secretModified && ensureDraft(it).secret)"
                    title="复制密码"
                    aria-label="复制密码"
                    @click="copyCardPassword(it)"
                  >
                    <i :class="copiedBadge === `p:${it.id}` ? 'ri-check-line' : 'ri-key-2-line'" aria-hidden="true" />
                  </button>
                </div>
              </div>

              <div v-if="textField(ensureDraft(it).site).trim() || expandedSiteIds[it.id]" class="vc-row vc-site-row">
                <span class="vc-label">网址</span>
                <div class="vc-grow-wrap">
                  <div class="vc-grow-mirror" aria-hidden="true">{{ mirrorText(ensureDraft(it).site) }}</div>
                  <textarea
                    v-model="ensureDraft(it).site"
                    class="vc-grow-textarea vc-site"
                    rows="1"
                    :maxlength="MAX_VAULT_SITE_LENGTH"
                    autocomplete="off"
                    spellcheck="false"
                    aria-label="网址"
                    placeholder="https:// 选填"
                    @input="sanitizeSingleLineField(it, 'site')"
                    @blur="handleSiteBlur(it.id)"
                    @keydown.enter="onSingleLineEnter($event)"
                  />
                </div>
                <div v-if="textField(ensureDraft(it).site).trim()" class="vc-acts">
                  <button
                    type="button"
                    class="vc-act"
                    title="在浏览器打开网址"
                    aria-label="在浏览器打开网址"
                    @click="openSite(ensureDraft(it).site)"
                  >
                    <i class="ri-external-link-line" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    class="vc-act"
                    :class="{ copied: copiedBadge === `s:${it.id}` }"
                    title="复制网址"
                    aria-label="复制网址"
                    @click="copyCardSite(it)"
                  >
                    <i :class="copiedBadge === `s:${it.id}` ? 'ri-check-line' : 'ri-file-copy-line'" aria-hidden="true" />
                  </button>
                </div>
              </div>

              <div class="vc-row vc-note-row">
                <span class="vc-label">备注</span>
                <div class="vc-grow-wrap vc-note-wrap">
                  <div class="vc-grow-mirror" aria-hidden="true">{{ mirrorText(ensureDraft(it).note) }}</div>
                  <textarea
                    v-model="ensureDraft(it).note"
                    class="vc-grow-textarea vc-note-input"
                    rows="1"
                    aria-label="备注"
                    placeholder="添加备注，失焦自动保存"
                    @blur="commitCardEdit(it.id)"
                  />
                </div>
              </div>
            </div>
          </article>
        </div>
        <div v-if="!items.length && data.loadStates.vault === 'loading'" class="wao-read-placeholder" aria-busy="true"></div>
        <WaoEmptyState v-else-if="filtered.length === 0 && !data.vaultError" :title="query.trim() ? '没有匹配的条目' : '这个分组还没有条目'" :description="query.trim() ? '试试其他名称、账号或网址。' : '添加条目后，可以在这里直接查看、复制和修改。'">
          <template #actions>
            <WaoButton v-if="query.trim()" @click="query = ''">清除搜索</WaoButton>
            <WaoButton v-else variant="primary" @click="openNewItem">添加第一个条目</WaoButton>
          </template>
        </WaoEmptyState>
        <WaoPagination v-if="vaultPageCount > 1" v-model:page="vaultPage" :page-count="vaultPageCount" :total="filtered.length" aria-label="密码条目查询结果分页" />
        </div>
      </div>
    </div>

    </div>
    </div>
    <!-- 新建条目弹层 -->
    <template v-if="itemOpen">
      <div class="modal-mask" @click="closeItem()"></div>
      <div v-dialog-focus class="modal" role="dialog" aria-modal="true" aria-labelledby="vault-new-item-title">
        <div class="modal-head">
          <div id="vault-new-item-title" class="modal-title">新建条目</div>
          <div class="spacer"></div>
          <button type="button" class="icon-btn" aria-label="关闭" title="关闭" @click="closeItem()"><i class="ri-close-line" aria-hidden="true"></i></button>
        </div>
        <fieldset class="modal-body" :disabled="savingItem" style="border: 0; margin: 0; min-width: 0">
          <label class="f-label">分组</label>
          <div class="group-choices" role="group" aria-label="条目分组"><button v-for="g in data.vault" :key="g.id" type="button" :aria-pressed="formGroupId === g.id" :class="{ on: formGroupId === g.id }" @click="formGroupId = g.id">{{ g.group }}</button></div>
          <label class="f-label">名称</label>
          <input ref="nameInput" v-model="formName" class="f-input" placeholder="例如「家庭 Wi-Fi」" />
          <label class="f-label">用户名</label>
          <input v-model="formUser" name="vault-user" autocomplete="off" class="f-input" placeholder="选填" />
          <label class="f-label">网址</label>
          <input v-model="formSite" name="vault-site" :maxlength="MAX_VAULT_SITE_LENGTH" autocomplete="off" class="f-input" placeholder="选填" />
          <label class="f-label">密码</label>
          <div class="secret-input-wrap">
            <input
              v-model="formSecret"
              :type="formSecretVisible ? 'text' : 'password'"
              name="vault-secret"
              autocomplete="new-password"
              class="f-input secret-input"
              :class="{ 'wao-mono': formSecretVisible && formSecret }"
              placeholder="选填"
            />
            <div class="secret-input-acts">
              <button
                type="button"
                class="secret-act-btn"
                :title="formSecretVisible ? '隐藏密码' : '显示密码'"
                :aria-label="formSecretVisible ? '隐藏密码' : '显示密码'"
                @click="formSecretVisible = !formSecretVisible"
              >
                <i :class="formSecretVisible ? 'ri-eye-line' : 'ri-eye-off-line'" aria-hidden="true" />
              </button>
              <button
                type="button"
                class="secret-act-btn"
                title="生成 16 位强密码"
                aria-label="生成 16 位强密码"
                @click="generateFormSecret"
              >
                <i class="ri-magic-line" aria-hidden="true" />
              </button>
            </div>
          </div>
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
          <button type="button" class="icon-btn" aria-label="关闭" title="关闭" @click="closeNewGroup"><i class="ri-close-line" aria-hidden="true"></i></button>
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
.group-col, .item-col { min-height: 0; display: flex; flex-direction: column; overflow: hidden; }
.group-scroll, .item-scroll { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; scrollbar-gutter: stable; }

.vault-search { max-width: 260px; }
.group-choices { display: flex; flex-wrap: wrap; gap: var(--wao-space-1); }
.group-choices button { border: 1px solid var(--wao-line); border-radius: var(--wao-radius-control); background: var(--wao-bg-card); color: var(--wao-text-2); padding: 6px 12px; font-size: var(--wao-font-help); cursor: pointer; transition: background-color 0.12s ease, border-color 0.12s ease, color 0.12s ease; }
.group-choices button:hover { background: var(--wao-bg-hover); color: var(--wao-text); }
.group-choices button.on { color: var(--wao-text); border-color: var(--wao-line-strong); background: var(--wao-bg-hover-2); font-weight: 600; }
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
  color: var(--wao-text);
  background: var(--wao-bg-hover-2);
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
  border: 1px solid var(--wao-warning-line);
  border-radius: var(--wao-radius-card);
  padding: 11px 16px;
  display: flex;
  gap: 10px;
  font-size: var(--wao-font-caption);
  color: var(--wao-warning-strong);
  line-height: 1.7;
}
.banner i {
  font-size: var(--wao-font-body);
  flex-shrink: 0;
  margin-top: 2px;
}
.banner.error {
  background: var(--wao-danger-bg);
  border-color: var(--wao-danger-line);
  color: var(--wao-danger-strong);
  align-items: center;
}
.banner.error .retry {
  margin-left: auto;
  flex-shrink: 0;
  border: 1px solid var(--wao-danger-line);
  background: var(--wao-bg-card);
  color: var(--wao-danger-strong);
  border-radius: var(--wao-radius-control);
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
  color: var(--wao-text-2);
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
  background: var(--wao-bg-hover-2);
  color: var(--wao-text);
  font-weight: 600;
}
.group-btn.drop-target { outline: 2px solid var(--wao-line-strong); outline-offset: -2px; background: var(--wao-bg-hover-2); }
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
  min-width: 0;
  container: vault-items / inline-size;
  background: var(--wao-bg-page);
}
.item-scroll {
  padding: 12px 14px;
}
.item-list-wrap {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.item-list-wrap.card-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  align-items: start;
  gap: 10px;
}
@container vault-items (max-width: 960px) {
  .item-list-wrap.card-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@container vault-items (max-width: 620px) {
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
.vault-card {
  display: flex;
  flex-direction: column;
  gap: 7px;
  min-width: 0;
  padding: 9px 10px 10px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
  transition: border-color 0.14s ease, box-shadow 0.14s ease;
}
.vault-card:hover {
  border-color: var(--wao-line-strong);
  box-shadow: var(--wao-shadow-card-hover);
}
.vault-card:focus-within {
  border-color: var(--wao-line-strong);
  box-shadow: var(--wao-shadow-card-hover);
}
.vault-card.dragging {
  opacity: 0.5;
}
.vc-head {
  position: relative;
  display: flex;
  align-items: flex-start;
  gap: 8px;
  min-width: 0;
}
.vc-title-wrap {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.vc-grow-wrap {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  flex: 1;
  min-width: 0;
  font-size: var(--wao-font-help);
  line-height: 1.45;
}
.vc-grow-mirror,
.vc-grow-textarea {
  grid-area: 1 / 1 / 2 / 2;
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
  margin: 0;
  padding: 1px 5px;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-checkbox);
  font-family: inherit;
  font-size: inherit;
  font-weight: inherit;
  line-height: inherit;
  letter-spacing: inherit;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  word-break: break-word;
}
.vc-grow-mirror {
  visibility: hidden;
  pointer-events: none;
  user-select: none;
}
.vc-grow-textarea {
  resize: none;
  overflow: hidden;
  height: 100%;
  min-height: 0;
  background: transparent;
  color: var(--wao-text);
  outline: none;
}
.vc-grow-textarea::placeholder {
  color: var(--wao-text-faint);
}
.vc-grow-textarea:hover {
  background: var(--wao-bg-hover);
}
.vc-grow-textarea:focus {
  background: var(--wao-bg-card);
  border-color: var(--wao-line-strong);
}
.vc-name-wrap {
  margin: -1px 0 0 -5px;
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
  line-height: 1.35;
}
.vc-name-input:focus {
  background: var(--wao-bg-sub);
}
.vc-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.vc-meta :deep(.wao-select-trigger) {
  min-height: 20px;
  padding: 0 5px 0 7px;
  gap: 3px;
  border-color: transparent;
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-bg-sub);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  line-height: 1.3;
}
.vc-meta :deep(.wao-select-trigger:hover:not(:disabled)),
.vc-meta :deep(.wao-select.open .wao-select-trigger) {
  border-color: var(--wao-line-control);
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.vc-meta :deep(.wao-select-caret) {
  font-size: var(--wao-font-help);
}
.vc-updated {
  white-space: nowrap;
  color: var(--wao-text-3);
}
.vc-head-actions {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 2px;
}
.vc-more-btn {
  flex: none;
  display: inline-grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-3);
  font-size: var(--wao-font-body);
  cursor: pointer;
  opacity: 0;
  transition: opacity 0.12s ease, background-color 0.12s ease, color 0.12s ease;
}
.vault-card:is(:hover, :focus-within) .vc-more-btn,
.vc-more-btn:focus-visible {
  opacity: 1;
}
.vc-more-btn:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
@media (max-width: 760px), (hover: none), (pointer: coarse) {
  .vc-more-btn {
    opacity: 1;
  }
}
.vc-fields {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  overflow: hidden;
}
.vc-row {
  display: flex;
  align-items: flex-start;
  gap: 5px;
  min-height: 26px;
  padding: 2px 7px;
  border-bottom: 1px solid var(--wao-divider-2);
}
.vc-row:last-child {
  border-bottom: none;
}
.vc-note-row {
  padding-block: 3px;
}
.vc-label {
  flex: none;
  width: 28px;
  padding-top: 3px;
  font-size: var(--wao-font-caption);
  line-height: 1.45;
  color: var(--wao-text-3);
}
.vc-input {
  flex: 1;
  min-width: 0;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-checkbox);
  background: transparent;
  padding: 1px 5px;
  font-size: var(--wao-font-help);
  line-height: 1.45;
  color: var(--wao-text);
  outline: none;
}
.vc-input::placeholder {
  color: var(--wao-text-faint);
}
.vc-input:hover {
  background: var(--wao-bg-hover);
}
.vc-input:focus {
  background: var(--wao-bg-card);
  border-color: var(--wao-line-strong);
}
.vc-pass {
  color: var(--wao-text-faint);
  letter-spacing: 2px;
}
.vc-pass.mono {
  font-family: var(--wao-font-mono);
  letter-spacing: 0;
  color: var(--wao-text);
}
.vc-pass-revealed {
  letter-spacing: 0;
  color: var(--wao-text);
}
.vc-site {
  color: var(--wao-link);
}
.vc-note-input {
  color: var(--wao-text-2);
}
.vc-acts {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 2px;
}
.vc-act {
  flex: none;
  display: inline-grid;
  place-items: center;
  width: 22px;
  height: 22px;
  border: 0;
  border-radius: var(--wao-radius-checkbox);
  background: transparent;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
  cursor: pointer;
  opacity: 0.42;
  transition: opacity 0.12s ease, background-color 0.12s ease, color 0.12s ease;
}
.vault-card:is(:hover, :focus-within) .vc-act,
.vc-row:is(:hover, :focus-within) .vc-act,
.vc-act:focus-visible,
.vc-act.copied {
  opacity: 1;
}
.vc-act:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.vc-act:focus-visible {
  outline-offset: 1px;
}
.vc-act.copied {
  color: var(--wao-note-save);
}
.vc-act:disabled {
  opacity: 0.28;
  cursor: not-allowed;
}
.vault-card.is-list {
  gap: 7px;
}
.vault-card.is-list .vc-fields {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
}
.vault-card.is-list .vc-row {
  border-bottom: 1px solid var(--wao-divider-2);
  border-right: 1px solid var(--wao-divider-2);
}
.vault-card.is-list .vc-row:nth-child(3) {
  border-right: none;
}
.vault-card.is-list .vc-note-row {
  grid-column: 1 / -1;
  border-right: none;
  border-bottom: none;
}
@container vault-items (max-width: 720px) {
  .vault-card.is-list .vc-fields {
    grid-template-columns: minmax(0, 1fr);
  }
  .vault-card.is-list .vc-row {
    border-right: none;
  }
}
.item-icon {
  width: 28px;
  height: 28px;
  margin-top: 1px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  cursor: grab;
}
.item-icon i {
  font-size: var(--wao-font-body);
  color: var(--wao-text-3);
}
.item-icon.tone-blue { background: var(--wao-primary-soft); color: var(--wao-primary-text); }
.item-icon.tone-blue i { color: var(--wao-primary-text); }
.item-icon.tone-amber { background: var(--wao-warning-bg); }
.item-icon.tone-amber i { color: var(--wao-warning-strong); }
.item-icon.tone-teal { background: var(--wao-success-bg); }
.item-icon.tone-teal i { color: var(--wao-success-strong); }
.item-icon.tone-rose { background: var(--wao-danger-bg); }
.item-icon.tone-rose i { color: var(--wao-danger-strong); }
.item-icon.tone-indigo { background: var(--wao-primary-soft); }
.item-icon.tone-indigo i { color: var(--wao-link); }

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

.btn-primary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  flex-shrink: 0;
  white-space: nowrap;
  height: 32px;
  padding: 0 13px;
  background: var(--wao-primary);
  color: var(--wao-on-primary);
  border: none;
  border-radius: var(--wao-radius-control);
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
  border-color: var(--wao-line-strong);
  box-shadow: var(--wao-shadow-card-hover);
}
.secret-input-wrap {
  position: relative;
  display: flex;
  align-items: center;
}
.secret-input {
  padding-right: 68px;
}
.secret-input-acts {
  position: absolute;
  right: 6px;
  display: inline-flex;
  align-items: center;
  gap: 2px;
}
.secret-act-btn {
  display: inline-grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: var(--wao-radius-checkbox);
  background: transparent;
  color: var(--wao-text-3);
  font-size: var(--wao-font-body);
  cursor: pointer;
}
.secret-act-btn:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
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

@media (max-width: 760px) {
  .modal { top: 12px; width: calc(100vw - 24px); max-height: calc(100dvh - 24px); }
}
@container app-main (max-width: 760px) {
  .vault { padding: 16px 12px 28px; }
  /* 窄屏分组变成横向胶囊，卡片墙单列排布并直接在卡片内查看和修改 */
  .vault-workspace { flex-direction:column; }
  .vault-heading { min-height:44px; flex-shrink:0; white-space:nowrap; gap:4px; padding:0; }
  .vtop { padding:4px var(--wao-space-1); }
  .vtop .spacer { display:none; }
  .cols { flex-direction: column; min-height: 0; }
  .group-col {
    width: 100%;
    max-width: 100%;
    min-width: 0;
    border-right: 0;
    border-bottom: 1px solid var(--wao-divider);
    overflow: hidden;
  }
  .group-scroll {
    padding: 4px var(--wao-space-1);
    max-width: 100%;
    box-sizing: border-box;
  }
  .group-col:not(.managing) .group-scroll {
    display: flex;
    align-items: center;
    gap: 6px;
    overflow-x: auto;
    overflow-y: hidden;
    scroll-behavior: smooth;
    -webkit-overflow-scrolling: touch;
    overscroll-behavior-x: contain;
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
  .item-scroll { padding: var(--wao-space-1); }
  .vc-more-btn,
  .vc-act { opacity: 1; }
  .vc-grow-wrap,
  .vc-input { font-size: var(--wao-font-body); }
  .vc-label { padding-top: 4px; }
}
@container app-main (max-width: 760px) { .vault .group-col { flex: 0 0 auto; max-height: 25%; } .vault .item-col { flex: 1; min-height: 0; } }
@media (max-width: 760px), (hover: none), (pointer: coarse) {
  .group-action, .vc-act, .vc-more-btn, .icon-btn, .group-manage, .btn-primary, .retry {
    min-width: 44px;
    min-height: 44px;
  }
  .vc-meta :deep(.wao-select-trigger) {
    min-height: 44px;
  }
  .vc-more-btn,
  .vc-act { opacity: 1; }
  .group-edit-row { flex-wrap: wrap; }
}
</style>
