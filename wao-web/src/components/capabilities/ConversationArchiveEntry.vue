<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { fetchConversationDailyArchive } from '@/api/system'
import { useSessionStore } from '@/stores/session'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import ConversationDailyArchiveSettings from './ConversationDailyArchiveSettings.vue'

const props = defineProps<{ kbId?: string }>()
const session = useSessionStore()
const allowed = computed(() => !!session.readOwner && ['wg', 'wd'].includes(session.userId))
const target = ref('')
const open = ref(false)
const settings = ref<InstanceType<typeof ConversationDailyArchiveSettings>>()

// An automatic library may have another source. Match the dedicated job's target first.
watch([() => session.readOwner, () => props.kbId], async ([, kbId], _, cleanup) => {
  open.value = false
  target.value = ''
  if (!allowed.value || !kbId) return
  let current = true
  cleanup(() => { current = false })
  try {
    const state = await fetchConversationDailyArchive()
    if (current) target.value = state.kbId
  } catch { /* 读取失败时不猜测目标库，仍可从自动化页进入设置重试。 */ }
}, { immediate: true })
async function close() {
  if (await settings.value?.confirmLeave()) open.value = false
}
</script>

<template>
  <template v-if="allowed && (kbId === undefined || (kbId && kbId === target))">
    <WaoButton variant="ghost" @click="open = true">
      <i class="ri-archive-line" aria-hidden="true" />WAO 双人私聊备份
    </WaoButton>
    <SettingsDialogShell
      v-if="open"
      title="自动备份配置"
      width="480px"
      height="auto"
      appearance="compact"
      :show-icon="false"
      @close="close"
    >
      <ConversationDailyArchiveSettings ref="settings" standalone />
    </SettingsDialogShell>
  </template>
</template>
