<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { Popover } from 'ant-design-vue'

const props = defineProps<{ host: NonNullable<Window['waoDesktop']>; compact: boolean }>()
const update = computed(() => props.host.update)
const action = computed(() => update.value.kind === 'ui' ? '保存并刷新' : '重启并升级')
const open = ref(false)
let timer: ReturnType<typeof setTimeout> | undefined
function show(visible: boolean) {
  clearTimeout(timer)
  open.value = visible
}
watch(() => [update.value.phase, update.value.version], ([phase]) => {
  show(phase === 'ready')
  if (open.value) timer = setTimeout(() => show(false), 8000)
}, { immediate: true })
onBeforeUnmount(() => clearTimeout(timer))
</script>

<template>
  <Popover v-if="update.phase === 'ready'" :open="open" placement="rightBottom" :trigger="['hover', 'focus']"
    :arrow="false" @open-change="show">
    <button type="button" class="update-trigger" :class="{ compact }"
      :aria-label="`${action}到 ${update.version}`" @keydown.esc.stop="show(false)" @click="host.restartUpdate()">
      <span :key="update.version" class="update-icon" aria-hidden="true">
        <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7"
          stroke-linecap="round" stroke-linejoin="round">
          <path d="M10 16V4m-5 5 5-5 5 5" />
        </svg>
      </span>
      <span v-if="!compact">{{ action }}</span>
    </button>
    <template #content>
      <div class="update-tip" role="status">
        <strong>{{ action }}到 {{ update.version }}</strong>
        <p v-if="update.message.startsWith('请等待')">{{ update.message }}</p>
        <p v-else-if="update.notes">{{ update.notes }}</p>
      </div>
    </template>
  </Popover>
</template>

<style scoped>
.update-trigger {
  display: flex;
  flex: none;
  align-items: center;
  gap: var(--wao-space-1);
  min-height: 40px;
  margin: 0 10px var(--wao-space-1);
  padding: 0 6px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text);
  font-size: var(--wao-font-caption);
  cursor: pointer;
}
.update-trigger.compact { justify-content: center; }
.update-icon {
  box-sizing: border-box;
  display: grid;
  place-items: center;
  flex: none;
  width: 26px;
  height: 26px;
  border-radius: var(--wao-radius-pill);
  border: 1px solid var(--wao-primary-line);
  color: var(--wao-primary-text);
  background: var(--wao-primary-soft);
}
.update-trigger:hover, .update-trigger:focus-visible { color: var(--wao-primary-text); }
.update-trigger:hover .update-icon, .update-trigger:focus-visible .update-icon { border-color: currentColor; }
.update-trigger:active .update-icon { background: var(--wao-primary); color: var(--wao-on-primary); }
@media (prefers-reduced-motion: no-preference) {
  .update-icon svg { animation: update-nudge 2.8s ease-in-out 3; }
  .update-trigger:is(:hover, :focus-visible, :active) svg { animation: none; transform: translateY(-1px); }
  .update-trigger:active svg { transform: translateY(1px); }
  @keyframes update-nudge {
    0%, 32%, 100% { transform: translateY(0); }
    12% { transform: translateY(-3px); }
    22% { transform: translateY(1px); }
  }
}
.update-trigger:focus-visible { outline: 2px solid var(--wao-primary); }
.update-tip { max-width: min(268px, 68vw); overflow-wrap: anywhere; color: var(--wao-text); }
.update-tip p { margin: var(--wao-space-1) 0 0; white-space: pre-line; max-height: 10em; overflow: auto; color: var(--wao-text-3); }
</style>
