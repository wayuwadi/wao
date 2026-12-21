<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import {
  createOrcaRelayToken,
  deleteOrcaRelayNode,
  fetchOrcaNodes,
  fetchOrcaRelayTokens,
  formatOrcaPlatformLabel,
  ORCA_NODE_STATE_LABELS,
  revokeOrcaRelayToken,
  type CreatedOrcaRelayToken,
  type OrcaNode,
  type OrcaRelayToken,
} from '@/api/orcaRelay'
import { copyText } from '@/utils/clipboard'

const STATE_LABELS = ORCA_NODE_STATE_LABELS

const loading = ref(true)
const loadError = ref('')
const busy = ref(false)
const actionError = ref('')
const notice = ref('')
const tokenName = ref('')
const tokens = ref<OrcaRelayToken[]>([])
const nodes = ref<OrcaNode[]>([])
const issued = ref<CreatedOrcaRelayToken | null>(null)
const pendingRevokeId = ref('')
const revokingId = ref('')
const pendingDeleteNodeId = ref('')
const deletingNodeId = ref('')

const origin = typeof window !== 'undefined' ? window.location.origin : 'https://wao.wayuwa.cn'

const cliCommands = computed(() => {
  const label = (issued.value?.token.name || 'Home-Win32G').replace(/["\\]/g, '').trim() || 'Home-Win32G'
  return [
    `wao relay login --url ${origin}`,
    `wao relay status`,
    `wao relay start --label "${label}"`,
  ].join('\n')
})

function formatTime(value?: string | null): string {
  if (!value) return '尚未使用'
  return value.replace('T', ' ').slice(0, 16)
}

function platformLabel(platform: string): string {
  return formatOrcaPlatformLabel(platform)
}

function errorMessage(cause: unknown, fallback: string): string {
  const err = cause as { response?: { data?: { message?: string } }; message?: string }
  return err?.response?.data?.message || err?.message || fallback
}

async function load() {
  loading.value = true
  loadError.value = ''
  try {
    const [tokenResult, nodeResult] = await Promise.all([
      fetchOrcaRelayTokens(),
      fetchOrcaNodes(),
    ])
    tokens.value = tokenResult ?? []
    nodes.value = nodeResult?.nodes ?? []
  } catch (cause) {
    loadError.value = errorMessage(cause, '读取 Orca 接力节点与令牌失败，请重试。')
  } finally {
    loading.value = false
  }
}

async function submitCreate() {
  if (busy.value) return
  actionError.value = ''
  notice.value = ''
  const name = tokenName.value.trim()
  if (!name) {
    actionError.value = '请填写节点令牌名称（例如：Home-Win32G 24h）。'
    return
  }
  busy.value = true
  try {
    const created = await createOrcaRelayToken(name)
    issued.value = created
    tokenName.value = ''
    tokens.value = [created.token, ...tokens.value.filter((item) => item.id !== created.token.id)]
    notice.value = '接力令牌已签发。完整明文仅本次显示，请在离开页面前完成本机登录。'
  } catch (cause) {
    actionError.value = errorMessage(cause, '签发接力令牌失败，请重试。')
  } finally {
    busy.value = false
  }
}

async function confirmRevoke(id: string) {
  if (revokingId.value) return
  actionError.value = ''
  notice.value = ''
  revokingId.value = id
  try {
    await revokeOrcaRelayToken(id)
    tokens.value = tokens.value.filter((item) => item.id !== id)
    if (issued.value?.token.id === id) issued.value = null
    pendingRevokeId.value = ''
    notice.value = '已吊销该接力令牌，对应节点将无法继续上报心跳或认领任务。'
  } catch (cause) {
    actionError.value = errorMessage(cause, '吊销接力令牌失败，请重试。')
  } finally {
    revokingId.value = ''
  }
}

async function confirmDeleteNode(deviceId: string) {
  if (deletingNodeId.value) return
  actionError.value = ''
  notice.value = ''
  deletingNodeId.value = deviceId
  try {
    await deleteOrcaRelayNode(deviceId)
    nodes.value = nodes.value.filter((item) => item.deviceId !== deviceId)
    pendingDeleteNodeId.value = ''
    notice.value = '已移除该执行节点记录。如目标电脑仍在运行守护进程，下次心跳时将自动重新注册。'
  } catch (cause) {
    actionError.value = errorMessage(cause, '移除执行节点失败，请重试。')
  } finally {
    deletingNodeId.value = ''
  }
}

async function copySecret() {
  if (!issued.value) return
  await copyText(issued.value.secret, '已复制接力令牌')
}

async function copyCommands() {
  await copyText(cliCommands.value, '已复制接入命令')
}

onMounted(() => {
  void load()
})
</script>

<template>
  <div class="orca-relay-panel">
    <div class="cap-detail-heading">
      <span class="cap-icon"><i class="ri-cpu-line" aria-hidden="true" /></span>
      <div>
        <small>Orca 远程接力 · 仅限 relay:node 权限</small>
        <h2>Orca 远程接力节点</h2>
      </div>
    </div>

    <p class="cap-muted">
      用于 Windows / Linux / Mac 无头守护进程（<code>wao relay start</code>）向 WAO 上报本机 Orca
      在线状态与本机托管 Bot，并认领「转到 Orca」远程派发。旧工作区令牌与话题连接器令牌均无此权限。
    </p>

    <div v-if="loadError" class="cap-error" role="alert">
      {{ loadError }}
      <button type="button" class="cap-button" @click="load">重试</button>
    </div>

    <section class="relay-card" aria-labelledby="relay-issue-heading">
      <div class="relay-card-head">
        <h3 id="relay-issue-heading">签发专用接力令牌</h3>
        <span class="cap-badge">独立作用域：relay:node</span>
      </div>
      <form class="relay-form" @submit.prevent="submitCreate">
        <label class="relay-label" for="orca-relay-token-name">节点令牌名称</label>
        <div class="relay-form-row">
          <input
            id="orca-relay-token-name"
            v-model="tokenName"
            type="text"
            maxlength="80"
            class="relay-input"
            placeholder="例如：Home-Win32G · 24h 节点"
            :disabled="busy"
          />
          <button type="submit" class="cap-button primary" :disabled="busy || !tokenName.trim()">
            {{ busy ? '签发中…' : '签发接力令牌' }}
          </button>
        </div>
      </form>
      <p v-if="actionError" class="cap-error" role="alert">{{ actionError }}</p>
      <p v-if="notice" class="cap-info" role="status">{{ notice }}</p>

      <div v-if="issued" class="relay-issued" role="region" aria-label="新签发接力令牌">
        <div class="relay-issued-head">
          <strong>仅本次显示完整令牌（{{ issued.token.name }}）</strong>
          <button type="button" class="cap-button primary" @click="copySecret">复制令牌</button>
        </div>
        <code class="relay-secret">{{ issued.secret }}</code>
        <div class="relay-issued-head">
          <small class="cap-muted">在目标电脑运行以下命令完成接入（勿将令牌写入脚本或 Git）：</small>
          <button type="button" class="cap-button" @click="copyCommands">复制命令</button>
        </div>
        <pre class="relay-cmd"><code>{{ cliCommands }}</code></pre>
      </div>
    </section>

    <section class="relay-card" aria-labelledby="relay-tokens-heading">
      <div class="relay-card-head">
        <h3 id="relay-tokens-heading">已签发接力令牌（{{ tokens.length }}）</h3>
        <button type="button" class="cap-button" :disabled="loading" @click="load">刷新</button>
      </div>
      <p v-if="loading" class="cap-muted" aria-busy="true">正在读取接力令牌…</p>
      <p v-else-if="!tokens.length" class="cap-muted">
        暂无接力令牌。签发后可在 Windows 24h 电脑运行 <code>wao relay login</code> 接入。
      </p>
      <ul v-else class="relay-list">
        <li v-for="item in tokens" :key="item.id" class="relay-item">
          <div class="relay-item-main">
            <strong>{{ item.name }}</strong>
            <small class="cap-muted">
              {{ item.tokenPrefix }}•••• · 权限：{{ item.scopes.join(', ') }} · 最近使用：{{
                formatTime(item.lastUsedAt)
              }}
            </small>
          </div>
          <div class="relay-item-actions">
            <template v-if="pendingRevokeId === item.id">
              <button
                type="button"
                class="cap-button relay-danger"
                :disabled="revokingId === item.id"
                @click="confirmRevoke(item.id)"
              >
                {{ revokingId === item.id ? '吊销中…' : '确认吊销' }}
              </button>
              <button
                type="button"
                class="cap-button"
                :disabled="revokingId === item.id"
                @click="pendingRevokeId = ''"
              >
                取消
              </button>
            </template>
            <button
              v-else
              type="button"
              class="cap-button"
              @click="pendingRevokeId = item.id"
            >
              吊销
            </button>
          </div>
        </li>
      </ul>
    </section>

    <section class="relay-card" aria-labelledby="relay-nodes-heading">
      <div class="relay-card-head">
        <h3 id="relay-nodes-heading">已注册执行节点（{{ nodes.length }}）</h3>
      </div>
      <p v-if="loading" class="cap-muted" aria-busy="true">正在读取节点状态…</p>
      <p v-else-if="!nodes.length" class="cap-muted">尚未检测到已上报心跳的 Orca 节点。</p>
      <ul v-else class="relay-list">
        <li v-for="node in nodes" :key="node.deviceId" class="relay-item">
          <div class="relay-item-main">
            <div class="relay-node-title-row">
              <strong>{{ node.deviceLabel }}</strong>
              <span class="cap-badge">{{ platformLabel(node.platform) }}</span>
              <span class="cap-badge" :class="{ warm: node.onlineState !== 'online' }">
                {{ STATE_LABELS[node.onlineState] }}
              </span>
            </div>
            <small class="cap-muted">
              {{ platformLabel(node.platform) }} · {{ node.bots.length }} 个 Bot · 最近心跳：{{
                formatTime(node.lastSeenAt)
              }}
            </small>
          </div>
          <div class="relay-item-actions">
            <template v-if="pendingDeleteNodeId === node.deviceId">
              <button
                type="button"
                class="cap-button relay-danger"
                :disabled="deletingNodeId === node.deviceId"
                @click="confirmDeleteNode(node.deviceId)"
              >
                {{ deletingNodeId === node.deviceId ? '移除中…' : '确认移除' }}
              </button>
              <button
                type="button"
                class="cap-button"
                :disabled="deletingNodeId === node.deviceId"
                @click="pendingDeleteNodeId = ''"
              >
                取消
              </button>
            </template>
            <button
              v-else
              type="button"
              class="cap-button"
              @click="pendingDeleteNodeId = node.deviceId"
            >
              移除节点
            </button>
          </div>
        </li>
      </ul>
    </section>
  </div>
</template>

<style scoped>
.orca-relay-panel {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-2);
}

.relay-card {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-1);
  padding: var(--wao-space-2);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
}

.relay-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  flex-wrap: wrap;
}

.relay-card-head h3 {
  margin: 0;
  font-size: var(--wao-font-section);
}

.relay-form {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-1);
}

.relay-label {
  font-size: var(--wao-font-help);
  color: var(--wao-text-2);
  font-weight: var(--wao-weight-heading);
}

.relay-form-row {
  display: flex;
  gap: var(--wao-space-1);
  flex-wrap: wrap;
}

.relay-input {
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

.relay-input:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 1px;
}

.relay-issued {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-1);
  padding: var(--wao-space-2);
  border: 1px solid var(--wao-primary-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-primary-tint);
}

.relay-issued-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  flex-wrap: wrap;
}

.relay-secret,
.relay-cmd {
  display: block;
  margin: 0;
  padding: var(--wao-space-1) 12px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font-size: var(--wao-font-help);
  overflow-x: auto;
  word-break: break-all;
}

.relay-cmd {
  white-space: pre-wrap;
  word-break: break-word;
}

.relay-list {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-1);
  margin: 0;
  padding: 0;
  list-style: none;
}

.relay-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  padding: var(--wao-space-1) 12px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  flex-wrap: wrap;
}

.relay-item-main {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.relay-node-title-row {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  flex-wrap: wrap;
}

.relay-item-actions {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
}

.relay-danger {
  border-color: var(--wao-danger-line);
  color: var(--wao-danger-strong);
  background: var(--wao-danger-bg);
}
</style>
