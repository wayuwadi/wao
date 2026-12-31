<script setup lang="ts">
import { vDialogFocus } from '@/utils/dialogFocus'
/** 飞书任务收集配置；聊天归档已退役，保留共用凭据与群成员设置。 */
import { onBeforeUnmount, onMounted, ref } from 'vue'
import FeishuApiUsagePanel from '@/components/FeishuApiUsagePanel.vue'
import { useDataStore } from '@/stores/data'
import { toast } from '@/composables/toast'
import { copyToClipboard } from '@/utils/clipboard'
import {
  fetchChatSyncConfig,
  fetchFeishuChatMembers,
  fetchFeishuChats,
  fetchQuickCollectConfig,
  saveChatSyncConfig,
  saveQuickCollectConfig,
  type ChatSyncConfig,
  type FeishuChat,
  type FeishuSender,
  type QuickCollectConfig,
} from '@/api/system'

const emit = defineEmits<{ close: [] }>()

const data = useDataStore()

const loading = ref(true)
const busy = ref(false)
const cfg = ref<ChatSyncConfig | null>(null)
const appId = ref('')
const appSecret = ref('')
const chatId = ref('')
const chatName = ref('')
const kbId = ref('')
const senders = ref<FeishuSender[]>([])
const chats = ref<FeishuChat[]>([])
const chatsLoaded = ref(false)

// ---- 群聊快速收集（@机器人 直接建任务 + 「收集中」自动分享回群） ----
const quick = ref<QuickCollectConfig | null>(null)
const quickEnabled = ref(false)
const quickProjectId = ref('')
const verifyToken = ref('')
const encryptKey = ref('')
const mentionIds = ref<string[]>([])
const receivedEmoji = ref('GET')
const triggerEmoji = ref('StatusInFlight')
const completedEmoji = ref('DONE')
const emojiOptions = [
  { value: 'GET', label: 'Get（已收到）' },
  { value: 'DONE', label: 'Done（完成）' },
  { value: 'StatusInFlight', label: '飞机（执行中）' },
  { value: 'CheckMark', label: '勾选（已完成）' },
]

/** 事件订阅地址：填到飞书开放平台「事件订阅」里，机器人收到的消息才会送到 WAO。 */
const eventUrl = `${window.location.origin}/api/feishu/events`

function toggleMention(id: string) {
  mentionIds.value = mentionIds.value.includes(id)
    ? mentionIds.value.filter((x) => x !== id)
    : [...mentionIds.value, id]
}

async function copyEventUrl() {
  toast(
    (await copyToClipboard(eventUrl)) ? '事件订阅地址已复制' : '复制失败，请手动选中地址',
    'ri-links-line',
  )
}

function onKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented || busy.value) return
  event.preventDefault()
  emit('close')
}

onMounted(async () => {
  window.addEventListener('keydown', onKeydown)
  try {
    const [c, q] = await Promise.all([
      fetchChatSyncConfig(),
      fetchQuickCollectConfig(),
    ])
    cfg.value = c
    appId.value = c.appId
    chatId.value = c.chatId
    chatName.value = c.chatName
    kbId.value = c.kbId
    senders.value = c.senders.map((s) => ({ ...s }))
    quick.value = q
    quickEnabled.value = q.enabled
    quickProjectId.value = q.projectId
    mentionIds.value = [...q.mentionOpenIds]
    receivedEmoji.value = q.receivedEmoji
    triggerEmoji.value = q.triggerEmoji
    completedEmoji.value = q.completedEmoji
  } catch (error) {
    toast(error instanceof Error ? error.message : '读取配置失败')
  } finally {
    loading.value = false
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
})

/** 拉机器人所在的群 —— 需要先把 App ID / Secret 存下来，服务端才有凭据可用。 */
async function loadChats() {
  busy.value = true
  try {
    await persist()
    chats.value = await fetchFeishuChats()
    chatsLoaded.value = true
    if (!chats.value.length) toast('这个应用还没有被拉进任何群')
  } catch (error) { toast(error instanceof Error ? error.message : '获取群列表失败') }
  finally { busy.value = false }
}

function pickChat(c: FeishuChat) {
  chatId.value = c.chatId
  chatName.value = c.name
}

/** 拉群成员并把没映射过的补进列表，用户只要把名字改成「娃哥」这种就行。 */
async function loadMembers() {
  if (!chatId.value) {
    toast('请先选择收集任务的群聊')
    return
  }
  busy.value = true
  try {
    await persist()
    const members = await fetchFeishuChatMembers(chatId.value)
    const known = new Map(senders.value.map((s) => [s.id, s]))
    senders.value = members.map((m) => known.get(m.id) ?? { ...m })
    toast(`已读取 ${members.length} 位成员，确认下名字`, 'ri-user-search-line')
  } catch (error) { toast(error instanceof Error ? error.message : '获取群成员失败') }
  finally { busy.value = false }
}

function addSender() {
  senders.value = [...senders.value, { id: '', name: '' }]
}
function removeSender(i: number) {
  senders.value = senders.value.filter((_, j) => j !== i)
}

/** 快速收集单独存一份：密文字段留空表示保留已存的那一份。 */
async function persistQuick() {
  const savedQuick = await saveQuickCollectConfig({
    enabled: quickEnabled.value,
    projectId: quickProjectId.value,
    verificationToken: verifyToken.value.trim() || undefined,
    encryptKey: encryptKey.value.trim() || undefined,
    mentionOpenIds: mentionIds.value,
    receivedEmoji: receivedEmoji.value,
    triggerEmoji: triggerEmoji.value,
    completedEmoji: completedEmoji.value,
  })
  quick.value = savedQuick
  verifyToken.value = ''
  encryptKey.value = ''
}

/** 把当前表单存到服务端；App Secret 留空表示保留已存的那把。 */
async function persist() {
  await persistQuick()
  const saved = await saveChatSyncConfig({
    appId: appId.value.trim(),
    appSecret: appSecret.value.trim() || undefined,
    chatId: chatId.value,
    chatName: chatName.value,
    kbId: kbId.value,
    senders: senders.value.filter((s) => s.id.trim()),
  })
  cfg.value = saved
  appSecret.value = ''
  return saved
}

async function save() {
  busy.value = true
  try {
    await persist()
    toast('飞书任务收集配置已保存', 'ri-check-line')
  } catch (error) { toast(error instanceof Error ? error.message : '保存失败') }
  finally { busy.value = false }
}

</script>

<template>
  <div class="mask" @click="emit('close')"></div>
  <div v-dialog-focus tabindex="-1" role="dialog" aria-modal="true" aria-label="飞书任务收集" :aria-busy="loading" class="modal">
    <div class="head">
      <div class="title">飞书任务收集</div>
      <div class="spacer"></div>
      <button type="button" class="close" aria-label="关闭" @click="emit('close')"><i class="ri-close-line"></i></button>
    </div>

    <FeishuApiUsagePanel />
    <div v-if="loading" class="loading">读取配置中…</div>
    <template v-else>
      <div class="section">
        <div class="label">飞书自建应用</div>
        <div class="two">
          <input v-model.trim="appId" class="input" placeholder="App ID，形如 cli_xxxxxxxx" />
          <input
            v-model="appSecret"
            class="input"
            type="password"
            autocomplete="new-password"
            :placeholder="cfg?.appSecretSet ? `App Secret（已配置 ${cfg.appSecretMask}，留空不改）` : 'App Secret'"
          />
        </div>
      </div>

      <div class="section">
        <div class="label-row">
          <div class="label">目标群聊</div>
          <div class="spacer"></div>
          <button class="mini-btn" :disabled="busy || !appId" @click="loadChats">
            <i class="ri-refresh-line"></i>读取机器人所在的群
          </button>
        </div>
        <div v-if="chatId" class="picked"><i class="ri-wechat-2-line"></i>{{ chatName || chatId }}<span class="pid">{{ chatId }}</span></div>
        <div v-if="chatsLoaded" class="chat-list">
          <button v-for="c in chats" :key="c.chatId" class="chat-row" :class="{ on: c.chatId === chatId }" @click="pickChat(c)">
            <span class="chat-name">{{ c.name || '未命名群' }}</span>
            <span class="pid">{{ c.chatId }}</span>
          </button>
          <div v-if="!chats.length" class="empty">没有读到群 —— 确认机器人已经被拉进群里</div>
        </div>
      </div>

      <div class="section">
        <div class="label-row">
          <div class="label">发言人对应关系</div>
          <div class="spacer"></div>
          <button class="mini-btn" :disabled="busy || !chatId" @click="loadMembers"><i class="ri-user-search-line"></i>读取群成员</button>
          <button class="mini-btn" @click="addSender"><i class="ri-add-line"></i>手动添加</button>
        </div>
        <div v-for="(s, i) in senders" :key="i" class="sender-row">
          <input v-model.trim="s.id" class="input mono" placeholder="飞书 open_id，如 ou_xxx" />
          <input v-model.trim="s.name" class="input" placeholder="显示名，如 娃哥 / 娃弟 / 机器人通知" />
          <button class="row-del" title="移除" @click="removeSender(i)"><i class="ri-close-line"></i></button>
        </div>
        <div v-if="!senders.length" class="empty">还没有映射 —— 点「读取群成员」把 ID 和人对上</div>
      </div>

      <div class="section">
        <div class="label-row">
          <div class="label">群聊快速收集</div>
          <div class="spacer"></div>
          <label class="switch">
            <input v-model="quickEnabled" type="checkbox" />
            <span>在群里 @机器人 就记入我的任务</span>
          </label>
        </div>
        <div class="tip">
          群内 @ 机器人即时建任务，每 10 分钟检查近期消息，撤回原消息时对应任务也会自动删除。
        </div>
        <div class="event-url">
          <span class="mono ellip">{{ eventUrl }}</span>
          <button type="button" class="mini-btn" @click="copyEventUrl"><i class="ri-file-copy-line"></i>复制事件订阅地址</button>
        </div>
        <div class="event-requirement">
          <i class="ri-information-line"></i>
          <span>
            需订阅 <b>im.message.receive_v1</b>、<b>im.message.reaction.created_v1</b>、<b>im.message.recalled_v1</b>。
          </span>
        </div>
        <div class="two">
          <select v-model="quickProjectId" class="input">
            <option value="">默认落到「Wa All in One」</option>
            <option v-for="p in data.projects" :key="p.id" :value="p.id">{{ p.name }}</option>
          </select>
        </div>
        <div class="two">
          <input
            v-model="verifyToken"
            class="input"
            type="password"
            autocomplete="new-password"
            :placeholder="quick?.hasVerificationToken ? `Verification Token（已配置 ${quick.verificationToken}，留空不改）` : 'Verification Token（可选）'"
          />
          <input
            v-model="encryptKey"
            class="input"
            type="password"
            autocomplete="new-password"
            :placeholder="quick?.hasEncryptKey ? `Encrypt Key（已配置 ${quick.encryptKey}，留空不改）` : 'Encrypt Key（可选）'"
          />
        </div>
        <div class="label sub-label">表情工作流</div>
        <div class="reaction-flow">
          <label>
            <span>已收下</span>
            <select v-model="receivedEmoji" class="input">
              <option v-for="option in emojiOptions" :key="option.value" :value="option.value">
                {{ option.label }}
              </option>
            </select>
          </label>
          <i class="ri-arrow-right-line"></i>
          <label>
            <span>人工派工 / AI Run 中</span>
            <select v-model="triggerEmoji" class="input">
              <option v-for="option in emojiOptions" :key="option.value" :value="option.value">
                {{ option.label }}
              </option>
            </select>
          </label>
          <i class="ri-arrow-right-line"></i>
          <label>
            <span>完成待验收</span>
            <select v-model="completedEmoji" class="input">
              <option v-for="option in emojiOptions" :key="option.value" :value="option.value">
                {{ option.label }}
              </option>
            </select>
          </label>
        </div>
        <div class="label sub-label">任务进入「收集中」时 @ 这些人</div>
        <div class="mention-list">
          <label v-for="s in senders.filter((x) => x.id)" :key="s.id" class="mention">
            <input type="checkbox" :checked="mentionIds.includes(s.id)" @change="toggleMention(s.id)" />
            <span>{{ s.name || s.id }}</span>
          </label>
          <div v-if="!senders.filter((x) => x.id).length" class="empty">先在上面读取群成员，这里才能勾人</div>
        </div>
      </div>

      <div class="foot">
        <div class="spacer"></div>
        <button type="button" class="btn-ghost" @click="emit('close')">取消</button>
        <button type="button" class="btn-primary" :disabled="busy" @click="save">保存配置</button>
      </div>
    </template>
  </div>
</template>

<style scoped>
.mask {
  position: fixed;
  inset: 0;
  background: var(--wao-mask-bg);
  z-index: 100;
  animation: waoFade 0.15s ease;
}
.modal {
  position: fixed;
  top: 6vh;
  left: 0;
  right: 0;
  margin-inline: auto;
  width: min(620px, calc(100vw - 40px));
  max-height: 86vh;
  overflow-y: auto;
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-modal);
  z-index: 101;
  box-shadow: var(--wao-shadow-modal);
  animation: waoPop 0.16s ease;
  padding: 20px 22px;
  color: var(--wao-text);
}
.spacer {
  flex: 1;
}
.head {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.title {
  font-size: var(--wao-font-section);
  font-weight: 600;
  color: var(--wao-text);
}
.close {
  width: 28px;
  height: 28px;
  border: none;
  background: none;
  border-radius: var(--wao-radius-control);
  cursor: pointer;
  color: var(--wao-text-3);
}
.close:hover {
  background: var(--wao-bg-hover-2);
  color: var(--wao-text);
}
.loading {
  padding: 30px 0;
  text-align: center;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
}
.section {
  margin-top: 18px;
}
.label {
  font-size: var(--wao-font-help);
  font-weight: 600;
  color: var(--wao-text-2);
}
.label-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.two {
  margin-top: 8px;
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}
.input {
  height: 36px;
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  padding: 0 10px;
  font-size: var(--wao-font-help);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  outline: none;
}
.input:focus {
  border-color: var(--wao-primary);
}
.input:disabled {
  background: var(--wao-bg-sub);
}
.input.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: var(--wao-font-caption);
}
.tip {
  margin-top: 8px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  line-height: 1.6;
}
.mini-btn {
  height: 28px;
  padding: 0 10px;
  border: 1px solid var(--wao-line-control);
  background: var(--wao-bg-card);
  border-radius: var(--wao-radius-control);
  font-size: var(--wao-font-caption);
  color: var(--wao-text-2);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.mini-btn:hover:not(:disabled) {
  background: var(--wao-bg-hover-2);
  color: var(--wao-text);
}
.mini-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.picked {
  margin-top: 8px;
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: var(--wao-font-help);
  color: var(--wao-text-2);
}
.pid {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.chat-list {
  margin-top: 8px;
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-control);
  max-height: 168px;
  overflow-y: auto;
}
.chat-row {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border: none;
  background: none;
  cursor: pointer;
  text-align: left;
}
.chat-row:hover {
  background: var(--wao-bg-hover-2);
}
.chat-row.on {
  background: var(--wao-bg-sub);
  font-weight: 600;
}
.chat-name {
  font-size: var(--wao-font-help);
  color: var(--wao-text);
  flex: 1;
  min-width: 0;
}
.sender-row {
  margin-top: 8px;
  display: grid;
  grid-template-columns: 1.3fr 1fr 28px;
  gap: 8px;
  align-items: center;
}
.row-del {
  width: 28px;
  height: 28px;
  border: none;
  background: none;
  border-radius: var(--wao-radius-control);
  color: var(--wao-text-3);
  cursor: pointer;
}
.row-del:hover {
  background: var(--wao-bg-hover-2);
  color: var(--wao-danger-strong);
}
.empty {
  margin-top: 8px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.foot {
  margin-top: 22px;
  display: flex;
  align-items: center;
  gap: 10px;
}
.switch {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-2);
  cursor: pointer;
}
.sub-label {
  margin-top: 12px;
}
.event-url {
  margin-top: 8px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
}
.event-url .mono {
  flex: 1;
  min-width: 0;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-2);
}
.event-requirement {
  margin-top: 8px;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 8px 10px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  line-height: 1.5;
}
.event-requirement i {
  color: var(--wao-text-3);
}
.reaction-flow {
  margin-top: 8px;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr) auto minmax(0, 1fr);
  align-items: end;
  gap: 8px;
}
.reaction-flow label {
  min-width: 0;
  display: grid;
  gap: 5px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.reaction-flow > i {
  align-self: center;
  margin-top: 18px;
  color: var(--wao-text-3);
}
.mention-list {
  margin-top: 8px;
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
}
.mention {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--wao-font-help);
  color: var(--wao-text-2);
  cursor: pointer;
}
.btn-ghost {
  height: 34px;
  padding: 0 14px;
  border: 1px solid var(--wao-line-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  border-radius: var(--wao-radius-control);
  font-size: var(--wao-font-help);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.btn-ghost:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.btn-ghost:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.btn-primary {
  height: 34px;
  padding: 0 16px;
  background: var(--wao-primary);
  color: var(--wao-on-primary);
  border: 1px solid var(--wao-primary);
  border-radius: var(--wao-radius-control);
  font-size: var(--wao-font-help);
  font-weight: 500;
  cursor: pointer;
}
.btn-primary:hover:not(:disabled) {
  background: var(--wao-primary-hover);
  border-color: var(--wao-primary-hover);
}
.btn-primary:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
@media (max-width: 560px) {
  .reaction-flow {
    grid-template-columns: 1fr;
    align-items: stretch;
  }
  .reaction-flow > i {
    transform: rotate(90deg);
    margin: 0 auto;
  }
}
</style>
