<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, useId } from 'vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import {
  createDrawingShare,
  drawingShareUrl,
  listDrawingShares,
  revokeDrawingShare,
  type DrawingShareLink,
  type DrawingShareValidity,
} from '@/api/drawingShare'
import { copyToClipboard } from '@/utils/clipboard'

const props = defineProps<{ drawingId: string; title: string }>()
const emit = defineEmits<{ close: [] }>()
const entries = ref<DrawingShareLink[]>([])
const shownAddress = ref<DrawingShareLink>()
const validity = ref<DrawingShareValidity>('7d')
const validityId = useId()
const validitySelect = ref<HTMLSelectElement>()
const loading = ref(false)
const loaded = ref(false)
const busy = ref(false)
const error = ref('')
const notice = ref('')
const request = new AbortController()

function onKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || busy.value) return
  event.preventDefault()
  emit('close')
}

async function load() {
  loading.value = true
  error.value = ''
  try {
    entries.value = await listDrawingShares(props.drawingId, request.signal)
    if (request.signal.aborted) return
    loaded.value = true
  } catch {
    if (!request.signal.aborted) error.value = '无法读取分享链接，请重试'
  } finally {
    loading.value = false
  }
  if (loaded.value && !request.signal.aborted) {
    await nextTick()
    if (!request.signal.aborted) validitySelect.value?.focus()
  }
}

async function create() {
  if (busy.value || !loaded.value) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    const link = await createDrawingShare(props.drawingId, validity.value)
    if (request.signal.aborted) return
    shownAddress.value = link
    entries.value = [link, ...entries.value]
    notice.value = '链接已生成，可以复制发送'
  } catch {
    if (!request.signal.aborted) error.value = '生成链接失败，请重试'
  } finally {
    busy.value = false
  }
}

async function revoke(entry: DrawingShareLink) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    await revokeDrawingShare(props.drawingId, entry.id)
    if (request.signal.aborted) return
    entries.value = entries.value.filter(({ id }) => id !== entry.id)
    if (shownAddress.value?.id === entry.id) shownAddress.value = undefined
    notice.value = '链接已撤销'
  } catch {
    if (!request.signal.aborted) error.value = '撤销失败，请重试'
  } finally {
    busy.value = false
  }
}

async function copy(entry: DrawingShareLink) {
  if (!entry.token) return
  const copied = await copyToClipboard(drawingShareUrl(entry.token))
  if (request.signal.aborted || !entries.value.some(({ id }) => id === entry.id)) return
  if (!copied) shownAddress.value = entry
  notice.value = copied ? '链接已复制' : '复制失败，请手动复制地址'
}

const formatTime = (value: string) => new Date(value).toLocaleString()

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
  void load()
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  request.abort()
})
</script>

<template>
  <SettingsDialogShell
    title="分享草图"
    :description="title"
    width="600px"
    height="auto"
    appearance="compact"
    :close-disabled="busy"
    @close="emit('close')"
  >
    <div class="drawing-share-settings">
      <p v-if="loading" class="share-status" role="status">正在读取分享链接…</p>
      <template v-else-if="loaded">
        <form class="share-create-surface" @submit.prevent="create">
          <div class="share-choice">
            <label :for="validityId">有效期</label>
            <select
              :id="validityId"
              ref="validitySelect"
              v-model="validity"
              autofocus
              :disabled="busy"
            >
              <option value="1h">1 小时</option>
              <option value="1d">1 天</option>
              <option value="7d">7 天（默认）</option>
              <option value="permanent">长期有效，直到撤销</option>
            </select>
          </div>
          <WaoButton
            type="submit"
            variant="primary"
            :loading="busy"
            :disabled="busy || entries.length >= 20"
          >
            生成只读链接
          </WaoButton>
        </form>
        <p v-if="entries.length >= 20" class="share-hint">最多可有 20 个有效链接，撤销一个后可继续生成。</p>
        <section v-if="shownAddress?.token" class="share-address" aria-label="分享链接地址">
          <label class="share-url">
            <span>分享地址</span>
            <input
              :value="drawingShareUrl(shownAddress.token)"
              readonly
              @focus="($event.target as HTMLInputElement).select()"
            />
          </label>
        </section>
        <section aria-label="有效链接" class="share-links">
          <div class="share-links-head">
            <h3>有效链接</h3>
            <span class="share-count">{{ entries.length }}/20</span>
          </div>
          <p v-if="!entries.length" class="share-empty">还没有分享链接。</p>
          <ul v-else>
            <li v-for="entry in entries" :key="entry.id">
              <div class="share-link-meta">
                <span class="share-link-created">生成于 {{ formatTime(entry.createdAt) }}</span>
                <span class="share-link-expiry">
                  {{ entry.expiresAt ? `到期于 ${formatTime(entry.expiresAt)}` : '长期有效' }}
                </span>
                <span v-if="!entry.token" class="share-link-expiry">无法从此处复制原链接</span>
              </div>
              <div class="share-link-actions">
                <WaoButton v-if="entry.token" variant="secondary" size="sm" :disabled="busy" @click="copy(entry)">
                  复制链接
                </WaoButton>
                <WaoButton variant="danger" size="sm" :disabled="busy" @click="revoke(entry)">
                  撤销链接
                </WaoButton>
              </div>
            </li>
          </ul>
        </section>
      </template>
      <p v-if="error" class="share-error" role="alert">
        <span>{{ error }}</span>
        <WaoButton v-if="!loaded && !loading" variant="secondary" size="sm" @click="load">重试</WaoButton>
      </p>
      <p v-if="notice" class="share-notice" role="status">{{ notice }}</p>
    </div>
    <template #footer>
      <div class="share-footer">
        <WaoButton variant="secondary" :disabled="busy" @click="emit('close')">关闭</WaoButton>
      </div>
    </template>
  </SettingsDialogShell>
</template>

<style scoped>
.drawing-share-settings {
  display: grid;
  gap: var(--wao-space-2);
  padding: var(--wao-space-2) var(--wao-space-3) var(--wao-space-3);
}
p,
h3,
ul {
  margin: 0;
}
h3 {
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
}
ul {
  list-style: none;
  padding: 0;
}
.share-create-surface {
  display: flex;
  flex-wrap: wrap;
  align-items: end;
  gap: var(--wao-space-2);
  padding: var(--wao-space-2);
  background: var(--wao-bg-sub);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
}
.share-choice {
  display: grid;
  flex: 1 1 12rem;
  min-width: 0;
  gap: var(--wao-space-1);
}
.share-choice label,
.share-url span {
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text-2);
}
.share-address {
  display: flex;
}
.share-url {
  display: grid;
  flex: 1 1 16rem;
  min-width: 0;
  gap: var(--wao-space-1);
}
select,
input {
  min-width: 0;
  min-height: var(--wao-control-height);
  padding: 0 var(--wao-space-1);
  font: inherit;
  font-size: var(--wao-font-body);
  color: var(--wao-text);
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
}
select:focus-visible,
input:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 1px;
}
.share-links {
  display: grid;
  gap: var(--wao-space-1);
}
.share-links-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
}
.share-count,
.share-empty,
.share-hint,
.share-status {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.share-link-meta {
  display: grid;
  gap: 2px;
  min-width: 0;
}
.share-link-created {
  color: var(--wao-text);
  font-size: var(--wao-font-help);
}
.share-link-expiry {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.share-link-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--wao-space-1);
}
li {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  padding: var(--wao-space-1) 0;
  border-top: 1px solid var(--wao-line);
}
.share-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-help);
}
.share-notice {
  color: var(--wao-success-strong);
  font-size: var(--wao-font-help);
}
.share-footer {
  display: flex;
  justify-content: flex-end;
}
@media (pointer: coarse) {
  select,
  input,
  .drawing-share-settings button {
    min-height: 44px;
  }
}
</style>
