<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { Popover } from 'ant-design-vue'

const props = defineProps<{ host: NonNullable<Window['waoDesktop']>; compact: boolean }>()
const update = computed(() => props.host.update)
const building = computed(() => update.value.phase === 'building')
const available = computed(() => update.value.phase === 'available')
const action = computed(() => {
  if (building.value) return '正在构建'
  if (available.value) return update.value.problem ? '重试升级' : '立即升级'
  return update.value.kind === 'ui' ? '保存并刷新' : '重启并升级'
})
const label = computed(() => update.value.behind
  ? `${action.value}到 ${update.value.version}，落后 ${update.value.behind} 个版本，构建完成后自动保存并重启`
  : `${action.value}到 ${update.value.version}`)
function start() {
  if (building.value) return
  show(false)
  void props.host.restartUpdate()
}
const open = ref(false)
let timer: ReturnType<typeof setTimeout> | undefined
function show(visible: boolean) {
  clearTimeout(timer)
  open.value = visible
}
watch(() => [update.value.phase, update.value.version, update.value.problem], ([phase]) => {
  show(!!update.value.problem || (phase === 'ready' && !update.value.behind))
  if (open.value) timer = setTimeout(() => show(false), 8000)
}, { immediate: true })
onBeforeUnmount(() => clearTimeout(timer))
</script>

<template>
  <Popover v-if="available || building || update.phase === 'ready'" :open="open" placement="rightBottom" :trigger="['hover', 'focus']"
    :arrow="false" @open-change="show">
    <button type="button" class="update-trigger" :class="{ compact }"
      :aria-label="label" :aria-disabled="building" :aria-busy="building" @keydown.esc.stop="show(false)" @click="start">

      <span :key="update.version" class="update-icon" aria-hidden="true">
        <i v-if="building" class="ri-loader-4-line" />
        <svg v-else viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7"
          stroke-linecap="round" stroke-linejoin="round">
          <path d="M10 16V4m-5 5 5-5 5 5" />
        </svg>
        <span v-if="compact && update.behind && !building" class="update-count">{{ update.behind > 99 ? '99+' : update.behind }}</span>
      </span>
      <span v-if="!compact">{{ action }}<template v-if="update.behind && !building"> · {{ update.behind }} 个版本</template></span>
    </button>
    <template #content>
      <div class="update-tip" role="status">
        <template v-if="update.behind">
          <strong>{{ building ? '正在本机构建' : '发现更新' }} · 落后 {{ update.behind }} 个版本</strong>
          <div class="update-versions">{{ update.current }} → {{ update.version }}</div>
          <ul v-if="update.changes?.length" aria-label="最近更新" tabindex="0">
            <li v-for="(change, index) in update.changes" :key="index">{{ change }}</li>
          </ul>
          <div v-if="update.behind > (update.changes?.length || 0)" class="update-versions">仅列出最近 {{ update.changes?.length }} 项</div>
          <p v-if="building">{{ update.message }}</p>
          <p v-else-if="available">点击后在后台构建，完成后自动保存并重启。</p>
          <p v-else>更新包已就绪，点击后保存并重启。</p>
        </template>
        <template v-else>
          <strong>{{ action }}到 {{ update.version }}</strong>
          <p v-if="update.message.startsWith('请等待')">{{ update.message }}</p>
          <p v-else-if="update.notes">{{ update.notes }}</p>
        </template>
        <p v-if="update.problem" class="update-error" role="alert">{{ update.problem }}</p>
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
.update-count {
  position: absolute; left: 60%; bottom: 56%; padding: 0 calc(var(--wao-space-1) / 2);
  border-radius: var(--wao-radius-pill); background: var(--wao-primary); color: var(--wao-on-primary);
  font-size: var(--wao-font-caption); line-height: 1.4;
}
.update-trigger[aria-busy="true"] { cursor: progress; }
@media (prefers-reduced-motion: no-preference) {
  .update-icon i { animation: update-spin 1s linear infinite; }
  @keyframes update-spin { to { transform: rotate(1turn); } }
}
.update-trigger.compact { justify-content: center; }
.update-icon {
  position: relative;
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
.update-tip { max-width: min(348px, 68vw); max-height: 70dvh; overflow: auto; overflow-wrap: anywhere; color: var(--wao-text); }
.update-tip p { margin: var(--wao-space-1) 0 0; white-space: pre-line; max-height: 10em; overflow: auto; color: var(--wao-text-3); }
.update-tip ul {
  max-height: 34dvh; overflow: auto; overscroll-behavior: contain; margin: var(--wao-space-1) 0;
  padding: var(--wao-space-1) 0 var(--wao-space-1) var(--wao-space-2);
  border-block: 1px solid var(--wao-line); font-size: var(--wao-font-help); line-height: 1.6;
}
.update-tip li + li { margin-top: var(--wao-space-1); }
.update-versions, .update-tip p { color: var(--wao-text-3); font-size: var(--wao-font-caption); }
.update-tip .update-error { color: var(--wao-danger-strong); }
</style>
