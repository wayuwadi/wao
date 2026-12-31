<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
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
const copiedSecret = ref(false)
const copiedCommands = ref(false)

let copiedSecretTimer: ReturnType<typeof setTimeout> | null = null
let copiedCommandsTimer: ReturnType<typeof setTimeout> | null = null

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

function handleEscape(event: KeyboardEvent) {
  if (event.key !== 'Escape') return
  if (pendingRevokeId.value && !revokingId.value) {
    pendingRevokeId.value = ''
  }
  if (pendingDeleteNodeId.value && !deletingNodeId.value) {
    pendingDeleteNodeId.value = ''
  }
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
    notice.value = '令牌已签发，仅显示一次，请妥善保存。'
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
    notice.value = '已吊销该接力令牌。'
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
    notice.value = '已移除该执行节点记录。'
  } catch (cause) {
    actionError.value = errorMessage(cause, '移除执行节点失败，请重试。')
  } finally {
    deletingNodeId.value = ''
  }
}

async function copySecret() {
  if (!issued.value) return
  await copyText(issued.value.secret, '已复制接力令牌')
  copiedSecret.value = true
  if (copiedSecretTimer) clearTimeout(copiedSecretTimer)
  copiedSecretTimer = setTimeout(() => {
    copiedSecret.value = false
    copiedSecretTimer = null
  }, 1800)
}

async function copyCommands() {
  await copyText(cliCommands.value, '已复制接入命令')
  copiedCommands.value = true
  if (copiedCommandsTimer) clearTimeout(copiedCommandsTimer)
  copiedCommandsTimer = setTimeout(() => {
    copiedCommands.value = false
    copiedCommandsTimer = null
  }, 1800)
}

onMounted(() => {
  if (typeof window !== 'undefined') {
    window.addEventListener('keydown', handleEscape)
  }
  void load()
})

onBeforeUnmount(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', handleEscape)
  }
  if (copiedSecretTimer) {
    clearTimeout(copiedSecretTimer)
    copiedSecretTimer = null
  }
  if (copiedCommandsTimer) {
    clearTimeout(copiedCommandsTimer)
    copiedCommandsTimer = null
  }
})
</script>

<template>
  <div class="orca-relay-panel">
    <div class="cap-detail-heading">
      <span class="cap-icon"><i class="ri-cpu-line" aria-hidden="true" /></span>
      <div>
        <h2>Orca 远程接力节点</h2>
      </div>
    </div>

    <div v-if="loadError" class="cap-error" role="alert">
      {{ loadError }}
      <button type="button" class="cap-button" @click="load">重试</button>
    </div>

    <section class="relay-card" aria-labelledby="relay-issue-heading">
      <div class="relay-card-head">
        <h3 id="relay-issue-heading">签发专用接力令牌</h3>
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
            placeholder="例如：Home-Win32G 24h"
            :disabled="busy"
          />
          <button type="submit" class="cap-button primary" :disabled="busy || !tokenName.trim()">
            {{ busy ? '签发中…' : '签发接力令牌' }}
          </button>
        </div>
      </form>
      <p v-if="actionError" class="cap-error" role="alert">{{ actionError }}</p>
      <p v-if="notice && !issued" class="cap-info" role="status">{{ notice }}</p>

      <div v-if="issued" class="relay-issued" role="region" aria-label="新签发接力令牌">
        <div class="relay-issued-head">
          <span class="relay-security-note">仅显示一次，请妥善保存（{{ issued.token.name }}）</span>
          <button type="button" class="cap-button relay-copy-btn" @click="copySecret">
            {{ copiedSecret ? '已复制' : '复制令牌' }}
          </button>
        </div>
        <code class="relay-secret">{{ issued.secret }}</code>
        <div class="relay-issued-head">
          <small class="cap-muted">在目标设备运行以下命令完成接入：</small>
          <button type="button" class="cap-button relay-copy-btn" @click="copyCommands">
            {{ copiedCommands ? '已复制' : '复制命令' }}
          </button>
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
        暂无接力令牌。签发后可在目标设备运行 <code>wao relay login</code> 接入。
      </p>
      <ul v-else class="relay-list">
        <li v-for="item in tokens" :key="item.id" class="relay-item">
          <div class="relay-item-main">
            <strong>{{ item.name }}</strong>
            <small class="cap-muted">
              <code class="relay-prefix">{{ item.tokenPrefix }}••••</code> · 最近使用：{{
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
              class="cap-button relay-danger-ghost"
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
              <span class="relay-tag">{{ platformLabel(node.platform) }}</span>
              <span class="relay-tag" :class="{ muted: node.onlineState !== 'online' }">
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
              class="cap-button relay-danger-ghost"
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
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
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
  margin-top: var(--wao-space-1);
  padding-top: var(--wao-space-2);
  border-top: 1px solid var(--wao-divider);
}

.relay-issued-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  flex-wrap: wrap;
}

.relay-security-note {
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
}

.relay-copy-btn {
  min-width: 76px;
}

.relay-secret,
.relay-cmd {
  display: block;
  margin: 0;
  padding: var(--wao-space-1) 12px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text);
  font-family: var(--wao-font-mono);
  font-size: var(--wao-font-help);
  overflow-x: auto;
  word-break: break-all;
}

.relay-cmd {
  white-space: pre-wrap;
  word-break: break-word;
}

.relay-prefix {
  font-family: var(--wao-font-mono);
  font-size: var(--wao-font-caption);
  color: var(--wao-text-2);
}

.relay-list {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
  border-top: 1px solid var(--wao-divider);
}

.relay-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  padding: 10px 0;
  border-bottom: 1px solid var(--wao-divider);
  flex-wrap: wrap;
}

.relay-item:last-child {
  border-bottom: 0;
  padding-bottom: 0;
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

.relay-tag {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border: 1px solid var(--wao-line-strong);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  line-height: 1.4;
}

.relay-tag.muted {
  border-color: var(--wao-line);
  color: var(--wao-text-3);
}

.relay-item-actions {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
}

.relay-danger-ghost {
  border-color: var(--wao-danger-line);
  color: var(--wao-danger-strong);
  background: transparent;
}

.relay-danger-ghost:hover:not(:disabled) {
  background: var(--wao-danger-bg);
}

.relay-danger {
  border-color: var(--wao-danger-line);
  color: var(--wao-danger-strong);
  background: var(--wao-danger-bg);
}
</style>
