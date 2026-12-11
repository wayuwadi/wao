<script setup lang="ts">
import { ref, watch } from 'vue'

const props = defineProps<{ src?: string | false; alt?: string }>()
const failed = ref(false)
watch(() => props.src, () => { failed.value = false })
</script>

<template>
  <img v-if="src && !failed" :src="src" :alt="alt ?? ''" @error="failed = true" />
  <slot v-else />
</template>
