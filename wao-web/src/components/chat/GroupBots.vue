<script setup lang="ts">
import { onMounted, ref, computed } from 'vue'
import {
  addGroupBot,
  groupBots,
  botDetail,
  resetBot,
  saveGroupBot,
  profileAvatar,
  removeGroupBot,
  type GroupBot,
  type GroupProfile,
} from '@/api/conversations'
import { absoluteUrl } from '@/utils/share'
import { copyToClipboard } from '@/utils/clipboard'
import { avatarPng, avatarColors } from '@/utils/chatAvatar'
import { useConversations } from '@/stores/conversations'
import { useConfirmAction } from '@/composables/confirmAction'
import ConfirmActionDialog from '@/components/ui/ConfirmActionDialog.vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
const props = defineProps<{ roomId: string; canManage: boolean }>()
const store = useConversations()
const bots = ref<GroupBot[]>([]),
  loading = ref(true),
  busy = ref(false),
  error = ref(''),
  form = ref<GroupProfile>(),
  current = ref<GroupBot>(),
  token = ref<string | null>(null),
  loaded = ref(false),
  copied = ref(false)
const input = ref<HTMLInputElement>(),
  uploadMode = ref(false)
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
async function refreshList(showError = false) {
  const request = ++listRequest
  try {
    const entries = await groupBots(props.roomId)
    if (request === listRequest) bots.value = entries
  } catch (e) {
    if (request === listRequest && showError && !form.value) error.value = String(e)
  } finally {
    if (request === listRequest) loading.value = false
  }
}
onMounted(() => void refreshList(true))

function updateList(bot: GroupBot, removed = false, refresh = false) {
  listRequest++
  const updated = bots.value.filter((entry) => entry.id !== bot.id)
  if (!removed) updated.push(bot)
  bots.value = updated.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
  if (refresh || loading.value) void refreshList()
}

function close() {
  detailsRequest++
  form.value = undefined
  current.value = undefined
  token.value = null
  error.value = ''
}
async function open(bot?: GroupBot, createdToken?: string) {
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
</script>
<template>
  <div class="im-pref-section">
    <div class="im-row">
      <b class="im-grow">已添加 {{ bots.length }} 个机器人</b
      ><WaoButton v-if="canManage" aria-label="添加机器人" @click="open()"
        ><i class="ri-robot-2-line" /> 添加机器人</WaoButton
      >
    </div>
    <small v-if="loading">正在读取…</small><small v-else-if="!bots.length">尚未添加机器人</small>
    <button v-for="bot in bots" :key="bot.id" class="im-bot-row" @click="open(bot)">
      <span class="im-avatar" :style="{ background: bot.avatarColor, color: 'white' }"
        ><img
          v-if="bot.avatarVersion"
          :src="store.resolveAvatar(profileAvatar(roomId, bot.avatarVersion, bot.id))"
          alt="" /><i v-else class="ri-robot-2-fill" /></span
      ><span
        ><b>{{ bot.name }}</b
        ><small>{{ bot.description }}</small></span
      ><i class="ri-arrow-right-s-line" />
    </button>
    <p v-if="error && !form" role="alert">{{ error }}</p>
  </div>
  <SettingsDialogShell
    v-if="form"
    :title="current ? '机器人详情' : '添加机器人'"
    width="800px"
    height="auto"
    :close-disabled="busy"
    @close="close"
  >
    <div class="im-profile-fields" :inert="busy">
      <b>机器人头像</b>
      <div v-if="canManage" class="im-swatch-row">
        <label
          ><input
            type="radio"
            :checked="!uploadMode"
            @change="() => {
              if (!form) return
              uploadMode = false
              form.avatarImage = ''
            }"
          />
          使用默认头像</label
        ><label
          ><input
            type="radio"
            :checked="uploadMode"
            @change="() => {
              uploadMode = true
              input?.click()
            }"
          />
          上传头像</label
        >
      </div>
      <div class="im-swatch-row">
        <button
          class="im-avatar-preview bot"
          :style="{ background: form.avatarColor }"
          :disabled="!canManage"
          aria-label="上传机器人头像"
          @click="() => {
            uploadMode = true
            input?.click()
          }"
        >
          <img v-if="image" :src="image" alt="" /><i v-else class="ri-robot-2-fill" /></button
        ><input ref="input" type="file" hidden accept="image/*" @change="upload" /><template
          v-if="canManage && !uploadMode"
          ><button
            v-for="color in avatarColors"
            :key="color"
            :aria-label="'机器人颜色 ' + color"
            :aria-pressed="color === form.avatarColor"
            :style="{ background: color }"
            @click="form.avatarColor = color"
        /></template>
      </div>
      <label>机器人名称<input v-model="form.name" maxlength="60" :readonly="!canManage" /></label>
      <label>描述<textarea v-model="form.description" maxlength="256" :readonly="!canManage" /></label>
      <template v-if="canManage && current"
        ><b>Webhook 地址</b>
        <div v-if="webhook" class="im-url-row">
          <input
            readonly
            :value="webhook"
            aria-label="Webhook 地址"
            @focus="($event.target as HTMLInputElement).select()"
          /><WaoButton @click="copy">{{ copied ? '已复制' : '复制' }}</WaoButton>
        </div>
        <div v-else-if="loaded">
          <small>此机器人创建于旧版本，原地址仍有效。</small>
          <WaoButton @click="rotate(current)">重新生成地址</WaoButton>
        </div>
        <small v-else-if="!error">正在读取地址…</small></template
      >
      <p v-if="error" role="alert">{{ error }}</p>
    </div>
    <template #footer
      ><div class="im-dialog-actions">
        <WaoButton
          v-if="current && canManage"
          :disabled="busy"
          variant="danger"
          class="im-push-start"
          @click="remove(current)"
          >从群组中移除</WaoButton
        ><WaoButton :disabled="busy" @click="close">{{ canManage ? '取消' : '关闭' }}</WaoButton
        ><WaoButton
          v-if="canManage"
          variant="primary"
          :disabled="!form.name.trim()"
          :loading="busy"
          @click="save"
          >保存</WaoButton
        >
      </div></template
    >
  </SettingsDialogShell>
  <ConfirmActionDialog v-if="confirmation" :action="confirmation" @close="dismissConfirmation" />
</template>
