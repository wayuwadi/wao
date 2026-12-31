<script setup lang="ts">
import { confirmDiscard } from '@/composables/confirmAction'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  fetchConversationDailyArchive,
  saveConversationDailyArchive,
  type ConversationDailyArchive,
} from '@/api/system'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoSwitch from '@/components/ui/WaoSwitch.vue'
import { useSessionStore } from '@/stores/session'
import { useDataStore } from '@/stores/data'
import { useSaveBeforeRefresh } from '@/composables/saveBeforeRefresh'
defineProps<{ standalone?: boolean }>()
const session = useSessionStore(),
  data = useDataStore(),
  owner = session.userId
const state = ref<ConversationDailyArchive | null>(null),
  enabled = ref(false)
const loading = ref(true),
  saving = ref(false),
  error = ref(''),
  storageError = ref(false)
const scrollEl = ref<HTMLElement>()
const hasScrollBottom = ref(false)
const draftKey = `wao-conversation-daily-archive-draft-v1:${owner}`
const toggleDisabled = computed(() => saving.value || (!enabled.value && (!state.value?.configured || !state.value.schedulerEnabled)))
const dirty = computed(() => !!state.value && enabled.value !== state.value.enabled)
let disposed = false,
  initialized = false
const alive = () => !disposed && session.userId === owner
function syncScrollFade() {
  const el = scrollEl.value
  if (!el) {
    hasScrollBottom.value = false
    return
  }
  hasScrollBottom.value = el.scrollHeight - el.scrollTop - el.clientHeight > 4
}
function retainDraft() {
  try {
    if (dirty.value) localStorage.setItem(draftKey, JSON.stringify({ enabled: enabled.value }))
    else localStorage.removeItem(draftKey)
    storageError.value = false
  } catch {
    storageError.value = true
  }
}
watch(enabled, () => {
  if (initialized && alive()) retainDraft()
})
watch([loading, state, error, storageError], () => {
  void nextTick(syncScrollFade)
})
async function load() {
  loading.value = true
  error.value = ''
  try {
    const latest = await fetchConversationDailyArchive()
    if (!alive()) return
    state.value = latest
    if (!initialized) {
      enabled.value = latest.enabled
      try {
        const draft = JSON.parse(localStorage.getItem(draftKey) ?? 'null')
        if (typeof draft?.enabled === 'boolean') enabled.value = draft.enabled
      } catch {
        storageError.value = true
      }
      initialized = true
    }
  } catch (e) {
    if (alive()) error.value = e instanceof Error ? e.message : '私聊备份读取失败'
  } finally {
    if (alive()) loading.value = false
  }
}
async function save() {
  if (!state.value || loading.value || saving.value || !alive()) return false
  saving.value = true
  error.value = ''
  try {
    const saved = await saveConversationDailyArchive({
      enabled: enabled.value,
      expectedEnabled: state.value.enabled,
    })
    if (!alive()) return false
    state.value = saved
    enabled.value = saved.enabled
    retainDraft()
    return true
  } catch (e) {
    if (alive()) error.value = e instanceof Error ? e.message : '保存失败，请重试'
    return false
  } finally {
    if (alive()) saving.value = false
  }
}
async function confirmLeave() {
  if (saving.value) return false
  if (!storageError.value || !dirty.value) return true
  return confirmDiscard('归档草稿未能保存在本机，确认放弃未保存修改吗？')
}
function beforeUnload(e: BeforeUnloadEvent) {
  if (saving.value || (dirty.value && storageError.value)) {
    e.preventDefault()
    e.returnValue = ''
  }
}
useSaveBeforeRefresh(async () => {
  if (dirty.value && !(await save())) throw new Error(error.value || '私聊备份尚未保存')
})
onMounted(() => {
  window.addEventListener('beforeunload', beforeUnload)
  window.addEventListener('resize', syncScrollFade)
  void load()
})
onBeforeUnmount(() => {
  disposed = true
  window.removeEventListener('beforeunload', beforeUnload)
  window.removeEventListener('resize', syncScrollFade)
})
defineExpose({ confirmLeave, reload: load })
</script>

<template>
  <section class="daily-archive" :class="{ standalone }" aria-label="双人私聊备份">
    <div class="archive-body-wrap" :class="{ 'has-scroll-bottom': hasScrollBottom }">
      <div ref="scrollEl" class="archive-body" @scroll="syncScrollFade">
        <h3 v-if="!standalone">私聊备份</h3>
        <p v-if="loading" class="archive-meta" aria-busy="true">正在读取备份设置…</p>
        <template v-else-if="state">
          <label v-if="standalone" class="archive-toggle-row">
            <span class="archive-toggle-title">启用私聊备份</span>
            <WaoSwitch
              v-model="enabled"
              aria-label="启用私聊备份"
              :disabled="toggleDisabled"
            />
          </label>
          <div v-else class="im-setting-options">
            <button
              type="button"
              role="switch"
              :aria-checked="enabled"
              :disabled="toggleDisabled"
              @click="enabled = !enabled"
            >
              启用私聊备份<span />
            </button>
          </div>
          <div class="archive-info-surface">
            <div class="archive-info-row">
              <span class="archive-info-label">双人知识库</span>
              <span class="archive-info-value">{{
                data.kbById(state.kbId)?.name || state.kbId || '尚未配置'
              }}</span>
            </div>
            <div class="archive-info-row">
              <span class="archive-info-label">运行状态</span>
              <span class="archive-info-value">
                <template v-if="!state.configured">原归档库未配置或权限不符，仅双人共享原库可启用</template>
                <template v-else-if="!state.schedulerEnabled">当前服务未启用私聊备份调度</template>
                <template v-else-if="state.enabled">
                  下次运行：{{ state.nextRunAt?.replace('T', ' ').slice(0, 16) || '等待下一次午夜' }}（上海时间）
                </template>
                <template v-else>已暂停私聊备份</template>
              </span>
            </div>
            <div v-if="state.latestRun" class="archive-info-row">
              <span class="archive-info-label">最近归档</span>
              <span class="archive-info-value">
                {{ state.latestRun.archiveDate }} ·
                {{
                  {
                    RUNNING: '已领取，等待结果；当天不重试',
                    SUCCESS: state.latestRun.messageCount === 0 ? '当天没有可备份的消息' : '已保存',
                    FAILED: '失败，当天不自动重试',
                  }[state.latestRun.status]
                }}<span v-if="state.latestRun.messageCount != null">
                  · {{ state.latestRun.messageCount }} 条消息</span
                >
              </span>
            </div>
            <p v-if="state.latestRun?.errorCode" class="error archive-note">{{ state.latestRun.errorCode }}</p>
            <p class="archive-note">
              每天上海 00:00 仅备份娃哥和娃弟前一天私聊文字与附件引用，跳过已撤回消息，不补扫历史、不同步表情。
            </p>
          </div>
        </template>
        <div v-if="error" class="archive-error-bar error" role="alert">
          <span>{{ error }}</span>
          <WaoButton :disabled="saving || loading" @click="load">重新读取并保留草稿</WaoButton>
        </div>
        <p v-if="storageError" class="error archive-note" role="alert">本机草稿保存失败，请保存后再离开。</p>
      </div>
    </div>
    <footer v-if="!loading && state" class="archive-footer">
      <span class="archive-status">{{ saving ? '保存中…' : dirty ? '有待保存修改' : '已保存' }}</span>
      <WaoButton
        variant="primary"
        class="save"
        :disabled="saving || !dirty || (enabled && (!state.configured || !state.schedulerEnabled))"
        @click="save"
      >
        保存私聊备份
      </WaoButton>
    </footer>
  </section>
</template>

<style scoped>
.daily-archive {
  display: flex;
  flex-direction: column;
  min-height: 0;
  gap: var(--wao-space-2);
}

.standalone {
  padding: 0 var(--wao-space-3) var(--wao-space-2);
}

.archive-body-wrap {
  position: relative;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.archive-body-wrap::after {
  content: '';
  position: absolute;
  inset-inline: 0;
  bottom: 0;
  height: 20px;
  pointer-events: none;
  opacity: 0;
  background: linear-gradient(to top, var(--wao-bg-card), transparent);
  transition: opacity 0.14s ease;
}

.archive-body-wrap.has-scroll-bottom::after {
  opacity: 1;
}

.archive-body {
  display: grid;
  gap: var(--wao-space-2);
  max-height: min(56dvh, 380px);
  overflow-y: auto;
  overscroll-behavior: contain;
  padding-bottom: var(--wao-space-2);
}

h3 {
  font-size: var(--wao-font-card-title);
  font-weight: var(--wao-weight-heading);
  margin: 0;
  color: var(--wao-text);
}

.archive-toggle-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-2);
  padding: 6px 2px;
  cursor: pointer;
}

.archive-toggle-title {
  color: var(--wao-text);
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
}

.archive-info-surface {
  display: grid;
  gap: 10px;
  padding: 12px 14px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
}

.archive-info-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--wao-space-2);
  font-size: var(--wao-font-help);
  line-height: 1.5;
}

.archive-info-label {
  flex: none;
  color: var(--wao-text-3);
}

.archive-info-value {
  color: var(--wao-text);
  text-align: right;
  overflow-wrap: anywhere;
}

.archive-meta,
.archive-note {
  margin: 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  line-height: 1.55;
  overflow-wrap: anywhere;
}

.archive-error-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--wao-space-1);
  font-size: var(--wao-font-help);
}

.error {
  color: var(--wao-danger-strong);
}

.archive-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--wao-space-1);
  padding-top: var(--wao-space-2);
  border-top: 1px solid var(--wao-divider);
}

.archive-status {
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
}
</style>
