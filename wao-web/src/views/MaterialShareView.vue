<script setup lang="ts">
import { computed, ref, watch, onBeforeUnmount, shallowRef } from 'vue'
import { useRoute } from 'vue-router'
import {
  fetchBundle,
  challenge,
  issueTicket,
  readMaterial,
  saveMaterial,
  type Bundle,
  type Challenge,
  type SharedEntry,
} from '@/api/materials'
import { formatResourceBytes } from '@/utils/resourceLibrary'
import { chatFileKind } from '@/utils/chatFilePreview'
import { copyToClipboard } from '@/utils/clipboard'
import { toast } from '@/composables/toast'
import WaoLogo from '@/components/WaoLogo.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoField from '@/components/ui/WaoField.vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import MaterialPreview from '@/components/files/MaterialPreview.vue'

const route = useRoute()
const token = computed(() => String(route.params.token))
const bundle = ref<Bundle>()
const error = ref('')
const failure = ref('')
const busy = ref(false)
const copied = ref(false)
const entry = ref<SharedEntry>()
const question = ref<Challenge>()
const answer = ref('')
const preview = ref(false)
const blob = shallowRef<Blob>()
let page: AbortController | undefined
let action: AbortController | undefined
let copyTimer: ReturnType<typeof setTimeout> | undefined

function close() {
  action?.abort()
  entry.value = question.value = blob.value = undefined
  answer.value = failure.value = ''
  busy.value = false
}

async function load() {
  close()
  page?.abort()
  bundle.value = undefined
  error.value = ''
  const controller = new AbortController()
  page = controller
  try {
    const result = await fetchBundle(token.value, controller.signal)
    if (!controller.signal.aborted) bundle.value = result
  } catch (e) {
    if (!controller.signal.aborted)
      error.value =
        (e as { status?: number })?.status === 404 || !/^[a-f0-9]{64}$/.test(token.value)
          ? '链接已过期、已停用或不存在'
          : '暂时无法读取资料包，请重试'
  }
}

watch(token, load, { immediate: true })
onBeforeUnmount(() => {
  clearTimeout(copyTimer)
  close()
  page?.abort()
})

function canPreview(item: SharedEntry) {
  return (
    item.byteSize <= 32 * 1024 * 1024 &&
    (chatFileKind(item.name, '') !== 'other' || /\.(png|jpe?g|gif|webp|avif|bmp)$/i.test(item.name))
  )
}

async function copyShareLink() {
  const ok = await copyToClipboard(window.location.href)
  if (ok) {
    copied.value = true
    clearTimeout(copyTimer)
    copyTimer = setTimeout(() => {
      copied.value = false
    }, 2000)
  }
  toast(ok ? '资料包链接已复制' : '复制失败，请手动复制', 'ri-link')
}

async function begin(item: SharedEntry, view: boolean) {
  close()
  entry.value = item
  preview.value = view
  const controller = new AbortController()
  action = controller
  busy.value = true
  try {
    const result = await challenge(token.value, item, controller.signal)
    if (!controller.signal.aborted) question.value = result
  } catch {
    if (!controller.signal.aborted) failure.value = '无法开始验证，资料可能已变更，请刷新。'
  } finally {
    if (!controller.signal.aborted) busy.value = false
  }
}

async function submitChallenge() {
  const item = entry.value
  const controller = action
  const q = question.value
  if (!item || !controller || !q || busy.value) return
  busy.value = true
  try {
    const url = await issueTicket(token.value, item, q.challengeId, answer.value, controller.signal)
    controller.signal.throwIfAborted()
    const result = await readMaterial(url, item.byteSize, controller.signal)
    controller.signal.throwIfAborted()
    if (preview.value) blob.value = result
    else {
      saveMaterial(result, item.name)
      close()
    }
  } catch (e) {
    if (controller.signal.aborted) return
    question.value = undefined
    failure.value =
      (e as { status?: number })?.status === 400
        ? '验证未通过，请重新验证。'
        : '读取失败，文件或分享可能已变更，请刷新。'
  } finally {
    if (!controller.signal.aborted) busy.value = false
  }
}
</script>

<template>
  <main class="delivery">
    <section class="delivery-card">
      <header class="share-topbar">
        <div class="share-brand">
          <WaoLogo wordmark />
          <span class="share-type-badge">资料分享</span>
        </div>
        <div v-if="bundle" class="share-actions">
          <template v-if="bundle.items.length === 1 && bundle.items[0]">
            <WaoButton size="small" @click="copyShareLink">
              <i :class="copied ? 'ri-check-line' : 'ri-link'" aria-hidden="true" />
              {{ copied ? '已复制' : '复制链接' }}
            </WaoButton>
            <WaoButton variant="primary" size="small" @click="begin(bundle.items[0], false)">
              <i class="ri-download-2-line" aria-hidden="true" />
              下载文件
            </WaoButton>
          </template>
          <WaoButton v-else variant="primary" size="small" @click="copyShareLink">
            <i :class="copied ? 'ri-check-line' : 'ri-link'" aria-hidden="true" />
            {{ copied ? '已复制' : '复制链接' }}
          </WaoButton>
        </div>
      </header>

      <template v-if="bundle">
        <h1 class="delivery-title">{{ bundle.title }}</h1>
        <div class="share-meta">
          <span class="share-meta-tag">{{ bundle.items.length }} 项文件</span>
          <span class="share-meta-tag">{{ bundle.followLatest ? '跟随原件更新' : '固定版本' }}</span>
          <span class="share-meta-tag">有效至 {{ bundle.expiresAt.slice(0, 16).replace('T', ' ') }}</span>
        </div>

        <div class="delivery-list">
          <article v-for="item in bundle.items" :key="item.position" class="delivery-row">
            <i class="ri-file-3-line delivery-file-icon" aria-hidden="true" />
            <div class="delivery-file-info">
              <strong class="delivery-file-name">{{ item.name }}</strong>
              <small class="delivery-file-meta">v{{ item.revision }} · {{ formatResourceBytes(item.byteSize) }}</small>
            </div>
            <div class="delivery-row-actions">
              <WaoButton v-if="canPreview(item)" size="small" @click="begin(item, true)">预览</WaoButton>
              <WaoButton size="small" @click="begin(item, false)">下载</WaoButton>
            </div>
          </article>
        </div>
      </template>

      <div v-else-if="error" class="state err">
        <i class="ri-link-unlink-m state-icon" aria-hidden="true" />
        <h1 class="state-title" role="alert">{{ error }}</h1>
        <p class="state-desc">请联系分享者确认链接状态或获取新链接。</p>
        <div class="state-actions">
          <WaoButton variant="primary" size="small" @click="load">刷新</WaoButton>
          <a class="share-secondary-link" href="/">返回 WAO</a>
        </div>
      </div>

      <div v-else class="state" role="status">
        <p class="state-desc">正在打开资料包…</p>
      </div>
    </section>

    <SettingsDialogShell
      v-if="entry"
      :title="entry.name"
      :width="blob ? '980px' : '440px'"
      :height="blob ? undefined : 'auto'"
      appearance="compact"
      @close="close"
    >
      <MaterialPreview
        v-if="blob"
        expanded
        :item="{
          kind: 'received',
          key: String(entry.position),
          bytes: entry.byteSize,
          url: '',
          name: entry.name,
          blob,
        }"
      />
      <form v-else class="delivery-challenge-form" @submit.prevent="submitChallenge">
        <p class="delivery-challenge-meta">v{{ entry.revision }} · {{ formatResourceBytes(entry.byteSize) }}</p>
        <template v-if="failure">
          <p class="delivery-challenge-error" role="alert">{{ failure }}</p>
          <div class="delivery-challenge-actions">
            <WaoButton size="small" @click="begin(entry, preview)">重新验证</WaoButton>
            <WaoButton size="small" @click="load">刷新资料包</WaoButton>
          </div>
        </template>
        <template v-else-if="question">
          <WaoField v-if="question.captchaEnabled" :label="question.question" v-slot="{ id }">
            <input
              :id="id"
              v-model.trim="answer"
              class="delivery-challenge-input"
              inputmode="numeric"
              required
              placeholder="填写计算结果"
            />
          </WaoField>
          <WaoButton
            type="submit"
            variant="primary"
            :loading="busy"
            :disabled="question.captchaEnabled && !answer"
          >
            {{ preview ? '确认预览' : '确认下载' }}
          </WaoButton>
        </template>
        <p v-else class="delivery-challenge-meta">正在验证链接…</p>
      </form>
    </SettingsDialogShell>
  </main>
</template>

<style scoped>
.delivery {
  box-sizing: border-box;
  width: 100%;
  min-height: 100dvh;
  overflow-x: clip;
  background: var(--wao-bg-sub);
  color: var(--wao-text);
  font-size: var(--wao-font-body);
  padding: var(--wao-space-4) var(--wao-space-2);
}
.delivery-card {
  box-sizing: border-box;
  max-width: 800px;
  margin: 0 auto;
  background: var(--wao-bg-card);
  border-radius: var(--wao-radius-card);
  border: 1px solid var(--wao-line);
  padding: var(--wao-space-3) var(--wao-space-4);
  overflow-wrap: anywhere;
}
.share-topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-2);
  flex-wrap: wrap;
  padding-bottom: var(--wao-space-2);
  border-bottom: 1px solid var(--wao-divider);
}
.share-brand {
  display: inline-flex;
  align-items: center;
  gap: var(--wao-space-1);
  min-width: 0;
  color: var(--wao-text);
}
.share-brand :deep(.wao-logo-symbol) {
  width: 24px;
  height: 24px;
}
.share-brand :deep(.wao-logo-name) {
  font-size: var(--wao-font-body);
}
.share-type-badge,
.share-meta-tag {
  display: inline-flex;
  align-items: center;
  padding: 2px 10px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  line-height: 1.5;
  white-space: nowrap;
}
.share-actions {
  display: inline-flex;
  align-items: center;
  gap: var(--wao-space-1);
  flex-wrap: wrap;
}
.delivery-title {
  margin: var(--wao-space-3) 0 0;
  font-size: var(--wao-font-title);
  font-weight: 700;
  line-height: 1.38;
  color: var(--wao-text);
}
.share-meta {
  margin-top: var(--wao-space-1);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--wao-space-1);
}
.delivery-list {
  margin-top: var(--wao-space-3);
}
.delivery-row {
  display: flex;
  align-items: center;
  gap: var(--wao-space-2);
  flex-wrap: wrap;
  padding: var(--wao-space-2) 0;
  border-top: 1px solid var(--wao-divider);
}
.delivery-file-icon {
  font-size: var(--wao-font-card-title);
  color: var(--wao-primary-text);
  flex-shrink: 0;
}
.delivery-file-info {
  flex: 1 1 220px;
  min-width: 0;
}
.delivery-file-name {
  display: block;
  font-size: var(--wao-font-body);
  font-weight: 600;
  color: var(--wao-text);
  line-height: 1.5;
}
.delivery-file-meta {
  display: block;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  line-height: 1.5;
}
.delivery-row-actions {
  display: inline-flex;
  align-items: center;
  gap: var(--wao-space-1);
  flex-shrink: 0;
}
.state {
  min-height: 220px;
  padding: var(--wao-space-4) var(--wao-space-2);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--wao-space-1);
  text-align: center;
}
.state-icon {
  font-size: var(--wao-font-stat);
  color: var(--wao-danger-strong);
}
.state-title {
  margin: 0;
  font-size: var(--wao-font-card-title);
  font-weight: 600;
  color: var(--wao-text);
  line-height: 1.4;
}
.state-desc {
  margin: 0;
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
  line-height: 1.6;
}
.state-actions {
  margin-top: var(--wao-space-1);
  display: inline-flex;
  align-items: center;
  gap: var(--wao-space-1);
}
.share-secondary-link {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 28px;
  padding: 3px 12px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font-size: var(--wao-font-caption);
  text-decoration: none;
}
.share-secondary-link:hover,
.share-secondary-link:focus-visible {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.delivery-challenge-form {
  padding: var(--wao-space-2);
}
.delivery-challenge-meta {
  margin: 0 0 var(--wao-space-2);
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
  line-height: 1.6;
}
.delivery-challenge-error {
  margin: 0 0 var(--wao-space-2);
  font-size: var(--wao-font-help);
  color: var(--wao-danger-strong);
  line-height: 1.6;
}
.delivery-challenge-actions {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
}
.delivery-challenge-input {
  box-sizing: border-box;
  width: 100%;
  padding: var(--wao-space-1);
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  color: var(--wao-text);
  margin-bottom: var(--wao-space-2);
}
@media (max-width: 640px) {
  .delivery {
    padding: var(--wao-space-2) var(--wao-space-1);
  }
  .delivery-card {
    padding: var(--wao-space-2);
  }
}
</style>
