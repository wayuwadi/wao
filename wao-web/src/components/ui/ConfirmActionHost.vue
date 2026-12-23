<script setup lang="ts">
import { watch } from 'vue'
import { activeConfirm, cancelAllConfirms, finishConfirm } from '@/composables/confirmAction'
import { useSessionStore } from '@/stores/session'
import ConfirmActionDialog from './ConfirmActionDialog.vue'

const session = useSessionStore()
watch(() => [session.account?.accountId, session.userId], cancelAllConfirms, { flush: 'sync' })
</script>

<template>
  <ConfirmActionDialog
    v-if="activeConfirm"
    :key="activeConfirm.action.description"
    :action="activeConfirm.action"
    @close="finishConfirm"
  />
</template>
