<script setup lang="ts">
import WaoLogo from '@/components/WaoLogo.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
/**
 * 公开分享页（免登录）—— 任务或子任务的只读视图。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { apiShareSub, apiShareTask } from '@/api/board'
import { renderMarkdown } from '@/utils/markdown'
import { shareMarkdownUrl } from '@/utils/share'
import { copyToClipboard } from '@/utils/clipboard'
import { toast } from '@/composables/toast'
import type { SharedTask } from '@/types'

const route = useRoute()
const taskId = computed(() => String(route.params.id))
const subId = computed(() => (route.params.subId ? String(route.params.subId) : null))

/** ?openOnly=true 时只展示未完成的子任务，和复制链接时勾的开关一致。 */
const openOnly = computed(() => route.query.openOnly === 'true')

const shared = ref<SharedTask | null>(null)
const loading = ref(true)
const error = ref('')
const canRetry = ref(false)
const copied = ref(false)
let loadSequence = 0
let copyTimer: ReturnType<typeof setTimeout> | undefined

async function load() {
  const sequence = ++loadSequence
  const requestedTaskId = taskId.value
  const requestedSubId = subId.value
  const requestedOpenOnly = openOnly.value
  loading.value = true
  error.value = ''
  canRetry.value = false
  try {
    const result = requestedSubId
      ? await apiShareSub(requestedTaskId, requestedSubId)
      : await apiShareTask(requestedTaskId, requestedOpenOnly)
    if (sequence !== loadSequence) return
    shared.value = result
  } catch (cause) {
    if (sequence !== loadSequence) return
    shared.value = null
    const failure = cause as { status?: number; response?: { status?: number } }
    const status = failure?.status ?? failure?.response?.status
    canRetry.value = status !== 404 && status !== 410
    error.value = canRetry.value
      ? '可能是网络暂时不可用，请稍后重新加载。'
      : '任务已删除或分享链接已失效，请联系分享者确认并获取新链接。'
  } finally {
    if (sequence === loadSequence) loading.value = false
  }
}

onMounted(load)
watch([taskId, subId, openOnly], load)
onBeforeUnmount(() => {
  loadSequence++
  clearTimeout(copyTimer)
})

const descHtml = computed(() => renderMarkdown(shared.value?.desc ?? ''))
const mdUrl = computed(() => shareMarkdownUrl(taskId.value, subId.value, openOnly.value))
const originalUrl = computed(() => {
  const base = shared.value?.projectId ? `/projects/${shared.value.projectId}` : '/projects'
  const query = new URLSearchParams({ task: taskId.value })
  if (subId.value) query.set('sub', subId.value)
  return `${base}?${query}`
})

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
  <main class="share-page">
    <article class="share-card">
      <header class="share-topbar">
        <div class="share-brand">
          <WaoLogo wordmark />
          <span class="share-type-badge">{{ shared?.kind === 'sub' ? '子任务分享' : '任务分享' }}</span>
        </div>
        <div v-if="shared" class="share-actions">
          <WaoButton size="small" @click="copyMd">
            <i :class="copied ? 'ri-check-line' : 'ri-file-copy-line'" aria-hidden="true"></i>
            {{ copied ? '已复制' : '复制 Markdown' }}
          </WaoButton>
          <a class="locate share-primary-link" :href="originalUrl">
            <i class="ri-external-link-line" aria-hidden="true"></i>
            打开原任务
          </a>
        </div>
      </header>

      <div v-if="loading" class="state" role="status" aria-live="polite">
        <i class="ri-task-line state-icon" aria-hidden="true"></i>
        <strong>正在读取任务</strong>
        <span>很快就好，请稍候…</span>
      </div>

      <div v-else-if="error" class="state err" role="alert">
        <i class="ri-link-unlink-m state-icon" aria-hidden="true"></i>
        <strong>{{ canRetry ? '任务暂时没读出来' : '暂时无法访问这条分享' }}</strong>
        <span>{{ error }}</span>
        <div class="state-actions">
          <WaoButton v-if="canRetry" variant="primary" size="small" class="retry-btn" @click="load">
            <i class="ri-refresh-line" aria-hidden="true"></i>
            重新加载
          </WaoButton>
          <a v-else class="share-secondary-link" href="/">返回 WAO</a>
        </div>
      </div>

      <template v-else-if="shared">
        <h1 class="title">{{ shared.title }}</h1>

        <div class="share-meta">
          <span class="share-meta-tag">{{ shared.status }}</span>
          <span v-if="shared.pr" class="share-meta-tag">{{ shared.pr }}</span>
          <span v-if="shared.due" class="share-meta-tag">截止 {{ shared.due }}</span>
          <span v-if="shared.project" class="share-meta-tag">{{ shared.project }}</span>
        </div>

        <h2 class="section-label">描述</h2>
        <div v-if="descHtml" class="md-body" v-html="descHtml"></div>
        <div v-else class="empty">（暂无描述）</div>

        <template v-if="shared.images.length">
          <h2 class="section-label">图片</h2>
          <div class="imgs">
            <img v-for="(im, i) in shared.images" :key="i" :src="im.url" :alt="im.name" />
          </div>
        </template>

        <template v-if="shared.subs.length">
          <h2 class="section-label">
            子任务 · {{ shared.subs.length }}
            <span v-if="openOnly" class="filter-note">仅未完成</span>
          </h2>
          <div v-for="(s, i) in shared.subs" :key="s.id ?? i" class="sub">
            <div class="sub-head">
              <span class="sub-box" :class="{ done: s.done }"><i class="ri-check-line" aria-hidden="true"></i></span>
              <span class="sub-text" :class="{ done: s.done }">{{ s.text }}</span>
            </div>
            <div v-if="s.desc" class="md-body sub-desc" v-html="renderMarkdown(s.desc)"></div>
            <div v-if="s.images?.length" class="imgs sub-imgs">
              <img v-for="(im, j) in s.images" :key="j" :src="im.url" :alt="im.name" />
            </div>
          </div>
        </template>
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
.share-card {
  box-sizing: border-box;
  max-width: 800px;
  margin: 0 auto;
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  padding: var(--wao-space-3) var(--wao-space-4);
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
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
}
.state strong {
  color: var(--wao-text);
  font-size: var(--wao-font-body);
}
.state-icon {
  color: var(--wao-primary-text);
  font-size: var(--wao-font-stat);
}
.state.err .state-icon {
  color: var(--wao-danger-strong);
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
.section-label {
  margin: var(--wao-space-3) 0 var(--wao-space-1);
  font-size: var(--wao-font-caption);
  font-weight: 600;
  color: var(--wao-text-3);
  line-height: 1.5;
}
.empty {
  font-size: var(--wao-font-body);
  color: var(--wao-text-3);
}
.filter-note {
  margin-left: var(--wao-space-1);
  font-weight: 400;
  color: var(--wao-text-3);
}
.imgs {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-1);
}
.imgs img {
  max-width: 100%;
  border-radius: var(--wao-radius-control);
  border: 1px solid var(--wao-divider);
  display: block;
}
.sub {
  border-top: 1px solid var(--wao-divider);
  padding: var(--wao-space-1) 0;
}
.sub-head {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
}
.sub-box {
  width: 16px;
  height: 16px;
  border: 1px solid var(--wao-line-strong);
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.sub-box i {
  font-size: var(--wao-font-caption);
  color: var(--wao-on-primary);
  opacity: 0;
}
.sub-box.done {
  background: var(--wao-primary);
  border-color: var(--wao-primary);
}
.sub-box.done i {
  opacity: 1;
}
.sub-text {
  min-width: 0;
  font-size: var(--wao-font-body);
  color: var(--wao-text);
  overflow-wrap: anywhere;
}
.sub-text.done {
  color: var(--wao-text-3);
  text-decoration: line-through;
}
.sub-desc,
.sub-imgs {
  margin-top: var(--wao-space-1);
  padding-left: var(--wao-space-3);
}

/* 分享页正文排版 */
.md-body {
  min-width: 0;
  font-size: var(--wao-font-body);
  line-height: var(--wao-line-body);
  color: var(--wao-text-2);
  overflow-wrap: anywhere;
}
.md-body :deep(> *:first-child) {
  margin-top: 0;
}
.md-body :deep(> *:last-child) {
  margin-bottom: 0;
}
.md-body :deep(p) {
  margin: 0 0 var(--wao-space-1);
}
.md-body :deep(h1),
.md-body :deep(h2),
.md-body :deep(h3) {
  margin: var(--wao-space-2) 0 var(--wao-space-1);
  color: var(--wao-text);
  line-height: 1.4;
}
.md-body :deep(h1) {
  font-size: var(--wao-font-card-title);
}
.md-body :deep(h2),
.md-body :deep(h3) {
  font-size: var(--wao-font-body);
}
.md-body :deep(ul),
.md-body :deep(ol) {
  margin: 0 0 var(--wao-space-1);
  padding-left: var(--wao-space-3);
}
.md-body :deep(ol) {
  list-style-type: decimal;
}
.md-body :deep(code) {
  font-family: var(--wao-font-mono);
  font-size: var(--wao-font-help);
  background: var(--wao-bg-sub);
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-checkbox);
  padding: 1px 5px;
}
.md-body :deep(pre) {
  background: var(--wao-bg-sub);
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-control);
  padding: var(--wao-space-2);
  overflow-x: auto;
  margin: 0 0 var(--wao-space-1);
}
.md-body :deep(pre code) {
  background: transparent;
  border: 0;
  padding: 0;
}
.md-body :deep(blockquote) {
  margin: 0 0 var(--wao-space-1);
  padding-left: var(--wao-space-2);
  border-left: 3px solid var(--wao-line-strong);
  color: var(--wao-text-3);
}
.md-body :deep(img) {
  max-width: 100%;
  border-radius: var(--wao-radius-control);
}
.md-body :deep(a) {
  color: var(--wao-primary-text);
}
.md-body :deep(table) {
  border-collapse: collapse;
  font-size: var(--wao-font-help);
  display: block;
  overflow-x: auto;
  margin: 0 0 var(--wao-space-1);
}
.md-body :deep(th),
.md-body :deep(td) {
  border: 1px solid var(--wao-divider);
  padding: 6px 10px;
  text-align: left;
}
@media (max-width: 640px) {
  .share-page {
    padding: var(--wao-space-2) var(--wao-space-1);
  }
  .share-card {
    padding: var(--wao-space-2);
  }
  .sub-head {
    align-items: flex-start;
  }
  .sub-box {
    margin-top: 2px;
  }
}
</style>
