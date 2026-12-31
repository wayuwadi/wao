<script setup lang="ts">
import { confirmDiscard } from '@/composables/confirmAction'
import { computed, reactive, ref, watch } from 'vue'
import WaoSwitch from '@/components/ui/WaoSwitch.vue'
import { useSessionStore } from '@/stores/session'
import {
  fetchHomeDateSettings,
  saveHomeDateSettings,
  type HomeDateSettings,
} from '@/api/homeDateReminders'
const session = useSessionStore(),
  server = ref<HomeDateSettings>(),
  draft = reactive<HomeDateSettings>({ enabled: true, solarTerms: true, revision: 0 })
const loading = ref(false),
  saving = ref(false),
  error = ref(''),
  saved = ref(false),
  conflict = ref(false)
let generation = 0
const key = computed(() => `wao-home-date-settings-draft:${session.currentUser.id}`)
const dirty = computed(
  () =>
    !!server.value &&
    (draft.enabled !== server.value.enabled || draft.solarTerms !== server.value.solarTerms),
)
function remember() {
  try {
    localStorage.setItem(key.value, JSON.stringify(draft))
  } catch {
    /* 草稿留在表单。 */
  }
}
function forget() {
  try {
    localStorage.removeItem(key.value)
  } catch {
    /* 不覆盖其他数据。 */
  }
}
async function load(preserve = false) {
  const mine = generation
  loading.value = true
  error.value = ''
  try {
    const value = await fetchHomeDateSettings()
    if (mine !== generation) return
    server.value = value
    if (!preserve) {
      Object.assign(draft, value)
      try {
        const local = JSON.parse(
          localStorage.getItem(key.value) || 'null',
        ) as HomeDateSettings | null
        if (
          local &&
          typeof local.enabled === 'boolean' &&
          typeof local.solarTerms === 'boolean' &&
          typeof local.revision === 'number'
        )
          Object.assign(draft, local)
      } catch {
        /* 使用账号设置。 */
      }
    }
    conflict.value = draft.revision !== value.revision
  } catch {
    if (mine === generation) error.value = '设置暂未读取成功，请重试；本机草稿保留。'
  } finally {
    if (mine === generation) loading.value = false
  }
}
async function save() {
  if (!server.value || loading.value || saving.value || conflict.value) return
  const mine = generation
  saving.value = true
  error.value = ''
  saved.value = false
  remember()
  try {
    const value = await saveHomeDateSettings({ ...draft })
    if (mine !== generation) return
    server.value = value
    Object.assign(draft, value)
    forget()
    saved.value = true
  } catch (cause) {
    if (mine !== generation) return
    const status = (cause as { response?: { status?: number } }).response?.status
    if (status === 409) {
      await load(true)
      conflict.value = true
      error.value = '账号设置已更新，请选择如何处理本机草稿。'
    } else error.value = '保存失败，选择已保留，可重试保存。'
  } finally {
    if (mine === generation) saving.value = false
  }
}
function useAccount() {
  if (!server.value) return
  Object.assign(draft, server.value)
  conflict.value = false
  error.value = ''
  forget()
}
function keepDraft() {
  if (!server.value) return
  draft.revision = server.value.revision
  conflict.value = false
  error.value = ''
  remember()
}
async function confirmLeave() {
  return (
    (!saving.value && !dirty.value) ||
    confirmDiscard('首页提醒设置尚未保存，草稿会保留，确认离开吗？')
  )
}
defineExpose({ confirmLeave })
watch(
  () => [draft.enabled, draft.solarTerms],
  () => {
    if (!loading.value && !saving.value && server.value) {
      saved.value = false
      if (dirty.value) remember()
      else forget()
    }
  },
)
watch(
  () => session.currentUser.id,
  () => {
    generation++
    server.value = undefined
    saving.value = false
    conflict.value = false
    saved.value = false
    void load()
  },
  { immediate: true },
)
</script>
<template>
  <section class="home-reminder-settings" aria-label="首页日期提醒设置">
    <div class="home-reminder-head">
      <div class="home-reminder-title">
        <i class="ri-calendar-heart-line" aria-hidden="true"></i><strong>首页记得你的重要日子</strong>
      </div>
      <RouterLink class="home-reminder-link" to="/calendar">到日程设置我的生日和重要日子 ↗</RouterLink>
    </div>
    <p v-if="loading" aria-busy="true"></p>
    <template v-if="server">
      <label class="home-reminder-row">
        <span><b>首页轻提醒</b><small>生日、纪念日和日程重要事项</small></span>
        <WaoSwitch v-model="draft.enabled" :disabled="loading || saving" aria-label="首页轻提醒" />
      </label>
      <label class="home-reminder-row">
        <span><b>二十四节气</b><small>当天捎来一句季节提示</small></span>
        <WaoSwitch v-model="draft.solarTerms" :disabled="loading || saving" aria-label="二十四节气首页提醒" />
      </label>
      <div v-if="conflict" class="home-reminder-conflict">
        <p>
          账号当前：{{ server.enabled ? '开启首页提醒' : '关闭首页提醒' }}，{{
            server.solarTerms ? '提醒节气' : '不提醒节气'
          }}。本机选择仍保留。
        </p>
        <div class="home-reminder-actions">
          <button type="button" class="home-reminder-btn" :disabled="loading || saving" @click="useAccount">
            使用账号设置
          </button>
          <button type="button" class="home-reminder-btn" :disabled="loading || saving" @click="keepDraft">
            保留草稿，采用最新版本
          </button>
        </div>
      </div>
      <div class="home-reminder-footer">
        <span role="status">{{
          saving ? '保存中…' : saved ? '已保存' : dirty ? '有未保存的修改' : '已读取账号设置'
        }}</span>
        <div class="home-reminder-actions">
          <button
            v-if="error"
            type="button"
            class="home-reminder-btn"
            :disabled="loading || saving"
            @click="load(true)"
          >
            重新读取
          </button>
          <button
            type="button"
            class="home-reminder-btn is-primary"
            :disabled="loading || saving || conflict || !dirty"
            @click="save"
          >
            {{ saving ? '保存中…' : error ? '重试保存' : '保存首页提醒设置' }}
          </button>
        </div>
      </div>
    </template>
    <div v-if="error" class="home-reminder-error" role="alert">
      <span>{{ error }}</span>
      <button
        v-if="!server"
        type="button"
        class="home-reminder-btn"
        :disabled="loading || saving"
        @click="load(false)"
      >
        重新读取
      </button>
    </div>
  </section>
</template>
<style scoped>
.home-reminder-settings {
  padding: 14px var(--wao-space-2);
  margin: var(--wao-space-2) 0 0;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
  font-size: var(--wao-font-body);
  line-height: 1.5;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.home-reminder-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.home-reminder-title {
  display: flex;
  gap: 8px;
  align-items: center;
  color: var(--wao-text);
  font-size: var(--wao-font-card-title);
}
.home-reminder-title i {
  color: var(--wao-text-2);
  font-size: var(--wao-font-section);
}
.home-reminder-link {
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  text-decoration: none;
}
.home-reminder-link:hover {
  color: var(--wao-text);
  text-decoration: underline;
}
.home-reminder-row {
  display: flex;
  justify-content: space-between;
  gap: 16px;
  align-items: center;
  padding: 11px 0;
  border-top: 1px solid var(--wao-divider);
}
.home-reminder-row > span {
  min-width: 0;
  display: grid;
  gap: 2px;
}
.home-reminder-row b {
  font-weight: 500;
  color: var(--wao-text);
}
.home-reminder-row small {
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
}
.home-reminder-conflict {
  padding: 10px 12px;
  border: 1px solid var(--wao-warning-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.home-reminder-conflict p {
  margin: 0;
  font-size: var(--wao-font-caption);
}
.home-reminder-footer {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  padding-top: 10px;
  border-top: 1px solid var(--wao-divider);
}
.home-reminder-footer span {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.home-reminder-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.home-reminder-btn {
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text);
  padding: 6px 12px;
  font-size: var(--wao-font-caption);
  font-family: inherit;
  cursor: pointer;
}
.home-reminder-btn:hover:not(:disabled) {
  background: var(--wao-bg-hover);
}
.home-reminder-btn.is-primary {
  border-color: var(--wao-primary);
  background: var(--wao-primary);
  color: var(--wao-on-primary);
}
.home-reminder-btn.is-primary:hover:not(:disabled) {
  background: var(--wao-primary-hover);
}
.home-reminder-btn:disabled {
  opacity: 0.5;
  cursor: default;
}
.home-reminder-error {
  padding: 8px 12px;
  border: 1px solid var(--wao-danger-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-caption);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
</style>
