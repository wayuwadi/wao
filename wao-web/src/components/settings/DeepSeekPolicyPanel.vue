<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import {
  fetchDeepSeekPolicy,
  saveDeepSeekPolicy,
  type DeepSeekPolicy,
  type DeepSeekPolicySnapshot,
} from '@/api/deepSeekPolicy'
import AiSettingsToggleRow from '@/components/ui/AiSettingsToggleRow.vue'
import AiSettingsSaveStatus from '@/components/ui/AiSettingsSaveStatus.vue'
import WaoButton from '@/components/ui/WaoButton.vue'

const props = defineProps<{ owner: string }>()
const emit = defineEmits<{ dirty: [value: boolean] }>()
// The parent remounts this form on account changes. Pending responses belong to the original owner.
const draftKey = 'wao:deepseek-policy-draft:' + props.owner
const snapshot = ref<DeepSeekPolicySnapshot | null>(null)
const form = ref<DeepSeekPolicy | null>(null)
const loading = ref(false)
const saving = ref(false)
const error = ref('')
const saved = ref(false)
const failedAction = ref<'load' | 'save'>('load')
const features = [
  {
    key: 'lookupEnabled',
    purpose: 'LOOKUP',
    label: '查词翻译',
    detail: '查新词、划词翻译和语言追问',
    icon: 'ri-translate-2',
  },
  {
    key: 'polishEnabled',
    purpose: 'POLISH',
    label: '文本润色',
    detail: '文档、小记、润色工作台和飞书',
    icon: 'ri-quill-pen-line',
  },
  {
    key: 'assistantEnabled',
    purpose: 'ASSISTANT',
    label: '页面与知识库问答',
    detail: '可能发送知识库资料和历史消息',
    icon: 'ri-chat-3-line',
  },
  {
    key: 'tianrenEnabled',
    purpose: 'TIANREN',
    label: '卦象分析',
    detail: '自动或手动触发的卦象解读',
    icon: 'ri-compass-3-line',
  },
  {
    key: 'backgroundEnabled',
    purpose: 'BACKGROUND',
    label: '后台只读分析',
    detail: '点子研究等后台分析任务',
    icon: 'ri-bar-chart-box-line',
  },
] as const
const keys = ['enabled', 'dailyTokenLimit', ...features.map((item) => item.key)] as const
const dirty = computed(
  () =>
    !!form.value &&
    !!snapshot.value &&
    keys.some((k) => form.value![k] !== snapshot.value!.policy[k]),
)
const conflict = computed(
  () => dirty.value && form.value?.revision !== snapshot.value?.policy.revision,
)
const pending = computed(() => saving.value || loading.value)
const valid = computed(
  () =>
    !!form.value &&
    Number.isInteger(form.value.dailyTokenLimit) &&
    form.value.dailyTokenLimit >= 1 &&
    form.value.dailyTokenLimit <= 1_000_000_000,
)
const usage = computed(() => new Map(snapshot.value?.usage.map((row) => [row.purpose, row])))
const used = computed(() => snapshot.value?.usage.reduce((n, row) => n + row.budgetTokens, 0) ?? 0)
const confirmed = computed(
  () => snapshot.value?.usage.reduce((n, row) => n + row.actualTokens, 0) ?? 0,
)
const limit = computed(() => snapshot.value?.policy.dailyTokenLimit ?? 0)
const remaining = computed(() => Math.max(0, limit.value - used.value))
const format = (n: number) => n.toLocaleString('zh-CN')
function describe(policy: DeepSeekPolicy) {
  return [
    policy.enabled ? '总开关已开' : '总开关已关',
    '每日 ' + format(policy.dailyTokenLimit) + ' Token',
    features
      .filter((f) => policy[f.key])
      .map((f) => f.label)
      .join('、') || '所有功能已关闭',
  ].join(' · ')
}
watch(
  [form, dirty],
  () => {
    saved.value = false
    emit('dirty', dirty.value)
    try {
      if (dirty.value) sessionStorage.setItem(draftKey, JSON.stringify(form.value))
      else sessionStorage.removeItem(draftKey)
    } catch {
      /* Storage unavailable. The editor retains the in-memory draft. */
    }
  },
  { deep: true, flush: 'sync' },
)
function restore(current: DeepSeekPolicy) {
  try {
    const draft = JSON.parse(sessionStorage.getItem(draftKey) ?? 'null')
    if (
      draft &&
      Number.isSafeInteger(draft.revision) &&
      keys.every(
        (k) =>
          typeof draft[k] === typeof current[k] || (k === 'dailyTokenLimit' && draft[k] === ''),
      ) &&
      keys.some((k) => draft[k] !== current[k])
    )
      return draft as DeepSeekPolicy
  } catch {
    /* Ignore damaged drafts. */
  }
  return { ...current }
}
async function load() {
  if (loading.value) return
  loading.value = true
  error.value = ''
  try {
    const result = await fetchDeepSeekPolicy()
    if (
      !Number.isSafeInteger(result.policy.revision) ||
      typeof result.policy.lookupEnabled !== 'boolean'
    )
      throw new Error('服务端正在更新额度管理，请稍后重试')
    const local = form.value && dirty.value ? form.value : null
    snapshot.value = result
    if (!form.value) form.value = restore(result.policy)
    else if (!local || !dirty.value) form.value = { ...result.policy }
  } catch (e) {
    error.value = e instanceof Error ? e.message : '用量读取失败'
    failedAction.value = 'load'
  } finally {
    loading.value = false
  }
}
function resolve(keep: boolean) {
  if (!snapshot.value || !form.value) return
  form.value = keep
    ? { ...form.value, revision: snapshot.value.policy.revision }
    : { ...snapshot.value.policy }
  error.value = ''
}
async function save() {
  if (!form.value || !valid.value || !dirty.value || pending.value || conflict.value) return
  saving.value = true
  error.value = ''
  try {
    const result = await saveDeepSeekPolicy({ ...form.value })
    snapshot.value = result
    form.value = { ...result.policy }
    saved.value = true
  } catch (e) {
    if ((e as { status?: number })?.status === 409) await load()
    else {
      error.value = e instanceof Error ? e.message : '保存失败'
      failedAction.value = 'save'
    }
  } finally {
    saving.value = false
  }
}
onMounted(load)
</script>

<template>
  <section class="deepseek-policy" aria-label="付费 AI 使用范围与预算">
    <div v-if="error" role="alert" class="notice">
      {{ error }}
      <WaoButton :disabled="pending" @click="failedAction === 'load' ? load() : save()">{{
        failedAction === 'load' ? '重新读取' : '重试保存'
      }}</WaoButton>
    </div>
    <p v-if="!snapshot && loading" role="status">正在读取额度…</p>
    <form v-if="form && snapshot" @submit.prevent="save">
      <div v-if="conflict" role="alert" class="notice">
        <strong>其他管理员已更新设置，草稿已保留</strong>
        <p>当前生效 · {{ describe(snapshot.policy) }}</p>
        <WaoButton @click="resolve(false)">使用最新设置</WaoButton>
        <WaoButton @click="resolve(true)">保留草稿，重新核对</WaoButton>
      </div>
      <div class="overview">
        <section class="balance">
          <header class="policy-heading">
            <h2>今日额度</h2>
            <WaoButton variant="ghost" :loading="loading" :disabled="saving" @click="load"
              ><i v-if="!loading" class="ri-refresh-line" />刷新用量</WaoButton
            >
          </header>
          <div class="amount">
            <b>{{ format(used) }}</b
            ><span>/ {{ format(limit) }} Token</span>
          </div>
          <progress
            :class="{ exhausted: !remaining }"
            :value="Math.min(used, limit)"
            :max="limit"
            aria-label="今日预算占用"
          />
          <div class="metrics">
            <span>已确认 {{ format(confirmed) }}</span
            ><strong :class="{ depleted: !remaining }">{{
              remaining ? '剩余 ' + format(remaining) : '额度已用完'
            }}</strong>
          </div>
          <p>{{ snapshot.day }} · 北京时间次日 00:00 重置</p>
        </section>
        <section class="controls">
          <AiSettingsToggleRow
            v-model="form.enabled"
            title="付费 AI 总开关"
            description="DeepSeek 和醒市网关共享额度"
            icon="ri-flashlight-line"
            control-label="付费 AI 总开关"
            :disabled="pending"
          />
          <label for="ai-budget">每日上限（Token）</label>
          <input
            id="ai-budget"
            v-model.number="form.dailyTokenLimit"
            type="number"
            min="1"
            max="1000000000"
            step="1"
            required
            :disabled="pending"
          />
          <p v-if="!valid" class="depleted">请输入 1 到 10 亿之间的整数</p>
          <p v-else-if="form.dailyTokenLimit <= used" class="depleted">
            按此上限，今天将无法继续调用
          </p>
        </section>
      </div>
      <section class="permissions">
        <header>
          <h2>功能权限</h2>
          <span>{{ form.enabled ? '全工作区生效' : '总开关关闭时，暂停所有付费调用' }}</span>
        </header>
        <div class="head columns" aria-hidden="true">
          <span>功能</span><span>调用次数</span><span>已确认 Token</span><span>占用 Token</span
          ><span>允许</span>
        </div>
        <AiSettingsToggleRow
          v-for="feature in features"
          :key="feature.key"
          v-model="form[feature.key]"
          class="columns"
          :class="{ paused: !form.enabled }"
          :title="feature.label"
          :description="feature.detail"
          :icon="feature.icon"
          :control-label="feature.label"
          :disabled="pending"
        >
          <span class="metrics-mobile"
            ><span class="metric"
              ><small>调用 </small>{{ format(usage.get(feature.purpose)?.requestCount ?? 0)
              }}<small> 次</small></span
            >
            <span class="metric"
              ><small>已确认 </small
              >{{ format(usage.get(feature.purpose)?.actualTokens ?? 0) }}</span
            >
            <span class="metric"
              ><small>占用 </small>{{ format(usage.get(feature.purpose)?.budgetTokens ?? 0) }}</span
            >
          </span>
        </AiSettingsToggleRow>
        <details>
          <summary>为什么占用量和已确认用量不同？</summary>
          <p>发送前预留额度，返回后按实际消耗结算；重复查词不调用模型。</p>
        </details>
      </section>
      <footer>
        <AiSettingsSaveStatus
          :text="
            pending
              ? saving
                ? '正在保存'
                : '正在刷新'
              : error
                ? '操作失败'
                : dirty
                  ? '有未保存的修改'
                  : saved
                    ? '已保存'
                    : '设置已生效'
          "
          :dirty="dirty"
          :loading="loading"
          :saving="saving"
          :error="!!error || conflict"
          hint=""
        />
        <WaoButton
          v-if="dirty && !conflict"
          class="policy-neutral-btn"
          variant="ghost"
          :disabled="pending"
          @click="resolve(false)"
          >撤销修改</WaoButton
        >
        <WaoButton
          type="submit"
          variant="primary"
          :loading="saving"
          :disabled="!dirty || !valid || conflict || pending"
          >保存额度设置</WaoButton
        >
      </footer>
    </form>
  </section>
</template>

<style scoped>
.deepseek-policy {
  container-type: inline-size;
  color: var(--wao-text);
  font-size: var(--wao-font-body);
  font-variant-numeric: tabular-nums;
}
h2,
p {
  margin: 0;
}
h2 {
  font-size: var(--wao-font-section);
  font-weight: 600;
}
p,
header span,
.metrics,
details {
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
  line-height: 1.6;
}
form {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 16px;
}
.overview,
.permissions {
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
}
.overview {
  display: grid;
  grid-template-columns: 1.2fr 1fr;
  align-items: center;
  padding: 18px 22px;
  gap: 24px;
}
header,
.metrics,
footer,
.amount {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.policy-heading button {
  padding: 0 4px;
  min-height: 28px;
  font-size: var(--wao-font-help);
  color: var(--wao-text-2);
}
.policy-neutral-btn {
  color: var(--wao-text-2);
}
.amount {
  justify-content: flex-start;
  align-items: baseline;
  margin: 10px 0;
  color: var(--wao-text-3);
}
.amount b {
  font-size: var(--wao-font-title);
  line-height: 1.2;
  color: var(--wao-text);
}
progress {
  display: block;
  appearance: none;
  width: 100%;
  height: 7px;
  border: 0;
  border-radius: var(--wao-radius-nav);
  overflow: hidden;
  background: var(--wao-bg-sub-2);
  --fill: var(--wao-text-2);
}
progress::-webkit-progress-bar {
  background: var(--wao-bg-sub-2);
}
progress::-webkit-progress-value {
  background: var(--fill);
  border-radius: var(--wao-radius-nav);
}
progress::-moz-progress-bar {
  background: var(--fill);
}
progress.exhausted {
  --fill: var(--wao-warning-strong);
}
.metrics {
  margin: 9px 0 3px;
}
.metrics strong {
  color: var(--wao-text);
  font-weight: 600;
}
.depleted,
.metrics .depleted {
  color: var(--wao-warning-strong);
}
.controls {
  border-left: 1px solid var(--wao-divider);
  padding-left: 24px;
}
.controls :deep(.ai-auto-row) {
  padding: 0 0 12px;
  border: none;
}
.controls label[for] {
  display: block;
  font-size: var(--wao-font-help);
  margin-bottom: 5px;
}
input[type='number'] {
  box-sizing: border-box;
  width: 100%;
  height: 40px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font: inherit;
  border: 1px solid var(--wao-line-control);
  padding: 0 12px;
}
input[type='number']:focus-visible {
  outline: 2px solid var(--wao-primary);
}
.permissions {
  padding: 0 20px;
}
.permissions header {
  padding: 16px 0 12px;
}
.columns {
  display: grid;
  grid-template-columns: 34px minmax(180px, 1fr) repeat(3, minmax(92px, 14%)) 40px;
  column-gap: 12px;
  align-items: center;
}
.head {
  padding: 8px 0;
  background: var(--wao-bg-sub);
  margin-inline: -10px;
  padding-inline: 10px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.head span:first-child {
  grid-column: 1/3;
}
.head span:last-child {
  text-align: center;
}
.head span:not(:first-child, :last-child),
.metric {
  text-align: right;
}
.columns.ai-auto-row {
  padding: 12px 0;
}
.columns :deep(.auto-toggle) {
  margin: 0 auto;
}
.columns :deep(.auto-description strong) {
  font-size: var(--wao-font-body);
}
.deepseek-policy :deep(.auto-icon) {
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
}
.deepseek-policy :deep(.wao-switch-input:checked + .wao-switch-track) {
  background: var(--wao-text-2);
}
.deepseek-policy :deep(.wao-switch-input:checked + .wao-switch-track::after) {
  background: var(--wao-bg-card);
}
.paused :deep(.switch-track),
.paused :deep(.wao-switch-track) {
  opacity: 0.55;
}
.metric {
  font-size: var(--wao-font-help);
}
.metric small {
  display: none;
  font: inherit;
}
.metrics-mobile {
  display: contents;
}
details {
  padding: 12px 0;
}
summary {
  cursor: pointer;
}
details p {
  margin-top: 6px;
}
footer {
  position: sticky;
  bottom: 0;
  background: var(--wao-bg-card);
  padding: 12px 0;
  border-top: 1px solid var(--wao-line);
  z-index: 1;
}
footer :deep(.footer-status) {
  margin-right: auto;
}
.notice {
  padding: 14px;
  background: var(--wao-warning-bg);
  border: 1px solid var(--wao-warning-line);
  border-radius: var(--wao-radius-nav);
  color: var(--wao-warning-strong);
  margin-bottom: 12px;
}
.notice p {
  margin: 6px 0;
}
.notice button {
  margin: 4px;
}
@container (max-width:740px) {
  .head {
    display: none;
  }
  .columns.ai-auto-row {
    grid-template-columns: 34px minmax(0, 1fr) 36px;
    row-gap: 5px;
  }
  .columns :deep(.auto-toggle) {
    grid-row: 1;
    grid-column: 3;
  }
  .columns :deep(.auto-description) {
    grid-row: 1;
    grid-column: 2;
  }
  .columns :deep(.auto-icon) {
    grid-row: 1;
    grid-column: 1;
  }
  .metric {
    text-align: left;
    font-size: var(--wao-font-caption);
    color: var(--wao-text-3);
  }
  .metric small {
    display: inline;
  }
  .metrics-mobile {
    grid-column: 2/4;
    display: flex;
    flex-wrap: wrap;
    gap: 2px 14px;
  }
  .permissions header {
    border-bottom: 1px solid var(--wao-divider);
  }
}
@container (max-width:620px) {
  .overview {
    grid-template-columns: 1fr;
    gap: 14px;
    padding: 14px;
  }
  .controls {
    padding: 14px 0 0;
    border-left: none;
    border-top: 1px solid var(--wao-divider);
  }
  .permissions {
    padding: 0 14px;
  }
  footer {
    gap: 4px;
  }
  footer button {
    padding: 7px 10px;
    font-size: var(--wao-font-help);
  }
  footer :deep(.save-hint) {
    display: none;
  }
}
</style>
