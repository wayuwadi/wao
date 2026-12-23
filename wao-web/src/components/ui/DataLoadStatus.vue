<script setup lang="ts">
import { computed } from 'vue'
import type { DataDomain, DataLoadState } from '@/stores/data'
import { DATA_DOMAIN_LABELS } from '@/utils/pageDataDomains'
import WaoButton from './WaoButton.vue'

const props = defineProps<{
  states: Record<DataDomain, DataLoadState>
  activeDomains: DataDomain[]
  recovering?: Set<DataDomain>
}>()
const emit = defineEmits<{ retry: [domain: DataDomain] }>()
const domains = Object.keys(DATA_DOMAIN_LABELS) as DataDomain[]
const currentErrors = computed(() => props.activeDomains.filter(domain => props.states[domain] === 'error'))
const otherErrors = computed(() => domains.filter(domain => !props.activeDomains.includes(domain) && props.states[domain] === 'error'))
</script>

<template>
  <div v-if="currentErrors.length || otherErrors.length" class="data-load-status">
    <div v-for="domain in currentErrors" :key="domain" class="domain-error" role="alert">
      <i class="ri-error-warning-line" aria-hidden="true"></i>
      <span><strong>{{ DATA_DOMAIN_LABELS[domain] }}读取失败</strong><span class="domain-reason">{{ recovering?.has(domain) ? '连接暂时不稳定。' : '请检查连接后重试。' }}</span></span>
      <WaoButton v-if="!recovering?.has(domain)" variant="ghost" size="small" :aria-label="`重新读取${DATA_DOMAIN_LABELS[domain]}`" @click="emit('retry', domain)">重试</WaoButton>
    </div>
    <details v-if="otherErrors.length" class="other-errors">
      <summary>其他模块有 {{ otherErrors.length }} 项数据未读取成功</summary>
      <div v-for="domain in otherErrors" :key="domain" class="domain-error">
        <span><strong>{{ DATA_DOMAIN_LABELS[domain] }}</strong><span class="domain-reason">{{ recovering?.has(domain) ? '连接暂时不稳定。' : '请重试。' }}</span></span>
        <WaoButton v-if="!recovering?.has(domain)" variant="ghost" size="small" :aria-label="`重新读取${DATA_DOMAIN_LABELS[domain]}`" @click="emit('retry', domain)">重试</WaoButton>
      </div>
    </details>
  </div>
</template>

<style scoped>
.data-load-status {
  display: grid;
  gap: var(--wao-space-1);
  margin: var(--wao-space-1) var(--wao-space-2) 0;
  padding: var(--wao-space-1) var(--wao-space-2);
  border: 1px solid var(--wao-danger-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-danger-bg);
  font-size: var(--wao-font-help);
  color: var(--wao-danger-strong);
}
.domain-error { display: flex; align-items: center; flex-wrap: wrap; gap: var(--wao-space-1); color: var(--wao-danger-strong); }
.domain-error > i { flex: none; font-size: var(--wao-font-section); }
.domain-error > span { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.domain-reason { display: block; color: var(--wao-text-2); }
.other-errors { border-top: 1px solid var(--wao-danger-line); padding-top: var(--wao-space-1); }
.other-errors summary { cursor: pointer; padding-block: 2px; color: var(--wao-danger-strong); }
.other-errors .domain-error { padding-left: var(--wao-space-2); margin-top: 4px; }
.domain-error :deep(button) { flex-shrink: 0; color: var(--wao-danger-strong); }
@media (max-width: 760px) {
  .data-load-status { margin: var(--wao-space-1) var(--wao-space-1) 0; padding: var(--wao-space-1); }
}
</style>
