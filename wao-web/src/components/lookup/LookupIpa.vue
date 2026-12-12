<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { loadLookupIpa, lookupIpa } from '@/composables/lookupIpa'

const props = defineProps<{ term: string; compact?: boolean }>()
onMounted(loadLookupIpa)
const ipa = computed(() => lookupIpa(props.term))
const label = computed(() => {
  if (!ipa.value) return ''
  const name = ipa.value.phrase ? '美式音标（逐词）' : '美式音标'
  return name + ' ' + ipa.value.readings.join('、')
})
</script>

<template>
  <span v-if="ipa" class="ipa" lang="en-US" :title="label" :aria-label="label">
    {{ compact ? ipa.readings[0] : ipa.readings.join(' · ') }}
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
