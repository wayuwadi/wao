<script setup lang="ts">
import { computed } from 'vue'
import WaoActionIcon from './WaoActionIcon.vue'
import { actionIconArtwork } from '@/config/actionIcons'

const options = {
  doc: ['document-add', 'accent'],
  folder: ['folder-add', 'warning'],
  template: ['document-template', 'accent'],
  spreadsheet: ['sheet', 'success'],
  drawing: ['drawing', 'accent'],
} as const
const props = defineProps<{ kind: keyof typeof options }>()
const artwork = computed(() => actionIconArtwork(options[props.kind][0]))
</script>

<template>
  <WaoActionIcon v-bind="artwork ?? {}" :tone="options[kind][1]" variant="tile" />
</template>
