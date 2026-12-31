<script setup lang="ts">
import { confirmDiscard } from '@/composables/confirmAction'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useSessionStore } from '@/stores/session'
import {
  fetchDiscoveryPreference,
  saveDiscoveryPreference,
  fetchDiscoveryCurrent,
  discoveryHttpStatus,
  type DiscoveryPreference,
} from '@/api/noteDiscoveries'
import AiSettingsToggleRow from '@/components/ui/AiSettingsToggleRow.vue'
const session = useSessionStore()
const preference = ref<DiscoveryPreference>(),
  draft = ref(false),
  loading = ref(false),
  saving = ref(false),
  error = ref(''),
  saved = ref(false),
  state = ref('')
let generation = 0
let owner = session.currentUser.id
let restoring = false
const restored = ref(false)
const version = ref(0),
  conflict = ref(false),
  storageError = ref('')
const draftKey = () => `wao-note-discovery-preference-draft-v1:${encodeURIComponent(owner)}`
const dirty = computed(() =>
  preference.value ? draft.value !== preference.value.enabled || conflict.value : restored.value,
)
function remember() {
  if (owner !== session.currentUser.id) return
  if (restoring) return
  try {
    if (dirty.value)
      localStorage.setItem(
        draftKey(),
        JSON.stringify({ enabled: draft.value, version: version.value }),
      )
    else if (preference.value) localStorage.removeItem(draftKey())
    storageError.value = ''
  } catch {
    storageError.value = '本机草稿保存失败，请保存到账号后再离开。'
  }
}
function resolve(keep: boolean) {
  if (!preference.value) return
  if (!keep) draft.value = preference.value.enabled
  version.value = preference.value.version
  conflict.value = false
  error.value = ''
  remember()
}
async function confirmLeave() {
  return (!dirty.value && !saving.value) || confirmDiscard('小记顺手发现设置尚未保存，确认离开吗？')
}
defineExpose({ confirmLeave })
async function load(preserve = false) {
  const mine = generation
  loading.value = true
  error.value = ''
  try {
    const value = await fetchDiscoveryPreference()
    if (mine !== generation) return
    const retained = preserve || dirty.value
    preference.value = value
    if (!retained) {
      draft.value = value.enabled
      version.value = value.version
    }
    conflict.value = version.value !== value.version
    const current = await fetchDiscoveryCurrent()
    if (mine === generation) state.value = current.automationState
  } catch (cause) {
    if (mine === generation)
      error.value = [404, 410].includes(discoveryHttpStatus(cause) ?? 0)
        ? '服务正在更新，自动发现暂不可用。'
        : '设置读取失败，请重试。'
  } finally {
    if (mine === generation) loading.value = false
  }
}
async function save() {
  if (!preference.value || saving.value || loading.value || conflict.value) return
  const mine = generation
  saving.value = true
  error.value = ''
  saved.value = false
  try {
    const value = await saveDiscoveryPreference(draft.value, version.value)
    if (mine !== generation) return
    preference.value = value
    draft.value = value.enabled
    version.value = value.version
    saved.value = true
    remember()
  } catch (cause) {
    if (mine !== generation) return
    if (discoveryHttpStatus(cause) === 409) {
      await load(true)
      conflict.value = true
      error.value = '设置已在其他窗口更新；你的选择已保留，请选择如何处理。'
    } else error.value = '设置没有保存成功，你的选择已保留，请重试。'
  } finally {
    if (mine === generation) saving.value = false
  }
}
watch(draft, () => {
  saved.value = false
  remember()
})
watch(
  () => session.currentUser.id,
  async () => {
    generation++
    const mine = generation
    owner = session.currentUser.id
    preference.value = undefined
    restored.value = false
    conflict.value = false
    saving.value = false
    saved.value = false
    restoring = true
    let raw: string | null = null
    try {
      raw = localStorage.getItem(draftKey())
    } catch {
      storageError.value = '本机设置草稿读取失败。'
    }
    await load()
    if (mine !== generation) return
    try {
      if (!raw) return
      const value = JSON.parse(raw)
      if (typeof value.enabled === 'boolean' && Number.isInteger(value.version)) {
        restored.value = true
        version.value = value.version
        draft.value = value.enabled
        conflict.value =
          !!preference.value && version.value !== (preference.value as DiscoveryPreference).version
      }
    } catch {
      storageError.value = '本机设置草稿读取失败。'
    } finally {
      restoring = false
    }
  },
  { immediate: true },
)
onBeforeUnmount(() => {
  remember()
  generation++
})
</script>
<template>
  <section class="discovery-preference card thin" aria-label="小记顺手发现设置">
    <div class="discovery-head">
      <h3 class="discovery-title">小记顺手发现</h3>
      <span v-if="loading" class="discovery-status" role="status">读取中…</span>
      <span v-else-if="saved" class="discovery-status is-saved" role="status">设置已保存</span>
    </div>
    <template v-if="preference">
      <AiSettingsToggleRow
        v-model="draft"
        title="自动分析本人小记"
        description="后台发现小记间的原文关联，可随时暂停，已有发现与收藏继续保留。"
        icon="ri-lightbulb-flash-line"
        control-label="自动分析本人小记"
        :disabled="saving || loading || (!preference.available && !preference.enabled)"
      />
      <p v-if="!preference.available" class="discovery-note">{{ preference.message }}</p>
      <p v-else-if="state === 'FAILED'" class="discovery-note">最近一次分析未完成，失败记录已保留。</p>
      <p v-else-if="state === 'DEFERRED'" class="discovery-note">分析暂时延后，稍后继续。</p>
    </template>
    <div class="discovery-actions">
      <button
        v-if="preference"
        type="button"
        class="discovery-btn discovery-btn-primary"
        :disabled="saving || loading || conflict"
        @click="save"
      >
        {{ saving ? '保存中…' : '保存顺手发现设置' }}
      </button>
      <button
        type="button"
        class="discovery-btn discovery-btn-neutral"
        :disabled="loading || saving"
        @click="load(true)"
      >
        重新读取设置
      </button>
    </div>
    <div v-if="conflict" class="discovery-conflict" role="alert">
      <p class="discovery-note">账号当前为{{ preference?.enabled ? '开启' : '暂停' }}；本机草稿保留。</p>
      <div class="discovery-actions">
        <button
          type="button"
          class="discovery-btn discovery-btn-neutral"
          :disabled="loading || saving"
          @click="resolve(true)"
        >
          保留草稿，基于最新版本
        </button>
        <button
          type="button"
          class="discovery-btn discovery-btn-neutral"
          :disabled="loading || saving"
          @click="resolve(false)"
        >
          使用账号当前设置
        </button>
      </div>
    </div>
    <p v-if="storageError" class="discovery-alert" role="alert">{{ storageError }}</p>
    <p v-if="error" class="discovery-alert" role="alert">
      <span>{{ error }}</span>
      <button
        type="button"
        class="discovery-btn discovery-btn-neutral"
        :disabled="loading || saving"
        @click="preference ? save() : load()"
      >
        重试
      </button>
    </p>
  </section>
</template>
<style scoped>
.discovery-preference {
  margin: 12px 0;
  padding: 20px 24px;
  font-size: var(--wao-font-help);
  line-height: 1.6;
  color: var(--wao-text);
  background: var(--wao-bg-card);
  border-radius: var(--wao-radius-card);
}
.discovery-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 4px;
}
.discovery-title {
  margin: 0;
  font-size: var(--wao-font-card-title);
  font-weight: 600;
  line-height: var(--wao-line-heading);
  color: var(--wao-text);
}
.discovery-status {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.discovery-status.is-saved {
  color: var(--wao-success-strong);
}
.discovery-note {
  margin: 8px 0 0;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.discovery-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 14px;
}
.discovery-btn {
  font: inherit;
  font-size: var(--wao-font-body);
  line-height: 1.4;
  min-height: 36px;
  padding: 7px 15px;
  border-radius: var(--wao-radius-control);
  cursor: pointer;
}
.discovery-btn:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}
.discovery-btn:disabled {
  opacity: 0.5;
  cursor: default;
}
.discovery-btn-primary {
  background: var(--wao-primary);
  color: var(--wao-on-primary);
  border: 1px solid var(--wao-primary);
}
.discovery-btn-primary:hover:not(:disabled) {
  background: var(--wao-primary-hover);
  border-color: var(--wao-primary-hover);
}
.discovery-btn-neutral {
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  border: 1px solid var(--wao-line-control);
}
.discovery-btn-neutral:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.discovery-conflict {
  margin-top: 14px;
  padding: 12px 14px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
}
.discovery-conflict .discovery-note {
  margin-top: 0;
  color: var(--wao-text-2);
}
.discovery-alert {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  margin: 12px 0 0;
  font-size: var(--wao-font-caption);
  color: var(--wao-danger-strong);
}
</style>
