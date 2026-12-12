<script setup lang="ts">
import { computed, ref } from 'vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import WorkbenchIcon from './WorkbenchIcon.vue'
import { defaultCommon, type WorkbenchEntry } from '@/composables/workbench'

const props = defineProps<{
  entries: WorkbenchEntry[]
  initial: string[]
  save: (ids: string[], base: string[]) => Promise<void>
}>()
const emit = defineEmits<{ close: [] }>()
const query = ref('')
const draft = ref([...props.initial])
const base = ref([...props.initial])
const busy = ref(false)
const error = ref('')
const picking = ref(true)
const dragged = ref('')
const chosen = computed(() => new Set(draft.value))
const visible = computed(() => props.entries.filter(item => item.matches(query.value.trim())))
const selected = computed(() => draft.value.flatMap(id => props.entries.find(item => item.id === id) ?? []))
const modified = computed(() => JSON.stringify(base.value) !== JSON.stringify(draft.value))
function toggle(id: string) {
  draft.value = chosen.value.has(id) ? draft.value.filter(key => key !== id) : [...draft.value, id]
}
function move(id: string, target?: string) {
  if (!target || id === target || !chosen.value.has(id)) return
  const next = draft.value.filter(key => key !== id)
  next.splice(draft.value.indexOf(target), 0, id)
  draft.value = next
}
async function submit() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await props.save(draft.value, base.value)
    emit('close')
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '保存失败，请重试。'
    base.value = [...props.initial]
  } finally { busy.value = false }
}
</script>

<template>
  <SettingsDialogShell title="管理常用" icon="ri-layout-grid-line" width="800px" height="min(650px, 90dvh)"
    :close-disabled="busy" @close="emit('close')">
    <div class="switcher">
      <button :aria-pressed="picking" @click="picking = true">添加功能</button>
      <button :aria-pressed="!picking" @click="picking = false">调整顺序 · {{ selected.length }}</button>
    </div>
    <div class="manager" :inert="busy">
      <section :class="{ hidden: !picking }" aria-label="选择功能">
        <label><i class="ri-search-line" aria-hidden="true" />
          <input v-model="query" type="search" placeholder="搜索要添加的功能" aria-label="搜索要添加的功能" />
        </label>
        <div class="list">
          <button v-for="item in visible" :key="item.id" class="pick" :aria-pressed="chosen.has(item.id)"
            :title="item.description" @click="toggle(item.id)">
            <WorkbenchIcon :entry="item" /><span>{{ item.label }}</span>
            <i :class="chosen.has(item.id) ? 'ri-checkbox-circle-fill' : 'ri-add-circle-line'" aria-hidden="true" />
          </button>
          <p v-if="!visible.length">没有找到匹配的功能</p>
        </div>
      </section>
      <section :class="{ hidden: picking }" aria-label="调整常用顺序">
        <strong>已选 {{ selected.length }} 项</strong>
        <div class="list">
          <div v-for="(item, index) in selected" :key="item.id" class="picked"
            draggable="true" @dragstart="dragged = item.id" @dragend="dragged = ''"
            @dragover.prevent @drop.prevent="move(dragged, item.id)">
            <i class="ri-draggable" aria-hidden="true" />
            <WorkbenchIcon :entry="item" /><span>{{ item.label }}</span>
            <button :aria-label="'上移' + item.label" :disabled="!index"
              @click="move(item.id, selected[index - 1]?.id)"><i class="ri-arrow-up-line" /></button>
            <button :aria-label="'下移' + item.label" :disabled="index === selected.length - 1"
              @click="move(item.id, selected[index + 1]?.id)"><i class="ri-arrow-down-line" /></button>
            <button :aria-label="'移除' + item.label" @click="toggle(item.id)"><i class="ri-close-line" /></button>
          </div>
          <p v-if="!selected.length">还没有常用功能</p>
        </div>
      </section>
    </div>
    <template #footer>
      <p v-if="error" role="alert">{{ error }}</p>
      <div class="actions">
        <WaoButton variant="ghost" :disabled="busy" @click="draft = [...defaultCommon]">恢复默认</WaoButton>
        <WaoButton :disabled="busy" @click="emit('close')">取消</WaoButton>
        <WaoButton variant="primary" :loading="busy" :disabled="!modified && !error" @click="submit">保存</WaoButton>
      </div>
    </template>
  </SettingsDialogShell>
</template>

<style scoped>
.manager {
  --icon-size: 28px;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  min-height: 0;
  flex: 1;
  color: var(--wao-text);
}
section { display: flex; flex-direction: column; padding: var(--wao-space-2); min-height: 0; }
section + section { border-left: 1px solid var(--wao-line); }
.list { min-height: 0; overflow: auto; overscroll-behavior: contain; }
strong, label, .pick, .picked, .actions, .picked button { display: flex; align-items: center; gap: var(--wao-space-1); }
label, strong { padding: 0 var(--wao-space-1); min-height: 38px; margin-bottom: var(--wao-space-1); }
label { background: var(--wao-bg-sub-2); border-radius: var(--wao-radius-control); color: var(--wao-text-3); }
label:focus-within { outline: 2px solid var(--wao-primary); }
input { flex: 1; min-width: 0; font: inherit; color: var(--wao-text); border: 0; background: transparent; outline: none; }
.manager button, .switcher button { padding: 0; border: 0; background: transparent; color: inherit; font: inherit; cursor: pointer; }
.manager .pick, .picked {
  width: 100%; min-height: 48px; padding-inline: var(--wao-space-1);
  text-align: left; border-radius: var(--wao-radius-control);
}
.picked { cursor: grab; gap: 4px; }
.pick:hover, .picked:hover, .picked button:not(:disabled):hover { background: var(--wao-bg-hover); }
.manager button:focus-visible { outline-offset: -2px; }
.pick > span:last-of-type, .picked > span:last-of-type { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.pick > i { font-size: var(--wao-font-title); color: var(--wao-text-weak); }
.pick[aria-pressed=true] > i, .switcher [aria-pressed=true] { color: var(--wao-primary-text); }
.picked button { width: 30px; height: 32px; justify-content: center; border-radius: var(--wao-radius-control); }
.picked button:disabled { color: var(--wao-text-faint); cursor: default; }
.actions { justify-content: flex-end; flex-wrap: wrap; }
.actions > :first-child { margin-right: auto; }
p { color: var(--wao-text-3); text-align: center; }
p[role=alert] { color: var(--wao-danger-strong); margin: 0 0 var(--wao-space-1); }
.switcher { display: none; }
@media (max-width: 650px) {
  .manager { display: flex; }
  section { width: 100%; padding: var(--wao-space-1); }
  section.hidden, .picked > i { display: none; }
  .switcher { display: flex; min-height: 44px; border-bottom: 1px solid var(--wao-line); }
  .switcher button { flex: 1; }
  .switcher [aria-pressed=true] { border-bottom: 2px solid var(--wao-primary); }
  .picked button { width: 44px; height: 44px; }
  .actions > * { padding-inline: var(--wao-space-1); }
}
</style>
