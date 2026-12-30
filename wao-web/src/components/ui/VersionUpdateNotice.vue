<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useFeatureExperience } from '@/composables/featureExperience'
import { useOverlayDismiss } from '@/composables/overlayDismiss'
import {
  blockCompanions,
  companionEditing,
  companionQuiet,
} from '@/composables/quietCompanions'
import WaoButton from '@/components/ui/WaoButton.vue'
import { fetchWebRelease } from '@/api/version'
import { MODULES } from '@/config/nav'
import {
  canExperienceRelease,
  canRequestReleaseExperience,
  resolveReleaseAction,
} from '@/utils/releaseActions'
import { sanitizeReleaseEdition } from '@/utils/releaseDisplay'
import { CURRENT_RELEASE } from '@/data/featureCatalog'
import { releaseJustUpdated } from '@/composables/releaseUpdateState'
import ReleaseUpdateContent from '@/components/release/ReleaseUpdateContent.vue'
const ReleaseGuideDialog = defineAsyncComponent(() => import('@/components/release/ReleaseGuideDialog.vue'))
import type { ReleaseEdition, ReleaseHighlight } from '@/types/featureExplorer'
import {
  reloadToLatestVersion,
  WEB_UPDATE_EVENT,
  WORKSPACE_RELOAD_STATE_EVENT,
  OPEN_RELEASE_HIGHLIGHTS_EVENT,
  type WebUpdateEventDetail,
  type WorkspaceReloadState,
} from '@/utils/versionUpdate'

const props = defineProps<{ row?: boolean; headless?: boolean; anchor?: HTMLElement }>()
const emit = defineEmits<{
  'available-change': [value: boolean]
  'updated-change': [value: boolean]
  'arrival-change': [value: boolean]
  opened: []
}>()
watch(releaseJustUpdated, (value) => emit('updated-change', value), { immediate: true })
const tryFeature = useFeatureExperience()
const route = useRoute()
const trigger = ref<HTMLButtonElement>()
const panel = ref<HTMLElement>()
const closeButton = ref<HTMLButtonElement>()
const historyButton = ref<HTMLButtonElement>()
const historyLink = ref<{ $el: HTMLElement }>()
const historyOpen = ref(false)
const selectedIndex = ref(0)
const open = ref(false)
const guideItem = ref<ReleaseHighlight | null>(null)
let guideTrigger: HTMLElement | null = null
function showDemo(item: ReleaseHighlight) {
  if (busy.value) return
  stopArrival()
  guideTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
  guideItem.value = item
}
function closeDemo() {
  guideItem.value = null
  void nextTick(() => guideTrigger?.focus())
}
function showManually() {
  if (!open.value) void show()
}
watch(open, (value) => blockCompanions('version', value), { flush: 'sync' })
watch([companionQuiet, companionEditing], ([quiet, editing]) => {
  if (quiet || editing) stopArrival()
  else announce()
})
const arriving = ref(false)
watch(arriving, (value) => emit('arrival-change', value))
const ANNOUNCED_KEY = 'wao-update-arrival-version'
let arrivalTimer: ReturnType<typeof setTimeout> | undefined
let pendingArrival = false
let motionPreference: MediaQueryList | undefined
const availableVersion = ref('')
watch(availableVersion, (value) => emit('available-change', !!value), { immediate: true })
const upcoming = ref<ReleaseEdition | null>(null)
const loading = ref(false)
const loaded = ref(false)
const loadError = ref('')
const saveError = ref('')
const busy = ref(false)
const busyLabel = ref('正在保存…')
const position = ref({ left: '12px', top: '12px', width: '440px', maxHeight: '560px' })
const edition = computed(() => {
  const raw = availableVersion.value ? upcoming.value : CURRENT_RELEASE
  return raw ? sanitizeReleaseEdition(raw) : null
})
watch(
  () => edition.value?.id,
  () => {
    selectedIndex.value = 0
    historyOpen.value = false
  },
)
const selectedItem = computed(() => edition.value?.highlights[selectedIndex.value])
const experienceItem = computed(() => {
  const item = selectedItem.value
  if (!item || edition.value?.attention === 'maintenance') return undefined
  return (
    availableVersion.value
      ? canRequestReleaseExperience(item.featureId, item.action)
      : canExperienceRelease(item.featureId, item.action)
  )
    ? item
    : undefined
})
const destinationLabel = computed(() => {
  const item = experienceItem.value
  if (!item) return ''
  const action = resolveReleaseAction(item.featureId, item.action)
  return action
    ? action.label.replace(/^(看看|打开|查看|去体验|体验|写一条)/, '')
    : MODULES[item.featureId].label
})
const primaryLabel = computed(() => {
  if (busy.value) return busyLabel.value
  if (experienceItem.value)
    return `${saveError.value ? '重试更新并去看看' : availableVersion.value ? '更新并去看看' : '去看看'} · ${destinationLabel.value}`
  return saveError.value ? '重试保存并刷新' : '保存并刷新'
})
watch(busy, (value) => {
  if (value) historyOpen.value = false
})
function selectHighlight(index: number) {
  if (busy.value) return
  selectedIndex.value = index
  saveError.value = ''
  void nextTick(positionPanel)
}
async function toggleHistory() {
  if (busy.value) return
  historyOpen.value = !historyOpen.value
  if (historyOpen.value) {
    await nextTick()
    historyLink.value?.$el.focus()
  }
}
function dismiss() {
  if (historyOpen.value) {
    historyOpen.value = false
    historyButton.value?.focus()
  } else close()
}
const featureArrival = computed(() => !!edition.value && edition.value.attention !== 'maintenance')
const headerEyebrow = computed(() => {
  if (availableVersion.value) return '新版本已就绪'
  if (releaseJustUpdated.value) return '已更新'
  return edition.value?.attention === 'maintenance' ? '维护更新' : '本次更新'
})
const headerTitle = computed(() => {
  if (edition.value?.attention === 'maintenance') return '日常维护更新'
  if (availableVersion.value) return edition.value?.title || '发现新版本'
  return edition.value?.title || '本次更新'
})
const currentVersion = document.querySelector('script[data-v]')?.getAttribute('data-v')
let request = 0
let observer: ResizeObserver | undefined

function positionPanel() {
  const rect = (props.anchor ?? trigger.value)?.getBoundingClientRect()
  const edge = 12
  const width = Math.min(440, window.innerWidth - edge * 2)
  const comfortableMaxHeight = Math.max(240, Math.min(580, window.innerHeight - edge * 2))
  // 窄屏完整菜单可能尚未打开；隐藏入口不能成为浮层的定位锚点。
  const visibleAnchor = Boolean(rect && rect.width > 0 && rect.height > 0)
  if (!visibleAnchor || !rect) {
    position.value = {
      left: `${Math.max(edge, window.innerWidth - width - edge)}px`,
      top: `${edge}px`,
      width: `${width}px`,
      maxHeight: `${comfortableMaxHeight}px`,
    }
    return
  }

  const canOpenRight = rect.right + edge + width <= window.innerWidth - edge
  const left = canOpenRight
    ? rect.right + edge
    : Math.max(edge, Math.min(rect.right - width, window.innerWidth - width - edge))

  const measuredHeight = panel.value?.offsetHeight
  const estimatedHeight = measuredHeight && measuredHeight > 0
    ? Math.min(measuredHeight, comfortableMaxHeight)
    : Math.min(460, comfortableMaxHeight)

  let top: number
  if (canOpenRight) {
    top = rect.top > window.innerHeight / 2
      ? Math.max(edge, Math.min(rect.bottom - estimatedHeight, window.innerHeight - estimatedHeight - edge))
      : Math.max(edge, Math.min(rect.top, window.innerHeight - estimatedHeight - edge))
  } else {
    const spaceBelow = window.innerHeight - rect.bottom - edge - 8
    top = spaceBelow >= 340
      ? rect.bottom + 8
      : Math.max(edge, window.innerHeight - estimatedHeight - edge)
  }

  const maxHeight = Math.max(240, Math.min(comfortableMaxHeight, window.innerHeight - top - edge))
  position.value = {
    left: `${Math.max(edge, left)}px`,
    top: `${top}px`,
    width: `${width}px`,
    maxHeight: `${maxHeight}px`,
  }
}
function stopArrival() {
  clearTimeout(arrivalTimer)
  arriving.value = false
}
function announce() {
  if (
    !pendingArrival ||
    document.hidden ||
    busy.value ||
    companionEditing.value ||
    companionQuiet.value
  )
    return
  if (!loaded.value) {
    void load()
    return
  }
  pendingArrival = false
  if (!upcoming.value || upcoming.value.attention === 'maintenance') return
  try {
    sessionStorage.setItem(ANNOUNCED_KEY, availableVersion.value)
  } catch {
    /* 本标签页内仍由版本去重。 */
  }
  if (upcoming.value.prominence !== 'major') return
  positionPanel()
  open.value = true
  emit('opened')
  stopArrival()
  if (!motionPreference?.matches && !companionQuiet.value && !companionEditing.value) {
    arriving.value = true
    arrivalTimer = setTimeout(stopArrival, 10_000)
  }
  // 自动提醒不移动焦点，用户可以继续输入。
}
function visibilityChanged() {
  if (document.hidden) stopArrival()
  else announce()
}
function motionChanged() {
  if (motionPreference?.matches) stopArrival()
}
function viewportChanged() {
  void nextTick(positionPanel)
}
async function load() {
  const target = availableVersion.value
  if (!target || loading.value) return
  const id = ++request
  loading.value = true
  loadError.value = ''
  try {
    const result = await fetchWebRelease()
    if (id !== request) return
    if (result.version !== target) throw new Error('版本正在切换，请稍后重试读取更新内容')
    upcoming.value = result.release
    loaded.value = true
    announce()
  } catch (cause) {
    if (id === request)
      loadError.value = cause instanceof Error ? cause.message : '更新内容读取失败，请重试'
  } finally {
    if (id === request) loading.value = false
  }
}
async function show() {
  if (open.value) {
    close()
    return
  }
  // 手动查看接管待提醒状态，慢响应不能在用户收起后重新弹出。
  pendingArrival = false
  if (availableVersion.value) {
    try {
      sessionStorage.setItem(ANNOUNCED_KEY, availableVersion.value)
    } catch {
      /* 当前页面仍可去重。 */
    }
  }
  positionPanel()
  open.value = true
  emit('opened')
  if (availableVersion.value && !loaded.value) void load()
  await nextTick()
  positionPanel()
  closeButton.value?.focus()
}
function close(restoreFocus = true) {
  if (busy.value || guideItem.value) return
  stopArrival()
  open.value = false
  historyOpen.value = false
  if (restoreFocus) (props.anchor ?? trigger.value)?.focus()
}
function browseHistory() {
  close(false)
  // 同一路由和锚点不会再次触发路由监听，也要让重复点击回到时间线开头。
  if (route.path === '/features')
    document.getElementById('recent-updates')?.scrollIntoView({ block: 'start' })
}
function handleUpdate(rawEvent: Event) {
  const value = (rawEvent as CustomEvent<WebUpdateEventDetail>).detail?.version
  if (typeof value !== 'string') return
  const version = value.trim()
  if (
    !version ||
    version.length > 160 ||
    version === availableVersion.value ||
    version === currentVersion
  )
    return
  request++
  availableVersion.value = version
  upcoming.value = null
  loaded.value = false
  loading.value = false
  loadError.value = ''
  saveError.value = ''
  guideItem.value = null
  let announced = ''
  try {
    announced = sessionStorage.getItem(ANNOUNCED_KEY) || ''
  } catch {
    /* 存储不可用时不阻断提醒。 */
  }
  pendingArrival = announced !== version
  if (pendingArrival) announce()
  else if (open.value) void load()
}
function handleReload(rawEvent: Event) {
  const state = (rawEvent as CustomEvent<WorkspaceReloadState>).detail
  stopArrival()
  busy.value = state.state !== 'failed'
  busyLabel.value = state.state === 'reloading' ? '正在更新…' : '正在保存…'
  saveError.value = state.state === 'failed' ? state.message || '保存失败，草稿已保留，请重试' : ''
  if (state.state === 'failed' && pendingArrival) announce()
}
function update() {
  if (busy.value || !availableVersion.value) return
  saveError.value = ''
  stopArrival()
  reloadToLatestVersion(availableVersion.value)
}
function feature(item: ReleaseHighlight) {
  return Object.prototype.hasOwnProperty.call(MODULES, item.featureId)
    ? MODULES[item.featureId]
    : undefined
}
async function experience(item: ReleaseHighlight) {
  const module = feature(item)
  if (!module || busy.value) return
  if (availableVersion.value) {
    saveError.value = ''
    stopArrival()
    reloadToLatestVersion(availableVersion.value, {
      featureId: item.featureId,
      action: item.action,
    })
    return
  }
  if (await tryFeature(item.featureId, item.action)) close(false)
}
function outside(event: PointerEvent) {
  if (guideItem.value) return
  if (
    event.target instanceof Node &&
    !panel.value?.contains(event.target) &&
    !trigger.value?.contains(event.target) &&
    !props.anchor?.contains(event.target)
  )
    close(false)
}
useOverlayDismiss(() => open.value, dismiss, outside)
watch(
  () => route.path,
  () => {
    guideItem.value = null
    close(false)
  },
)
onMounted(() => {
  motionPreference = window.matchMedia?.('(prefers-reduced-motion: reduce)')
  motionPreference?.addEventListener('change', motionChanged)
  document.addEventListener('visibilitychange', visibilityChanged)
  document.body.addEventListener(WEB_UPDATE_EVENT, handleUpdate)
  window.addEventListener(WORKSPACE_RELOAD_STATE_EVENT, handleReload)
  window.addEventListener(OPEN_RELEASE_HIGHLIGHTS_EVENT, showManually)
  window.addEventListener('resize', viewportChanged)
  window.addEventListener('scroll', positionPanel, true)
  const header = (props.anchor ?? trigger.value)?.closest('header')
  if (header && typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(positionPanel)
    observer.observe(header)
  }
})
onBeforeUnmount(() => {
  blockCompanions('version', false)
  stopArrival()
  motionPreference?.removeEventListener('change', motionChanged)
  document.removeEventListener('visibilitychange', visibilityChanged)
  request++
  observer?.disconnect()
  document.body.removeEventListener(WEB_UPDATE_EVENT, handleUpdate)
  window.removeEventListener(WORKSPACE_RELOAD_STATE_EVENT, handleReload)
  window.removeEventListener(OPEN_RELEASE_HIGHLIGHTS_EVENT, showManually)
  window.removeEventListener('resize', viewportChanged)
  window.removeEventListener('scroll', positionPanel, true)
})

defineExpose({
  availableVersion,
  upcoming,
  loading,
  loadError,
  saveError,
  busy,
  busyLabel,
  load,
  update,
  experience,
})
</script>

<template>
  <div class="version-update-notice" :class="{ headless }">
    <button
      v-if="!headless"
      ref="trigger"
      class="update-entry"
      type="button"
      :class="{ available: availableVersion, 'tool-menu-row': row }"
      :aria-label="availableVersion ? '有新版本，查看本次更新' : '查看本次更新'"
      :title="availableVersion ? '有新版本，查看本次更新' : '查看本次更新'"
      :aria-expanded="open"
      aria-controls="version-update-panel"
      aria-haspopup="dialog"
      @click="show"
    >
      <i :class="availableVersion ? 'ri-refresh-line' : 'ri-sparkling-line'" aria-hidden="true"></i>
      <span class="trigger-label">{{
        row ? '更新记录' : availableVersion ? '有更新' : '本次更新'
      }}</span>
      <small v-if="row">{{
        availableVersion ? '有新版本' : releaseJustUpdated ? '已更新' : '本次与历史'
      }}</small>
      <i v-if="row" class="ri-arrow-right-s-line" aria-hidden="true"></i>
      <span v-if="availableVersion" class="update-dot" aria-hidden="true"></span>
    </button>
    <span class="sr-only" role="status" aria-live="polite">{{
      availableVersion
        ? '发现新版本，可在通知中心查看更新内容'
        : releaseJustUpdated
          ? '更新已完成，可从通知中心查看使用说明'
          : ''
    }}</span>
    <Teleport to="body">
      <section
        v-if="open"
        id="version-update-panel"
        ref="panel"
        class="update-panel"
        :class="{ 'has-new-version': availableVersion, 'has-feature': featureArrival, arriving }"
        :inert="!!guideItem"
        :style="position"
        role="dialog"
        aria-labelledby="version-update-title"
      >
        <header class="panel-heading">
          <div class="heading-copy">
            <div class="heading-meta">
              <span class="eyebrow" :class="{ highlighted: availableVersion || releaseJustUpdated }">{{
                headerEyebrow
              }}</span>
              <time v-if="edition?.publishedOn" class="heading-date">{{ edition.publishedOn }}</time>
            </div>
            <h2 id="version-update-title">{{ headerTitle }}</h2>
            <p v-if="edition?.intro" class="heading-summary">{{ edition.intro }}</p>
          </div>
          <div class="heading-actions">
            <button
              ref="historyButton"
              class="icon-button history-toggle"
              type="button"
              aria-label="更多更新选项"
              aria-haspopup="menu"
              :aria-expanded="historyOpen"
              :disabled="busy"
              @click="toggleHistory"
              @keydown.down.prevent="!historyOpen && toggleHistory()"
            >
              <i class="ri-more-line" aria-hidden="true"></i>
            </button>
            <div v-if="historyOpen" class="history-menu" role="menu" aria-label="更多更新选项">
              <RouterLink
                ref="historyLink"
                role="menuitem"
                :to="{ path: '/features', hash: '#recent-updates' }"
                @click="browseHistory"
                >历史更新<i class="ri-arrow-right-up-line" aria-hidden="true"></i
              ></RouterLink>
            </div>
            <button
              ref="closeButton"
              class="icon-button"
              type="button"
              aria-label="关闭更新内容"
              :disabled="busy"
              @click="close()"
            >
              <i class="ri-close-line" aria-hidden="true"></i>
            </button>
          </div>
        </header>
        <div class="panel-content" :aria-busy="loading">
          <p v-if="loading" aria-busy="true"></p>
          <div v-else-if="loadError" class="error" role="alert">
            <p>{{ loadError }}</p>
            <button type="button" class="text-button" @click="load">重试读取</button>
          </div>
          <ReleaseUpdateContent
            v-else-if="edition"
            :edition="edition"
            :selected-index="selectedIndex"
            :busy="busy"
            @select="selectHighlight"
            @demo="showDemo"
          />
          <p v-else-if="loaded">本次版本暂未附带更新说明，仍可安全保存并更新。</p>
        </div>
        <footer v-if="availableVersion || experienceItem || saveError" class="update-footer">
          <p v-if="saveError" class="error" role="alert">{{ saveError }}</p>
          <p v-else-if="availableVersion" class="save-hint">
            {{
              experienceItem
                ? '先保存并刷新，再打开对应功能。失败时保留当前内容。'
                : '保存成功后刷新，失败时保留当前内容。'
            }}
          </p>
          <div class="panel-actions">
            <WaoButton
              variant="primary"
              class="update-button"
              :class="{ experience: experienceItem }"
              type="button"
              :disabled="busy"
              :loading="busy"
              @click="experienceItem ? experience(experienceItem) : update()"
            >
              {{ primaryLabel
              }}<i
                :class="availableVersion ? 'ri-refresh-line' : 'ri-arrow-right-up-line'"
                aria-hidden="true"
              ></i>
            </WaoButton>
          </div>
        </footer>
      </section>
    </Teleport>
    <ReleaseGuideDialog
      v-if="guideItem && edition"
      :item="guideItem"
      :edition-id="edition.id"
      @close="closeDemo"
    />
  </div>
</template>

<style scoped>
.version-update-notice {
  display: flex;
  flex: none;
}
.version-update-notice.headless {
  display: contents;
}
.update-entry {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 10px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-card);
  color: var(--wao-text-3);
  font: inherit;
  font-size: var(--wao-font-caption);
  white-space: nowrap;
  cursor: pointer;
}
.update-entry.available {
  background: var(--wao-primary-soft);
  border-color: transparent;
  color: var(--wao-primary-text);
}
.update-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--wao-primary);
}
.update-panel {
  position: fixed;
  z-index: 1200;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-modal);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  box-shadow: var(--wao-shadow-modal);
  overflow: hidden;
  font-size: var(--wao-font-help);
}
.update-panel.has-new-version {
  border-color: var(--wao-primary-line);
}
.update-panel.arriving {
  animation: waoPop 0.22s ease-out both;
}
.panel-heading {
  position: relative;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--wao-space-1);
  padding: 12px var(--wao-space-2) 10px;
  border-bottom: 1px solid var(--wao-divider);
  background: var(--wao-bg-card);
  flex: none;
}
.heading-copy {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.heading-meta {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
}
.eyebrow {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-sub-2);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
}
.eyebrow.highlighted {
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}
.heading-date {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  font-variant-numeric: tabular-nums;
}
h2 {
  margin: 0;
  font-size: var(--wao-font-card-title);
  line-height: var(--wao-line-heading);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
}
.heading-summary {
  margin: 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  line-height: 1.5;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.icon-button {
  display: grid;
  place-items: center;
  flex: none;
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-3);
  cursor: pointer;
}
.icon-button:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.icon-button:disabled {
  opacity: 0.5;
  cursor: wait;
}
.heading-actions {
  display: flex;
  flex: none;
  gap: 2px;
}
.history-menu {
  position: absolute;
  top: 44px;
  right: var(--wao-space-2);
  z-index: 1;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  padding: 4px;
  background: var(--wao-bg-card);
  box-shadow: var(--wao-shadow-pop);
}
.history-menu a {
  display: flex;
  align-items: center;
  gap: var(--wao-space-2);
  padding: 7px 10px;
  color: var(--wao-text-2);
  text-decoration: none;
  font-size: var(--wao-font-caption);
  border-radius: var(--wao-radius-control);
}
.history-menu a:hover {
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}
.panel-content {
  flex: 1;
  padding: 0 var(--wao-space-2);
  overflow-y: auto;
  min-height: 0;
  overflow-wrap: anywhere;
}
.text-button {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 7px 0;
  border: 0;
  background: transparent;
  color: var(--wao-primary-text);
  font: inherit;
  font-size: var(--wao-font-caption);
  cursor: pointer;
}
.update-footer {
  padding: 10px var(--wao-space-2) 12px;
  border-top: 1px solid var(--wao-line);
  flex: none;
}
.save-hint {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  line-height: 1.5;
  margin: 0 0 8px;
}
.panel-actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--wao-space-1);
  flex-wrap: wrap;
}
.update-button {
  overflow-wrap: anywhere;
  max-width: 100%;
  text-align: left;
}
.update-button:disabled {
  opacity: 0.65;
  cursor: wait;
}
.error {
  color: var(--wao-danger-strong);
  line-height: 1.6;
  font-size: var(--wao-font-caption);
}
button:focus-visible,
a:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
.tool-menu-row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 40px;
  height: auto;
  padding: 8px 10px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
  text-align: left;
  cursor: pointer;
}
.tool-menu-row:hover {
  background: var(--wao-bg-hover);
}
.tool-menu-row .trigger-label {
  display: inline;
  flex: 1;
}
.tool-menu-row small {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
@container app-main (max-width: 560px) {
  .trigger-label {
    display: none;
  }
  .update-entry {
    width: 32px;
    height: 32px;
    padding: 0;
    justify-content: center;
  }
  .update-dot {
    position: absolute;
    right: 3px;
    top: 3px;
  }
}
@media (max-height: 420px) {
  .panel-heading {
    padding: 8px var(--wao-space-2);
  }
  .heading-summary,
  .save-hint {
    display: none;
  }
  .update-footer {
    padding: 8px var(--wao-space-2);
  }
}
@media (pointer: coarse) {
  .icon-button {
    min-width: 44px;
    min-height: 44px;
  }
  .panel-actions button,
  .panel-actions a,
  .tool-menu-row {
    min-height: 44px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .update-panel.arriving {
    animation: none;
  }
}
</style>
