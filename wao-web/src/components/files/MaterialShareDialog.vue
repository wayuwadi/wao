<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { createShare } from '@/api/materials'
import type { Material } from '@/utils/materials'
import { copyText } from '@/utils/clipboard'
import { absoluteUrl } from '@/utils/share'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoField from '@/components/ui/WaoField.vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import MaterialIcon from './MaterialIcon.vue'
const props = defineProps<{ items: Material[] }>()
const emit = defineEmits<{ close: []; manage: [] }>()
// Freeze exactly the versions reviewed here. The server rejects stale choices.
const entries = props.items.flatMap((r) => (r.kind === 'private' ? [r] : []))
const excluded = props.items.filter((r) => r.kind !== 'private')
const title = ref(entries.length === 1 ? entries[0]!.name.slice(0, 120) : ''),
  days = ref(7),
  follow = ref(false)
const url = ref(''),
  busy = ref(false),
  error = ref(''),
  copied = ref(false)
const valid = computed(
  () =>
    title.value.trim() &&
    Number.isInteger(days.value) &&
    days.value >= 1 &&
    days.value <= 365 &&
    entries.length > 0 &&
    entries.length <= 30,
)
let disposed = false
let copyFeedbackTimer: ReturnType<typeof setTimeout> | null = null
function clearCopyTimer() {
  if (copyFeedbackTimer !== null) {
    clearTimeout(copyFeedbackTimer)
    copyFeedbackTimer = null
  }
}
async function copyShareUrl() {
  if (!url.value) return
  await copyText(url.value, '已复制资料包链接')
  if (disposed) return
  copied.value = true
  clearCopyTimer()
  copyFeedbackTimer = setTimeout(() => {
    copied.value = false
    copyFeedbackTimer = null
  }, 2000)
}
function onKeydown(event: KeyboardEvent) {
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && !url.value) {
    if (!valid.value || busy.value) return
    event.preventDefault()
    void submit()
  }
}
onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => {
  disposed = true
  clearCopyTimer()
  window.removeEventListener('keydown', onKeydown)
})
async function submit() {
  if (!valid.value || busy.value || url.value) return
  busy.value = true
  error.value = ''
  try {
    const token = await createShare(
      title.value.trim(),
      days.value,
      follow.value,
      entries.map((r) => r.personal),
    )
    if (!disposed) url.value = absoluteUrl('/s/m/' + token)
  } catch (e) {
    error.value = e instanceof Error ? e.message : '创建结果未确认，请先到分享管理核对'
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <SettingsDialogShell
    :title="url ? '资料包已创建' : '分享资料包'"
    icon="ri-share-forward-line"
    appearance="compact"
    width="528px"
    height="auto"
    :close-disabled="busy"
    @close="emit('close')"
  >
    <form class="bundle" @submit.prevent="submit">
      <template v-if="url">
        <div class="share-summary">
          <strong>{{ title }} · {{ entries.length }} 项</strong>
          <small>{{ follow ? '跟随原件更新' : '固定本次版本' }} · {{ days }} 天有效</small>
        </div>
        <div class="share-link-row">
          <input
            aria-label="分享链接"
            :value="url"
            readonly
            @focus="($event.target as HTMLInputElement).select()"
          />
          <WaoButton variant="primary" @click="copyShareUrl">
            <i :class="copied ? 'ri-check-line' : 'ri-file-copy-line'" aria-hidden="true" />
            {{ copied ? '已复制' : '复制链接' }}
          </WaoButton>
        </div>
      </template>
      <template v-else>
        <strong>{{ entries.length }} 项个人资料</strong>
        <div v-if="entries.length" class="entries">
          <div v-for="r in entries" :key="r.key" class="line">
            <MaterialIcon :item="r" /><span>{{ r.name }}</span
            ><small>v{{ r.personal.revision }} · {{ r.size }}</small>
          </div>
        </div>
        <details v-if="excluded.length" open>
          <summary>已排除 {{ excluded.length }} 项 · 仅个人资料可加入</summary>
          <p>{{ excluded.map((r) => r.name).join('、') }}</p>
        </details>
        <p v-if="entries.length > 30" class="share-error" role="alert">每个资料包最多 30 项，请减少选择。</p>
        <template v-if="entries.length && entries.length <= 30">
          <WaoField label="对外标题" v-slot="{ id }"
            ><input
              :id="id"
              v-model="title"
              placeholder="如 春季企划 · 交付材料"
              required
              maxlength="120"
              :disabled="busy"
          /></WaoField>
          <WaoField label="有效期（天）" v-slot="{ id }"
            ><input
              :id="id"
              v-model.number="days"
              type="number"
              min="1"
              max="365"
              required
              :disabled="busy"
          /></WaoField>
          <div class="version-options">
            <label class="radio-option"
              ><input type="radio" v-model="follow" :value="false" :disabled="busy" />
              固定本次版本</label
            ><label class="radio-option"
              ><input type="radio" v-model="follow" :value="true" :disabled="busy" />
              跟随原件更新</label
            >
          </div>
          <p v-if="error" class="share-error" role="alert">
            <span>{{ error }}</span>
            <WaoButton size="small" @click="emit('manage')">核对分享记录</WaoButton>
          </p>
        </template>
      </template>
    </form>
    <template #footer>
      <div class="share-footer">
        <template v-if="url">
          <a class="share-open-link" :href="url" target="_blank" rel="noopener noreferrer">查看接收页 ↗</a>
          <div class="share-footer-actions">
            <WaoButton @click="emit('manage')">分享管理</WaoButton>
            <WaoButton @click="emit('close')">关闭</WaoButton>
          </div>
        </template>
        <template v-else-if="entries.length && entries.length <= 30">
          <div class="share-footer-actions">
            <WaoButton :disabled="busy" @click="emit('close')">取消</WaoButton>
            <WaoButton variant="primary" :loading="busy" :disabled="!valid" @click="submit">生成分享链接</WaoButton>
          </div>
        </template>
        <template v-else>
          <div class="share-footer-actions">
            <WaoButton @click="emit('close')">返回选择</WaoButton>
          </div>
        </template>
      </div>
    </template>
  </SettingsDialogShell>
</template>
<style scoped>
.bundle,
.entries {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-2);
  overflow: auto;
}
.bundle {
  padding: var(--wao-space-2) var(--wao-space-3) var(--wao-space-3);
  min-height: 0;
  max-height: 76dvh;
  color: var(--wao-text);
  font-size: var(--wao-font-body);
}
.bundle > * {
  flex-shrink: 0;
}
.share-summary {
  display: grid;
  gap: var(--wao-space-1);
}
.share-link-row {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  min-width: 0;
}
.share-link-row input {
  flex: 1;
  min-width: 0;
  min-height: var(--wao-control-height);
  font-family: var(--wao-font-mono);
  font-size: var(--wao-font-help);
}
.entries,
details {
  max-height: 18dvh;
  overflow: auto;
  padding: var(--wao-space-2);
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
}
.line {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  flex-wrap: wrap;
}
.version-options {
  display: flex;
  align-items: center;
  gap: var(--wao-space-3);
  flex-wrap: wrap;
}
.radio-option {
  display: inline-flex;
  align-items: center;
  gap: var(--wao-space-1);
  color: var(--wao-text);
  cursor: pointer;
}
.share-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-2);
  flex-wrap: wrap;
}
.share-footer-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--wao-space-1);
  margin-left: auto;
}
.share-open-link {
  color: var(--wao-primary-text);
  font-size: var(--wao-font-body);
  text-decoration: none;
}
.share-open-link:hover {
  text-decoration: underline;
}
.share-open-link:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}
.share-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  color: var(--wao-danger-strong);
}
span {
  flex: 1;
  min-width: 0;
}
p,
small {
  margin: 0;
  color: var(--wao-text-2);
  line-height: var(--wao-line-body);
  font-size: var(--wao-font-help);
}
strong,
p,
span {
  overflow-wrap: anywhere;
}
details {
  color: var(--wao-warning-strong);
}
summary {
  cursor: pointer;
}
input:not([type='radio']) {
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
  padding: var(--wao-space-1) var(--wao-space-2);
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
}
input:not([type='radio']):focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 1px;
}
</style>
