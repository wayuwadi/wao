<script setup lang="ts">
import { computed, ref } from 'vue'
import { useDataStore } from '@/stores/data'

const data = useDataStore()
const busy = ref<string | null>(null)
const error = ref('')

const projects = computed(() => data.projects.map((project) => ({
  id: project.id,
  name: project.name,
  color: data.areaColor(project.area),
  enabled: project.notifyEnabled !== false,
})))
const enabledCount = computed(() => projects.value.filter((project) => project.enabled).length)
const loading = computed(() => ['idle', 'loading'].includes(data.loadStates.projects))
const loadError = computed(() => data.loadStates.projects === 'error'
  ? data.loadErrors.projects || '项目读取失败'
  : '')

async function toggle(id: string) {
  const project = data.projectById(id)
  if (!project || busy.value) return
  const previous = project.notifyEnabled
  busy.value = id
  error.value = ''
  const saved = await data.updateProject(id, { notifyEnabled: project.notifyEnabled === false })
  busy.value = null
  if (!saved) {
    project.notifyEnabled = previous
    error.value = '项目通知设置没有保存，请重试'
  }
}
</script>

<template>
  <section class="project-policy">
    <header>
      <h2>按项目通知</h2>
      <span class="policy-count wao-tabular">{{ enabledCount }} / {{ projects.length }} 通知中</span>
    </header>
    <div v-if="loading" class="empty" role="status" aria-busy="true">
      <i class="ri-time-line" aria-hidden="true"></i>
      <span>正在读取项目列表</span>
    </div>
    <div v-else-if="loadError" class="error" role="alert">{{ loadError }}<button type="button" @click="data.hydrate()">重新读取</button></div>
    <div v-else-if="error" class="error" role="alert">{{ error }}</div>
    <div v-if="!loading && !loadError && projects.length" class="project-list">
      <div v-for="project in projects" :key="project.id" class="project-row">
        <i :style="{ background: project.color }" aria-hidden="true"></i>
        <span><b>{{ project.name }}</b><small>{{ project.enabled ? '通知中' : '已静音' }}</small></span>
        <button
          type="button"
          role="switch"
          :aria-checked="project.enabled"
          :class="{ enabled: project.enabled }"
          :disabled="busy === project.id"
          :aria-label="`${project.name}${project.enabled ? '静音' : '开启通知'}`"
          @click="toggle(project.id)"
        ><span></span></button>
      </div>
    </div>
    <div v-else-if="!loading && !loadError" class="empty">暂无项目</div>
  </section>
</template>

<style scoped>
.project-policy { max-width: 820px; overflow: hidden; border: 1px solid var(--wao-line); border-radius: var(--wao-radius-card); background: var(--wao-bg-card); }
header { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 16px; background: var(--wao-bg-sub); }
h2 { margin: 0; font-size: var(--wao-font-body); color: var(--wao-text); }
.policy-count { color: var(--wao-primary-text); font-size: var(--wao-font-caption); font-weight: 500; }
.project-row { min-height: 50px; display: flex; align-items: center; gap: 10px; padding: 6px 16px; border-top: 1px solid var(--wao-divider); }
.project-row > i { width: 8px; height: 8px; flex: none; border-radius: 50%; }
.project-row > span { flex: 1; display: grid; gap: 2px; min-width: 0; }
.project-row b { font-size: var(--wao-font-caption); color: var(--wao-text); font-weight: 500; }
.project-row small { color: var(--wao-text-3); font-size: var(--wao-font-help); }
.project-row button { width: 38px; height: 22px; padding: 2px; border: 0; border-radius: 99px; background: var(--wao-line-control); cursor: pointer; flex: none; }
.project-row button:focus-visible { outline: 2px solid var(--wao-primary); outline-offset: 2px; }
.project-row button span { display: block; width: 18px; height: 18px; border-radius: 50%; background: var(--wao-on-primary); box-shadow: var(--wao-shadow-sm); transition: transform .16s; }
.project-row button.enabled { background: var(--wao-primary); }
.project-row button.enabled span { transform: translateX(16px); }
.project-row button:disabled { opacity: .55; cursor: default; }
.empty, .error { display: flex; align-items: center; gap: 6px; padding: 16px; color: var(--wao-text-3); font-size: var(--wao-font-help); }
.error { color: var(--wao-danger-strong); background: var(--wao-danger-bg); }
.error button { margin-left: 8px; border: 0; background: transparent; color: inherit; text-decoration: underline; cursor: pointer; }
@media (max-width: 640px) { header { align-items: flex-start; }.project-row { padding-inline: 12px; } }
</style>
