<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useSessionStore } from '@/stores/session'
import CompanionAvatar from '@/components/companions/CompanionAvatar.vue'
import { selectCompanion } from '@/utils/companionIdentity'
import ConnectionSetup from './ConnectionSetup.vue'
import { deviceGrantTypes, grantPresets, presetPermissions, grantedPermissions } from '@/utils/capabilityCenter'
import {
  createGranularWorkspaceToken,
  fetchWorkspaceResources,
  revokeWorkspaceMcpToken,
  type CreatedWorkspaceMcpToken,
  type WorkspaceCapability,
  type WorkspaceGrantRequest,
  type WorkspaceMcpToken,
} from '@/api/workspaceMcp'

const props = defineProps<{
  capabilities: WorkspaceCapability[]
  token?: WorkspaceMcpToken
  clientType?: 'CLI' | 'MCP'
}>()
const emit = defineEmits<{ changed: []; newDraft: [] }>()
const session = useSessionStore()
const companionIdentity = computed(() =>
  selectCompanion(`connection:${props.token?.id ?? 'new'}`, session.userId),
)
const draft = ref<WorkspaceGrantRequest>({
  name: '',
  clientType: 'MCP',
  permissions: [],
  projectIds: null,
  knowledgeBaseIds: null,
})
const group = ref('tasks'),
  mode = ref('groups'),
  operation = ref(''),
  busy = ref(false),
  error = ref(''),
  notice = ref('')
const resources = ref<Awaited<ReturnType<typeof fetchWorkspaceResources>> | null>(null)
const resourcesLoading = ref(false),
  resourcesError = ref(''),
  storageError = ref(''),
  confirmRevoke = ref(false)
const issued = ref<CreatedWorkspaceMcpToken | null>(null)
const groupNames: Record<string, string> = {
  projects: '项目',
  tasks: '任务与子任务',
  knowledge: '知识库与目录',
  documents: '文档',
  drawings: '画板',
  pages: 'HTML 发布',
  pets: 'Pet 仓库',
  vault: '密码本',
  ai: 'AI 与额度',
  memories: 'Agent 记忆',
}
const key = computed(() => `wao:capability-connection-draft:v1:${session.userId}`)
const groupCapabilities = computed(() => props.capabilities.filter((c) => c.group === group.value))
const visibleCapabilities = computed(() =>
  mode.value === 'direct'
    ? groupCapabilities.value.filter((c) => c.name === operation.value)
    : groupCapabilities.value,
)
const readonly = computed(() => !!props.token || !!issued.value)
const scopeKey = computed(() =>
  ['projects', 'tasks'].includes(group.value) ? 'projectIds' : 'knowledgeBaseIds',
)
const scopeOptions = computed(() =>
  scopeKey.value === 'projectIds'
    ? (resources.value?.projects ?? [])
    : (resources.value?.knowledgeBases ?? []),
)
const scopeLabel = computed(() => (scopeKey.value === 'projectIds' ? '项目' : '知识库'))
const permissions = computed(() =>
  props.token ? tokenPermissions(props.token) : draft.value.permissions,
)
const scopeIds = computed(() =>
  props.token ? (props.token[scopeKey.value] ?? null) : draft.value[scopeKey.value],
)
const viewName = computed(() => props.token?.name ?? '新建连接')
const activeToken = computed(() => props.token ?? issued.value?.token)
const selectedPreset = ref('')
const availablePresets = computed(() => grantPresets.filter(({ id }) => id !== 'memories' || props.capabilities.some((item) => item.group === id)).filter(({ id }) => !deviceGrantTypes.includes(id)
  || (draft.value.clientType === 'CLI' && props.capabilities.some((item) => item.name === `vault_${id}`))))
const scopeSection = ref<HTMLElement | null>(null)
const summary = computed(() => {
  const selected = props.capabilities.filter((c) => permissions.value.includes(c.name))
  return {
    read: selected.filter((c) => c.readOnly).length,
    write: selected.filter((c) => !c.readOnly && !['publish_html', 'share_pet', 'share_drawing'].includes(c.name)).length,
    publish: selected.filter((c) => ['publish_html', 'share_pet', 'share_drawing'].includes(c.name)).length,
  }
})
function scopeSummary(key: 'projectIds' | 'knowledgeBaseIds') {
  const ids = activeToken.value ? activeToken.value[key] : draft.value[key]
  if (ids == null) return '账号当前可访问范围'
  if (!ids.length) return '尚未选择（不能签发）'
  const options = key === 'projectIds' ? resources.value?.projects : resources.value?.knowledgeBases
  return ids
    .map((id) => options?.find((option) => option.id === id)?.name ?? '当前不可访问的资源')
    .join('、')
}
function applyPreset(id: string) {
  if (readonly.value || busy.value) return
  draft.value.permissions = presetPermissions(id, props.capabilities)
  selectedPreset.value = id
  if (id === 'memories') group.value = 'memories'
  if (id === 'drawings') group.value = 'drawings'
  if (id === 'notes') group.value = 'documents'
  if (id === 'projects') group.value = 'tasks'
  if (deviceGrantTypes.includes(id)) group.value = 'vault'
  notice.value = '方案已填入草稿，数据范围保留。请核对后签发。'
}
async function editScope(key: 'projectIds' | 'knowledgeBaseIds') {
  group.value = key === 'projectIds' ? 'projects' : 'knowledge'
  await nextTick()
  scopeSection.value?.scrollIntoView({ block: 'center' })
  scopeSection.value?.querySelector('select')?.focus({ preventScroll: true })
}
const endpoint = `${location.origin}/api/mcp/workspace`
const instruction = computed(() => {
  if (!issued.value) return ''
  const secret = issued.value.secret
  if (draft.value.clientType !== 'CLI') {
    return `请连接 WAO 的 Streamable HTTP MCP。\n地址：${endpoint}\nToken：${secret}\n认证：Authorization: Bearer <Token>\n安全保存令牌，验证 initialize 与 tools/list；只调用实际可见的工具。`
  }
  if (draft.value.permissions.length && draft.value.permissions.every((name) => props.capabilities.some((item) => item.name === name && item.group === 'memories'))) {
    return `运行 wao memories authorize --url ${endpoint}，按提示输入本次令牌。\nToken：${secret}\n读取权限可用 wao memories search --url ${endpoint} 验证。`
  }
  const connection = deviceGrantTypes.find((kind) => (
    draft.value.permissions.length === 1 && draft.value.permissions.includes(`vault_${kind}`)
  ))
  if (connection) {
    const command = `wao --url ${endpoint} connections ${connection}`
    const instance = connection === 'devops' ? '' : connection === 'mysql' ? ' 实例名' : ' 配置名'
    return `运行 ${command} authorize，按提示输入本次令牌。\nToken：${secret}\n再运行 ${command} status${instance} 验证连接。`
  }
  return `运行 wao auth login，按提示输入本次令牌。\nToken：${secret}\n再运行 wao auth status 与 wao tools list 验证连接。`
})
let generation = 0
function tokenPermissions(token: WorkspaceMcpToken) {
  return grantedPermissions(token, props.capabilities)
}
function restoreDraft() {
  issued.value = null
  notice.value = ''
  storageError.value = ''
  error.value = ''
  draft.value = {
    name: '',
    clientType: props.clientType ?? 'MCP',
    permissions: presetPermissions('read', props.capabilities),
    projectIds: null,
    knowledgeBaseIds: null,
  }
  try {
    const raw = localStorage.getItem(key.value)
    if (raw) {
      const saved = JSON.parse(raw) as WorkspaceGrantRequest
      if (
        typeof saved.name === 'string' &&
        ['CLI', 'MCP'].includes(saved.clientType) &&
        Array.isArray(saved.permissions) &&
        (saved.projectIds === null || Array.isArray(saved.projectIds)) &&
        (saved.knowledgeBaseIds === null || Array.isArray(saved.knowledgeBaseIds))
      )
        draft.value = saved
    }
  } catch {
    storageError.value = '无法恢复本机草稿。请保持页面打开，输入仍可使用。'
  }
}
async function loadResources() {
  if (!session.authed) return
  const ticket = ++generation
  resourcesLoading.value = true
  resourcesError.value = ''
  try {
    const value = await fetchWorkspaceResources()
    if (ticket === generation) resources.value = value
  } catch (cause) {
    if (ticket === generation) resourcesError.value = message(cause, '读取可选范围失败')
  } finally {
    if (ticket === generation) resourcesLoading.value = false
  }
}
function message(cause: unknown, fallback: string) {
  return cause instanceof Error ? cause.message : fallback
}
function togglePermission(name: string, checked: boolean) {
  if (readonly.value) return
  if (checked && draft.value.clientType !== 'CLI' && props.capabilities.some((c) => c.name === name && c.group === 'vault')) return
  selectedPreset.value = ''
  draft.value.permissions = checked
    ? [...new Set([...draft.value.permissions, name])]
    : draft.value.permissions.filter((p) => p !== name)
}
function toggleResource(id: string, checked: boolean) {
  if (readonly.value) return
  const ids = draft.value[scopeKey.value] ?? []
  draft.value[scopeKey.value] = checked
    ? [...new Set([...ids, id])]
    : ids.filter((value) => value !== id)
}
function changeScope(value: string) {
  if (!readonly.value) draft.value[scopeKey.value] = value === 'all' ? null : []
}
function migrate() {
  if (!props.token) return
  draft.value = {
    name: `${props.token.name} · 新授权`.slice(0, 80),
    clientType: props.token.clientType ?? 'MCP',
    permissions: tokenPermissions(props.token),
    projectIds: props.token.projectIds ?? null,
    knowledgeBaseIds: props.token.knowledgeBaseIds ?? null,
  }
  emit('newDraft')
}
async function create() {
  if (busy.value || readonly.value) return
  error.value = ''
  notice.value = ''
  if (!draft.value.name.trim() || !draft.value.permissions.length) {
    error.value = '请填写连接名称，并至少选择一项操作。'
    return
  }
  if (draft.value.projectIds?.length === 0 || draft.value.knowledgeBaseIds?.length === 0) {
    error.value = '指定范围时，请至少选择一个对应资源。'
    return
  }
  if (draft.value.permissions.some((p) => !props.capabilities.some((c) => c.name === p))) {
    error.value = '草稿包含当前目录未提供的操作，请核对后重新选择。'
    return
  }
  if (draft.value.clientType !== 'CLI' && props.capabilities.some((c) => c.group === 'vault' && draft.value.permissions.includes(c.name))) {
    error.value = '密码本操作需要 CLI 连接，请切换客户端类型或取消密码本操作。'
    return
  }
  busy.value = true
  try {
    issued.value = await createGranularWorkspaceToken({
      ...draft.value,
      name: draft.value.name.trim(),
    })
    notice.value = '连接已签发。完整令牌仅本次显示，请在离开前安全保存。'
    emit('changed')
  } catch (cause) {
    error.value = message(cause, '签发失败，请重试；草稿已保留')
  } finally {
    busy.value = false
  }
}
async function copy(value: string) {
  try {
    await navigator.clipboard.writeText(value)
    notice.value = '已复制，请安全保存。'
  } catch {
    error.value = '复制失败，请手动选择下方内容复制。'
  }
}
async function revoke() {
  if (!props.token || busy.value) return
  busy.value = true
  error.value = ''
  try {
    await revokeWorkspaceMcpToken(props.token.id)
    confirmRevoke.value = false
    notice.value = '连接已吊销。'
    emit('changed')
  } catch (cause) {
    error.value = message(cause, '吊销失败，请重试')
  } finally {
    busy.value = false
  }
}
watch(
  () => session.userId,
  () => {
    restoreDraft()
    resources.value = null
    void loadResources()
  },
  { immediate: true },
)
watch(
  () => props.capabilities,
  (caps) => {
    try {
      if (!draft.value.permissions.length && !localStorage.getItem(key.value))
        draft.value.permissions = presetPermissions('read', caps)
    } catch {
      storageError.value = '本机草稿存储不可用，请保持页面打开。'
    }
  },
  { immediate: true },
)
watch(
  groupCapabilities,
  (caps) => {
    if (!caps.some((c) => c.name === operation.value)) operation.value = caps[0]?.name ?? ''
  },
  { immediate: true },
)
watch(
  () => props.token?.id,
  () => {
    issued.value = null
    confirmRevoke.value = false
    error.value = ''
  },
)
watch(
  draft,
  (value) => {
    if (!session.userId) return
    try {
      localStorage.setItem(key.value, JSON.stringify(value))
      storageError.value = ''
    } catch {
      storageError.value = '草稿尚未保存到本机，请保持页面打开。'
    }
  },
  { deep: true, flush: 'sync' },
)
function onWindowKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && confirmRevoke.value && !busy.value) {
    confirmRevoke.value = false
  }
}
onMounted(() => {
  window.addEventListener('keydown', onWindowKeydown)
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onWindowKeydown)
  generation++
  issued.value = null
})
</script>

<template>
  <section class="connection-panel">
    <div class="cap-detail-heading">
      <CompanionAvatar :identity="companionIdentity" :size="48" />
      <div>
        <small v-if="token">{{
          token.permissionMode === 'granular' ? '逐项授权连接' : '旧版整体授权'
        }}</small>
        <h2>{{ viewName }}</h2>
      </div>
    </div>
    <template v-if="token">
      <dl class="cap-facts">
        <dt>类型</dt>
        <dd>{{ token.clientType ?? 'CLI / MCP（历史未标记）' }}</dd>
        <dt>创建于</dt>
        <dd>{{ token.createdAt }}</dd>
        <dt>最后使用</dt>
        <dd>{{ token.lastUsedAt ?? '尚未使用' }}</dd>
        <dt>令牌摘要</dt>
        <dd>{{ token.tokenPrefix }}••••</dd>
      </dl>
      <p v-if="token.permissionMode !== 'granular'" class="cap-info">
        原连接沿用整体{{ token.canWrite ? '读写' : '只读' }}授权，HTML 发布{{
          token.canPublishHostedPage ? '已授权' : '未授权'
        }}。修改权限需创建新连接，迁移客户端后再吊销旧连接。
      </p>
    </template>
    <div v-else class="cap-form-grid">
      <label class="cap-field"
        >连接名称<input
          v-model="draft.name"
          maxlength="80"
          placeholder="例如：我的 Codex"
          :disabled="readonly || busy" /></label
      ><label class="cap-field"
        >客户端类型<select v-model="draft.clientType" :disabled="readonly || busy">
          <option>CLI</option>
          <option>MCP</option>
        </select></label
      >
    </div>
    <ConnectionSetup
      v-if="activeToken"
      :key="activeToken.id"
      :token="activeToken"
      :client-type="draft.clientType"
      @refreshed="
        (value) => {
          if (issued) issued.token = value
          emit('changed')
        }
      "
    />
    <div v-if="!readonly" class="cap-presets" aria-label="快捷授权方案">
      <span class="cap-muted">快捷方案</span>
      <div class="cap-actions">
        <button
          v-for="preset in availablePresets"
          :key="preset.id"
          type="button"
          class="cap-button"
          :aria-pressed="selectedPreset === preset.id"
          :title="preset.description"
          :disabled="busy || !capabilities.length"
          @click="applyPreset(preset.id)"
        >
          {{ preset.title }}
        </button>
      </div>
      <p v-if="selectedPreset" class="cap-muted">
        {{ grantPresets.find((p) => p.id === selectedPreset)?.description }}
      </p>
    </div>
    <section class="cap-grant-summary" aria-label="授权汇总">
      <div class="cap-summary-counts">
        <strong>读取 {{ summary.read }}</strong
        ><strong>写入 {{ summary.write }}</strong
        ><strong>公开发布 {{ summary.publish }}</strong>
      </div>
      <p :title="scopeSummary('projectIds')">
        项目：{{ scopeSummary('projectIds') }}
        <button
          v-if="!readonly"
          type="button"
          class="cap-scope-shortcut"
          @click="editScope('projectIds')"
        >
          调整项目范围
        </button>
      </p>
      <p :title="scopeSummary('knowledgeBaseIds')">
        知识库：{{ scopeSummary('knowledgeBaseIds') }}
        <button
          v-if="!readonly"
          type="button"
          class="cap-scope-shortcut"
          @click="editScope('knowledgeBaseIds')"
        >
          调整知识库范围
        </button>
      </p>
      <div v-if="!readonly" class="cap-actions">
        <button
          type="button"
          class="cap-button primary"
          :disabled="busy || !capabilities.length"
          @click="create"
        >
          {{ busy ? '签发中…' : '生成连接指令' }}
        </button>
        <small v-if="storageError" class="cap-muted">草稿未保存</small>
      </div>
      <p v-if="error" role="alert" class="cap-error">{{ error }}</p>
    </section>
    <div class="cap-section-heading">
      <h3>已选 {{ permissions.length }} / {{ capabilities.length }} 项操作</h3>
      <div class="cap-view-modes" aria-label="权限查看方式">
        <button
          v-for="view in [
            { id: 'groups', name: '按功能' },
            { id: 'direct', name: '单项' },
            { id: 'matrix', name: '表格' },
          ]"
          :key="view.id"
          type="button"
          :class="{ active: mode === view.id }"
          :aria-pressed="mode === view.id"
          @click="mode = view.id"
        >
          {{ view.name }}
        </button>
      </div>
    </div>
    <div class="cap-group-picker">
      <button
        v-for="(name, id) in groupNames"
        :key="id"
        type="button"
        :class="{ active: group === id }"
        :aria-pressed="group === id"
        @click="group = id"
      >
        {{ name }} <small>{{ capabilities.filter((c) => c.group === id).length }}</small>
      </button>
    </div>
    <p v-if="group === 'vault' && !readonly && draft.clientType !== 'CLI'" class="cap-muted">
      选择 CLI 客户端类型后可授权密码本操作。
    </p>
    <label v-if="mode === 'direct'" class="cap-field"
      >选择单项能力<select v-model="operation">
        <option v-for="item in groupCapabilities" :key="item.name" :value="item.name">
          {{ item.title }}
        </option>
      </select></label
    >
    <table v-if="mode === 'matrix'" class="cap-permission-table">
      <thead>
        <tr>
          <th>操作</th>
          <th>CLI / MCP</th>
          <th>授权</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="item in groupCapabilities" :key="item.name">
          <td>{{ item.title }}</td>
          <td>
            <code>{{ item.cli }}</code
            ><small>{{ item.mcp ?? '仅 CLI' }}</small>
          </td>
          <td>
            <input
              type="checkbox"
              :aria-label="`允许${item.title}`"
              :checked="permissions.includes(item.name)"
              :disabled="readonly || busy || (group === 'vault' && draft.clientType !== 'CLI' && !permissions.includes(item.name))"
              @change="togglePermission(item.name, ($event.target as HTMLInputElement).checked)"
            />
          </td>
        </tr>
      </tbody>
    </table>
    <div v-else>
      <article v-for="item in visibleCapabilities" :key="item.name" class="cap-permission">
        <label
          ><input
            type="checkbox"
            :checked="permissions.includes(item.name)"
            :disabled="readonly || busy || (group === 'vault' && draft.clientType !== 'CLI' && !permissions.includes(item.name))"
            :aria-label="`允许${item.title}`"
            @change="togglePermission(item.name, ($event.target as HTMLInputElement).checked)"
          /><strong>{{ item.title }}</strong
          ><span class="cap-badge">{{
            item.readOnly ? '读取' : ['publish_html', 'share_pet'].includes(item.name) ? '公开发布' : '写入'
          }}</span></label
        >
        <p>{{ item.description }}</p>
        <details>
          <summary>CLI 与 MCP 对应能力</summary>
          <dl class="cap-command-pair">
            <dt>CLI</dt>
            <dd>
              <code>{{ item.cli }}</code>
            </dd>
            <dt>MCP</dt>
            <dd>
              <code>{{ item.mcp ?? '尚未开放' }}</code>
            </dd>
          </dl>
        </details>
      </article>
    </div>
    <div v-if="!['pages', 'pets', 'vault', 'ai', 'memories'].includes(group)" ref="scopeSection" class="cap-resource-scope">
      <h3>数据范围 · {{ scopeLabel }}</h3>
      <p v-if="resourcesLoading" aria-busy="true"></p>
      <div v-if="resourcesError" class="cap-error" role="alert">
        {{ resourcesError }} <button type="button" @click="loadResources">重新读取</button>
      </div>
      <label class="cap-field"
        >可访问范围<select
          :value="scopeIds === null ? 'all' : 'specific'"
          :disabled="readonly || busy || resourcesLoading || !!resourcesError"
          @change="changeScope(($event.target as HTMLSelectElement).value)"
        >
          <option value="all">沿用账号当前可访问范围</option>
          <option value="specific">仅指定{{ scopeLabel }}</option>
        </select></label
      >
      <div v-if="scopeIds !== null" class="cap-scope-list">
        <label v-for="resource in scopeOptions" :key="resource.id"
          ><input
            type="checkbox"
            :checked="scopeIds.includes(resource.id)"
            :disabled="readonly || busy"
            @change="toggleResource(resource.id, ($event.target as HTMLInputElement).checked)"
          />{{ resource.name }}</label
        >
        <p v-if="!scopeOptions.length && resources" class="cap-muted">
          没有可选择的{{ scopeLabel }}。
        </p>
        <p
          v-for="id in resources && !resourcesLoading && !resourcesError
            ? scopeIds.filter((id) => !scopeOptions.some((o) => o.id === id))
            : []"
          :key="id"
          class="cap-muted"
        >
          {{ id }} · 当前不可访问，签发前请核对。
        </p>
      </div>
    </div>
    <p v-else-if="group === 'pets'" class="cap-info">仅管理个人宠物，公开分享需单独授权。</p>
    <p v-else-if="group === 'memories'" class="cap-info">仅访问本人 Agent 记忆，与工作区项目授权分开。</p>
    <p v-else-if="group === 'ai'" class="cap-info">仅用于通过 CLI 上报本机额度快照。</p>
    <p v-else-if="group === 'pages'" class="cap-info">HTML 发布会生成公开页面，不含已有页面管理权限。</p>
    <p v-if="storageError" class="cap-error" role="alert">{{ storageError }}</p>
    <div v-if="issued" class="cap-issued">
      <h3>完整令牌仅本次显示</h3>
      <p class="cap-muted">页面离开后不能再次读取明文。令牌不会保存在草稿中。</p>
      <textarea :value="instruction" readonly aria-label="连接指令" />
      <div class="cap-actions">
        <button type="button" class="cap-button" @click="copy(issued.secret)">
          复制令牌</button
        ><button type="button" class="cap-button" @click="copy(instruction)">复制连接指令</button
        ><button type="button" class="cap-button" @click="issued = null">清除本次明文</button>
      </div>
    </div>
    <div class="cap-actions" v-else-if="token">
      <button type="button" class="cap-button" @click="migrate">复制为新授权草稿</button
      ><button
        type="button"
        class="cap-button danger"
        :disabled="busy"
        @click="confirmRevoke = true"
      >
        吊销连接
      </button>
    </div>
    <div v-if="confirmRevoke" class="cap-revoke-confirm">
      <p>吊销“{{ token?.name }}”后，该设备立即失去 WAO 访问权限。</p>
      <div class="cap-actions">
        <button type="button" class="cap-button danger" :disabled="busy" @click="revoke">
          {{ busy ? '吊销中…' : '确认吊销' }}</button
        ><button type="button" class="cap-button" :disabled="busy" @click="confirmRevoke = false">
          取消
        </button>
      </div>
    </div>
    <p v-if="notice" role="status" class="cap-notice">{{ notice }}</p>
  </section>
</template>

<style scoped>
.connection-panel {
  min-width: 0;
}
.cap-presets {
  margin: 18px 0;
}
.cap-grant-summary {
  position: sticky;
  top: 0;
  z-index: 3;
  padding: 12px;
  background: var(--wao-bg-sub);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  box-shadow: none;
}
.cap-summary-counts {
  display: flex;
  gap: 18px;
  flex-wrap: wrap;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-2);
}
.cap-scope-shortcut {
  border: 0;
  background: none;
  color: var(--wao-text-2);
  cursor: pointer;
  font: inherit;
  margin-left: 8px;
  padding: 2px;
  text-decoration: underline;
}
.cap-grant-summary p {
  font-size: var(--wao-font-caption);
  margin: 6px 0;
  overflow-wrap: anywhere;
}
@media (max-width: 650px) {
  .cap-grant-summary {
    position: static;
  }
}
.cap-permission {
  padding: 11px 0;
  border-bottom: 1px solid var(--wao-divider);
}
.cap-permission:last-child {
  border-bottom: 0;
}
.cap-permission > label {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  font-size: var(--wao-font-help);
}
.cap-permission .cap-badge {
  margin-left: auto;
}
.cap-permission p {
  margin: 5px 0 0 24px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.cap-permission details {
  margin: 8px 0 0 24px;
  font-size: var(--wao-font-caption);
}
.cap-permission summary {
  color: var(--wao-text-2);
  cursor: pointer;
}
.cap-command-pair {
  display: grid;
  grid-template-columns: 34px minmax(0, 1fr);
  gap: 7px;
  margin: 10px 0;
}
.cap-command-pair dd {
  margin: 0;
}
.cap-permission-table {
  table-layout: fixed;
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}
.cap-permission-table th,
.cap-permission-table td {
  text-align: left;
  padding: 10px 5px;
  border-bottom: 1px solid var(--wao-line);
  vertical-align: top;
  overflow-wrap: anywhere;
}
.cap-permission-table th:last-child {
  width: 44px;
}
.cap-permission-table td small {
  display: block;
  overflow-wrap: anywhere;
  color: var(--wao-text-3);
}
.cap-resource-scope {
  margin-top: 18px;
  border-top: 1px solid var(--wao-line);
  padding-top: 15px;
}
.cap-scope-list {
  display: flex;
  flex-wrap: wrap;
  gap: 10px 18px;
  margin-top: 12px;
}
.cap-scope-list label {
  display: flex;
  gap: 7px;
  align-items: start;
  font-size: 12px;
  overflow-wrap: anywhere;
}
.cap-issued {
  margin-top: 18px;
  padding: 15px;
  background: var(--wao-success-bg);
  border: 1px solid var(--wao-success-line);
  border-radius: 11px;
}
.cap-issued textarea {
  width: 100%;
  min-height: 180px;
  resize: vertical;
  padding: 10px;
  margin-top: 10px;
  border: 1px solid var(--wao-line-control);
  border-radius: 8px;
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font:
    12px/1.7 ui-monospace,
    monospace;
  box-sizing: border-box;
}
.cap-revoke-confirm {
  margin-top: 15px;
  padding: 12px;
  border-radius: 9px;
  background: var(--wao-danger-bg);
  font-size: 12px;
}
input[type='checkbox'] {
  accent-color: var(--wao-text-2);
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  margin: 2px 0;
}
.cap-notice {
  font-size: 12px;
  color: var(--wao-success-strong);
  margin-top: 12px;
}
</style>
