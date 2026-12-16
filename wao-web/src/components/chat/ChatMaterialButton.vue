<script setup lang="ts">
import { ref } from 'vue'
import { chatLocation, toggleChatMaterial } from '@/api/materials'
import { toast } from '@/composables/toast'

const props = defineProps<{ url: string }>()
const saving = ref(false)
async function save() {
  if (saving.value) return
  saving.value = true
  try {
    await toggleChatMaterial(props.url, true)
    toast('已加入「资料 → 消息」，仍仅限原会话成员访问')
  } catch {
    toast('无法加入资料，请检查会话权限或稍后重试', 'ri-error-warning-line')
  } finally {
    saving.value = false
  }
}
</script>
<template>
  <button
    v-if="chatLocation(url)"
    type="button"
    title="加入资料"
    aria-label="加入资料"
    :disabled="saving"
    @click.stop="save"
  >
    <i aria-hidden="true" :class="saving ? 'ri-loader-4-line' : 'ri-folder-add-line'" />
  </button>
</template>
