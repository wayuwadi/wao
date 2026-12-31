<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { fetchFeishuApiUsage, type FeishuApiUsage } from '@/api/system'

const rows = ref<FeishuApiUsage[]>([])
const loading = ref(false)
const error = ref('')
const total = computed(() => rows.value.reduce((sum, row) => sum + row.requests, 0))
const since = computed(() =>
  rows.value.map((row) => row.firstObservedAt).sort()[0]?.slice(0, 19).replace('T', ' '),
)

async function refresh() {
  if (loading.value) return
  loading.value = true
  error.value = ''
  try {
    rows.value = await fetchFeishuApiUsage()
  } catch (e) {
    error.value = e instanceof Error ? e.message : '读取失败，请重试'
  } finally {
    loading.value = false
  }
}

onMounted(refresh)
</script>

<template>
  <section class="usage" aria-label="飞书 API 调用统计">
    <div class="usage-head">
      <strong class="usage-title">飞书 API 调用统计</strong>
      <button type="button" class="usage-refresh" :disabled="loading" @click="refresh">
        {{ loading ? '读取中…' : '刷新统计' }}
      </button>
    </div>

    <p class="usage-summary">
      <span>本月 WAO 群聊客户端 · 双节点汇总 · </span>
      <strong class="usage-count">{{ total.toLocaleString() }} 次出站尝试</strong>
      <span>（含失败）</span>
      <span v-if="since" class="usage-since"> · 起点 {{ since }}</span>
      <span v-if="!loading && !error && !rows.length" class="usage-empty">
        · 尚无已记录请求；后台产生真实调用后再刷新。
      </span>
    </p>

    <p v-if="error" class="usage-error" role="alert">
      <span>{{ error }}</span>
      <button type="button" class="usage-retry" :disabled="loading" @click="refresh">重试</button>
    </p>
    <p v-else-if="loading" class="usage-busy" aria-busy="true" />

    <div v-if="rows.length" class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>接口（按调用量降序）</th>
            <th>次数</th>
            <th>占比</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in rows" :key="row.endpoint">
            <td>{{ row.endpoint }}</td>
            <td>{{ row.requests.toLocaleString() }}</td>
            <td>{{ total ? ((row.requests / total) * 100).toFixed(1) : '0.0' }}%</td>
          </tr>
        </tbody>
      </table>
    </div>

    <details class="usage-notes">
      <summary>统计口径说明</summary>
      <div class="usage-notes-body">
        <p>
          只统计本功能上线后的真实请求，不含飞书登录、Webhook 和其他应用；不能替代飞书租户账单或还原此前调用量。刷新此表不调用飞书。
        </p>
        <p>
          聊天记录同步已停用；快速收集会在收到消息时即时处理，并每 10 分钟自动检查一次近期消息。请求异常时会自动暂缓重试，若本月额度用尽则暂停定时检查至下月。
        </p>
        <p>
          请求次数不等于额度消耗：HTTP 4xx/5xx、认证接口及自定义机器人 Webhook 不计入月额度。月额度由飞书租户统一管理，换应用不能增加总额度；额度不足请联系管理员核对官方用量与升级方案。
        </p>
      </div>
    </details>
  </section>
</template>

<style scoped>
.usage {
  margin: 12px 20px;
  padding: 12px 14px;
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-sub);
  color: var(--wao-text);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.usage-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.usage-title {
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
}

.usage-refresh,
.usage-retry {
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  padding: 4px 10px;
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font: inherit;
  font-size: var(--wao-font-caption);
  cursor: pointer;
}

.usage-refresh:hover:not(:disabled),
.usage-retry:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.usage-refresh:focus-visible,
.usage-retry:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}

.usage-refresh:disabled,
.usage-retry:disabled {
  opacity: 0.5;
  cursor: wait;
}

.usage-summary {
  margin: 0;
  font-size: var(--wao-font-caption);
  line-height: 1.55;
  color: var(--wao-text-2);
}

.usage-count {
  color: var(--wao-text);
  font-weight: var(--wao-weight-heading);
}

.usage-since,
.usage-empty {
  color: var(--wao-text-3);
}

.usage-error {
  margin: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: var(--wao-font-caption);
  color: var(--wao-danger-strong);
}

.usage-busy {
  margin: 0;
  min-height: 2px;
}

.table-wrap {
  overflow-x: auto;
  border-top: 1px solid var(--wao-divider);
  padding-top: 4px;
}

table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--wao-font-caption);
  color: var(--wao-text);
}

th,
td {
  padding: 6px 6px;
  text-align: left;
  border-bottom: 1px solid var(--wao-divider);
}

th {
  color: var(--wao-text-2);
  font-weight: var(--wao-weight-heading);
}

tbody tr:last-child td {
  border-bottom: 0;
}

td:first-child {
  overflow-wrap: anywhere;
  min-width: 160px;
}

th:not(:first-child),
td:not(:first-child) {
  white-space: nowrap;
  text-align: right;
}

.usage-notes {
  border-top: 1px solid var(--wao-divider);
  padding-top: 8px;
}

.usage-notes summary {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  list-style: none;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-2);
  cursor: pointer;
  user-select: none;
}

.usage-notes summary::-webkit-details-marker {
  display: none;
}

.usage-notes summary::before {
  content: '▸';
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  transition: transform 0.14s ease;
}

.usage-notes[open] summary::before {
  transform: rotate(90deg);
}

.usage-notes summary:hover {
  color: var(--wao-text);
}

.usage-notes summary:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
  border-radius: var(--wao-radius-checkbox);
}

.usage-notes-body {
  margin-top: 6px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.usage-notes-body p {
  margin: 0;
  font-size: var(--wao-font-caption);
  line-height: 1.55;
  color: var(--wao-text-2);
}
</style>
