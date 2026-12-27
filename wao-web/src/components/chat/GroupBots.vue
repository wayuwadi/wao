<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, computed, watch } from 'vue'
import {
  addGroupBot,
  groupBots,
  botDetail,
  resetBot,
  saveGroupBot,
  profileAvatar,
  removeGroupBot,
  type GroupBot,
  type GroupBotInvokePolicy,
  type GroupProfile,
  type Participant,
} from '@/api/conversations'
import {
  aggregateOrcaBots,
  fetchOrcaNodes,
  ORCA_NODE_STATE_LABELS,
  type OrcaAggregatedBot,
  type OrcaNode,
} from '@/api/orcaRelay'
import { absoluteUrl } from '@/utils/share'
import { copyToClipboard } from '@/utils/clipboard'
import { avatarPng, avatarColors } from '@/utils/chatAvatar'
import { useConversations } from '@/stores/conversations'
import { useSessionStore } from '@/stores/session'
import { useConfirmAction } from '@/composables/confirmAction'
import ConfirmActionDialog from '@/components/ui/ConfirmActionDialog.vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoField from '@/components/ui/WaoField.vue'

const props = withDefaults(
  defineProps<{
    roomId: string
    canManage: boolean
    selfChat?: boolean
    directPair?: boolean
    peerName?: string
    people?: Participant[]
  }>(),
  { selfChat: false, directPair: false, peerName: '', people: () => [] },
)

const emit = defineEmits<{ changed: [] }>()

const store = useConversations()
const session = useSessionStore()
const me = computed(() => session.userId || '')

const bots = ref<GroupBot[]>([])
const loading = ref(true)
const busy = ref(false)
const error = ref('')

// Webhook 弹窗态
const form = ref<GroupProfile>()
const current = ref<GroupBot>()
const token = ref<string | null>(null)
const loaded = ref(false)
const copied = ref(false)
const input = ref<HTMLInputElement>()
const uploadMode = ref(false)

// Orca 数字分身弹窗态
interface TwinFormState {
  mode: 'create' | 'edit'
  botId?: string
  orcaBotId: string
  name: string
  description: string
  avatarColor: string
  preferredNodeId: string
  invokePolicy: GroupBotInvokePolicy
  allowedMemberIds: string[]
  paused: boolean
  originalPolicy?: GroupBotInvokePolicy
}

const twinForm = ref<TwinFormState | null>(null)
const twinCurrent = ref<GroupBot | null>(null)
const twinScrollEl = ref<HTMLElement>()
const twinScrollTop = ref(false)
const twinScrollBottom = ref(false)
const orcaLoading = ref(false)
const orcaError = ref('')
const orcaNodes = ref<OrcaNode[]>([])
const aggregatedBots = computed<OrcaAggregatedBot[]>(() => aggregateOrcaBots(orcaNodes.value))

function syncTwinScrollHints(event?: Event) {
  const el = event?.currentTarget instanceof HTMLElement ? event.currentTarget : twinScrollEl.value
  if (!el) {
    twinScrollTop.value = false
    twinScrollBottom.value = false
    return
  }
  const overflow = el.scrollHeight - el.clientHeight
  if (overflow <= 2) {
    twinScrollTop.value = false
    twinScrollBottom.value = false
    return
  }
  twinScrollTop.value = el.scrollTop > 2
  twinScrollBottom.value = el.scrollTop + el.clientHeight < el.scrollHeight - 2
}

const otherMembers = computed(() =>
  props.people.filter((person) => person.memberId && person.memberId !== me.value),
)

const isDirectTwinOnly = computed(() => Boolean(props.selfChat || props.directPair))
const peerDisplayName = computed(
  () => props.peerName?.trim() || otherMembers.value[0]?.name || '对方',
)
const visibleBots = computed(() =>
  isDirectTwinOnly.value ? bots.value.filter((bot) => bot.botKind === 'orca_twin') : bots.value,
)
const showWebhookEntry = computed(() => props.canManage && !isDirectTwinOnly.value)

watch(
  [
    () => twinForm.value?.mode,
    () => twinForm.value?.invokePolicy,
    () => aggregatedBots.value.length,
    () => orcaLoading.value,
    () => otherMembers.value.length,
  ],
  () => {
    void nextTick(() => syncTwinScrollHints())
  },
)

const existingOwnOrcaBotIds = computed(
  () =>
    new Set(
      bots.value
        .filter((b) => b.botKind === 'orca_twin' && b.ownerMemberId === me.value && b.orcaBotId)
        .map((b) => b.orcaBotId!),
    ),
)

const selectedAggregatedBot = computed(() =>
  aggregatedBots.value.find((item) => item.bot.id === twinForm.value?.orcaBotId) ?? null,
)

const isEditingOwnTwin = computed(
  () =>
    twinForm.value?.mode === 'create' ||
    Boolean(twinCurrent.value && twinCurrent.value.ownerMemberId && twinCurrent.value.ownerMemberId === me.value),
)

const canRemoveCurrentTwin = computed(() =>
  Boolean(twinCurrent.value && (isEditingOwnTwin.value || (!isDirectTwinOnly.value && props.canManage))),
)

function isSelectedColor(color: string, current?: string | null) {
  return (current ?? '').trim().toLowerCase() === color.toLowerCase()
}

const webhook = computed(() =>
  token.value ? absoluteUrl('/api/public/group-hook/' + token.value) : '',
)

const image = computed(() =>
  form.value?.avatarImage
    ? 'data:image/png;base64,' + form.value.avatarImage
    : form.value?.avatarImage === undefined && current.value?.avatarVersion
      ? store.resolveAvatar(profileAvatar(props.roomId, current.value.avatarVersion, current.value.id))
      : '',
)

const { confirmation, confirmAction, dismissConfirmation } = useConfirmAction()
let detailsRequest = 0
let listRequest = 0

function policyLabel(policy?: GroupBotInvokePolicy) {
  if (props.directPair) {
    if (policy === 'all_members' || policy === 'whitelist') {
      return `允许 ${peerDisplayName.value} 一起唤醒`
    }
    return '仅我可唤醒'
  }
  if (policy === 'all_members') return '全群可唤醒'
  if (policy === 'whitelist') return '指定群友白名单'
  return '仅主人可唤醒'
}

function twinStatusLabel(bot: GroupBot) {
  if (bot.paused) return '已暂停'
  if (bot.online) return '在线'
  if (bot.onlineState === 'sleeping_or_stale') return '可能休眠'
  return '暂离线'
}

async function refreshList(showError = false) {
  const request = ++listRequest
  try {
    const entries = await groupBots(props.roomId)
    if (request === listRequest) bots.value = entries
  } catch (e) {
    if (request === listRequest && showError && !form.value && !twinForm.value) error.value = String(e)
  } finally {
    if (request === listRequest) loading.value = false
  }
}

onMounted(() => {
  void refreshList(true)
  window.addEventListener('resize', onTwinViewportResize)
})

onBeforeUnmount(() => {
  window.removeEventListener('resize', onTwinViewportResize)
})

function onTwinViewportResize() {
  syncTwinScrollHints()
}

function updateList(bot: GroupBot, removed = false, refresh = false) {
  listRequest++
  const updated = bots.value.filter((entry) => entry.id !== bot.id)
  if (!removed) updated.push(bot)
  bots.value = updated.sort((a, b) => {
    const kindDiff = Number(a.botKind !== 'orca_twin') - Number(b.botKind !== 'orca_twin')
    if (kindDiff !== 0) return kindDiff
    return a.name.localeCompare(b.name) || a.id.localeCompare(b.id)
  })
  emit('changed')
  if (refresh || loading.value) void refreshList()
}

function close() {
  detailsRequest++
  form.value = undefined
  current.value = undefined
  token.value = null
  error.value = ''
}

function closeTwin() {
  twinForm.value = null
  twinCurrent.value = null
  twinScrollTop.value = false
  twinScrollBottom.value = false
  orcaError.value = ''
  error.value = ''
}

async function loadMyOrcaNodes() {
  orcaLoading.value = true
  orcaError.value = ''
  try {
    const res = await fetchOrcaNodes()
    orcaNodes.value = res?.nodes ?? []
  } catch (e) {
    orcaError.value = String(e)
  } finally {
    orcaLoading.value = false
  }
}

async function openCreateTwin() {
  close()
  twinCurrent.value = null
  error.value = ''
  twinForm.value = {
    mode: 'create',
    orcaBotId: '',
    name: '',
    description: isDirectTwinOnly.value ? 'Orca 数字分身 · 当前会话 @ 召唤' : 'Orca 数字分身 · 群内 @ 召唤',
    avatarColor: avatarColors[0] ?? '#4358d6',
    preferredNodeId: '',
    invokePolicy: 'owner_only',
    allowedMemberIds: [],
    paused: false,
  }
  await loadMyOrcaNodes()
  if (twinForm.value && !twinForm.value.orcaBotId) {
    const firstAvailable = aggregatedBots.value.find(
      (item) => !existingOwnOrcaBotIds.value.has(item.bot.id),
    )
    if (firstAvailable) {
      selectOrcaBot(firstAvailable)
    }
  }
}

function selectOrcaBot(item: OrcaAggregatedBot) {
  if (!twinForm.value || existingOwnOrcaBotIds.value.has(item.bot.id)) return
  twinForm.value.orcaBotId = item.bot.id
  twinForm.value.name = item.bot.name
  twinForm.value.preferredNodeId = item.preferredNode.deviceId
}

async function openTwinDetail(bot: GroupBot) {
  close()
  twinCurrent.value = bot
  error.value = ''
  const isOwner = Boolean(bot.ownerMemberId && bot.ownerMemberId === me.value)
  twinForm.value = {
    mode: 'edit',
    botId: bot.id,
    orcaBotId: bot.orcaBotId || '',
    name: bot.name,
    description: bot.description || '',
    avatarColor: bot.avatarColor || avatarColors[0] || '#4358d6',
    preferredNodeId: bot.preferredNodeId || '',
    invokePolicy: bot.invokePolicy || 'owner_only',
    allowedMemberIds: [...(bot.allowedMemberIds ?? [])],
    paused: Boolean(bot.paused),
    originalPolicy: bot.invokePolicy || 'owner_only',
  }
  if (isOwner) {
    await loadMyOrcaNodes()
  }
}

function toggleAllowedMember(memberId: string) {
  if (!twinForm.value) return
  if (twinForm.value.allowedMemberIds.includes(memberId)) {
    twinForm.value.allowedMemberIds = twinForm.value.allowedMemberIds.filter((id) => id !== memberId)
  } else {
    twinForm.value.allowedMemberIds = [...twinForm.value.allowedMemberIds, memberId]
  }
}

async function commitTwinSave() {
  if (!twinForm.value || busy.value) return
  const draft = twinForm.value
  const trimmedName = draft.name.trim()
  if (!trimmedName) return
  if (draft.mode === 'create' && !draft.orcaBotId) {
    error.value = '请先选择本人在线 Orca 节点上的数字分身'
    return
  }
  busy.value = true
  error.value = ''
  try {
    const effectivePolicy: GroupBotInvokePolicy =
      props.directPair && draft.invokePolicy === 'whitelist' ? 'all_members' : draft.invokePolicy
    const payload: GroupProfile = {
      name: trimmedName,
      description:
        draft.description.trim() ||
        (isDirectTwinOnly.value ? 'Orca 数字分身 · 当前会话 @ 召唤' : 'Orca 数字分身 · 群内 @ 召唤'),
      avatarColor: draft.avatarColor,
      botKind: 'orca_twin',
      orcaBotId: draft.orcaBotId,
      preferredNodeId: draft.preferredNodeId || '',
      invokePolicy: effectivePolicy,
      allowedMemberIds: effectivePolicy === 'whitelist' ? draft.allowedMemberIds : [],
      paused: draft.paused,
    }
    if (draft.mode === 'create') {
      const created = await addGroupBot(props.roomId, payload)
      if (created.profile) updateList(created.profile, false, false)
      else await refreshList()
      closeTwin()
    } else if (draft.botId) {
      const saved = await saveGroupBot(props.roomId, draft.botId, payload)
      if (saved) updateList(saved, false, false)
      else await refreshList()
      closeTwin()
    }
  } catch (e) {
    error.value = String(e)
  } finally {
    busy.value = false
  }
}

function saveTwin() {
  if (!twinForm.value || busy.value) return
  if (props.directPair) {
    void commitTwinSave()
    return
  }
  const switchingToAll =
    twinForm.value.invokePolicy === 'all_members' &&
    (twinForm.value.mode === 'create' || twinForm.value.originalPolicy !== 'all_members')
  if (switchingToAll) {
    confirmAction({
      title: '确认对全群开放分身唤醒',
      confirmLabel: '确认开放全群',
      description:
        '开启「本群全部成员可唤醒」后，群内任意成员都可 @ 你的数字分身并发起任务（回复仍受脱敏护栏保护）。建议双人或信任小群使用。',
      run: async () => {
        await commitTwinSave()
      },
    })
    return
  }
  void commitTwinSave()
}

function removeTwin(bot: GroupBot) {
  confirmAction({
    title: '移出数字分身',
    confirmLabel: '移出',
    description: isDirectTwinOnly.value
      ? '移出「' + bot.name + '」后，当前会话将无法继续 @ 该分身，未完成的排队任务也会终止。'
      : '移出「' + bot.name + '」后，群内将无法继续 @ 该分身，未完成的排队任务也会终止。',
    run: async () => {
      await removeGroupBot(props.roomId, bot.id)
      closeTwin()
      updateList(bot, true)
    },
  })
}

function openBotRow(bot: GroupBot) {
  if (bot.botKind === 'orca_twin') {
    void openTwinDetail(bot)
    return
  }
  if (isDirectTwinOnly.value) return
  void open(bot)
}

async function open(bot?: GroupBot, createdToken?: string) {
  if (isDirectTwinOnly.value) return
  closeTwin()
  const request = ++detailsRequest
  current.value = bot
  token.value = createdToken ?? null
  loaded.value = createdToken !== undefined
  copied.value = false
  error.value = ''
  form.value = {
    name: bot?.name || '',
    description: bot?.description || (!bot ? '通过 Webhook 将服务通知推送到本群' : ''),
    avatarColor: bot?.avatarColor || avatarColors[1],
  }
  uploadMode.value = !!bot?.avatarVersion
  if (bot && props.canManage && createdToken === undefined)
    try {
      const result = await botDetail(props.roomId, bot.id)
      if (request === detailsRequest) {
        token.value = result.token
        loaded.value = true
      }
    } catch (e) {
      if (request === detailsRequest) error.value = String(e)
    }
}

async function upload(e: Event) {
  const f = (e.target as HTMLInputElement).files?.[0]
  if (!f || !form.value) return
  try {
    form.value.avatarImage = await avatarPng(f)
  } catch (e) {
    error.value = String(e)
  }
}

async function save() {
  if (!form.value?.name.trim() || busy.value) return
  const input = { ...form.value, name: form.value.name.trim(), description: form.value.description.trim() }
  const previous = current.value
  busy.value = true
  error.value = ''
  try {
    if (previous) {
      const saved = await saveGroupBot(props.roomId, previous.id, input)
      updateList(saved ?? provisionalBot(previous.id, input, previous.avatarVersion), false, !saved)
      close()
    } else {
      const created = await addGroupBot(props.roomId, input)
      const bot = created.profile ?? provisionalBot(created.id, input)
      updateList(bot, false, !created.profile)
      void open(bot, created.token)
    }
  } catch (e) {
    error.value = String(e)
  } finally {
    busy.value = false
  }
}

// An older server may confirm the write without returning the saved row.
function provisionalBot(id: string, input: GroupProfile, avatarVersion = 0): GroupBot {
  return {
    id,
    name: input.name,
    description: input.description,
    avatarColor: input.avatarColor,
    avatarVersion: input.avatarImage === '' ? 0 : avatarVersion + Number(!!input.avatarImage),
  }
}

function remove(bot: GroupBot) {
  confirmAction({
    title: '移除机器人',
    confirmLabel: '移除',
    description: '移除「' + bot.name + '」后，此机器人的 Webhook 地址立即失效。',
    run: async () => {
      await removeGroupBot(props.roomId, bot.id)
      close()
      updateList(bot, true)
    },
  })
}

function rotate(bot: GroupBot) {
  confirmAction({
    title: '重新生成 Webhook 地址',
    confirmLabel: '重新生成',
    description: '旧地址将立即失效。请同步更新使用该地址的通知服务。',
    run: async () => {
      token.value = (await resetBot(props.roomId, bot.id)).token
    },
  })
}

async function copy() {
  if (webhook.value) copied.value = await copyToClipboard(webhook.value)
}

defineExpose({
  openCreateTwin,
  openTwinDetail,
})
</script>

<template>
  <div class="im-pref-section">
    <div class="group-bots-head">
      <b class="im-grow">{{
        isDirectTwinOnly ? `已接入 ${visibleBots.length} 个数字分身` : `已添加 ${visibleBots.length} 个群机器人`
      }}</b>
      <div class="group-bots-entry-actions">
        <WaoButton
          variant="primary"
          class="group-bots-entry-btn"
          aria-label="添加我的 Orca 数字分身"
          @click="openCreateTwin()"
        >
          <i class="ri-sparkling-2-line" aria-hidden="true" />
          添加我的 Orca 数字分身
        </WaoButton>
        <WaoButton
          v-if="showWebhookEntry"
          class="group-bots-entry-btn"
          aria-label="添加机器人"
          @click="open()"
        >
          <i class="ri-robot-2-line" aria-hidden="true" />
          添加通知 Webhook
        </WaoButton>
      </div>
    </div>

    <small v-if="loading && !visibleBots.length" aria-busy="true"></small>
    <small v-else-if="!visibleBots.length">{{
      selfChat
        ? '尚未接入我的 Orca 数字分身'
        : directPair
          ? '当前会话尚未接入数字分身'
          : '尚未添加群机器人或 Orca 数字分身'
    }}</small>

    <button v-for="bot in visibleBots" :key="bot.id" class="im-bot-row" @click="openBotRow(bot)">
      <span
        class="im-avatar group-bot-row-avatar"
        :style="{ background: bot.avatarColor }"
      >
        <img
          v-if="bot.avatarVersion"
          :src="store.resolveAvatar(profileAvatar(roomId, bot.avatarVersion, bot.id))"
          alt=""
        />
        <i v-else :class="bot.botKind === 'orca_twin' ? 'ri-sparkling-2-fill' : 'ri-robot-2-fill'" />
        <span
          v-if="bot.botKind === 'orca_twin'"
          class="group-bot-online-dot"
          :class="{
            'is-online': !bot.paused && bot.online,
            'is-paused': bot.paused,
          }"
          aria-hidden="true"
        />
      </span>
      <span class="group-bot-row-meta">
        <span class="group-bot-row-title">
          <b>{{ bot.name }}</b>
          <span v-if="bot.botKind === 'orca_twin'" class="group-bot-twin-pill">分身</span>
          <span
            v-if="bot.botKind === 'orca_twin'"
            class="group-bot-status-pill"
            :class="{
              'is-online': !bot.paused && bot.online,
              'is-paused': bot.paused,
            }"
          >
            {{ twinStatusLabel(bot) }}
          </span>
        </span>
        <small v-if="bot.botKind === 'orca_twin'">
          主人：{{ bot.ownerName || bot.ownerMemberId || '成员' }} · {{ policyLabel(bot.invokePolicy) }}
        </small>
        <small v-else>{{ bot.description }}</small>
      </span>
      <i class="ri-arrow-right-s-line" />
    </button>

    <p v-if="error && !form && !twinForm" role="alert">{{ error }}</p>
  </div>

  <!-- 添加 / 编辑 Orca 数字分身弹窗 -->
  <SettingsDialogShell
    v-if="twinForm"
    :title="
      twinForm.mode === 'create'
        ? directPair
          ? '接入我的 Orca 数字分身'
          : '添加我的 Orca 数字分身'
        : directPair
          ? '数字分身设置'
          : '数字分身详情与唤醒授权'
    "
    icon="ri-sparkling-2-line"
    width="680px"
    height="auto"
    appearance="compact"
    :show-icon="true"
    :description="
      directPair
        ? '仅分身主人可配置唤醒权限与暂停状态；当前会话回复对双方可见并强制启用隐私脱敏护栏。'
        : '仅分身主人可配置唤醒白名单与暂停状态，未授权群友无法触碰本机节点。'
    "
    :close-disabled="busy"
    @close="closeTwin"
  >
    <div
      class="group-twin-scroll-wrap"
      :class="{
        'has-scroll-top': twinScrollTop,
        'has-scroll-bottom': twinScrollBottom,
      }"
    >
      <div ref="twinScrollEl" class="group-twin-scroll" @scroll="syncTwinScrollHints">
        <div class="group-bot-fields group-twin-fields" :inert="busy">
      <!-- 1. 非主人只读视图（双人私聊纯只读，群主仅可移出，绝不暴露主人节点/白名单信息） -->
      <template v-if="twinForm.mode === 'edit' && !isEditingOwnTwin && twinCurrent">
        <div class="group-twin-readonly-card">
          <div class="group-twin-readonly-head">
            <span class="group-bot-row-title">
              <strong>{{ twinCurrent.name }}</strong>
              <span class="group-bot-twin-pill">Orca 数字分身</span>
              <span
                class="group-bot-status-pill"
                :class="{
                  'is-online': !twinCurrent.paused && twinCurrent.online,
                  'is-paused': twinCurrent.paused,
                }"
              >
                {{ twinStatusLabel(twinCurrent) }}
              </span>
            </span>
          </div>
          <p class="group-bot-hint">
            所属主人：{{ twinCurrent.ownerName || twinCurrent.ownerMemberId || '成员' }} · 唤醒策略：{{ policyLabel(twinCurrent.invokePolicy) }}
          </p>
          <p class="group-bot-hint">
            <template v-if="directPair">
              为保护主人本机节点与隐私安全，仅分身主人本人可修改唤醒权限、暂停状态或从当前会话移出该数字分身。
            </template>
            <template v-else>
              为保护主人本机节点与隐私安全，仅分身主人本人可修改白名单、暂停状态或绑定节点。{{
                canManage ? '作为群管理员，你可按需将该分身移出当前会话。' : ''
              }}
            </template>
          </p>
        </div>
      </template>

      <!-- 2. 主人创建或编辑表单 -->
      <template v-else>
        <div v-if="twinForm.mode === 'create'" class="group-bot-section">
          <span class="group-bot-label">选择本人已连接节点的 Orca 分身</span>
          <p v-if="orcaLoading" class="group-bot-hint" aria-busy="true">正在读取本人在线 Orca 节点与可用分身…</p>
          <p v-else-if="orcaError" class="group-dialog-error" role="alert">{{ orcaError }}</p>
          <div v-else-if="!aggregatedBots.length" class="group-twin-empty">
            <strong>暂未检测到本人已连接的 Orca 分身</strong>
            <p class="group-bot-hint">
              请先在 Mac 桌面端或运行 <code>wao relay start</code> 连接本机 Orca 节点后重试。
            </p>
          </div>
          <div
            v-else
            class="group-twin-bot-grid"
            :class="{ 'is-single': aggregatedBots.length === 1 }"
            role="radiogroup"
            aria-label="选择本人 Orca 分身"
          >
            <button
              v-for="item in aggregatedBots"
              :key="item.bot.id"
              type="button"
              class="group-twin-bot-card"
              :class="{
                'is-selected': twinForm.orcaBotId === item.bot.id,
                'is-added': existingOwnOrcaBotIds.has(item.bot.id),
              }"
              :disabled="existingOwnOrcaBotIds.has(item.bot.id)"
              @click="selectOrcaBot(item)"
            >
              <span class="group-twin-bot-head">
                <strong>{{ item.bot.name }}</strong>
                <span
                  class="group-bot-status-pill"
                  :class="{ 'is-online': item.preferredNode.onlineState === 'online' }"
                >
                  {{
                    existingOwnOrcaBotIds.has(item.bot.id)
                      ? '已在当前会话'
                      : ORCA_NODE_STATE_LABELS[item.preferredNode.onlineState]
                  }}
                </span>
              </span>
              <span class="group-twin-bot-sub">
                节点：{{ item.preferredNode.deviceLabel }}
                <template v-if="item.bot.specialty"> · {{ item.bot.specialty }}</template>
              </span>
            </button>
          </div>
        </div>

        <WaoField :label="isDirectTwinOnly ? '当前会话显示名称（@ 召唤名）' : '群内显示名称（@ 召唤名）'" required>
          <template #default="{ id }">
            <input :id="id" v-model="twinForm.name" maxlength="60" placeholder="例如：林晨·分身" />
          </template>
        </WaoField>

        <div v-if="selectedAggregatedBot && selectedAggregatedBot.hostNodes.length > 0" class="group-bot-section">
          <WaoField label="优先执行节点（可选）" hint="留空时自动路由至本人当前在线且托管该分身的节点">
            <template #default="{ id }">
              <select :id="id" v-model="twinForm.preferredNodeId" class="group-twin-select">
                <option value="">自动选择在线节点</option>
                <option
                  v-for="node in selectedAggregatedBot.hostNodes"
                  :key="node.deviceId"
                  :value="node.deviceId"
                >
                  {{ node.deviceLabel }}（{{ ORCA_NODE_STATE_LABELS[node.onlineState] }}）
                </option>
              </select>
            </template>
          </WaoField>
        </div>

        <div v-if="twinForm.mode === 'edit'" class="group-twin-pause-row">
          <div class="group-twin-pause-text">
            <strong>{{ isDirectTwinOnly ? '暂停当前会话响应（一键熔断）' : '暂停本群响应（一键熔断）' }}</strong>
            <small class="group-bot-hint">{{
              isDirectTwinOnly
                ? '开启后，当前会话中 @ 该分身都不会派发到你的设备'
                : '开启后，任何人在本群 @ 该分身都不会派发到你的设备'
            }}</small>
          </div>
          <label class="group-twin-switch">
            <input
              v-model="twinForm.paused"
              type="checkbox"
              :aria-label="isDirectTwinOnly ? '暂停当前会话响应' : '暂停本群响应'"
            />
            <span>{{ twinForm.paused ? '已暂停' : '运行中' }}</span>
          </label>
        </div>

        <div v-if="directPair" class="group-bot-section">
          <span class="group-bot-label">谁可以在当前会话 @ 唤醒我的分身</span>
          <div class="group-twin-policy-list" role="radiogroup" aria-label="双人私聊唤醒权限">
            <label
              class="group-twin-policy-card"
              :class="{ 'is-active': twinForm.invokePolicy === 'owner_only' }"
            >
              <input v-model="twinForm.invokePolicy" type="radio" value="owner_only" />
              <span class="group-twin-policy-body">
                <strong>仅我可唤醒</strong>
                <small>默认最安全：仅我本人可 @ 召唤或引用续聊；{{ peerDisplayName }} 可查看回复并引用讨论不误触发</small>
              </span>
            </label>
            <label
              class="group-twin-policy-card"
              :class="{ 'is-active': twinForm.invokePolicy === 'all_members' }"
            >
              <input v-model="twinForm.invokePolicy" type="radio" value="all_members" />
              <span class="group-twin-policy-body">
                <strong>允许 {{ peerDisplayName }} 一起唤醒</strong>
                <small>{{ peerDisplayName }} 也可直接 @ 召唤或引用续聊，回复对私聊双方可见并强制脱敏</small>
              </span>
            </label>
          </div>
        </div>

        <div v-else class="group-bot-section">
          <span class="group-bot-label">{{ selfChat ? '谁可以在当前会话 @ 唤醒我的分身' : '谁可以在本群 @ 唤醒我的分身' }}</span>
          <div class="group-twin-policy-list" role="radiogroup" aria-label="唤醒白名单策略">
            <label
              class="group-twin-policy-card"
              :class="{ 'is-active': twinForm.invokePolicy === 'owner_only' }"
            >
              <input v-model="twinForm.invokePolicy" type="radio" value="owner_only" />
              <span class="group-twin-policy-body">
                <strong>仅自己（推荐）</strong>
                <small>只有本人可以 @ 召唤或引用续聊，群友仅可查看回群成果</small>
              </span>
            </label>
            <label
              class="group-twin-policy-card"
              :class="{ 'is-active': twinForm.invokePolicy === 'whitelist' }"
            >
              <input v-model="twinForm.invokePolicy" type="radio" value="whitelist" />
              <span class="group-twin-policy-body">
                <strong>指定群友白名单</strong>
                <small>仅本人与下方勾选的指定群友可唤醒，未授权成员 @ 会被服务端直接拦截</small>
              </span>
            </label>
            <label
              class="group-twin-policy-card"
              :class="{ 'is-active': twinForm.invokePolicy === 'all_members' }"
            >
              <input v-model="twinForm.invokePolicy" type="radio" value="all_members" />
              <span class="group-twin-policy-body">
                <strong>本群全部成员</strong>
                <small>适合完全信任的核心小群；切换需二次确认，回复仍受隐私脱敏护栏保护</small>
              </span>
            </label>
          </div>

          <div v-if="twinForm.invokePolicy === 'whitelist'" class="group-twin-whitelist">
            <span class="group-twin-whitelist-title">勾选授权群友（分身主人默认拥有权限）</span>
            <div v-if="!otherMembers.length" class="group-bot-hint">当前会话暂无其他成员可勾选</div>
            <div v-else class="group-twin-member-chips">
              <label
                v-for="person in otherMembers"
                :key="person.memberId"
                class="group-twin-member-chip"
                :class="{ 'is-checked': twinForm.allowedMemberIds.includes(person.memberId) }"
              >
                <input
                  type="checkbox"
                  :checked="twinForm.allowedMemberIds.includes(person.memberId)"
                  @change="toggleAllowedMember(person.memberId)"
                />
                <span>{{ person.name }}</span>
              </label>
            </div>
          </div>
        </div>
      </template>

      <p v-if="error" class="group-dialog-error" role="alert">{{ error }}</p>
        </div>
      </div>
    </div>

    <template #footer>
      <div class="group-dialog-actions">
        <WaoButton
          v-if="twinCurrent && canRemoveCurrentTwin"
          :disabled="busy"
          variant="danger"
          class="group-push-start"
          @click="removeTwin(twinCurrent)"
        >
          {{ isDirectTwinOnly ? '从当前会话移除' : '从群组中移除' }}
        </WaoButton>
        <WaoButton :disabled="busy" @click="closeTwin">
          {{ isEditingOwnTwin ? '取消' : '关闭' }}
        </WaoButton>
        <WaoButton
          v-if="isEditingOwnTwin"
          variant="primary"
          :disabled="!twinForm.name.trim() || (twinForm.mode === 'create' && !twinForm.orcaBotId)"
          :loading="busy"
          @click="saveTwin"
        >
          {{
            twinForm.mode === 'create'
              ? directPair
                ? '接入当前会话'
                : '添加进群'
              : directPair
                ? '保存设置'
                : '保存授权'
          }}
        </WaoButton>
      </div>
    </template>
  </SettingsDialogShell>

  <!-- 既有通知 Webhook 机器人弹窗（双人私聊与自我空间完全隐藏） -->
  <SettingsDialogShell
    v-if="form && !isDirectTwinOnly"
    :title="current ? '机器人详情' : '添加机器人'"
    icon="ri-robot-2-line"
    width="680px"
    height="auto"
    :close-disabled="busy"
    @close="close"
  >
    <div class="group-bot-fields" :inert="busy">
      <div class="group-bot-section">
        <span class="group-bot-label">机器人头像</span>
        <div v-if="canManage" class="group-bot-mode-row">
          <label class="group-bot-radio">
            <input
              type="radio"
              :checked="!uploadMode"
              @change="() => {
                if (!form) return
                uploadMode = false
                form.avatarImage = ''
              }"
            />
            <span>使用默认头像</span>
          </label>
          <label class="group-bot-radio">
            <input
              type="radio"
              :checked="uploadMode"
              @change="() => {
                uploadMode = true
                input?.click()
              }"
            />
            <span>上传头像</span>
          </label>
        </div>
        <div class="group-bot-swatch-row">
          <button
            type="button"
            class="group-bot-avatar"
            :style="{ background: form.avatarColor }"
            :disabled="!canManage"
            aria-label="上传机器人头像"
            @click="() => {
              uploadMode = true
              input?.click()
            }"
          >
            <img v-if="image" :src="image" alt="" />
            <i v-else class="ri-robot-2-fill" aria-hidden="true" />
          </button>
          <input ref="input" type="file" hidden accept="image/*" @change="upload" />
          <template v-if="canManage && !uploadMode">
            <button
              v-for="color in avatarColors"
              :key="color"
              type="button"
              class="group-bot-color-dot"
              :aria-label="'机器人颜色 ' + color"
              :aria-pressed="isSelectedColor(color, form.avatarColor)"
              :style="{ background: color }"
              @click="form.avatarColor = color"
            >
              <i
                v-if="isSelectedColor(color, form.avatarColor)"
                class="ri-check-line group-bot-color-check"
                aria-hidden="true"
              />
            </button>
          </template>
        </div>
      </div>
      <WaoField label="机器人名称" required>
        <template #default="{ id }">
          <input :id="id" v-model="form.name" maxlength="60" :readonly="!canManage" />
        </template>
      </WaoField>
      <WaoField label="描述">
        <template #default="{ id }">
          <textarea :id="id" v-model="form.description" rows="3" maxlength="256" :readonly="!canManage" />
        </template>
      </WaoField>
      <div v-if="canManage && current" class="group-bot-section">
        <span class="group-bot-label">Webhook 地址</span>
        <div v-if="webhook" class="group-bot-url-row">
          <input
            readonly
            class="group-bot-url-input"
            :value="webhook"
            aria-label="Webhook 地址"
            @focus="($event.target as HTMLInputElement).select()"
          />
          <WaoButton @click="copy">{{ copied ? '已复制' : '复制' }}</WaoButton>
        </div>
        <div v-else-if="loaded" class="group-bot-legacy">
          <small class="group-bot-hint">此机器人创建于旧版本，原地址仍有效。</small>
          <WaoButton @click="rotate(current)">重新生成地址</WaoButton>
        </div>
      </div>
      <p v-if="error" class="group-dialog-error" role="alert">{{ error }}</p>
    </div>
    <template #footer>
      <div class="group-dialog-actions">
        <WaoButton
          v-if="current && canManage"
          :disabled="busy"
          variant="danger"
          class="group-push-start"
          @click="remove(current)"
          >从群组中移除</WaoButton
        >
        <WaoButton :disabled="busy" @click="close">{{ canManage ? '取消' : '关闭' }}</WaoButton>
        <WaoButton
          v-if="canManage"
          variant="primary"
          :disabled="!form.name.trim()"
          :loading="busy"
          @click="save"
          >保存</WaoButton
        >
      </div>
    </template>
  </SettingsDialogShell>

  <ConfirmActionDialog v-if="confirmation" :action="confirmation" @close="dismissConfirmation" />
</template>

<style scoped>
.group-bots-head {
  display: grid;
  gap: var(--wao-space-1);
}

.group-bots-entry-actions {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--wao-space-1);
}

.group-bots-entry-btn {
  width: 100%;
  justify-content: center;
}

.group-bot-row-avatar {
  position: relative;
  color: var(--wao-on-primary);
}

.group-bot-online-dot {
  position: absolute;
  right: -2px;
  bottom: -2px;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  border: 2px solid var(--wao-bg-card);
  background: var(--wao-text-weak);
}

.group-bot-online-dot.is-online {
  background: var(--wao-success);
}

.group-bot-online-dot.is-paused {
  background: var(--wao-status-paused-fg);
}

.group-bot-row-meta {
  display: grid;
  gap: 2px;
  min-width: 0;
  flex: 1;
}

.group-bot-row-title {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.group-bot-twin-pill {
  display: inline-flex;
  align-items: center;
  padding: 0 6px;
  border-radius: var(--wao-radius-pill);
  border: 1px solid var(--wao-conv-orca-line);
  background: var(--wao-conv-orca-bg);
  color: var(--wao-conv-orca-fg);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
}

.group-bot-status-pill {
  display: inline-flex;
  align-items: center;
  padding: 0 6px;
  border-radius: var(--wao-radius-pill);
  border: 1px solid var(--wao-line);
  background: var(--wao-bg-sub);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

.group-bot-status-pill.is-online {
  border-color: var(--wao-success-line);
  background: var(--wao-success-bg);
  color: var(--wao-success-strong);
}

.group-bot-status-pill.is-paused {
  border-color: var(--wao-line);
  background: var(--wao-status-paused-bg);
  color: var(--wao-status-paused-fg);
}

.group-twin-readonly-card,
.group-twin-empty {
  display: grid;
  gap: var(--wao-space-1);
  padding: var(--wao-space-2);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-sub);
}

.group-twin-readonly-card p,
.group-twin-empty p {
  margin: 0;
}

.group-twin-scroll-wrap {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.group-twin-scroll-wrap::before,
.group-twin-scroll-wrap::after {
  content: '';
  position: absolute;
  inset-inline: 0;
  height: 12px;
  pointer-events: none;
  opacity: 0;
  transition: opacity 0.14s ease;
  z-index: 1;
}

.group-twin-scroll-wrap::before {
  top: 0;
  background: linear-gradient(to bottom, var(--wao-line), transparent);
}

.group-twin-scroll-wrap::after {
  bottom: 0;
  background: linear-gradient(to top, var(--wao-line), transparent);
}

.group-twin-scroll-wrap.has-scroll-top::before,
.group-twin-scroll-wrap.has-scroll-bottom::after {
  opacity: 1;
}

.group-twin-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: var(--wao-line-strong) transparent;
}

.group-twin-scroll::-webkit-scrollbar {
  width: 6px;
}

.group-twin-scroll::-webkit-scrollbar-thumb {
  border-radius: var(--wao-radius-pill);
  background: var(--wao-line-strong);
}

.group-twin-scroll::-webkit-scrollbar-track {
  background: transparent;
}

.group-twin-fields {
  gap: 12px;
  padding: 12px var(--wao-space-3) 14px;
}

.group-twin-fields .group-bot-section {
  gap: 6px;
}

.group-twin-bot-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--wao-space-1);
}

.group-twin-bot-grid.is-single {
  grid-template-columns: minmax(0, 1fr);
}

.group-twin-bot-card {
  display: grid;
  gap: 2px;
  width: 100%;
  min-width: 0;
  padding: 8px 10px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  text-align: left;
  cursor: pointer;
}

.group-twin-bot-card:hover:not(:disabled) {
  background: var(--wao-bg-hover);
}

.group-twin-bot-card.is-selected {
  border-color: var(--wao-primary);
  background: var(--wao-primary-soft);
}

.group-twin-bot-card.is-added {
  opacity: 0.65;
  cursor: default;
}

.group-twin-bot-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
  font-size: var(--wao-font-body);
}

.group-twin-bot-head strong {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.group-twin-bot-sub {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}

.group-twin-select {
  width: 100%;
  min-height: var(--wao-control-height);
  padding: 0 12px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font-size: var(--wao-font-body);
}

.group-twin-pause-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-2);
  padding: 10px 12px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
}

.group-twin-pause-text {
  display: grid;
  gap: 2px;
  font-size: var(--wao-font-body);
}

.group-twin-switch {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--wao-font-help);
  color: var(--wao-text-2);
  cursor: pointer;
  white-space: nowrap;
}

.group-twin-switch input {
  accent-color: var(--wao-primary);
}

.group-twin-policy-list {
  display: grid;
  gap: 6px;
}

.group-twin-policy-card {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 10px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  cursor: pointer;
}

.group-twin-policy-card.is-active {
  border-color: var(--wao-primary);
  background: var(--wao-primary-soft);
}

.group-twin-policy-card input {
  margin-top: 3px;
  accent-color: var(--wao-primary);
}

.group-twin-policy-body {
  display: grid;
  gap: 2px;
  font-size: var(--wao-font-body);
}

.group-twin-policy-body small {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}

.group-twin-whitelist {
  display: grid;
  gap: 6px;
  padding: 8px 10px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
}

.group-twin-whitelist-title {
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text-2);
}

.group-twin-member-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.group-twin-member-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font-size: var(--wao-font-help);
  cursor: pointer;
}

.group-twin-member-chip.is-checked {
  border-color: var(--wao-primary);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}

.group-twin-member-chip input {
  accent-color: var(--wao-primary);
}

.group-bot-fields {
  display: grid;
  gap: var(--wao-space-2);
  padding: var(--wao-space-2) var(--wao-space-3) var(--wao-space-3);
  color: var(--wao-text);
}

.group-bot-section {
  display: grid;
  gap: var(--wao-space-1);
}

.group-bot-label {
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
}

.group-bot-mode-row,
.group-bot-url-row,
.group-bot-legacy {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}

.group-bot-swatch-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 4px 2px;
}

.group-bot-radio {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--wao-font-help);
  color: var(--wao-text-2);
  cursor: pointer;
}

.group-bot-radio input {
  accent-color: var(--wao-primary);
}

.group-bot-avatar {
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 54px;
  height: 54px;
  padding: 0;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  color: var(--wao-on-primary);
  font-size: var(--wao-font-title);
  overflow: hidden;
  cursor: pointer;
}

.group-bot-avatar img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.group-bot-color-dot {
  display: inline-grid;
  place-items: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 1px solid var(--wao-line);
  border-radius: 50%;
  cursor: pointer;
  transition: transform 0.12s ease;
}

.group-bot-color-dot:hover {
  transform: scale(1.06);
}

.group-bot-color-dot[aria-pressed='true'] {
  --swatch-ring: 0 0 0 2px var(--wao-bg-card), 0 0 0 4px var(--wao-primary);
  border-color: transparent;
  outline: none;
  box-shadow: var(--swatch-ring);
}

.group-bot-color-dot:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 4px;
}

.group-bot-color-check {
  color: var(--wao-on-primary);
  font-size: var(--wao-font-body);
  font-weight: 700;
  line-height: 1;
  filter: drop-shadow(0 1px 1px var(--wao-mask-bg));
}

.group-bot-url-input {
  flex: 1;
  min-width: 0;
  min-height: var(--wao-control-height);
  padding: 8px 12px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text);
  font-family: var(--wao-font-mono);
  font-size: var(--wao-font-help);
}

.group-bot-hint {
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
  .group-bot-fields {
    padding: var(--wao-space-2);
  }

  .group-twin-bot-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
