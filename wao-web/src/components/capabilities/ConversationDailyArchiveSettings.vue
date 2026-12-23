<script setup lang="ts">
import { confirmDiscard } from '@/composables/confirmAction'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  fetchConversationDailyArchive,
  saveConversationDailyArchive,
  type ConversationDailyArchive,
} from '@/api/system'
import AiSettingsToggleRow from '@/components/ui/AiSettingsToggleRow.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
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
const draftKey = `wao-conversation-daily-archive-draft-v1:${owner}`
const toggleDisabled = computed(() => saving.value || (!enabled.value && (!state.value?.configured || !state.value.schedulerEnabled)))
const dirty = computed(() => !!state.value && enabled.value !== state.value.enabled)
let disposed = false,
  initialized = false
const alive = () => !disposed && session.userId === owner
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
  void load()
})
onBeforeUnmount(() => {
  disposed = true
  window.removeEventListener('beforeunload', beforeUnload)
})
defineExpose({ confirmLeave, reload: load })
</script>

<template>
  <section class="daily-archive" :class="{ standalone }" aria-label="双人私聊备份">
    <h3 v-if="!standalone">私聊备份</h3>
    <p>
      每天上海时间 00:00，备份娃哥和娃弟前一天的 WAO 私聊。只保存文字和附件引用，跳过已撤回消息，不补扫历史、不同步表情。
    </p>
    <p v-if="loading" aria-busy="true">正在读取备份设置…</p>
    <template v-else-if="state">
      <AiSettingsToggleRow v-if="standalone" v-model="enabled" title="启用私聊备份" control-label="启用私聊备份"
        icon="ri-chat-3-line" description="只备份双方私聊，不包含群聊和机器人消息。"
        :disabled="toggleDisabled" />
      <div v-else class="im-setting-options">
        <button type="button" role="switch" :aria-checked="enabled" :disabled="toggleDisabled"
          @click="enabled = !enabled">
          启用私聊备份<span />
        </button>
      </div>
      <p>
        双人知识库 · {{
          data.kbById(state.kbId)?.name || state.kbId || '尚未配置'
        }}
      </p>
      <p v-if="!state.configured">原归档库未配置或权限不符。仅双人共享的原库可以启用备份。</p>
      <p v-else-if="!state.schedulerEnabled">当前服务未启用私聊备份调度。</p>
      <p v-else-if="state.enabled">
        下次运行：{{ state.nextRunAt?.replace('T', ' ').slice(0, 16) || '等待下一次午夜' }}（上海时间）
      </p>
      <p v-else>已暂停私聊备份。</p>
      <p v-if="state.latestRun">
        最近归档：{{ state.latestRun.archiveDate }} ·
        {{
          {
            RUNNING: '已领取，等待结果；当天不重试',
            SUCCESS: state.latestRun.messageCount === 0 ? '当天没有可备份的消息' : '已保存',
            FAILED: '失败，当天不自动重试',
          }[state.latestRun.status]
        }}<span v-if="state.latestRun.messageCount != null">
          · {{ state.latestRun.messageCount }} 条消息</span
        >
      </p>
      <p v-if="state.latestRun?.errorCode" class="error">{{ state.latestRun.errorCode }}</p>
      <p class="muted">
        附件仍需原会话权限。归档后撤回的文字会保留在备份中。
      </p>
      <footer>
        <span>{{ saving ? '保存中…' : dirty ? '有待保存修改' : '已保存' }}</span
        ><WaoButton
          variant="primary"
          class="save"
          :disabled="saving || !dirty || (enabled && (!state.configured || !state.schedulerEnabled))"
          @click="save"
        >
          保存私聊备份
        </WaoButton>
      </footer>
    </template>
    <div v-if="error" class="error" role="alert">
      {{ error }}<WaoButton :disabled="saving || loading" @click="load">重新读取并保留草稿</WaoButton>
    </div>
    <p v-if="storageError" class="error" role="alert">本机草稿保存失败，请保存后再离开。</p>
  </section>
</template>

<style scoped>
.daily-archive {
  display: grid;
  gap: var(--wao-space-1);
  padding-top: var(--wao-space-1);
}
.standalone {
  padding: var(--wao-space-2);
}
.standalone footer {
  position: sticky;
  bottom: 0;
  background: var(--wao-bg-card);
  padding-block: var(--wao-space-1);
}
h3 {
  font-size: var(--wao-font-card-title);
  margin: 0;
}
p, footer {
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.error {
  color: var(--wao-danger-strong);
}
footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--wao-space-1);
}
</style>
