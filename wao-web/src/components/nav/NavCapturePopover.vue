<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { toast } from '@/composables/toast'
import QuadrantQuickAdd from '@/components/task/QuadrantQuickAdd.vue'
import NavQuickPanel from './NavQuickPanel.vue'

const props = defineProps<{
  open: boolean
  anchorEl: HTMLElement | null
}>()
const emit = defineEmits<{
  close: []
  navigate: []
  'pointer-enter': []
  'pointer-leave': []
  'hold-change': [held: boolean]
  'busy-change': [busy: boolean]
}>()
const focused = ref(false)
const saving = ref(false)
const busy = computed(() => props.open && saving.value)
watch(busy, value => emit('busy-change', value))
watch(() => props.open && (focused.value || busy.value), held => emit('hold-change', held))
watch(() => props.open, open => { if (!open) focused.value = false })
function saved() {
  if (!props.open) return
  toast('任务已添加', 'ri-checkbox-circle-line')
  emit('close')
}
</script>

<template>
  <NavQuickPanel :open="open" :anchor-el="anchorEl" label="快捷任务" title="快捷任务"
    page="待办" hint="Enter 添加"
    :busy="busy" @close="emit('close')" @navigate="emit('navigate')"
    @pointer-enter="emit('pointer-enter')" @pointer-leave="emit('pointer-leave')"
    @focus-change="focused = $event">
    <div class="nav-capture">
      <QuadrantQuickAdd v-if="open" navigation priority="P2" project-id="" label="快捷"
        @saving-change="saving = $event" @close="emit('close')" @saved="saved" />
    </div>
  </NavQuickPanel>
</template>

<style scoped>
.nav-capture {
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
  padding: 12px;
}
</style>
