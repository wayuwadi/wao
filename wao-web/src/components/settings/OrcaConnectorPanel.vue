<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import {
  createConnectorToken,
  deleteConnectorWebhook,
  listConnectorTokens,
  listConnectorWebhooks,
  revokeConnectorToken,
  upsertConnectorWebhook,
  type ConnectorTokenDto,
  type ConnectorWebhookDto,
} from '@/api/orcaConnector'
import WaoButton from '@/components/ui/WaoButton.vue'
import { copyText } from '@/utils/clipboard'
import { toast } from '@/composables/toast'

const SETUP_COMMANDS = [
  {
    id: 'login',
    label: '1. 登录并写入本机钥匙串（无回显粘贴令牌）',
    command: 'wao connector login --url https://wao.wayuwa.cn',
  },
  {
    id: 'mcp',
    label: '2. 为 Orca Bot 挂载 WAO 连接器 MCP',
    command:
      'orca bot tools add "wao connector mcp --bot-name WAO负责人" --name wao-connector --bot WAO负责人',
  },
  {
    id: 'status',
    label: '3. 验证连接器连通状态',
    command: 'wao connector status',
  },
] as const

const loading = ref(true)
const loadError = ref('')
const tokens = ref<ConnectorTokenDto[]>([])
const webhooks = ref<ConnectorWebhookDto[]>([])

const tokenName = ref('')
const creatingToken = ref(false)
const tokenError = ref('')
const createdSecret = ref('')
const createdTokenName = ref('')
const revokingId = ref('')

const webhookBotId = ref('')
const webhookBotName = ref('')
const webhookUrl = ref('')
const webhookEnabled = ref(true)
const savingWebhook = ref(false)
const webhookError = ref('')
const busyWebhookBotId = ref('')

function formatTime(value?: string | null): string {
  if (!value) return '尚未使用'
  return value.replace('T', ' ').slice(0, 16)
}

async function loadAll() {
  loading.value = true
  loadError.value = ''
  try {
    const [tokenList, webhookList] = await Promise.all([
      listConnectorTokens(),
      listConnectorWebhooks(),
    ])
    tokens.value = tokenList ?? []
    webhooks.value = webhookList ?? []
  } catch (error) {
    const err = error as { response?: { data?: { message?: string } }; message?: string }
    loadError.value = err?.response?.data?.message || err?.message || '读取 Orca 连接器配置失败'
  } finally {
    loading.value = false
  }
}

async function handleCreateToken() {
  const name = tokenName.value.trim()
  if (!name || creatingToken.value) return
  creatingToken.value = true
  tokenError.value = ''
  try {
    const result = await createConnectorToken({ name })
    tokens.value = [result.token, ...tokens.value]
    createdSecret.value = result.secret
    createdTokenName.value = result.token.name
    tokenName.value = ''
    toast('已签发新的连接器令牌，请立即复制保存', 'ri-key-2-line')
  } catch (error) {
    const err = error as { response?: { data?: { message?: string } }; message?: string }
    tokenError.value = err?.response?.data?.message || err?.message || '签发令牌失败，请重试'
  } finally {
    creatingToken.value = false
  }
}

function dismissCreatedSecret() {
  createdSecret.value = ''
  createdTokenName.value = ''
}

async function copyCreatedSecret() {
  if (!createdSecret.value) return
  await copyText(createdSecret.value, '已复制连接器令牌（关闭后不再显示）')
}

async function handleRevokeToken(token: ConnectorTokenDto) {
  if (revokingId.value) return
  revokingId.value = token.id
  tokenError.value = ''
  try {
    await revokeConnectorToken(token.id)
    tokens.value = tokens.value.filter((item) => item.id !== token.id)
    toast(`已吊销令牌「${token.name}」`, 'ri-checkbox-circle-line')
  } catch (error) {
    const err = error as { response?: { data?: { message?: string } }; message?: string }
    tokenError.value = err?.response?.data?.message || err?.message || '吊销令牌失败，请重试'
  } finally {
    revokingId.value = ''
  }
}

async function handleSaveWebhook() {
  const botId = webhookBotId.value.trim()
  const botName = webhookBotName.value.trim()
  const url = webhookUrl.value.trim()
  if (!botId || !botName || !url || savingWebhook.value) return
  savingWebhook.value = true
  webhookError.value = ''
  try {
    const saved = await upsertConnectorWebhook(botId, {
      botName,
      webhookUrl: url,
      enabled: webhookEnabled.value,
    })
    const idx = webhooks.value.findIndex((item) => item.botId === saved.botId)
    if (idx >= 0) {
      webhooks.value = webhooks.value.map((item) => (item.botId === saved.botId ? saved : item))
    } else {
      webhooks.value = [saved, ...webhooks.value]
    }
    webhookBotId.value = ''
    webhookBotName.value = ''
    webhookUrl.value = ''
    webhookEnabled.value = true
    toast(`已保存「${saved.botName}」Webhook 兜底配置`, 'ri-checkbox-circle-line')
  } catch (error) {
    const err = error as { response?: { data?: { message?: string } }; message?: string }
    webhookError.value = err?.response?.data?.message || '保存 Webhook 配置失败，请检查地址格式后重试'
  } finally {
    savingWebhook.value = false
  }
}

async function handleToggleWebhook(item: ConnectorWebhookDto) {
  if (busyWebhookBotId.value) return
  busyWebhookBotId.value = item.botId
  webhookError.value = ''
  try {
    const updated = await upsertConnectorWebhook(item.botId, {
      botName: item.botName,
      enabled: !item.enabled,
    })
    webhooks.value = webhooks.value.map((w) => (w.botId === updated.botId ? updated : w))
    toast(updated.enabled ? '已启用 Webhook 兜底' : '已停用 Webhook 兜底', 'ri-checkbox-circle-line')
  } catch (error) {
    const err = error as { response?: { data?: { message?: string } }; message?: string }
    webhookError.value = err?.response?.data?.message || '更新 Webhook 状态失败'
  } finally {
    busyWebhookBotId.value = ''
  }
}

async function handleDeleteWebhook(item: ConnectorWebhookDto) {
  if (busyWebhookBotId.value) return
  busyWebhookBotId.value = item.botId
  webhookError.value = ''
  try {
    await deleteConnectorWebhook(item.botId)
    webhooks.value = webhooks.value.filter((w) => w.botId !== item.botId)
    toast(`已删除「${item.botName}」Webhook 配置`, 'ri-checkbox-circle-line')
  } catch (error) {
    const err = error as { response?: { data?: { message?: string } }; message?: string }
    webhookError.value = err?.response?.data?.message || '删除 Webhook 配置失败'
  } finally {
    busyWebhookBotId.value = ''
  }
}

async function copyCommand(command: string) {
  await copyText(command, '已复制接入命令')
}

onMounted(() => {
  void loadAll()
})

onBeforeUnmount(() => {
  createdSecret.value = ''
  webhookUrl.value = ''
})
</script>

<template>
  <div class="orca-conn-panel">
    <div class="s-h1">Orca 连接器</div>
    <p class="orca-conn-lead">
      管理本账号的 Orca 双向话题连接器令牌与可选 Webhook 兜底。连接器令牌严格隔离，仅可访问你本人关联 Orca 的话题，无法读取普通私聊或群聊。
    </p>

    <div v-if="loadError" class="orca-conn-alert" role="alert">
      <span>{{ loadError }}</span>
      <WaoButton size="small" @click="loadAll">重试</WaoButton>
    </div>

    <!-- 1. 连接器令牌管理 -->
    <section class="card orca-conn-card" aria-label="连接器令牌管理">
      <div class="orca-conn-head">
        <div class="card-title">连接器令牌</div>
        <span class="orca-conn-count">{{ tokens.length }} / 10</span>
      </div>

      <form class="orca-conn-inline-form" @submit.prevent="handleCreateToken">
        <input
          v-model="tokenName"
          type="text"
          class="orca-conn-input"
          maxlength="64"
          placeholder="输入令牌名称，例如：MacBook Pro 连接器"
          aria-label="连接器令牌名称"
          :disabled="creatingToken"
        />
        <WaoButton
          variant="primary"
          type="submit"
          :loading="creatingToken"
          :disabled="!tokenName.trim() || creatingToken"
        >
          签发新令牌
        </WaoButton>
      </form>

      <div v-if="createdSecret" class="orca-secret-banner" role="status" aria-label="一次性连接器令牌">
        <div class="orca-secret-head">
          <strong>新令牌「{{ createdTokenName }}」已签发（仅展示这一次）</strong>
          <span class="orca-secret-warn">关闭后将无法再次查看明文，请通过命令行 stdin 安全写入本机钥匙串。</span>
        </div>
        <div class="orca-secret-box">
          <code class="orca-secret-code">{{ createdSecret }}</code>
          <div class="orca-secret-actions">
            <WaoButton size="small" variant="primary" @click="copyCreatedSecret">复制令牌</WaoButton>
            <WaoButton size="small" variant="ghost" @click="dismissCreatedSecret">我已保存并关闭</WaoButton>
          </div>
        </div>
      </div>

      <p v-if="tokenError" class="orca-conn-error" role="alert">{{ tokenError }}</p>

      <div v-if="loading" class="orca-conn-empty">正在读取令牌列表…</div>
      <div v-else-if="!tokens.length" class="orca-conn-empty">尚未签发连接器令牌。</div>
      <div v-else class="orca-conn-list">
        <div v-for="item in tokens" :key="item.id" class="orca-conn-row">
          <div class="orca-conn-row-main">
            <div class="orca-conn-row-title">
              <strong>{{ item.name }}</strong>
              <code class="orca-prefix-pill">{{ item.tokenPrefix }}…</code>
            </div>
            <div class="orca-conn-row-meta">
              <span>创建于 {{ formatTime(item.createdAt) }}</span>
              <span>最后使用：{{ formatTime(item.lastUsedAt) }}</span>
            </div>
          </div>
          <WaoButton
            size="small"
            variant="danger"
            :loading="revokingId === item.id"
            :disabled="Boolean(revokingId)"
            @click="handleRevokeToken(item)"
          >
            立即吊销
          </WaoButton>
        </div>
      </div>
    </section>

    <!-- 2. 一键复制接入命令 -->
    <section class="card orca-conn-card" aria-label="接入命令">
      <div class="card-title">本机 Orca 接入命令</div>
      <p class="orca-conn-desc">
        在你的 Mac 终端依次执行以下命令，即可将本机 Orca Bot 接入 WAO 双向话题（令牌通过 stdin 写入 macOS 钥匙串，不落盘明文）。
      </p>
      <div class="orca-cmd-list">
        <div v-for="step in SETUP_COMMANDS" :key="step.id" class="orca-cmd-item">
          <div class="orca-cmd-label">{{ step.label }}</div>
          <div class="orca-cmd-row">
            <code class="orca-cmd-code">{{ step.command }}</code>
            <WaoButton size="small" @click="copyCommand(step.command)">复制命令</WaoButton>
          </div>
        </div>
      </div>
    </section>

    <!-- 3. 可选 Webhook 兜底配置 -->
    <section class="card orca-conn-card" aria-label="Webhook 兜底配置">
      <div class="card-title">Webhook 兜底配置（可选）</div>
      <p class="orca-conn-desc">
        当家中 Mac 未打开 WAO 桌面端或使用远端 Bot 时，可配置 Orca Automation Webhook 作为兜底通道。Webhook 地址经 AES-GCM 加密存储，列表仅展示脱敏提示。
      </p>

      <form class="orca-webhook-form" @submit.prevent="handleSaveWebhook">
        <div class="orca-webhook-grid">
          <input
            v-model="webhookBotId"
            type="text"
            class="orca-conn-input"
            maxlength="128"
            placeholder="Bot ID（例如 086b394c-...）"
            aria-label="Webhook Bot ID"
            :disabled="savingWebhook"
          />
          <input
            v-model="webhookBotName"
            type="text"
            class="orca-conn-input"
            maxlength="80"
            placeholder="Bot 名称（例如 WAO负责人）"
            aria-label="Webhook Bot 名称"
            :disabled="savingWebhook"
          />
        </div>
        <input
          v-model="webhookUrl"
          type="password"
          autocomplete="off"
          class="orca-conn-input"
          maxlength="512"
          placeholder="粘贴 Orca Automation Webhook URL（保存后仅展示脱敏提示）"
          aria-label="Webhook URL"
          :disabled="savingWebhook"
        />
        <div class="orca-webhook-actions">
          <label class="orca-webhook-check">
            <input v-model="webhookEnabled" type="checkbox" :disabled="savingWebhook" />
            保存后立即启用
          </label>
          <WaoButton
            variant="primary"
            type="submit"
            :loading="savingWebhook"
            :disabled="!webhookBotId.trim() || !webhookBotName.trim() || !webhookUrl.trim() || savingWebhook"
          >
            保存 Webhook
          </WaoButton>
        </div>
      </form>

      <p v-if="webhookError" class="orca-conn-error" role="alert">{{ webhookError }}</p>

      <div v-if="!loading && !webhooks.length" class="orca-conn-empty">
        暂无 Webhook 兜底配置（默认通过 Mac 桌面端主通道投递）。
      </div>
      <div v-else-if="webhooks.length" class="orca-conn-list">
        <div v-for="item in webhooks" :key="item.botId" class="orca-conn-row">
          <div class="orca-conn-row-main">
            <div class="orca-conn-row-title">
              <strong>{{ item.botName }}</strong>
              <span class="orca-status-pill" :class="{ enabled: item.enabled }">
                {{ item.enabled ? '已启用' : '已停用' }}
              </span>
            </div>
            <div class="orca-conn-row-meta">
              <code class="orca-hint-code">{{ item.urlHint }}</code>
              <span v-if="item.lastDeliveredAt">最近投递：{{ formatTime(item.lastDeliveredAt) }}</span>
              <span v-if="item.lastError" class="orca-webhook-err">{{ item.lastError }}</span>
            </div>
          </div>
          <div class="orca-conn-row-actions">
            <WaoButton
              size="small"
              :loading="busyWebhookBotId === item.botId"
              :disabled="Boolean(busyWebhookBotId)"
              @click="handleToggleWebhook(item)"
            >
              {{ item.enabled ? '停用' : '启用' }}
            </WaoButton>
            <WaoButton
              size="small"
              variant="danger"
              :disabled="Boolean(busyWebhookBotId)"
              @click="handleDeleteWebhook(item)"
            >
              删除
            </WaoButton>
          </div>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.orca-conn-panel {
  display: grid;
  gap: var(--wao-space-2);
}
.orca-conn-lead,
.orca-conn-desc {
  margin: 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
  line-height: 1.6;
}
.orca-conn-card {
  display: grid;
  gap: var(--wao-space-2);
}
.orca-conn-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
}
.orca-conn-count {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  font-variant-numeric: tabular-nums;
}
.orca-conn-inline-form {
  display: flex;
  flex-wrap: wrap;
  gap: var(--wao-space-1);
}
.orca-conn-input {
  flex: 1 1 220px;
  min-height: var(--wao-control-height);
  padding: 0 12px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font-family: inherit;
  font-size: var(--wao-font-body);
}
.orca-conn-input:focus {
  outline: 2px solid var(--wao-primary);
  outline-offset: -1px;
}
.orca-secret-banner {
  display: grid;
  gap: var(--wao-space-1);
  padding: 12px var(--wao-space-2);
  border: 1px solid var(--wao-warning-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-warning-bg);
}
.orca-secret-head {
  display: grid;
  gap: 2px;
  color: var(--wao-warning-strong);
  font-size: var(--wao-font-help);
}
.orca-secret-warn {
  font-size: var(--wao-font-caption);
}
.orca-secret-box {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--wao-space-1);
  padding: var(--wao-space-1) 12px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
}
.orca-secret-code,
.orca-cmd-code,
.orca-prefix-pill,
.orca-hint-code {
  font-family: var(--wao-font-mono);
  font-size: var(--wao-font-caption);
  word-break: break-all;
}
.orca-secret-actions,
.orca-conn-row-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.orca-conn-alert,
.orca-conn-error {
  margin: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  padding: var(--wao-space-1) 12px;
  border: 1px solid var(--wao-danger-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-help);
}
.orca-conn-empty {
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
}
.orca-conn-list {
  display: grid;
  gap: var(--wao-space-1);
}
.orca-conn-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--wao-space-1);
  padding: 10px 12px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
}
.orca-conn-row-main {
  display: grid;
  gap: 4px;
  min-width: 0;
  flex: 1 1 240px;
}
.orca-conn-row-title {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  font-size: var(--wao-font-body);
  color: var(--wao-text);
}
.orca-conn-row-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.orca-prefix-pill {
  padding: 1px 6px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}
.orca-status-pill {
  padding: 1px 8px;
  border-radius: var(--wao-radius-pill);
  border: 1px solid var(--wao-line);
  background: var(--wao-bg-card);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.orca-status-pill.enabled {
  border-color: var(--wao-success-line);
  background: var(--wao-success-bg);
  color: var(--wao-success-strong);
}
.orca-cmd-list {
  display: grid;
  gap: 10px;
}
.orca-cmd-item {
  display: grid;
  gap: 4px;
}
.orca-cmd-label {
  font-size: var(--wao-font-caption);
  font-weight: 600;
  color: var(--wao-text-2);
}
.orca-cmd-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  padding: var(--wao-space-1) 12px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
}
.orca-webhook-form {
  display: grid;
  gap: var(--wao-space-1);
}
.orca-webhook-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: var(--wao-space-1);
}
.orca-webhook-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--wao-space-1);
}
.orca-webhook-check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--wao-font-help);
  color: var(--wao-text-2);
  cursor: pointer;
}
.orca-webhook-err {
  color: var(--wao-danger-strong);
}
</style>
