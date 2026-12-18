<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { loadLookupIpa, lookupIpa, normalizeIpa } from '@/composables/lookupIpa'

const props = defineProps<{ term: string; fallback?: string | null; compact?: boolean }>()
onMounted(loadLookupIpa)

const resolved = computed(() => {
  const local = lookupIpa(props.term)
  if (local && !local.inferred) {
    return { readings: local.readings, phrase: local.phrase, source: 'local' as const }
  }
  const ai = normalizeIpa(props.fallback)
  if (ai) {
    return { readings: [ai], phrase: false, source: 'ai' as const }
  }
  if (local) {
    return { readings: local.readings, phrase: local.phrase, source: 'inferred' as const }
  }
  return undefined
})

const label = computed(() => {
  if (!resolved.value) return ''
  let name = '美式音标'
  if (resolved.value.source === 'ai') name = '美式音标（AI 补充）'
  else if (resolved.value.source === 'inferred') {
    name = resolved.value.phrase ? '美式音标（逐词参考）' : '美式音标（拆词参考）'
  } else if (resolved.value.phrase) {
    name = '美式音标（逐词）'
  }
  return name + ' ' + resolved.value.readings.join('、')
})
</script>

<template>
  <span v-if="resolved" class="ipa" lang="en-US" :title="label" :aria-label="label">
    {{ compact ? resolved.readings[0] : resolved.readings.join(' · ') }}
  </span>
</template>

<style scoped>
.ipa {
  min-width: 0;
  font: normal var(--wao-font-body)/1.5 var(--wao-font);
  color: var(--wao-text-3);
  overflow-wrap: anywhere;
  user-select: text;
}
</style>
