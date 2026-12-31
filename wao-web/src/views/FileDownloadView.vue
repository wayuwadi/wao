<script setup lang="ts">
import WaoLogo from '@/components/WaoLogo.vue'
/**
 * 公开的文件下载页 —— 对外分享的链接落在这里，而不是直接给字节。
 *
 * 分享链接以前是 `/api/files/<id>/download`：谁拿到都能无限次拉，脚本一跑就是带宽账单。
 * 现在必须人点一次「下载」换一张一次性票据（两分钟内有效、用完即废）；管理员可再启用算术题。
 * 自己人在站内下载走的是登录会话，不用答题。
 */
import { computed, onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import { apiDownloadChallenge, apiDownloadTicket, fetchFileMeta, fetchPublicFilePreview } from '@/api/board'
import { renderMarkdown } from '@/utils/markdown'
import type { FileItem } from '@/types'
import { fileDisplayName } from '@/utils/files'

const route = useRoute()
const fileId = String(route.params.id ?? '')

const file = ref<FileItem | null>(null)
const loadError = ref('')
const question = ref('')
const challengeId = ref('')
const answer = ref('')
const captchaEnabled = ref(true)
const busy = ref(false)
const hint = ref('')
const done = ref(false)
const previewContent = ref<string | null>(null)
const previewable = computed(
  () => /\.(md|markdown)$/i.test(file.value?.name || '') || file.value?.contentType === 'text/markdown',
)

function sanitizeError(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) return fallback
  const firstLine = error.message.split(/\r?\n/, 1)[0]?.trim() ?? ''
  if (!firstLine || firstLine.length > 80 || /\bat\s+\S+\s*\(/.test(firstLine) || /Error:|Exception:/i.test(firstLine)) {
    return fallback
  }
  return firstLine
}

async function preview() {
  if (busy.value || (captchaEnabled.value && !answer.value.trim())) return
  busy.value = true
  hint.value = ''
  try {
    const { ticket } = await apiDownloadTicket(fileId, challengeId.value, answer.value)
    previewContent.value = (await fetchPublicFilePreview(fileId, ticket)).content
  } catch (error) {
    hint.value = sanitizeError(error, '预览失败，请重试')
  } finally {
    await newChallenge()
    busy.value = false
  }
}

onMounted(async () => {
  try {
    file.value = await fetchFileMeta(fileId)
  } catch (error) {
    loadError.value = sanitizeError(error, '文件不存在或已被删除')
    return
  }
  await newChallenge()
})

/** 取一道新题；答错、过期、下载完都要换一道，避免同一个答案被反复重放。 */
async function newChallenge() {
  answer.value = ''
  try {
    const c = await apiDownloadChallenge(fileId)
    challengeId.value = c.challengeId
    question.value = c.question
    captchaEnabled.value = c.captchaEnabled
  } catch (error) {
    hint.value = sanitizeError(error, '获取验证码失败，请刷新重试')
  }
}

async function download() {
  if (busy.value || (captchaEnabled.value && !answer.value.trim())) return
  busy.value = true
  hint.value = ''
  try {
    const { ticket } = await apiDownloadTicket(fileId, challengeId.value, answer.value)
    // 票据只能用一次，交给浏览器自己去取字节，前端不接管大文件的下载流
    window.location.assign(
      `/api/files/${encodeURIComponent(fileId)}/download?ticket=${encodeURIComponent(ticket)}`,
    )
    done.value = true
    void newChallenge()
  } catch (error) {
    hint.value = sanitizeError(error, '验证失败，请重试')
    await newChallenge()
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <main class="page">
    <article class="card" :class="{ expanded: previewContent !== null }">
      <header class="card-header">
        <div class="brand">
          <WaoLogo wordmark />
          <span>文件下载</span>
        </div>
        <a class="back-link" href="/">返回首页</a>
      </header>

      <div v-if="loadError" class="state-line bad" role="alert">
        <i class="ri-error-warning-line" aria-hidden="true"></i>
        <span>{{ loadError }}</span>
      </div>

      <template v-else-if="file">
        <div class="file">
          <div class="file-icon" aria-hidden="true">
            <i :class="file.icon || 'ri-file-line'"></i>
          </div>
          <div class="file-main">
            <div class="file-name">{{ fileDisplayName(file) }}</div>
            <div v-if="file.displayName" class="file-sub">原文件：{{ file.name }}</div>
            <div class="file-sub">{{ file.size }} · {{ file.time }}</div>
          </div>
        </div>

        <div v-if="captchaEnabled" class="captcha">
          <label class="label" for="download-captcha-input">请先完成验证</label>
          <div class="row">
            <span class="question wao-tabular">{{ question || '…' }}</span>
            <input
              id="download-captcha-input"
              v-model="answer"
              class="input"
              inputmode="numeric"
              autocomplete="off"
              placeholder="填写答案"
              @keydown.enter="download"
            />
            <button type="button" class="refresh" title="换一题" aria-label="换一题" @click="newChallenge">
              <i class="ri-refresh-line" aria-hidden="true"></i>
            </button>
          </div>
          <div v-if="hint" class="hint bad" role="alert">{{ hint }}</div>
          <div v-else-if="done" class="hint ok" role="status">已开始下载，再次下载需重新验证。</div>
        </div>

        <div v-else-if="hint" class="hint bad standalone" role="alert">{{ hint }}</div>
        <div v-else-if="done" class="hint ok standalone" role="status">已开始下载，再次下载需重新点击。</div>

        <article
          v-if="previewContent !== null"
          class="markdown-preview"
          v-html="renderMarkdown(previewContent)"
        ></article>

        <div class="actions">
          <button
            type="button"
            class="btn-primary"
            :disabled="busy || (captchaEnabled && !answer.trim())"
            @click="download"
          >
            <i class="ri-download-2-line" aria-hidden="true"></i>
            {{ busy ? '准备中…' : '下载文件' }}
          </button>
          <button
            v-if="previewable"
            type="button"
            class="btn-secondary"
            :disabled="busy || (captchaEnabled && !answer.trim())"
            @click="preview"
          >
            <i class="ri-file-markdown-line" aria-hidden="true"></i>
            {{ busy ? '准备中…' : previewContent === null ? '预览 Markdown' : '重新加载预览' }}
          </button>
        </div>

        <p class="note">每次点击签发一张一次性票据，转发链接无法直接重复拉取。</p>
      </template>

      <div v-else class="state-line" role="status">
        <i class="ri-file-search-line" aria-hidden="true"></i>
        <span>正在读取文件信息…</span>
      </div>
    </article>
  </main>
</template>

<style scoped>
.page {
  min-height: 100vh;
  padding: 24px;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--wao-bg-sub);
  color: var(--wao-text);
  font-family: var(--wao-font);
}

.card {
  width: min(440px, 100%);
  padding: 24px;
  box-sizing: border-box;
  background: var(--wao-bg-card);
  border: 1px solid var(--border-subtle, var(--wao-line));
  border-radius: var(--wao-radius-modal);
}

.card.expanded {
  width: min(920px, 100%);
}

.card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-bottom: 16px;
  border-bottom: 1px solid var(--wao-divider);
}

.brand {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: var(--wao-font-help);
  font-weight: 600;
  color: var(--wao-text-2);
}

.back-link {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  text-decoration: none;
}

.back-link:hover {
  color: var(--wao-primary-text);
}

.state-line {
  margin-top: 20px;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
}

.state-line.bad {
  color: var(--wao-danger-strong);
}

.file {
  margin-top: 18px;
  padding: 14px;
  display: flex;
  align-items: center;
  gap: 12px;
  border-radius: var(--wao-radius-nav);
  background: var(--wao-bg-sub);
}

.file-icon {
  width: 40px;
  height: 40px;
  flex: 0 0 auto;
  display: grid;
  place-items: center;
  border-radius: var(--wao-radius-control);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-card-title);
}

.file-main {
  min-width: 0;
}

.file-name {
  font-size: var(--wao-font-body);
  font-weight: 600;
  color: var(--wao-text);
  word-break: break-all;
}

.file-sub {
  margin-top: 3px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}

.captcha {
  margin-top: 18px;
}

.label {
  display: block;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}

.row {
  margin-top: 8px;
  display: flex;
  align-items: center;
  gap: 8px;
}

.question {
  height: 38px;
  min-width: 92px;
  padding: 0 12px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  border: 1px solid var(--wao-line);
  color: var(--wao-text);
  font-size: var(--wao-font-body);
  font-weight: 600;
  letter-spacing: 1px;
  user-select: none;
}

.input {
  flex: 1;
  min-width: 0;
  height: 38px;
  padding: 0 12px;
  box-sizing: border-box;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font-size: var(--wao-font-body);
  outline: none;
}

.input:focus {
  border-color: var(--wao-primary);
}

.refresh {
  width: 38px;
  height: 38px;
  flex: 0 0 auto;
  display: grid;
  place-items: center;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  cursor: pointer;
}

.refresh:hover {
  background: var(--wao-bg-hover);
}

.hint {
  margin-top: 8px;
  font-size: var(--wao-font-caption);
}

.hint.standalone {
  margin-top: 14px;
}

.hint.bad {
  color: var(--wao-danger-strong);
}

.hint.ok {
  color: var(--wao-success-strong);
}

.markdown-preview {
  margin-top: 18px;
  padding: 16px;
  max-height: 60vh;
  overflow: auto;
  overflow-wrap: anywhere;
  border-radius: var(--wao-radius-nav);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font-size: var(--wao-font-body);
  line-height: var(--wao-line-body);
}

.markdown-preview :deep(img) {
  max-width: 100%;
}

.markdown-preview :deep(pre) {
  overflow: auto;
}

.actions {
  margin-top: 18px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.btn-primary,
.btn-secondary {
  width: 100%;
  height: 40px;
  padding: 0 14px;
  box-sizing: border-box;
  border-radius: var(--wao-radius-control);
  font-size: var(--wao-font-body);
  font-weight: 600;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
}

.btn-primary {
  border: 1px solid var(--wao-primary);
  background: var(--wao-primary);
  color: var(--wao-on-primary);
}

.btn-primary:hover:not(:disabled) {
  background: var(--wao-primary-hover);
  border-color: var(--wao-primary-hover);
}

.btn-secondary {
  border: 1px solid var(--wao-line-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
}

.btn-secondary:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.btn-primary:disabled,
.btn-secondary:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.note {
  margin: 14px 0 0;
  font-size: var(--wao-font-caption);
  line-height: var(--wao-line-body);
  color: var(--wao-text-3);
}
</style>
