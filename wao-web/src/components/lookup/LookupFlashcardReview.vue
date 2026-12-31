<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { Word } from '@/api/lookup'
import { isImeComposing, parseLookupDefinition, shortEnglish } from '@/composables/lookup'
import { useLookupVoice } from '@/composables/lookupVoice'
import { stripLookupMarkdown } from '@/utils/lookupMarkdown'
import {
  applySessionRating,
  buildReviewQueue,
  formatIntervalLabel,
  nextHardIntervalMs,
  readVocabReviewStore,
  submitVocabReviewRating,
  type VocabReviewMode,
  type VocabReviewRating,
  type VocabReviewStore,
} from '@/utils/vocabReview'
import LookupIpa from '@/components/lookup/LookupIpa.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoCard from '@/components/ui/WaoCard.vue'
import WaoEmptyState from '@/components/ui/WaoEmptyState.vue'

const props = withDefaults(
  defineProps<{
    owner: string
    words: Word[]
    loading?: boolean
  }>(),
  { loading: false },
)

const emit = defineEmits<{
  close: []
  'word-mastered': [word: Word]
  'store-updated': []
  'reload-pool': []
}>()

const { voice, pronounce } = useLookupVoice()

const mode = ref<VocabReviewMode>('due')
const storeSnapshot = ref<VocabReviewStore>({})
const queue = ref<Word[]>([])
const currentIndex = ref(0)
const flipped = ref(false)
const submitting = ref(false)
const submitError = ref('')
const requeuedNotice = ref(false)
const sessionStarted = ref(false)

const reviewedIds = ref<Set<string>>(new Set())
const masteredIds = ref<Set<string>>(new Set())
const consolidateIds = ref<Set<string>>(new Set())

const poolStats = computed(() =>
  buildReviewQueue(props.words, storeSnapshot.value, { mode: mode.value }),
)

const currentWord = computed<Word | undefined>(() => queue.value[currentIndex.value])

const parsedCurrent = computed(() => {
  const word = currentWord.value
  if (!word) {
    return { ipa: undefined, part: undefined, meaning: '', explain: '', exampleLines: [] as string[] }
  }
  const parsed = parseLookupDefinition(word.meaning)
  const exampleText = stripLookupMarkdown(parsed.example)
  const exampleLines = exampleText
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  return {
    ipa: parsed.ipa,
    part: parsed.part,
    meaning: stripLookupMarkdown(parsed.meaning),
    explain: stripLookupMarkdown(parsed.explain),
    exampleLines,
  }
})

const canPronounce = computed(() => {
  const word = currentWord.value
  return !!word && shortEnglish(word.term)
})

const hardIntervalLabel = computed(() => {
  const word = currentWord.value
  if (!word) return '1 天后'
  return formatIntervalLabel(nextHardIntervalMs(storeSnapshot.value[word.id]))
})

const isFinished = computed(
  () => sessionStarted.value && queue.value.length > 0 && currentIndex.value >= queue.value.length,
)

const currentStep = computed(() =>
  queue.value.length ? Math.min(currentIndex.value + 1, queue.value.length) : 0,
)

const completedSteps = computed(() =>
  !queue.value.length ? 0 : isFinished.value ? queue.value.length : currentIndex.value,
)

const progressPercent = computed(() => {
  if (!queue.value.length) return 0
  if (isFinished.value) return 100
  return Math.round((currentIndex.value / queue.value.length) * 100)
})

const progressFillPercent = computed(() => {
  if (!queue.value.length) return 0
  if (isFinished.value) return 100
  return Math.max(8, progressPercent.value)
})

const reviewedTotal = computed(() => reviewedIds.value.size)
const masteredTotal = computed(() => masteredIds.value.size)
const consolidateTotal = computed(() => consolidateIds.value.size)

const modeLabel = computed(() => {
  if (mode.value === 'mastered') return '随机重温已掌握'
  if (mode.value === 'learning') return '提前巩固学习中'
  return '间隔记忆复习'
})

function startSession(nextMode: VocabReviewMode = mode.value) {
  mode.value = nextMode
  storeSnapshot.value = readVocabReviewStore(props.owner)
  const summary = buildReviewQueue(props.words, storeSnapshot.value, { mode: nextMode })
  queue.value = summary.queue
  currentIndex.value = 0
  flipped.value = false
  submitError.value = ''
  requeuedNotice.value = false
  reviewedIds.value = new Set()
  masteredIds.value = new Set()
  consolidateIds.value = new Set()
  sessionStarted.value = summary.queue.length > 0
}

function flipCard() {
  if (!currentWord.value || isFinished.value || submitting.value) return
  flipped.value = !flipped.value
  submitError.value = ''
}

function speakCurrent() {
  const word = currentWord.value
  if (!word || !shortEnglish(word.term)) return
  if (voice.value) {
    pronounce(word.term)
  } else if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      const utterance = new SpeechSynthesisUtterance(word.term)
      utterance.lang = 'en-US'
      window.speechSynthesis.speak(utterance)
    } catch {
      /* 无系统语音时静默忽略 */
    }
  }
}

async function rateCurrent(rating: VocabReviewRating) {
  const word = currentWord.value
  if (!word || submitting.value || isFinished.value) return
  submitting.value = true
  submitError.value = ''
  try {
    const { record, syncedWord } = await submitVocabReviewRating(props.owner, word, rating)
    storeSnapshot.value = { ...storeSnapshot.value, [word.id]: record }
    emit('store-updated')

    const nextReviewed = new Set(reviewedIds.value)
    nextReviewed.add(word.id)
    reviewedIds.value = nextReviewed

    const nextMastered = new Set(masteredIds.value)
    const nextConsolidate = new Set(consolidateIds.value)
    if (rating === 'mastered') {
      nextMastered.add(word.id)
      nextConsolidate.delete(word.id)
      if (!word.mastered) {
        emit('word-mastered', syncedWord)
      }
    } else {
      if (!nextMastered.has(word.id)) {
        nextConsolidate.add(word.id)
      }
    }
    masteredIds.value = nextMastered
    consolidateIds.value = nextConsolidate

    const progressed = applySessionRating(queue.value, currentIndex.value, rating)
    queue.value = progressed.nextQueue
    currentIndex.value = progressed.nextIndex
    requeuedNotice.value = progressed.requeued
    flipped.value = false
  } catch (e) {
    submitError.value = e instanceof Error ? e.message : '同步状态失败，请稍后重试'
  } finally {
    submitting.value = false
  }
}

function restartRound() {
  emit('reload-pool')
  storeSnapshot.value = readVocabReviewStore(props.owner)
  const dueSummary = buildReviewQueue(props.words, storeSnapshot.value, { mode: 'due' })
  if (mode.value === 'due' && dueSummary.queue.length > 0) {
    startSession('due')
    return
  }
  if (mode.value === 'mastered' && dueSummary.masteredCount > 0) {
    startSession('mastered')
    return
  }
  if (dueSummary.dueCount > 0) {
    startSession('due')
  } else if (dueSummary.learningCount > 0) {
    startSession('learning')
  } else if (dueSummary.masteredCount > 0) {
    startSession('mastered')
  } else {
    startSession('due')
  }
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
}

function onKeydown(event: KeyboardEvent) {
  if (event.defaultPrevented || isImeComposing(event)) return
  if (event.metaKey || event.ctrlKey || event.altKey) return
  if (isEditableTarget(event.target)) return

  if (event.key === 'Escape') {
    event.preventDefault()
    emit('close')
    return
  }

  if (!currentWord.value || isFinished.value) return

  if (event.code === 'Space' || event.key === ' ') {
    event.preventDefault()
    flipCard()
    return
  }

  if (event.key === 'r' || event.key === 'R') {
    event.preventDefault()
    speakCurrent()
    return
  }

  if (!flipped.value || submitting.value) return

  if (event.key === '1') {
    event.preventDefault()
    void rateCurrent('again')
  } else if (event.key === '2') {
    event.preventDefault()
    void rateCurrent('hard')
  } else if (event.key === '3') {
    event.preventDefault()
    void rateCurrent('mastered')
  }
}

watch(
  () => props.words,
  () => {
    if (!sessionStarted.value && !props.loading) {
      startSession(mode.value)
    }
  },
)

watch(
  () => props.owner,
  () => {
    startSession('due')
  },
)

onMounted(() => {
  startSession('due')
  window.addEventListener('keydown', onKeydown)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
})
</script>

<template>
  <section class="flashcard-stage" aria-label="闪卡复习">
    <header class="stage-bar">
      <div class="stage-left">
        <WaoButton variant="ghost" size="small" class="back-btn" @click="emit('close')">
          <i class="ri-arrow-left-line" aria-hidden="true" />返回生词本
        </WaoButton>
        <span class="mode-pill">{{ modeLabel }}</span>
      </div>
      <div v-if="queue.length > 0" class="stage-progress-meta" aria-live="polite">
        <span v-if="requeuedNotice && !isFinished" class="requeue-tip">已加入本轮末尾巩固</span>
        <span class="counter">{{ isFinished ? queue.length : currentStep }} / {{ queue.length }}</span>
      </div>
    </header>

    <div
      v-if="queue.length > 0"
      class="progress-track"
      role="progressbar"
      :aria-valuenow="progressPercent"
      :aria-valuetext="`已完成 ${completedSteps} / ${queue.length}`"
      aria-valuemin="0"
      aria-valuemax="100"
      aria-label="复习进度"
    >
      <div
        class="progress-fill"
        :class="{ 'is-starting': !isFinished && currentIndex === 0 }"
        :style="{ width: `${progressFillPercent}%` }"
      />
    </div>

    <div v-if="loading && !words.length" class="stage-loading" role="status">
      正在准备闪卡词库…
    </div>

    <WaoCard v-else-if="!words.length" class="stage-state-card">
      <WaoEmptyState
        icon="ri-sparkling-2-line"
        title="暂无可复习生词"
        description="查词自动收录或星标收藏后，即可开启闪卡复习"
      >
        <template #actions>
          <WaoButton variant="primary" @click="emit('close')">返回生词本</WaoButton>
        </template>
      </WaoEmptyState>
    </WaoCard>

    <WaoCard v-else-if="!queue.length && !isFinished" class="stage-state-card">
      <WaoEmptyState
        :icon="poolStats.learningCount === 0 ? 'ri-checkbox-circle-line' : 'ri-time-line'"
        :title="poolStats.learningCount === 0 ? '全部生词均已掌握' : '当前待复习已全部完成'"
        :description="
          poolStats.learningCount === 0
            ? `生词本中 ${poolStats.masteredCount} 个词条已标为掌握，可以随机重温巩固长期记忆。`
            : `剩余 ${poolStats.learningCount} 个学习中词条尚未到达计划复习时刻，你可以提前巩固或随机重温已掌握词条。`
        "
      >
        <template #actions>
          <div class="state-actions">
            <WaoButton
              v-if="poolStats.learningCount > 0"
              variant="primary"
              @click="startSession('learning')"
            >
              提前复习学习中（{{ poolStats.learningCount }}）
            </WaoButton>
            <WaoButton
              v-if="poolStats.masteredCount > 0"
              :variant="poolStats.learningCount === 0 ? 'primary' : 'secondary'"
              @click="startSession('mastered')"
            >
              随机重温已掌握（{{ poolStats.masteredCount }}）
            </WaoButton>
            <WaoButton variant="ghost" @click="emit('close')">返回生词本</WaoButton>
          </div>
        </template>
      </WaoEmptyState>
    </WaoCard>

    <WaoCard v-else-if="isFinished" class="summary-card" aria-label="本轮复习结算">
      <div class="summary-badge" aria-hidden="true">
        <i class="ri-award-line" />
      </div>
      <h2 class="summary-title">本轮复习完成</h2>
      <p class="summary-subtitle">
        已完成本组 {{ reviewedTotal }} 个词条的间隔记忆巩固，节奏很稳。
      </p>
      <div class="summary-stats" role="list">
        <div class="stat-box" role="listitem">
          <span class="stat-value">{{ reviewedTotal }}</span>
          <span class="stat-label">本轮复习总数</span>
        </div>
        <div class="stat-box is-success" role="listitem">
          <span class="stat-value">{{ masteredTotal }}</span>
          <span class="stat-label">已掌握数</span>
        </div>
        <div class="stat-box is-warning" role="listitem">
          <span class="stat-value">{{ consolidateTotal }}</span>
          <span class="stat-label">待巩固数</span>
        </div>
      </div>
      <div class="summary-actions">
        <WaoButton variant="primary" @click="restartRound">
          <i class="ri-refresh-line" aria-hidden="true" />再刷一组
        </WaoButton>
        <WaoButton
          v-if="mode !== 'mastered' && poolStats.masteredCount > 0"
          variant="secondary"
          @click="startSession('mastered')"
        >
          随机重温已掌握
        </WaoButton>
        <WaoButton variant="ghost" @click="emit('close')">返回生词本</WaoButton>
      </div>
    </WaoCard>

    <div v-else-if="currentWord" class="card-arena">
      <Transition name="flashcard-face" mode="out-in">
        <article
          v-if="!flipped"
          :key="`front-${currentWord.id}-${currentIndex}`"
          class="flashcard flashcard-front"
          role="button"
          tabindex="0"
          :aria-label="`词条 ${currentWord.term}，点击或按空格查看释义`"
          @click="flipCard"
          @keydown.enter.prevent="flipCard"
        >
          <div class="card-top-meta">
            <span class="hits-tag">查过 {{ currentWord.hits }} 次</span>
          </div>

          <div class="front-body">
            <h2 class="headword-text" :lang="shortEnglish(currentWord.term) ? 'en' : undefined">
              {{ currentWord.term }}
            </h2>

            <div class="phonetic-row">
              <LookupIpa
                v-if="shortEnglish(currentWord.term)"
                :term="currentWord.term"
                :fallback="parsedCurrent.ipa"
              />
              <button
                v-if="canPronounce"
                type="button"
                class="voice-pill"
                :aria-label="`朗读 ${currentWord.term}`"
                title="朗读发音 (R)"
                @click.stop="speakCurrent"
              >
                <i class="ri-volume-up-line" aria-hidden="true" />
                <span>发音</span>
                <kbd class="shortcut-key">R</kbd>
              </button>
            </div>
          </div>

          <div class="front-prompt">
            <span>按</span>
            <kbd class="shortcut-key">Space</kbd>
            <span>/ 点击卡片查看释义</span>
          </div>
        </article>

        <article
          v-else
          :key="`back-${currentWord.id}-${currentIndex}`"
          class="flashcard flashcard-back"
          aria-label="词条释义与自评"
        >
          <div class="back-header">
            <div class="back-term-group">
              <h2 class="back-headword" :lang="shortEnglish(currentWord.term) ? 'en' : undefined">
                {{ currentWord.term }}
              </h2>
              <LookupIpa
                v-if="shortEnglish(currentWord.term)"
                :term="currentWord.term"
                :fallback="parsedCurrent.ipa"
                compact
              />
              <button
                v-if="canPronounce"
                type="button"
                class="voice-pill compact"
                :aria-label="`朗读 ${currentWord.term}`"
                title="朗读发音 (R)"
                @click="speakCurrent"
              >
                <i class="ri-volume-up-line" aria-hidden="true" />
                <kbd class="shortcut-key">R</kbd>
              </button>
            </div>
            <button type="button" class="flip-back-btn" @click="flipCard">
              <i class="ri-repeat-line" aria-hidden="true" />翻回正面
            </button>
          </div>

          <div class="back-definition">
            <p class="meaning-line">
              <span v-if="parsedCurrent.part" class="part-badge">{{ parsedCurrent.part }}</span>
              <span class="meaning-text">{{ parsedCurrent.meaning }}</span>
            </p>
            <p v-if="parsedCurrent.explain" class="explain-block">
              {{ parsedCurrent.explain }}
            </p>
            <div v-if="parsedCurrent.exampleLines.length" class="example-block">
              <p
                v-for="(line, idx) in parsedCurrent.exampleLines"
                :key="idx"
                class="example-line"
              >
                {{ line }}
              </p>
            </div>
          </div>

          <p v-if="submitError" role="alert" class="submit-error">
            {{ submitError }}
          </p>

          <div class="rating-group" role="group" aria-label="记忆程度评分">
            <button
              type="button"
              class="rating-btn rating-again"
              :disabled="submitting"
              @click="rateCurrent('again')"
            >
              <span class="rating-head">
                <kbd class="rating-key">1</kbd>
                <span class="rating-label">生疏</span>
              </span>
              <span class="rating-sub">10 分钟 · 本轮重现</span>
            </button>

            <button
              type="button"
              class="rating-btn rating-hard"
              :disabled="submitting"
              @click="rateCurrent('hard')"
            >
              <span class="rating-head">
                <kbd class="rating-key">2</kbd>
                <span class="rating-label">模糊</span>
              </span>
              <span class="rating-sub">{{ hardIntervalLabel }}</span>
            </button>

            <button
              type="button"
              class="rating-btn rating-mastered"
              :disabled="submitting"
              :aria-busy="submitting || undefined"
              @click="rateCurrent('mastered')"
            >
              <span class="rating-head">
                <kbd class="rating-key">3</kbd>
                <span class="rating-label">{{ submitting ? '同步中…' : '已掌握' }}</span>
              </span>
              <span class="rating-sub">移出待复习队列</span>
            </button>
          </div>
        </article>
      </Transition>

      <footer class="keyboard-legend" aria-hidden="true">
        <span><kbd class="legend-key">Space</kbd> 翻面</span>
        <span><kbd class="legend-key">R</kbd> 发音</span>
        <span class="legend-rating" :class="{ 'is-muted': !flipped, 'is-active': flipped }"
          ><kbd class="legend-key">1</kbd> 生疏</span
        >
        <span class="legend-rating" :class="{ 'is-muted': !flipped, 'is-active': flipped }"
          ><kbd class="legend-key">2</kbd> 模糊</span
        >
        <span class="legend-rating" :class="{ 'is-muted': !flipped, 'is-active': flipped }"
          ><kbd class="legend-key">3</kbd> 已掌握</span
        >
        <span><kbd class="legend-key">Esc</kbd> 退出</span>
      </footer>
    </div>
  </section>
</template>

<style scoped>
.flashcard-stage {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.stage-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.stage-left,
.stage-progress-meta {
  display: flex;
  align-items: center;
  gap: 10px;
}

.back-btn.wao-button {
  padding-inline: 8px;
}

.mode-pill {
  display: inline-flex;
  align-items: center;
  padding: 3px 10px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  font-weight: 600;
}

.requeue-tip {
  font-size: var(--wao-font-caption);
  color: var(--wao-warning-strong);
  background: var(--wao-warning-bg);
  border: 1px solid var(--wao-warning-line);
  border-radius: var(--wao-radius-pill);
  padding: 2px 10px;
}

.counter {
  font-size: var(--wao-font-help);
  font-weight: 600;
  color: var(--wao-text-2);
  font-variant-numeric: tabular-nums;
}

.progress-track {
  width: 100%;
  height: 5px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-line);
  overflow: hidden;
}

.progress-fill {
  height: 100%;
  min-width: 24px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-primary);
  transition: width 0.24s ease;
}

.progress-fill.is-starting {
  opacity: 0.72;
}

.stage-loading {
  padding: 48px 16px;
  text-align: center;
  color: var(--wao-text-3);
  font-size: var(--wao-font-body);
}

.stage-state-card.wao-card {
  padding: 36px 24px;
}

.state-actions {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: 10px;
}

.card-arena {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 16px;
  perspective: 1200px;
}

.flashcard {
  width: 100%;
  max-width: 680px;
  min-height: 360px;
  border-radius: var(--wao-radius-modal);
  border: 1px solid var(--wao-line-control);
  background: var(--wao-bg-card);
  box-shadow: var(--wao-shadow-card-hover-2);
  padding: 24px 28px;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 20px;
  box-sizing: border-box;
}

.flashcard-front {
  cursor: pointer;
  transition:
    border-color 0.16s ease,
    box-shadow 0.16s ease;
}

.flashcard-front:hover,
.flashcard-front:focus-visible {
  border-color: var(--wao-primary);
  box-shadow: var(--wao-focus-ring);
  outline: none;
}

.flashcard-back {
  max-height: min(680px, calc(100dvh - 210px));
}

.card-top-meta {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}

.hits-tag {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  font-variant-numeric: tabular-nums;
}

.front-body {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  gap: 14px;
  padding: 24px 0;
}

.headword-text {
  margin: 0;
  font-size: calc(var(--wao-font-stat) * 1.45);
  font-weight: 700;
  line-height: 1.25;
  color: var(--wao-text);
  overflow-wrap: anywhere;
}

.phonetic-row {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: 10px;
}

.voice-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 32px;
  padding: 4px 12px;
  border-radius: var(--wao-radius-pill);
  border: 1px solid var(--wao-primary-line);
  background: var(--wao-primary-tint);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-help);
  font-weight: 500;
  cursor: pointer;
  transition: background-color 0.14s ease, border-color 0.14s ease;
}

.voice-pill.compact {
  min-height: 28px;
  padding: 2px 9px;
}

.voice-pill:hover,
.voice-pill:focus-visible {
  background: var(--wao-primary-soft);
  border-color: var(--wao-primary);
  outline: none;
}

.shortcut-key,
.legend-key {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  padding: 1px 6px;
  border-radius: var(--wao-radius-checkbox);
  border: 1px solid var(--wao-line-strong);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font-family: var(--wao-font-mono);
  font-size: var(--wao-font-caption);
  line-height: 1.3;
}

.front-prompt {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding-top: 14px;
  border-top: 1px solid var(--wao-divider);
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
}

.back-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--wao-divider);
  flex-wrap: wrap;
  flex-shrink: 0;
}

.back-term-group {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 10px;
  min-width: 0;
}

.back-headword {
  margin: 0;
  font-size: var(--wao-font-title);
  font-weight: 700;
  line-height: 1.3;
  color: var(--wao-text);
  overflow-wrap: anywhere;
}

.flip-back-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 30px;
  padding: 4px 10px;
  border-radius: var(--wao-radius-control);
  border: 1px solid var(--wao-line);
  background: transparent;
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  cursor: pointer;
}

.flip-back-btn:hover,
.flip-back-btn:focus-visible {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
  outline: none;
}

.back-definition {
  display: flex;
  flex-direction: column;
  gap: 14px;
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding-right: 4px;
}

.meaning-line {
  margin: 0;
  font-size: var(--wao-font-reading);
  line-height: 1.7;
  color: var(--wao-text);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.part-badge {
  display: inline-block;
  margin-right: 8px;
  padding: 1px 7px;
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  font-weight: 600;
  vertical-align: middle;
}

.explain-block {
  margin: 0;
  font-size: var(--wao-font-body);
  line-height: 1.65;
  color: var(--wao-text-2);
  overflow-wrap: anywhere;
}

.example-block {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 12px 14px;
  border-radius: var(--wao-radius-control);
  border-left: 3px solid var(--wao-primary);
  background: var(--wao-bg-sub);
}

.example-line {
  margin: 0;
  font-size: var(--wao-font-body);
  line-height: 1.6;
  color: var(--wao-text-2);
  overflow-wrap: anywhere;
}

.submit-error {
  flex-shrink: 0;
  margin: 0;
  padding: 8px 12px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
  border: 1px solid var(--wao-danger-line);
  font-size: var(--wao-font-help);
}

.rating-group {
  flex-shrink: 0;
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
  padding-top: 12px;
  border-top: 1px solid var(--wao-divider);
}

.rating-btn {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-height: 58px;
  padding: 10px 12px;
  border-radius: var(--wao-radius-card);
  border: 1px solid transparent;
  cursor: pointer;
  transition:
    border-color 0.14s ease,
    transform 0.14s ease;
}

.rating-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.rating-btn:hover:not(:disabled) {
  transform: translateY(-1px);
}

.rating-btn:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}

.rating-head {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.rating-key {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  height: 20px;
  padding: 0 5px;
  border-radius: var(--wao-radius-checkbox);
  border: 1px solid currentColor;
  font-family: var(--wao-font-mono);
  font-size: var(--wao-font-caption);
  font-weight: 700;
}

.rating-label {
  font-size: var(--wao-font-body);
  font-weight: 700;
}

.rating-sub {
  font-size: var(--wao-font-caption);
  opacity: 0.92;
}

.rating-again {
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
  border-color: var(--wao-danger-line);
}

.rating-again:hover:not(:disabled) {
  border-color: var(--wao-danger-strong);
}

.rating-hard {
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
  border-color: var(--wao-warning-line);
}

.rating-hard:hover:not(:disabled) {
  border-color: var(--wao-warning-strong);
}

.rating-mastered {
  background: var(--wao-success-bg);
  color: var(--wao-success-strong);
  border-color: var(--wao-success-line);
}

.rating-mastered:hover:not(:disabled) {
  border-color: var(--wao-success-strong);
}

.keyboard-legend {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: 10px 18px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

.keyboard-legend span {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.keyboard-legend .legend-rating {
  transition:
    opacity 0.16s ease,
    color 0.16s ease;
}

.keyboard-legend .legend-rating.is-muted {
  opacity: 0.42;
}

.keyboard-legend .legend-rating.is-active {
  opacity: 1;
  color: var(--wao-text-2);
}

.keyboard-legend .legend-rating.is-active .legend-key {
  border-color: var(--wao-primary-line);
  background: var(--wao-primary-tint);
  color: var(--wao-primary-text);
}

.summary-card.wao-card {
  max-width: 560px;
  width: 100%;
  margin: 8px auto 0;
  padding: 32px 28px;
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 16px;
}

.summary-badge {
  width: 52px;
  height: 52px;
  border-radius: 50%;
  background: var(--wao-success-bg);
  color: var(--wao-success-strong);
  border: 1px solid var(--wao-success-line);
  display: inline-grid;
  place-items: center;
  font-size: var(--wao-font-stat);
}

.summary-title {
  margin: 0;
  font-size: var(--wao-font-title);
  font-weight: 700;
  color: var(--wao-text);
}

.summary-subtitle {
  margin: 0;
  font-size: var(--wao-font-body);
  color: var(--wao-text-2);
}

.summary-stats {
  width: 100%;
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
  margin: 6px 0;
}

.stat-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding: 14px 10px;
  border-radius: var(--wao-radius-card);
  border: 1px solid var(--wao-line);
  background: var(--wao-bg-sub);
}

.stat-box.is-success {
  background: var(--wao-success-bg);
  border-color: var(--wao-success-line);
}

.stat-box.is-warning {
  background: var(--wao-warning-bg);
  border-color: var(--wao-warning-line);
}

.stat-value {
  font-size: var(--wao-font-stat);
  font-weight: 700;
  color: var(--wao-text);
  font-variant-numeric: tabular-nums;
}

.stat-box.is-success .stat-value {
  color: var(--wao-success-strong);
}

.stat-box.is-warning .stat-value {
  color: var(--wao-warning-strong);
}

.stat-label {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-2);
}

.stat-box.is-success .stat-label {
  color: var(--wao-success-strong);
}

.stat-box.is-warning .stat-label {
  color: var(--wao-warning-strong);
}

.summary-actions {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 6px;
}

.flashcard-face-enter-active,
.flashcard-face-leave-active {
  transition:
    opacity 0.18s ease,
    transform 0.22s ease;
}

.flashcard-face-enter-from {
  opacity: 0;
  transform: rotateY(-12deg) scale(0.985);
}

.flashcard-face-leave-to {
  opacity: 0;
  transform: rotateY(12deg) scale(0.985);
}

@media (prefers-reduced-motion: reduce) {
  .flashcard-face-enter-active,
  .flashcard-face-leave-active {
    transition: opacity 0.16s ease;
  }

  .flashcard-face-enter-from,
  .flashcard-face-leave-to {
    transform: none;
  }

  .rating-btn:hover:not(:disabled) {
    transform: none;
  }
}

@container (max-width: 640px) {
  .back-btn.wao-button,
  .stage-state-card .wao-button,
  .summary-actions .wao-button {
    min-height: 44px;
    padding: 8px 14px;
  }

  .flashcard {
    min-height: 260px;
    padding: 14px 14px;
    gap: 10px;
  }

  .flashcard-back {
    max-height: min(496px, calc(100dvh - 336px));
  }

  .back-header {
    padding-bottom: 10px;
    gap: 8px;
  }

  .headword-text {
    font-size: var(--wao-font-stat);
  }

  .rating-group {
    grid-template-columns: 1fr;
    gap: 8px;
    padding-top: 10px;
  }

  .rating-btn {
    flex-direction: row;
    justify-content: space-between;
    min-height: 46px;
    padding: 8px 14px;
  }

  .rating-head {
    flex-shrink: 0;
    white-space: nowrap;
  }

  .rating-sub {
    text-align: right;
    white-space: nowrap;
  }

  .keyboard-legend {
    justify-content: flex-start;
    gap: 6px 12px;
    width: 100%;
    padding-right: 56px;
    box-sizing: border-box;
  }

  .summary-card.wao-card {
    padding: 24px 16px;
  }

  .summary-stats {
    gap: 8px;
  }

  .stat-box {
    padding: 10px 6px;
  }
}
</style>
