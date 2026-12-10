<script setup lang="ts">
import { computed } from 'vue'
import NavIcon from '@/components/nav/NavIcon.vue'
import WaoActionIcon from '@/components/ui/WaoActionIcon.vue'
import { FIXED_NAV_IDS } from '@/config/nav'
import { personalNavigationIcon } from '@/config/navigationIcons'
import type { Tab } from '@/types'

const props = defineProps<{ tab: Pick<Tab, 'key' | 'icon'>; active: boolean }>()
const name = computed(() => props.tab.key.startsWith('kb:')
  ? 'knowledge'
  : FIXED_NAV_IDS.find(id => id === props.tab.key))
const artwork = computed(() => name.value ? personalNavigationIcon(name.value) : undefined)
</script>

<template>
  <NavIcon v-if="name" class="tab-icon" :name="name" :artwork="artwork" :active="active" />
  <WaoActionIcon v-else class="tab-icon" :icon="tab.icon" :selected="active" />
</template>

<style scoped>
.tab-icon {
  inline-size: var(--wao-font-section);
  block-size: var(--wao-font-section);
  font-size: var(--wao-font-section);
}
</style>
