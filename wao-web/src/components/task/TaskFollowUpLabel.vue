<script setup lang="ts">
import { computed } from 'vue'
import type { Task } from '@/types'
import { taskFollowUpLabel } from '@/utils/taskFollowUp'

const props = defineProps<{ task: Task; today: string }>()
const label = computed(() => taskFollowUpLabel(props.task, props.today))
</script>

<template>
  <span v-if="label" class="follow-up">{{ label }}</span>
</template>

<style scoped>
.follow-up { color: var(--wao-text-weak); font-size: var(--wao-font-caption); white-space: nowrap; }
</style>
