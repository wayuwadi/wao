<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { fetchSharedTianrenReading, type SharedTianrenReading } from '@/api/tianren'
import SiteFooter from '@/components/SiteFooter.vue'
import { renderMarkdown } from '@/utils/markdown'

const route = useRoute()
const token = computed(() => String(route.params.token ?? ''))
const reading = ref<SharedTianrenReading | null>(null)
const loading = ref(true)
const error = ref('')
const interpretationHtml = computed(() => renderMarkdown(reading.value?.interpretation ?? ''))

const displayLines = computed(() =>
  (reading.value?.lines ?? [])
    .map((value, index) => ({
      value,
      position: index + 1,
      positionLabel: ['初', '二', '三', '四', '五', '上'][index],
      yang: value % 2 === 1,
      changing: value === 6 || value === 9,
      label: ({ 6: '老阴', 7: '少阳', 8: '少阴', 9: '老阳' } as Record<number, string>)[value],
    }))
    .reverse(),
)

async function load() {
  loading.value = true
  error.value = ''
  try {
    reading.value = await fetchSharedTianrenReading(token.value)
  } catch {
    reading.value = null
    error.value = '这个分享链接无效，或者对应的卦象已不可访问。'
  } finally {
    loading.value = false
  }
}

function formatDate(value: string) {
  return new Date(`${value}T12:00:00`).toLocaleDateString('zh-CN', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    weekday: 'long',
  })
}

onMounted(load)
watch(token, load)
</script>

<template>
  <div class="share-page">
    <main class="share-card">
      <div v-if="loading" class="state" role="status">
        <span class="state-icon" aria-hidden="true">
          <i class="ri-compass-3-line"></i>
        </span>
        <strong>正在读取分享结果</strong>
      </div>

      <div v-else-if="error" class="state error" role="alert">
        <span class="state-icon bad" aria-hidden="true">
          <i class="ri-link-unlink-m"></i>
        </span>
        <strong>{{ error }}</strong>
        <a class="btn-secondary" href="/">返回首页</a>
      </div>

      <template v-else-if="reading">
        <header class="share-header">
          <div class="brand">
            <i class="ri-compass-3-line" aria-hidden="true"></i>
            <span>WAO · 天人一卦</span>
          </div>
          <span class="date">{{ formatDate(reading.date) }}</span>
          <h1>{{ reading.primary.symbol }} 第 {{ reading.primary.number }} 卦 · {{ reading.primary.name }}</h1>
          <p class="trigram-meta">
            上{{ reading.primary.upper.name }}（{{ reading.primary.upper.nature }}）下{{
              reading.primary.lower.name
            }}（{{ reading.primary.lower.nature }}）
          </p>
        </header>

        <section class="cast-layout">
          <div class="line-stack" aria-label="六爻，从上爻到初爻展示">
            <div v-for="line in displayLines" :key="line.position" class="yao-row" :class="{ changing: line.changing }">
              <span class="yao-pos">{{ line.positionLabel }}</span>
              <span class="yao-shape" :class="{ yin: !line.yang }">
                <i></i>
                <i v-if="!line.yang"></i>
              </span>
              <span class="yao-val">{{ line.value }} · {{ line.label }}</span>
              <b v-if="line.changing" class="yao-change">变</b>
            </div>
          </div>

          <div class="hexagram-flow">
            <div class="hex-panel primary">
              <span>本卦</span>
              <strong>{{ reading.primary.symbol }}</strong>
              <b>{{ reading.primary.name }}</b>
              <small>第 {{ reading.primary.number }} 卦</small>
            </div>
            <div class="flow-arrow">
              <i :class="reading.relating ? 'ri-arrow-right-line' : 'ri-subtract-line'" aria-hidden="true"></i>
              <span>{{ reading.changingLines.length ? `${reading.changingLines.length} 个变爻` : '无变爻' }}</span>
            </div>
            <div class="hex-panel" :class="{ muted: !reading.relating }">
              <span>之卦</span>
              <strong>{{ reading.relating?.symbol ?? '—' }}</strong>
              <b>{{ reading.relating?.name ?? '守其本卦' }}</b>
              <small>{{ reading.relating ? `第 ${reading.relating.number} 卦` : '不另生之卦' }}</small>
            </div>
          </div>
        </section>

        <section v-if="reading.interpretation" class="interpretation-card">
          <div class="interpretation-head">
            <span class="interpretation-badge" aria-hidden="true">
              <i class="ri-sparkling-2-fill"></i>
            </span>
            <div>
              <strong>天人一卦 · AI 自照</strong>
              <small>分享者当前最新的生活反思</small>
            </div>
          </div>
          <div class="markdown" v-html="interpretationHtml"></div>
        </section>

        <section class="boundary">
          <i class="ri-heart-pulse-line" aria-hidden="true"></i>
          <div>
            <strong>文化反思，不是医疗建议</strong>
            <p>
              这是分享者主动公开的卦象及其当前最新 AI 自照，不单独公开关注点原文或完整会话。内容不预测吉凶，也不替代现实判断或医疗建议。
            </p>
          </div>
        </section>
      </template>
    </main>
    <SiteFooter />
  </div>
</template>

<style scoped>
.share-page {
  min-height: 100vh;
  padding: 36px 18px 20px;
  box-sizing: border-box;
  color: var(--wao-text);
  background: var(--wao-bg-sub);
  font-family: var(--wao-font);
}

.share-card {
  max-width: 800px;
  min-height: 400px;
  margin: 0 auto;
  padding: 28px;
  box-sizing: border-box;
  border: 1px solid var(--border-subtle, var(--wao-line));
  border-radius: var(--wao-radius-modal);
  background: var(--wao-bg-card);
}

.state {
  min-height: 320px;
  display: grid;
  place-items: center;
  align-content: center;
  gap: 12px;
  text-align: center;
  color: var(--wao-text-3);
}

.state strong {
  color: var(--wao-text);
  font-size: var(--wao-font-body);
}

.state-icon {
  width: 44px;
  height: 44px;
  display: grid;
  place-items: center;
  border-radius: var(--wao-radius-card);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-title);
}

.state-icon.bad {
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
}

.btn-secondary {
  height: 34px;
  margin-top: 4px;
  padding: 0 14px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
  text-decoration: none;
}

.btn-secondary:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.share-header {
  padding-bottom: 20px;
  border-bottom: 1px solid var(--wao-divider);
  text-align: center;
}

.brand {
  margin-bottom: 12px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  font-weight: 600;
}

.date {
  display: block;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

.share-header h1 {
  margin: 8px 0 6px;
  font-size: var(--wao-font-title);
  line-height: var(--wao-line-heading);
  color: var(--wao-text);
}

.trigram-meta {
  margin: 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
}

.cast-layout {
  margin-top: 24px;
  display: grid;
  grid-template-columns: minmax(250px, 0.9fr) minmax(260px, 1fr);
  gap: 24px;
  align-items: center;
}

.line-stack {
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-sub);
}

.yao-row {
  min-height: 24px;
  display: grid;
  grid-template-columns: 24px minmax(110px, 1fr) 74px 24px;
  align-items: center;
  gap: 8px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

.yao-shape {
  height: 10px;
  display: flex;
  gap: 14%;
}

.yao-shape i {
  display: block;
  flex: 1;
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-text-2);
}

.yao-row.changing .yao-shape i {
  background: var(--wao-warning-strong);
}

.yao-change {
  width: 22px;
  height: 22px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
  font-size: var(--wao-font-caption);
}

.hexagram-flow {
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: center;
  gap: 12px;
}

.hex-panel {
  min-width: 0;
  padding: 18px 10px;
  border-radius: var(--wao-radius-card);
  display: grid;
  justify-items: center;
  gap: 4px;
  background: var(--wao-bg-sub);
  text-align: center;
}

.hex-panel.primary {
  background: var(--wao-primary-tint);
}

.hex-panel > span,
.hex-panel > small {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

.hex-panel > strong {
  color: var(--wao-primary-text);
  font-size: var(--wao-font-stat);
  line-height: 1.2;
}

.hex-panel > b {
  font-size: var(--wao-font-card-title);
  color: var(--wao-text);
}

.hex-panel.muted {
  opacity: 0.72;
}

.flow-arrow {
  display: grid;
  justify-items: center;
  gap: 4px;
  color: var(--wao-text-3);
}

.flow-arrow i {
  font-size: var(--wao-font-card-title);
}

.flow-arrow span {
  font-size: var(--wao-font-caption);
  white-space: nowrap;
}

.interpretation-card {
  margin-top: 24px;
  padding-top: 22px;
  border-top: 1px solid var(--wao-divider);
}

.interpretation-head {
  display: flex;
  align-items: center;
  gap: 10px;
}

.interpretation-badge {
  width: 34px;
  height: 34px;
  flex: 0 0 auto;
  border-radius: var(--wao-radius-control);
  display: grid;
  place-items: center;
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}

.interpretation-head strong,
.interpretation-head small {
  display: block;
}

.interpretation-head strong {
  font-size: var(--wao-font-body);
  color: var(--wao-text);
}

.interpretation-head small {
  margin-top: 2px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

.markdown {
  margin-top: 14px;
  color: var(--wao-text-2);
  font-size: var(--wao-font-body);
  line-height: var(--wao-line-body);
  overflow-wrap: anywhere;
}

.markdown :deep(h1),
.markdown :deep(h2),
.markdown :deep(h3) {
  margin: 16px 0 6px;
  color: var(--wao-text);
  font-size: var(--wao-font-card-title);
}

.markdown :deep(p) {
  margin: 0 0 9px;
}

.markdown :deep(ul),
.markdown :deep(ol) {
  margin: 0 0 9px;
  padding-left: 20px;
}

.markdown :deep(blockquote) {
  margin: 10px 0;
  padding: 8px 12px;
  border-left: 3px solid var(--wao-primary);
  background: var(--wao-bg-sub);
}

.markdown :deep(pre) {
  max-width: 100%;
  padding: 10px;
  overflow-x: auto;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
}

.boundary {
  margin-top: 24px;
  padding: 14px 16px;
  display: flex;
  align-items: flex-start;
  gap: 10px;
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
}

.boundary > i {
  margin-top: 2px;
  color: var(--wao-warning-strong);
  font-size: var(--wao-font-card-title);
}

.boundary strong {
  display: block;
  font-size: var(--wao-font-help);
  color: var(--wao-text);
}

.boundary p {
  margin: 4px 0 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  line-height: var(--wao-line-body);
}

@media (max-width: 680px) {
  .share-page {
    padding: 16px 12px;
  }

  .share-card {
    padding: 20px 16px;
  }

  .cast-layout {
    grid-template-columns: 1fr;
  }

  .yao-row {
    grid-template-columns: 22px minmax(100px, 1fr) 68px 22px;
    gap: 6px;
  }
}
</style>
