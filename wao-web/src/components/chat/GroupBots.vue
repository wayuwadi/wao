<script setup lang="ts">
import { ref } from 'vue'
import { addGroupBot, groupBots, removeGroupBot, type GroupBot } from '@/api/conversations'
import { absoluteUrl } from '@/utils/share'
import { copyText } from '@/utils/clipboard'
import { useConfirmAction } from '@/composables/confirmAction'
import ConfirmActionDialog from '@/components/ui/ConfirmActionDialog.vue'
const props = defineProps<{ roomId: string; owner: boolean }>()
const open = ref(false),
  bots = ref<GroupBot[]>([]),
  name = ref(''),
  busy = ref(false),
  error = ref('')
const created = ref<{ id: string; url: string }>()
const { confirmation, confirmAction, dismissConfirmation } = useConfirmAction()
async function load() {
  bots.value = await groupBots(props.roomId)
}
async function toggle() {
  open.value = !open.value
  if (open.value) {
    error.value = ''
    try {
      await load()
    } catch (e) {
      error.value = String(e)
    }
  }
}
async function add() {
  if (!name.value.trim() || busy.value) return
  busy.value = true
  error.value = ''
  try {
    const bot = await addGroupBot(props.roomId, name.value.trim())
    created.value = { id: bot.id, url: absoluteUrl('/api/public/group-hook/' + bot.token) }
    name.value = ''
    await load()
  } catch (e) {
    error.value = String(e)
  } finally {
    busy.value = false
  }
}
function remove(bot: GroupBot) {
  confirmAction({
    title: '移除机器人',
    confirmLabel: '移除',
    description: '移除「' + bot.name + '」后，当前 Webhook 地址将失效。',
    run: async () => {
      await removeGroupBot(props.roomId, bot.id)
      if (created.value?.id === bot.id) created.value = undefined
      await load()
    },
  })
}
</script>
<template>
  <section class="im-bot-settings">
    <button
      class="im-row im-section-toggle"
      aria-label="群机器人"
      :aria-expanded="open"
      @click="toggle"
    >
      <b class="im-grow">群机器人</b
      ><i :class="open ? 'ri-arrow-down-s-line' : 'ri-arrow-right-s-line'" />
    </button>
    <div v-if="open" class="im-bot-list">
      <p v-if="error" role="alert">{{ error }}</p>
      <div v-for="bot in bots" :key="bot.id" class="im-row">
        <i class="ri-robot-2-line" /><span class="im-grow">{{ bot.name }}</span
        ><button v-if="owner" @click="remove(bot)">移除</button>
      </div>
      <small v-if="!bots.length && !error">尚未添加机器人</small>
      <form v-if="owner" class="im-row" @submit.prevent="add">
        <input
          v-model="name"
          class="im-field im-grow"
          placeholder="机器人名称"
          aria-label="机器人名称"
          maxlength="60"
        /><button :disabled="busy || !name.trim()">添加</button>
      </form>
      <template v-if="created">
        <label
          >Webhook 地址<input
            class="im-field"
            readonly
            :value="created.url"
            aria-label="Webhook 地址"
            @focus="($event.target as HTMLInputElement).select()"
        /></label>
        <button @click="copyText(created.url)">复制 Webhook 地址</button>
        <small>请保存此地址。向它发送 JSON 格式的 POST 请求即可通知本群。</small>
        <code>{"text":"构建已完成"}</code>
      </template>
    </div>
  </section>
  <ConfirmActionDialog v-if="confirmation" :action="confirmation" @close="dismissConfirmation" />
</template>
