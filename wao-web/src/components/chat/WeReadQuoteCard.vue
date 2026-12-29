<script setup lang="ts">
import { ref } from 'vue'
import type { MessageMeta } from '@/api/conversations'
import { useDataStore } from '@/stores/data'
import { toast } from '@/composables/toast'

const props = defineProps<{
  meta: MessageMeta
  author?: string
}>()

const data = useDataStore()
const saving = ref(false)
const saved = ref(false)

async function collectToNote() {
  if (saving.value || saved.value) return
  const bookTitle = props.meta.bookTitle?.trim() || '微信读书书摘'
  const chapter = props.meta.chapterTitle?.trim()
  const quote = props.meta.quote?.trim() || ''
  const thought = props.meta.thought?.trim()
  const lines = [
    `> ${quote}`,
    '',
    `——《${bookTitle}》${chapter ? ` · ${chapter}` : ''}`,
  ]
  if (thought) {
    lines.push('', `💭 读书短评：${thought}`)
  }
  saving.value = true
  try {
    const createdId = await data.addNote(lines.join('\n'), `书摘 · 《${bookTitle}》`, undefined, undefined, ['阅读'])
    if (createdId) {
      saved.value = true
      toast('已收藏为 WAO 小记', 'ri-book-open-line')
    } else {
      toast('收藏失败，请稍后重试', 'ri-error-warning-line')
    }
  } catch {
    toast('收藏失败，请稍后重试', 'ri-error-warning-line')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <article class="weread-quote-card" data-testid="weread-quote-card">
    <header class="wqc-head">
      <span class="wqc-badge">
        <i class="ri-book-open-line" aria-hidden="true" />
        <span>书摘 · 《{{ meta.bookTitle || '微信读书' }}》</span>
      </span>
      <span v-if="meta.chapterTitle" class="wqc-chapter">{{ meta.chapterTitle }}</span>
    </header>
    <blockquote class="wqc-quote">「{{ meta.quote }}」</blockquote>
    <p v-if="meta.thought" class="wqc-thought">
      <span class="wqc-thought-label">{{ author ? `${author}短评：` : '短评：' }}</span>{{ meta.thought }}
    </p>
    <footer class="wqc-foot">
      <button
        type="button"
        class="wqc-collect-btn"
        :class="{ 'is-saved': saved }"
        :disabled="saving || saved"
        data-testid="weread-quote-collect-btn"
        @click.stop="collectToNote"
      >
        <i :class="saved ? 'ri-check-line' : 'ri-quill-pen-line'" aria-hidden="true" />
        <span>{{ saved ? '已收藏为小记' : saving ? '收藏中…' : '收藏为小记' }}</span>
      </button>
    </footer>
  </article>
</template>

<style scoped>
.weread-quote-card {
  display: grid;
  gap: 8px;
  min-width: 240px;
  max-width: 420px;
  padding: 11px 13px;
  border-radius: var(--wao-radius-card);
  background: var(--wao-weread-quote-bg);
  border: 1px solid var(--wao-weread-quote-line);
  color: var(--wao-text);
  text-align: left;
}

.wqc-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.wqc-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: var(--wao-font-caption);
  font-weight: 600;
  color: var(--wao-weread-accent);
}

.wqc-chapter {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}

.wqc-quote {
  margin: 0;
  padding-left: 10px;
  border-left: 3px solid var(--wao-weread-accent);
  font-size: var(--wao-font-body);
  line-height: 1.6;
  color: var(--wao-text);
}

.wqc-thought {
  margin: 0;
  padding: 7px 10px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-weread-thought-bg);
  border: 1px solid var(--wao-weread-thought-line);
  font-size: var(--wao-font-help);
  line-height: 1.55;
  color: var(--wao-text-2);
}

.wqc-thought-label {
  font-weight: 600;
  color: var(--wao-text);
}

.wqc-foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  padding-top: 2px;
}

.wqc-collect-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 10px;
  border-radius: var(--wao-radius-control);
  border: 1px solid var(--wao-weread-accent-line);
  background: var(--wao-weread-accent-soft);
  color: var(--wao-weread-accent);
  font: inherit;
  font-size: var(--wao-font-caption);
  font-weight: 500;
  cursor: pointer;
}

.wqc-collect-btn:hover:not(:disabled) {
  box-shadow: var(--wao-weread-accent-ring);
}

.wqc-collect-btn.is-saved {
  background: var(--wao-success-bg);
  border-color: var(--wao-success-line);
  color: var(--wao-success-strong);
  cursor: default;
}
</style>
