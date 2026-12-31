<script setup lang="ts">
import WaoLogo from '@/components/WaoLogo.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
/**
 * 公开分享页（免登录）—— 文档或小记的只读视图。
 */
import { computed, onMounted, onBeforeUnmount, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { readPublicNote, publicNoteUrl } from '@/api/notePublicShare'
import { copyToClipboard } from '@/utils/clipboard'
import { toast } from '@/composables/toast'
import type { SharedDoc } from '@/types'
import KnowledgeSheet from '@/components/knowledge/KnowledgeSheet.vue'
import { WORKBOOK_NODE } from '@/utils/knowledgeSheet'
import MarkdownEditor from '@/components/ui/MarkdownEditor.vue'

const props = defineProps<{ embeddedToken?: string }>()
const route = useRoute()
const docId = computed(() => String(route.params.id))
const token = computed(() => props.embeddedToken ?? (typeof route.params.token === 'string' ? route.params.token : ''))
const expiresAt = ref('')
let requestId = 0
let expiryTimer: ReturnType<typeof setTimeout> | undefined
let copyTimer: ReturnType<typeof setTimeout> | undefined

const shared = ref<SharedDoc | null>(null)
const isWorkbook = computed(() => shared.value?.content?.document?.type === WORKBOOK_NODE)
const loading = ref(true)
const error = ref('')
const canRetry = ref(false)
const copied = ref(false)

async function load() {
  const request = ++requestId
  clearTimeout(expiryTimer)
  loading.value = true
  error.value = ''
  canRetry.value = false
  shared.value = null
  try {
    if (token.value) {
      const result = await readPublicNote(token.value)
      if (request !== requestId) return
      shared.value = result.doc
      expiresAt.value = result.expiresAt
      expiryTimer = setTimeout(() => {
        shared.value = null
        canRetry.value = false
        error.value = '分享链接已到期，请联系作者获取新的分享链接。'
      }, Math.max(0, new Date(result.expiresAt).getTime() - Date.now()))
    } else {
      error.value = '此旧分享链接已停用，请文档作者生成限时分享链接。'
      expiresAt.value = ''
    }
  } catch (cause) {
    if (request !== requestId) return
    shared.value = null
    const failure = cause as { status?: number; response?: { status?: number } }
    const status = failure?.status ?? failure?.response?.status
    canRetry.value = status !== 404 && status !== 410
    error.value = !canRetry.value
      ? '分享链接无效、已撤销或已到期。文档和小记需要作者主动生成限时分享链接。'
      : '分享内容加载失败，请重试。'
  } finally {
    if (request === requestId) loading.value = false
  }
}

function recheck() {
  if (token.value && document.visibilityState === 'visible') void load()
}

onMounted(() => {
  void load()
  document.addEventListener('visibilitychange', recheck)
})

onBeforeUnmount(() => {
  requestId++
  clearTimeout(expiryTimer)
  clearTimeout(copyTimer)
  document.removeEventListener('visibilitychange', recheck)
})

watch([docId, token], load)

const mdUrl = computed(() => (token.value ? publicNoteUrl(token.value, true) : ''))
const originalUrl = computed(() =>
  shared.value ? `/kb/${shared.value.kbId}?doc=${encodeURIComponent(shared.value.id)}` : '/kb',
)

async function copyMd() {
  const ok = await copyToClipboard(mdUrl.value)
  if (ok) {
    copied.value = true
    clearTimeout(copyTimer)
    copyTimer = setTimeout(() => {
      copied.value = false
    }, 2000)
  }
  toast(ok ? 'Markdown 链接已复制' : '复制失败，请手动复制', 'ri-file-copy-line')
}
</script>

<template>
  <main class="share-page" :class="{ 'share-page-embedded': embeddedToken }">
    <article class="share-card" :class="{ 'workbook-card': isWorkbook }">
      <header class="share-topbar">
        <div class="share-brand">
          <WaoLogo wordmark />
          <span class="share-type-badge">{{ shared?.note ? '小记分享' : '文档分享' }}</span>
        </div>
        <div v-if="shared" class="share-actions">
          <WaoButton v-if="mdUrl" size="small" @click="copyMd">
            <i :class="copied ? 'ri-check-line' : 'ri-file-copy-line'" aria-hidden="true"></i>
            {{ copied ? '已复制' : '复制 Markdown' }}
          </WaoButton>
          <a class="locate share-primary-link" :href="originalUrl">
            <i class="ri-external-link-line" aria-hidden="true"></i>
            打开原文档
          </a>
        </div>
      </header>

      <div v-if="loading" class="state" role="status">
        <p class="state-title">正在加载分享内容…</p>
      </div>

      <div v-else-if="error" class="state err" role="alert">
        <i class="ri-link-unlink-m state-icon" aria-hidden="true"></i>
        <p class="state-title">{{ error }}</p>
        <p v-if="!canRetry" class="state-desc">请联系分享者获取新链接。</p>
        <div class="state-actions">
          <WaoButton v-if="canRetry" variant="primary" size="small" @click="load">重新加载</WaoButton>
          <a v-else class="share-secondary-link" href="/">返回 WAO</a>
        </div>
      </div>

      <template v-else-if="shared">
        <h1 class="title">{{ shared.title || (shared.note ? '未命名小记' : '未命名文档') }}</h1>

        <div v-if="expiresAt || shared.updated" class="share-meta">
          <span v-if="expiresAt" class="share-meta-tag">有效至 {{ new Date(expiresAt).toLocaleString() }}</span>
          <span v-if="shared.updated" class="share-meta-tag">更新于 {{ shared.updated.slice(0, 10) }}</span>
        </div>

        <div v-if="isWorkbook" class="shared-workbook">
          <KnowledgeSheet :key="shared.id" :document-id="shared.id" :content="shared.content" disabled />
        </div>
        <MarkdownEditor
          v-else-if="shared.md || shared.content?.document"
          class="doc-body"
          :model-value="shared.md"
          :document="shared.content?.document"
          readonly
          bare
          allow-h1
          advanced
          :min-height="0"
        />
        <div v-else class="empty">（暂无内容）</div>
      </template>
    </article>
  </main>
</template>

<style scoped>
.share-page {
  box-sizing: border-box;
  width: 100%;
  min-height: 100dvh;
  overflow-x: clip;
  background: var(--wao-bg-sub);
  color: var(--wao-text);
  padding: var(--wao-space-4) var(--wao-space-2);
}
.share-page-embedded {
  min-height: 100%;
  padding: var(--wao-space-2);
}
.share-card {
  box-sizing: border-box;
  max-width: 800px;
  margin: 0 auto;
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  padding: var(--wao-space-3) var(--wao-space-4);
}
.share-card.workbook-card {
  max-width: 1420px;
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
.share-type-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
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
.share-primary-link {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 28px;
  padding: 3px 12px;
  border: 1px solid var(--wao-primary);
  border-radius: var(--wao-radius-control);
  background: var(--wao-primary);
  color: var(--wao-on-primary);
  font-size: var(--wao-font-caption);
  font-weight: 500;
  line-height: 1.4;
  text-decoration: none;
  white-space: nowrap;
}
.share-primary-link:hover,
.share-primary-link:focus-visible {
  background: var(--wao-primary-hover);
  border-color: var(--wao-primary-hover);
  color: var(--wao-on-primary);
}
.share-secondary-link {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 28px;
  padding: 3px 12px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font-size: var(--wao-font-caption);
  line-height: 1.4;
  text-decoration: none;
  white-space: nowrap;
}
.share-secondary-link:hover,
.share-secondary-link:focus-visible {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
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
  color: var(--wao-text-2);
}
.state-icon {
  font-size: var(--wao-font-stat);
  color: var(--wao-text-3);
}
.state.err .state-icon {
  color: var(--wao-danger-strong);
}
.state-title {
  margin: 0;
  font-size: var(--wao-font-body);
  font-weight: 600;
  color: var(--wao-text);
  line-height: 1.5;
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
.title {
  margin: var(--wao-space-3) 0 0;
  font-size: var(--wao-font-title);
  font-weight: 700;
  line-height: 1.38;
  color: var(--wao-text);
  overflow-wrap: anywhere;
}
.share-meta {
  margin-top: var(--wao-space-1);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--wao-space-1);
}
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
}
.shared-workbook {
  height: 65vh;
  min-height: 360px;
  min-width: 0;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  margin-top: var(--wao-space-2);
}
.empty {
  margin-top: var(--wao-space-3);
  font-size: var(--wao-font-body);
  color: var(--wao-text-3);
}
.doc-body {
  margin-top: var(--wao-space-3);
}
.doc-body :deep(.character-count) {
  color: var(--wao-text-3);
}

@media (max-width: 640px) {
  .share-page {
    padding: var(--wao-space-2) var(--wao-space-1);
  }
  .share-card {
    padding: var(--wao-space-2);
  }
}
</style>
