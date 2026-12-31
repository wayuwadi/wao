<script setup lang="ts">
import { confirmDiscard } from '@/composables/confirmAction'
import { useSaveBeforeRefresh } from '@/composables/saveBeforeRefresh'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { fetchAvailableAiSkills, fetchWaoApplicationSkills, saveWaoApplicationSkills } from '@/api/ai'
import { toast } from '@/composables/toast'
import { useSessionStore } from '@/stores/session'
import type { AiSkillCapability } from '@/types'

const session = useSessionStore()
const loading = ref(true)
const loadError = ref('')
const saving = ref(false)
const saveError = ref('')
const available = ref<AiSkillCapability[]>([])
const selected = ref<string[]>([])
const saved = ref<string[]>([])
const canManage = computed(() => ['管理员', '超级管理员'].includes(session.currentUser.role))
const dirty = computed(() => selected.value.join('|') !== saved.value.join('|'))

function toggle(skill: AiSkillCapability, checked: boolean) {
  if (!checked) {
    selected.value = selected.value.filter((versionId) => versionId !== skill.versionId)
    return
  }
  const sameSkill = new Set(available.value.filter((item) => item.skillId === skill.skillId).map((item) => item.versionId))
  selected.value = selected.value.filter((versionId) => !sameSkill.has(versionId))
  selected.value.push(skill.versionId)
}

async function load() {
  loading.value = true
  loadError.value = ''
  try {
    const [market, enabled] = await Promise.all([fetchAvailableAiSkills(), fetchWaoApplicationSkills()])
    const marketIds = new Set(market.map((item) => item.versionId))
    available.value = [...market, ...enabled.filter((item) => !marketIds.has(item.versionId))]
    selected.value = enabled.map((item) => item.versionId)
    saved.value = [...selected.value]
  } catch (error) {
    loadError.value = error instanceof Error ? error.message : 'WAO AI 能力加载失败'
  } finally {
    loading.value = false
  }
}

async function save() {
  if (!canManage.value || saving.value || !dirty.value) return
  saving.value = true
  saveError.value = ''
  try {
    const result = await saveWaoApplicationSkills(selected.value)
    selected.value = result.map((item) => item.versionId)
    saved.value = [...selected.value]
    toast('WAO 默认 Skill 已保存，只影响之后新建的运行', 'ri-check-line')
  } catch (error) {
    saveError.value = error instanceof Error ? error.message : '保存失败，请重试'
  } finally {
    saving.value = false
  }
}

async function confirmLeave() {
  return !dirty.value || confirmDiscard('WAO 默认 Skill 还有未保存的修改，确定离开吗？')
}

function beforeUnload(event: BeforeUnloadEvent) {
  if (!dirty.value) return
  event.preventDefault()
  event.returnValue = ''
}

defineExpose({ confirmLeave })
onMounted(() => { window.addEventListener('beforeunload', beforeUnload); void load() })
onBeforeUnmount(() => window.removeEventListener('beforeunload', beforeUnload))
useSaveBeforeRefresh(async () => { if (dirty.value) await save() })
</script>

<template>
  <section class="capability-panel">
    <header>
      <div>
        <h2>WAO AI 能力</h2>
        <p>启用的 Skill 默认应用于新建 WAO Codex Run。</p>
      </div>
      <a href="/wao/skills">打开 Skill 市场</a>
    </header>

    <div v-if="loading" class="state" aria-busy="true"></div>
    <div v-else-if="loadError" class="state error" role="alert">
      <i class="ri-error-warning-line"></i><span>{{ loadError }}</span><button @click="load">重试</button>
    </div>
    <template v-else>
      <div class="scope-bar">
        <span>应用默认 Skill</span>
        <em>{{ selected.length }} / 10</em>
      </div>
      <div v-if="!available.length" class="empty">
        <i class="ri-sparkling-2-line"></i><b>市场暂无可启用的 Codex Skill</b><span>发布并通过审核后将在此显示。</span>
      </div>
      <div v-else class="skill-list">
        <label v-for="skill in available" :key="skill.versionId" class="skill-option">
          <input type="checkbox" :checked="selected.includes(skill.versionId)" :disabled="!canManage || saving || (selected.length >= 10 && !selected.includes(skill.versionId) && !available.some((item) => item.skillId === skill.skillId && selected.includes(item.versionId)))" @change="toggle(skill, ($event.target as HTMLInputElement).checked)" />
          <span><b>{{ skill.displayName }} <small>v{{ skill.version }}</small></b><em>{{ skill.summary }}</em></span>
          <code>{{ skill.sha256.slice(0, 12) }}</code>
        </label>
      </div>
      <p v-if="!canManage" class="permission-note">仅管理员可修改 WAO 默认能力。</p>
      <p v-if="saveError" class="save-error" role="alert">{{ saveError }} <button @click="save">重试</button></p>
      <footer>
        <span>{{ dirty ? '有未保存的修改' : '当前选择已保存' }}</span>
        <button class="save" :disabled="!canManage || !dirty || saving" @click="save">
          <i class="ri-save-line"></i>{{ saving ? '保存中…' : '保存默认能力' }}
        </button>
      </footer>
    </template>
  </section>
</template>

<style scoped>
.capability-panel {
  max-width: 820px;
}
.capability-panel > header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 20px;
}
.capability-panel h2 {
  margin: 0;
  font-size: var(--wao-font-section);
  font-weight: 600;
  color: var(--wao-text);
}
.capability-panel header p {
  margin: 4px 0 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
  line-height: 1.5;
}
.capability-panel header a {
  flex: none;
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
  text-decoration: none;
}
.capability-panel header a:hover {
  color: var(--wao-text);
}
.state,
.empty {
  min-height: 180px;
  margin-top: 16px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
}
.state button,
.save-error button {
  border: 0;
  background: none;
  color: var(--wao-primary-text);
  cursor: pointer;
}
.state.error,
.save-error {
  color: var(--wao-danger-strong);
}
.scope-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 16px;
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
}
.scope-bar em {
  font-style: normal;
  font-variant-numeric: tabular-nums;
  color: var(--wao-text-2);
}
.empty {
  flex-direction: column;
}
.empty > i {
  font-size: var(--wao-font-title);
}
.empty b {
  color: var(--wao-text);
}
.skill-list {
  display: grid;
  margin-top: 8px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
  overflow: hidden;
}
.skill-option {
  display: grid;
  grid-template-columns: 18px minmax(0, 1fr) auto;
  gap: 10px;
  align-items: start;
  padding: 12px 14px;
  cursor: pointer;
}
.skill-option + .skill-option {
  border-top: 1px solid var(--wao-divider);
}
.skill-option:hover {
  background: var(--wao-bg-sub);
}
.skill-option input {
  margin-top: 3px;
  accent-color: var(--wao-primary);
}
.skill-option > span {
  display: grid;
  gap: 2px;
  min-width: 0;
}
.skill-option b {
  font-size: var(--wao-font-body);
  color: var(--wao-text);
}
.skill-option b small {
  color: var(--wao-text-3);
  font-weight: 500;
}
.skill-option em {
  overflow: hidden;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
  font-style: normal;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.skill-option code {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.permission-note,
.save-error {
  margin: 10px 0 0;
  padding: 9px 10px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
  font-size: var(--wao-font-help);
}
.save-error {
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
}
.capability-panel > footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 14px;
}
.capability-panel > footer span {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.save {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 36px;
  padding: 0 14px;
  border: 1px solid var(--wao-primary);
  border-radius: var(--wao-radius-control);
  background: var(--wao-primary);
  color: var(--wao-on-primary);
  font-size: var(--wao-font-body);
  cursor: pointer;
}
.save:hover:not(:disabled) {
  background: var(--wao-primary-hover);
  border-color: var(--wao-primary-hover);
}
.save:disabled {
  opacity: 0.5;
  cursor: default;
}
@media (max-width: 700px) {
  .capability-panel > header {
    display: grid;
  }
  .skill-option {
    grid-template-columns: 18px minmax(0, 1fr);
  }
  .skill-option code {
    grid-column: 2;
  }
  .capability-panel > footer {
    align-items: stretch;
    flex-direction: column;
    gap: 8px;
  }
}
</style>
