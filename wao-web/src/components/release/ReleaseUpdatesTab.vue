<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import WaoButton from '@/components/ui/WaoButton.vue'
import ReleaseFeatureDemo from '@/components/release/ReleaseFeatureDemo.vue'
import { CURRENT_RELEASE, loadReleaseHistory } from '@/data/featureCatalog'
import { MODULES } from '@/config/nav'
import { useFeatureExperience } from '@/composables/featureExperience'
import {
  canExperienceRelease,
  canRequestReleaseExperience,
  resolveReleaseAction,
} from '@/utils/releaseActions'
import { sanitizeReleaseEdition } from '@/utils/releaseDisplay'
import type { ReleaseEdition, ReleaseHighlight } from '@/types/featureExplorer'

const ReleaseGuideDialog = defineAsyncComponent(
  () => import('@/components/release/ReleaseGuideDialog.vue'),
)

const props = defineProps<{
  availableVersion?: string
  upcoming?: ReleaseEdition | null
  loadingUpcoming?: boolean
  loadError?: string
  saveError?: string
  busy?: boolean
  busyLabel?: string
  justUpdated?: boolean
}>()

const emit = defineEmits<{
  'retry-upcoming': []
  update: []
  experience: [item: ReleaseHighlight]
  'navigate-history': []
}>()

const route = useRoute()
const tryFeature = useFeatureExperience()

const activeEdition = computed<ReleaseEdition | null>(() => {
  const raw = props.availableVersion ? (props.upcoming ?? null) : CURRENT_RELEASE
  return raw ? sanitizeReleaseEdition(raw) : null
})

const historyEditions = ref<ReleaseEdition[]>([])
const loadingHistory = ref(false)
const historyError = ref('')
const historyLimit = ref(5)
const expandedKeys = ref<Set<string>>(new Set())
const demoKeys = ref<Set<string>>(new Set())
const guideState = ref<{ item: ReleaseHighlight; editionId: string } | null>(null)

const visibleHistory = computed(() => historyEditions.value.slice(0, historyLimit.value))
const hasMoreHistory = computed(() => historyEditions.value.length > historyLimit.value)
const updatesScrollEl = ref<HTMLElement | null>(null)
const canScrollDown = ref(false)
let updatesResizeObserver: ResizeObserver | null = null
let updatesMutationObserver: MutationObserver | null = null

function updateScrollFade() {
  const el = updatesScrollEl.value
  if (!el) {
    canScrollDown.value = false
    return
  }
  canScrollDown.value = el.scrollTop + el.clientHeight < el.scrollHeight - 2
}

watch(
  [activeEdition, visibleHistory, expandedKeys, demoKeys, loadingHistory],
  () => {
    void nextTick(updateScrollFade)
  },
  { flush: 'post' },
)

function categoryTone(eyebrow: string | undefined): 'fix' | 'improve' | 'feature' {
  const text = eyebrow ?? ''
  if (/修复|修正|问题|保障/.test(text)) return 'fix'
  if (/优化|性能|效率|整理|升级/.test(text)) return 'improve'
  return 'feature'
}

function itemKey(editionId: string, item: ReleaseHighlight, index: number): string {
  return `${editionId}:${item.id || item.title || index}`
}

function hasDetails(item: ReleaseHighlight): boolean {
  return item.points.length > 0 || (item.steps?.length ?? 0) > 0
}

function isExpanded(key: string): boolean {
  return expandedKeys.value.has(key)
}

function toggleExpanded(key: string) {
  const next = new Set(expandedKeys.value)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  expandedKeys.value = next
}

function toggleDemo(key: string, editionId: string, item: ReleaseHighlight) {
  if (!item.demo || props.busy) return
  if (item.demo.presentation === 'window') {
    guideState.value = { item, editionId }
    return
  }
  const next = new Set(demoKeys.value)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  demoKeys.value = next
}

function moduleLabel(item: ReleaseHighlight): string {
  return Object.prototype.hasOwnProperty.call(MODULES, item.featureId)
    ? MODULES[item.featureId].label
    : ''
}

function canNavigate(item: ReleaseHighlight, isUpcomingEdition: boolean): boolean {
  if (isUpcomingEdition) {
    if (activeEdition.value?.attention === 'maintenance') return false
    return canRequestReleaseExperience(item.featureId, item.action)
  }
  return canExperienceRelease(item.featureId, item.action)
}

function destinationShortLabel(item: ReleaseHighlight): string {
  const action = resolveReleaseAction(item.featureId, item.action)
  if (action) return action.label.replace(/^(看看|打开|查看|去体验|体验|写一条)/, '')
  return moduleLabel(item)
}

async function handleExperience(item: ReleaseHighlight, isUpcomingEdition: boolean) {
  if (props.busy) return
  if (isUpcomingEdition && props.availableVersion) {
    emit('experience', item)
    return
  }
  if (await tryFeature(item.featureId, item.action)) {
    emit('navigate-history')
  }
}

function onBrowseHistory() {
  emit('navigate-history')
  if (route.path === '/features') {
    document.getElementById('recent-updates')?.scrollIntoView({ block: 'start' })
  }
}

async function fetchHistory() {
  if (loadingHistory.value) return
  loadingHistory.value = true
  historyError.value = ''
  try {
    const all = await loadReleaseHistory()
    const currentId = activeEdition.value?.id ?? CURRENT_RELEASE.id
    historyEditions.value = all
      .map(sanitizeReleaseEdition)
      .filter((edition) => edition.id !== currentId && edition.highlights.length > 0)
  } catch (cause) {
    historyError.value = cause instanceof Error ? cause.message : '历史更新读取失败'
  } finally {
    loadingHistory.value = false
  }
}

onMounted(() => {
  void fetchHistory()
  const el = updatesScrollEl.value
  if (el) {
    if (typeof ResizeObserver !== 'undefined') {
      updatesResizeObserver = new ResizeObserver(updateScrollFade)
      updatesResizeObserver.observe(el)
    }
    if (typeof MutationObserver !== 'undefined') {
      updatesMutationObserver = new MutationObserver(() => {
        void nextTick(updateScrollFade)
      })
      updatesMutationObserver.observe(el, { childList: true, subtree: true, attributes: true })
    }
    void nextTick(updateScrollFade)
  }
})

onBeforeUnmount(() => {
  updatesResizeObserver?.disconnect()
  updatesResizeObserver = null
  updatesMutationObserver?.disconnect()
  updatesMutationObserver = null
})
</script>

<template>
  <div class="release-updates-tab">
    <div v-if="availableVersion" class="upcoming-strip">
      <div class="upcoming-copy">
        <div class="upcoming-meta">
          <span class="status-pill is-new">发现新版本</span>
          <time v-if="activeEdition?.publishedOn" class="meta-date">{{
            activeEdition.publishedOn
          }}</time>
        </div>
        <p class="header-summary">
          {{ activeEdition?.intro || '保存当前编辑后自动刷新，体验最新改动。' }}
        </p>
      </div>
      <WaoButton
        variant="primary"
        class="upcoming-action"
        type="button"
        :disabled="busy"
        :loading="busy"
        @click="emit('update')"
      >
        {{ busy ? busyLabel || '正在更新…' : saveError ? '重试更新' : '保存并刷新' }}
      </WaoButton>
    </div>

    <header v-else class="current-header">
      <div class="current-header-top">
        <div class="current-meta">
          <span class="status-pill" :class="{ 'is-updated': justUpdated }">
            {{ justUpdated ? '已更新' : '本次更新' }}
          </span>
          <time v-if="activeEdition?.publishedOn" class="meta-date">{{
            activeEdition.publishedOn
          }}</time>
          <span v-if="activeEdition?.highlights.length" class="meta-count">
            {{ activeEdition.highlights.length }} 项
          </span>
        </div>
        <RouterLink
          class="all-history-link"
          :to="{ path: '/features', hash: '#recent-updates' }"
          @click="onBrowseHistory"
        >
          全部记录<i class="ri-arrow-right-up-line" aria-hidden="true"></i>
        </RouterLink>
      </div>
      <p v-if="activeEdition?.intro" class="header-summary">{{ activeEdition.intro }}</p>
    </header>

    <div v-if="saveError" class="inline-alert" role="alert">
      <span>{{ saveError }}</span>
    </div>

    <div class="updates-scroll-wrap">
      <div ref="updatesScrollEl" class="updates-scroll" @scroll.passive="updateScrollFade">
      <div v-if="availableVersion && loadingUpcoming && !activeEdition" class="wao-read-placeholder loading-box" aria-busy="true"></div>
      <div v-else-if="availableVersion && loadError && !activeEdition" class="updates-state error" role="alert">
        <p>{{ loadError }}</p>
        <button type="button" class="retry-btn" @click="emit('retry-upcoming')">重试读取</button>
      </div>

      <section v-else-if="activeEdition" class="edition-section" aria-label="本次更新条目">
        <article
          v-for="(item, index) in activeEdition.highlights"
          :key="itemKey(activeEdition.id, item, index)"
          class="update-entry"
        >
          <div class="entry-meta">
            <span class="category-tag" :class="`tone-${categoryTone(item.eyebrow)}`">
              {{ item.eyebrow || '本次更新' }}
            </span>
            <span
              v-if="moduleLabel(item) && moduleLabel(item) !== item.eyebrow"
              class="module-tag"
            >
              {{ moduleLabel(item) }}
            </span>
            <time class="entry-date">{{ activeEdition.publishedOn }}</time>
          </div>
          <h3 class="entry-title">{{ item.title }}</h3>
          <p v-if="item.summary" class="entry-summary">{{ item.summary }}</p>

          <div
            v-if="isExpanded(itemKey(activeEdition.id, item, index))"
            class="entry-details"
          >
            <ul v-if="item.points.length" class="detail-points">
              <li v-for="point in item.points" :key="point">{{ point }}</li>
            </ul>
            <div v-if="item.steps?.length" class="detail-steps">
              <span class="steps-label"><i class="ri-signpost-line" aria-hidden="true"></i>怎么用</span>
              <ol>
                <li v-for="step in item.steps" :key="step">{{ step }}</li>
              </ol>
            </div>
          </div>

          <div
            v-if="
              hasDetails(item) ||
              item.demo ||
              canNavigate(item, Boolean(availableVersion))
            "
            class="entry-actions"
          >
            <button
              v-if="hasDetails(item)"
              type="button"
              class="entry-action-btn"
              :aria-expanded="isExpanded(itemKey(activeEdition.id, item, index))"
              @click="toggleExpanded(itemKey(activeEdition.id, item, index))"
            >
              <span>{{
                isExpanded(itemKey(activeEdition.id, item, index)) ? '收起说明' : '展开说明'
              }}</span>
              <i
                :class="
                  isExpanded(itemKey(activeEdition.id, item, index))
                    ? 'ri-arrow-up-s-line'
                    : 'ri-arrow-down-s-line'
                "
                aria-hidden="true"
              ></i>
            </button>
            <button
              v-if="item.demo"
              type="button"
              class="entry-action-btn"
              :disabled="busy"
              @click="toggleDemo(itemKey(activeEdition.id, item, index), activeEdition.id, item)"
            >
              <span>{{
                item.demo.presentation === 'window'
                  ? '大图演示'
                  : demoKeys.has(itemKey(activeEdition.id, item, index))
                    ? '收起演示'
                    : '功能演示'
              }}</span>
            </button>
            <button
              v-if="canNavigate(item, Boolean(availableVersion))"
              type="button"
              class="entry-action-btn is-primary"
              :disabled="busy"
              @click="handleExperience(item, Boolean(availableVersion))"
            >
              <span>{{ availableVersion ? '更新并去看看' : '去看看' }} · {{ destinationShortLabel(item) }}</span>
              <i class="ri-arrow-right-up-line" aria-hidden="true"></i>
            </button>
          </div>

          <ReleaseFeatureDemo
            v-if="
              item.demo?.presentation === 'inline' &&
              demoKeys.has(itemKey(activeEdition.id, item, index))
            "
            :demo="item.demo"
            :edition-id="activeEdition.id"
          />
        </article>

        <div v-if="!activeEdition.highlights.length" class="empty-edition">
          <strong>{{ activeEdition.title }}</strong>
          <p>{{ activeEdition.intro || '本次版本为常规维护更新，可安全继续使用。' }}</p>
        </div>
      </section>

      <section class="history-section" aria-label="历史更新">
        <div class="history-divider">
          <span>历史更新</span>
          <span v-if="historyEditions.length" class="history-total">
            共 {{ historyEditions.length }} 批
          </span>
        </div>

        <p v-if="loadingHistory" class="history-status">正在加载历史更新…</p>
        <div v-else-if="historyError" class="history-status error" role="alert">
          <span>{{ historyError }}</span>
          <button type="button" class="retry-btn" @click="fetchHistory">重试</button>
        </div>
        <template v-else-if="visibleHistory.length">
          <div
            v-for="edition in visibleHistory"
            :key="edition.id"
            class="history-edition"
          >
            <article
              v-for="(item, index) in edition.highlights"
              :key="itemKey(edition.id, item, index)"
              class="update-entry is-history"
            >
              <div class="entry-meta">
                <span class="category-tag" :class="`tone-${categoryTone(item.eyebrow)}`">
                  {{ item.eyebrow || '更新' }}
                </span>
                <time class="entry-date">{{ edition.publishedOn }}</time>
              </div>
              <h4 class="entry-title">{{ item.title }}</h4>
              <p v-if="item.summary" class="entry-summary">{{ item.summary }}</p>

              <div
                v-if="isExpanded(itemKey(edition.id, item, index))"
                class="entry-details"
              >
                <ul v-if="item.points.length" class="detail-points">
                  <li v-for="point in item.points" :key="point">{{ point }}</li>
                </ul>
              </div>

              <div v-if="hasDetails(item) || canNavigate(item, false)" class="entry-actions">
                <button
                  v-if="hasDetails(item)"
                  type="button"
                  class="entry-action-btn"
                  :aria-expanded="isExpanded(itemKey(edition.id, item, index))"
                  @click="toggleExpanded(itemKey(edition.id, item, index))"
                >
                  <span>{{
                    isExpanded(itemKey(edition.id, item, index)) ? '收起' : '详情'
                  }}</span>
                </button>
                <button
                  v-if="canNavigate(item, false)"
                  type="button"
                  class="entry-action-btn is-primary"
                  @click="handleExperience(item, false)"
                >
                  <span>去看看</span>
                  <i class="ri-arrow-right-up-line" aria-hidden="true"></i>
                </button>
              </div>
            </article>
          </div>

          <div v-if="hasMoreHistory" class="history-more">
            <button
              type="button"
              class="load-more-btn"
              @click="historyLimit += 5"
            >
              加载更多历史更新
            </button>
          </div>
        </template>
      </section>
      </div>
      <div
        v-if="canScrollDown"
        class="scroll-bottom-fade"
        data-testid="updates-scroll-fade"
        aria-hidden="true"
      ></div>
    </div>

    <ReleaseGuideDialog
      v-if="guideState"
      :item="guideState.item"
      :edition-id="guideState.editionId"
      @close="guideState = null"
    />
  </div>
</template>

<style scoped>
.release-updates-tab {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}
.upcoming-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  padding: 10px var(--wao-space-2);
  border-bottom: 1px solid var(--wao-primary-line);
  background: var(--wao-primary-tint);
  flex: none;
}
.upcoming-copy {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.upcoming-action {
  flex: none;
  min-height: 30px;
  padding: 4px 12px;
  font-size: var(--wao-font-caption);
  white-space: nowrap;
}
.upcoming-meta,
.current-meta {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  flex-wrap: wrap;
}
.current-header {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 10px var(--wao-space-2);
  border-bottom: 1px solid var(--wao-divider);
  flex: none;
}
.current-header-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
}
.status-pill {
  display: inline-flex;
  align-items: center;
  padding: 1px 8px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-sub-2);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
}
.status-pill.is-new,
.status-pill.is-updated {
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}
.meta-date,
.meta-count,
.entry-date,
.history-total {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  font-variant-numeric: tabular-nums;
}
.header-summary {
  margin: 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  line-height: 1.5;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.all-history-link {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  text-decoration: none;
  white-space: nowrap;
}
.all-history-link:hover {
  text-decoration: underline;
}
.inline-alert {
  margin: var(--wao-space-1) var(--wao-space-2) 0;
  padding: 7px 10px;
  border: 1px solid var(--wao-danger-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-caption);
}
.updates-scroll-wrap {
  position: relative;
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
}
.updates-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  overscroll-behavior: contain;
  padding: 4px var(--wao-space-2) var(--wao-space-2);
  scrollbar-width: thin;
  scrollbar-color: var(--wao-hub-scroll-thumb) transparent;
}
.scroll-bottom-fade {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 28px;
  pointer-events: none;
  background: var(--wao-hub-scroll-fade);
}
.updates-scroll::-webkit-scrollbar {
  width: 6px;
}
.updates-scroll::-webkit-scrollbar-track {
  background: transparent;
}
.updates-scroll::-webkit-scrollbar-thumb {
  border-radius: var(--wao-radius-pill);
  background: var(--wao-hub-scroll-thumb);
}
.updates-scroll::-webkit-scrollbar-thumb:hover {
  background: var(--wao-hub-scroll-thumb-hover);
}
.loading-box {
  min-height: 140px;
  margin-top: var(--wao-space-1);
}
.updates-state {
  padding: var(--wao-space-3) var(--wao-space-1);
  text-align: center;
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
}
.updates-state.error {
  color: var(--wao-danger-strong);
}
.retry-btn {
  padding: 4px 10px;
  border: 1px solid currentColor;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: inherit;
  font-size: var(--wao-font-caption);
  cursor: pointer;
}
.update-entry {
  padding: 10px 0;
  border-bottom: 1px solid var(--wao-divider-2);
  overflow-wrap: anywhere;
}
.entry-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 5px;
}
.category-tag {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: var(--wao-radius-checkbox);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  line-height: 1.5;
}
.category-tag.tone-feature {
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}
.category-tag.tone-fix {
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
}
.category-tag.tone-improve {
  background: var(--wao-success-bg);
  color: var(--wao-success);
}
.module-tag {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.entry-date {
  margin-left: auto;
}
.entry-title {
  margin: 0;
  color: var(--wao-text);
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
  line-height: var(--wao-line-heading);
}
.entry-summary {
  margin: 4px 0 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
  line-height: 1.55;
}
.entry-details {
  margin-top: var(--wao-space-1);
}
.detail-points {
  margin: 0;
  padding-left: 18px;
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  line-height: 1.65;
}
.detail-points li + li {
  margin-top: 3px;
}
.detail-steps {
  margin-top: var(--wao-space-1);
  padding: 8px 10px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  font-size: var(--wao-font-caption);
  color: var(--wao-text-2);
}
.steps-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--wao-primary-text);
  font-weight: var(--wao-weight-heading);
}
.detail-steps ol {
  margin: 4px 0 0;
  padding-left: 18px;
  line-height: 1.6;
}
.entry-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--wao-space-1);
  margin-top: 6px;
}
.entry-action-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 6px;
  border: 0;
  border-radius: var(--wao-radius-checkbox);
  background: transparent;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  cursor: pointer;
}
.entry-action-btn:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.entry-action-btn.is-primary {
  color: var(--wao-primary-text);
}
.entry-action-btn.is-primary:hover:not(:disabled) {
  background: var(--wao-primary-soft);
}
.entry-action-btn:disabled {
  opacity: 0.55;
  cursor: wait;
}
.empty-edition {
  padding: 12px 0;
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
}
.empty-edition strong {
  display: block;
  margin-bottom: 4px;
  color: var(--wao-text);
  font-size: var(--wao-font-body);
}
.empty-edition p {
  margin: 0;
}
.history-section {
  margin-top: var(--wao-space-1);
}
.history-divider {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 0 4px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
}
.history-status {
  margin: 8px 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
}
.history-status.error {
  color: var(--wao-danger-strong);
}
.update-entry.is-history {
  padding: 9px 0;
}
.history-more {
  display: flex;
  justify-content: center;
  padding-top: 10px;
}
.load-more-btn {
  padding: 6px 14px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  cursor: pointer;
}
.load-more-btn:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
button:focus-visible,
a:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}
@media (pointer: coarse) {
  .entry-action-btn,
  .load-more-btn {
    min-height: 36px;
  }
}
</style>
