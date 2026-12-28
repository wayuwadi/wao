<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoField from '@/components/ui/WaoField.vue'
import WaoSwitch from '@/components/ui/WaoSwitch.vue'
import SaveHint from '@/components/ui/SaveHint.vue'
import { vScrollIndicator } from '@/utils/scrollbar'
import { useTimeAnchorsStore } from '@/stores/timeAnchors'
import {
  clearTimeAnchorsDraft,
  isTimeAnchorsConflictError,
  readTimeAnchorsDraft,
  writeTimeAnchorsDraft,
} from '@/api/timeAnchors'
import { friendlyErrorMessage } from '@/utils/friendlyError'
import { nowIso } from '@/utils/time'
import { useCurrentDay } from '@/composables/now'
import {
  ISO_WEEKDAY_LABELS,
  TIME_ANCHORS_MAX_COUNT,
  TIME_ANCHORS_MAX_TITLE_LENGTH,
  TIME_ANCHOR_TONES,
  anchorScheduleSummary,
  anchorToneCssVars,
  cloneTimeAnchorsConfig,
  createCustomTimeAnchor,
  defaultToneForKind,
  dismissedAnchorsForDate,
  parseTimeMinutes,
  quickSuggestionTimeAnchors,
  recommendedTimeAnchors,
  serializeTimeAnchorsConfig,
  sortTimeAnchors,
  validateTimeAnchorsConfig,
  type IsoWeekday,
  type TimeAnchor,
  type TimeAnchorKind,
  type TimeAnchorSchedule,
  type TimeAnchorTone,
  type TimeAnchorsConfig,
} from '@/utils/timeAnchors'

const props = withDefaults(
  defineProps<{
    initialExpandId?: string | null
    workScheduleEnabled?: boolean
    today?: string
  }>(),
  {
    initialExpandId: null,
    workScheduleEnabled: false,
    today: '',
  },
)

const emit = defineEmits<{ close: [] }>()

const store = useTimeAnchorsStore()
const fallbackToday = useCurrentDay()
const currentToday = computed(() => props.today || fallbackToday.value)
const draft = ref<TimeAnchorsConfig>(cloneTimeAnchorsConfig(store.config))
const baseRaw = ref(store.raw)
const expandedId = ref<string | null>(props.initialExpandId ?? null)
const saving = ref(false)
const saveError = ref('')
const validationAttempted = ref(false)
const conflictState = ref<{ remoteConfig: TimeAnchorsConfig; remoteRaw: string } | null>(null)
const initialized = ref(false)
const scrollBodyEl = ref<HTMLElement | null>(null)
const hasMoreBelow = ref(false)
let scrollResizeObserver: ResizeObserver | undefined

function updateScrollCue() {
  const el = scrollBodyEl.value
  if (!el) {
    hasMoreBelow.value = false
    return
  }
  hasMoreBelow.value = el.scrollHeight - el.clientHeight - el.scrollTop > 8
}

const recommendedTemplates = recommendedTimeAnchors()
const quickSuggestions = quickSuggestionTimeAnchors()

const validation = computed(() => validateTimeAnchorsConfig(draft.value))
const isAtLimit = computed(() => draft.value.anchors.length >= TIME_ANCHORS_MAX_COUNT)
const serializedDraft = computed(() => serializeTimeAnchorsConfig(draft.value, currentToday.value))
const serializedSaved = computed(() => serializeTimeAnchorsConfig(store.config, currentToday.value))
const isDirty = computed(() => serializedDraft.value !== serializedSaved.value)
const dismissedToday = computed(() => dismissedAnchorsForDate(draft.value, currentToday.value))
const canSave = computed(
  () =>
    !saving.value &&
    !store.loading &&
    !store.loadError &&
    !conflictState.value &&
    (isDirty.value || !!saveError.value),
)

const availableQuickSuggestions = computed(() =>
  quickSuggestions.filter(
    (item) => !draft.value.anchors.some((existing) => existing.id === item.id || (existing.time === item.time && existing.title === item.title)),
  ),
)

function hydrateDraft() {
  const savedDraft = readTimeAnchorsDraft(store.memberId, currentToday.value)
  if (savedDraft) {
    draft.value = cloneTimeAnchorsConfig(savedDraft.config)
    baseRaw.value = savedDraft.baseRaw
  } else {
    draft.value = cloneTimeAnchorsConfig(store.config)
    baseRaw.value = store.raw
  }
  if (props.initialExpandId && draft.value.anchors.some((a) => a.id === props.initialExpandId)) {
    expandedId.value = props.initialExpandId
  }
  initialized.value = true
}

onMounted(async () => {
  if (!store.loaded && !store.loading) {
    await store.load()
  }
  hydrateDraft()
  await nextTick()
  updateScrollCue()
  if (typeof ResizeObserver !== 'undefined' && scrollBodyEl.value) {
    scrollResizeObserver = new ResizeObserver(() => updateScrollCue())
    scrollResizeObserver.observe(scrollBodyEl.value)
  }
})

onBeforeUnmount(() => {
  scrollResizeObserver?.disconnect()
})

watch([expandedId, () => draft.value.anchors.length, () => conflictState.value], () => {
  void nextTick(updateScrollCue)
})

watch(
  draft,
  (value) => {
    if (!initialized.value || store.loadError) return
    if (serializeTimeAnchorsConfig(value, currentToday.value) === serializedSaved.value) {
      clearTimeAnchorsDraft(store.memberId)
      return
    }
    writeTimeAnchorsDraft(store.memberId, {
      baseRaw: baseRaw.value,
      config: cloneTimeAnchorsConfig(value),
      updatedAt: nowIso(),
    })
  },
  { deep: true },
)

async function retryLoad() {
  saveError.value = ''
  conflictState.value = null
  await store.load(true)
  if (!store.loadError) {
    hydrateDraft()
  }
}

function addTemplateAnchor(template: TimeAnchor) {
  if (isAtLimit.value) return
  const exists = draft.value.anchors.some((a) => a.id === template.id)
  const nextAnchor: TimeAnchor = exists
    ? { ...template, id: `${template.id}-${Date.now().toString(36).slice(-4)}`, customDays: [...template.customDays] }
    : { ...template, customDays: [...template.customDays] }
  draft.value.anchors = sortTimeAnchors([...draft.value.anchors, nextAnchor])
  draft.value.enabled = true
  saveError.value = ''
}

function enableRecommendedSet() {
  const toAdd = recommendedTemplates.filter((tpl) => !draft.value.anchors.some((a) => a.id === tpl.id))
  const remaining = Math.max(0, TIME_ANCHORS_MAX_COUNT - draft.value.anchors.length)
  draft.value.anchors = sortTimeAnchors([
    ...draft.value.anchors,
    ...toAdd.slice(0, remaining).map((tpl) => ({ ...tpl, customDays: [...tpl.customDays] })),
  ])
  draft.value.enabled = true
  saveError.value = ''
}

function addCustomAnchor() {
  if (isAtLimit.value) return
  const created = createCustomTimeAnchor(draft.value.anchors)
  draft.value.anchors = sortTimeAnchors([...draft.value.anchors, created])
  draft.value.enabled = true
  expandedId.value = created.id
  saveError.value = ''
}

function removeAnchor(id: string) {
  draft.value.anchors = draft.value.anchors.filter((a) => a.id !== id)
  if (draft.value.dismissed[id]) {
    const nextDismissed = { ...draft.value.dismissed }
    delete nextDismissed[id]
    draft.value.dismissed = nextDismissed
  }
  if (expandedId.value === id) expandedId.value = null
  saveError.value = ''
}

function toggleExpand(id: string) {
  if (expandedId.value === id) {
    draft.value.anchors = sortTimeAnchors(draft.value.anchors)
    expandedId.value = null
  } else {
    expandedId.value = id
  }
}

function setAnchorKind(anchor: TimeAnchor, kind: TimeAnchorKind) {
  const prevDefault = defaultToneForKind(anchor.kind)
  anchor.kind = kind
  if (anchor.tone === prevDefault) {
    anchor.tone = defaultToneForKind(kind)
  }
}

function setAnchorSchedule(anchor: TimeAnchor, schedule: TimeAnchorSchedule) {
  anchor.schedule = schedule
  if (schedule === 'custom' && anchor.customDays.length === 0) {
    anchor.customDays = [1, 2, 3, 4, 5]
  }
}

function toggleCustomDay(anchor: TimeAnchor, day: IsoWeekday) {
  if (anchor.customDays.includes(day)) {
    anchor.customDays = anchor.customDays.filter((d) => d !== day)
  } else {
    anchor.customDays = [...anchor.customDays, day].sort((a, b) => a - b)
  }
}

function nudgeAnchorMinutes(anchor: TimeAnchor, delta: number) {
  const mins = parseTimeMinutes(anchor.time) ?? 9 * 60
  const next = Math.max(0, Math.min(23 * 60 + 59, mins + delta))
  const h = Math.floor(next / 60)
  const m = next % 60
  anchor.time = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

function restoreTodayDismissed() {
  const nextDismissed: Record<string, string> = {}
  for (const [id, day] of Object.entries(draft.value.dismissed)) {
    if (day !== currentToday.value) nextDismissed[id] = day
  }
  draft.value.dismissed = nextDismissed
}

function anchorFieldError(id: string, field: 'title' | 'time' | 'customDays'): string {
  if (!validationAttempted.value) return ''
  return validation.value.fieldErrors[id]?.[field] ?? ''
}

async function persistDraft(expectedRaw: string) {
  validationAttempted.value = true
  saveError.value = ''
  if (!validation.value.valid) {
    const firstErrorId = Object.keys(validation.value.fieldErrors)[0]
    if (firstErrorId) expandedId.value = firstErrorId
    return
  }

  saving.value = true
  try {
    draft.value.anchors = sortTimeAnchors(draft.value.anchors)
    await store.save(draft.value, expectedRaw)
    conflictState.value = null
    emit('close')
  } catch (error) {
    if (isTimeAnchorsConflictError(error)) {
      try {
        const latest = await store.fetchLatestRemote()
        conflictState.value = { remoteConfig: latest.config, remoteRaw: latest.raw }
      } catch {
        saveError.value = '账号配置已被其他窗口修改，请重新读取后再保存'
      }
    } else {
      saveError.value = friendlyErrorMessage(error, '保存失败，本机草稿已保留')
    }
  } finally {
    saving.value = false
  }
}

async function onSave() {
  await persistDraft(baseRaw.value)
}

async function overwriteWithLocalDraft() {
  if (!conflictState.value) return
  const latestRaw = conflictState.value.remoteRaw
  baseRaw.value = latestRaw
  conflictState.value = null
  await persistDraft(latestRaw)
}

function adoptCloudConfig() {
  if (!conflictState.value) return
  store.adoptRemote(conflictState.value.remoteConfig, conflictState.value.remoteRaw)
  draft.value = cloneTimeAnchorsConfig(conflictState.value.remoteConfig)
  baseRaw.value = conflictState.value.remoteRaw
  conflictState.value = null
  saveError.value = ''
  expandedId.value = null
}

function onCancel() {
  if (saving.value) return
  clearTimeAnchorsDraft(store.memberId)
  emit('close')
}

function onShellClose() {
  if (saving.value) return
  emit('close')
}

function setAnchorTone(anchor: TimeAnchor, tone: TimeAnchorTone) {
  anchor.tone = tone
}
</script>

<template>
  <SettingsDialogShell
    title="个人时间锚点"
    description="弱感知时间轴标尺，仅本人可见，不占日程格子、不触发会议冲突"
    width="580px"
    height="auto"
    appearance="compact"
    :close-disabled="saving"
    @close="onShellClose"
  >
    <div ref="scrollBodyEl" v-scroll-indicator class="ta-modal-scroll" @scroll="updateScrollCue">
    <div class="ta-modal-body">
      <div v-if="store.loading && !initialized" class="ta-state-box" aria-busy="true">
        正在读取个人时间锚点配置…
      </div>

      <div v-else-if="store.loadError" class="ta-banner is-error" role="alert">
        <div class="ta-banner-copy">
          <strong>读取失败：{{ store.loadError }}</strong>
          <small v-if="store.readonlyFallback">
            当前仅展示上次已同步快照（只读），重试成功前不会覆盖云端配置。
          </small>
          <small v-else>未覆盖云端配置，请重试读取后再修改。</small>
        </div>
        <WaoButton variant="secondary" size="small" :loading="store.loading" @click="retryLoad">
          重新读取
        </WaoButton>
      </div>

      <div v-if="conflictState" class="ta-banner is-warning" role="alert">
        <div class="ta-banner-copy">
          <strong>云端配置已在其他窗口更新</strong>
          <small>
            已保留你的本机修改。云端当前{{
              conflictState.remoteConfig.enabled
                ? `已开启（${conflictState.remoteConfig.anchors.length} 项：${conflictState.remoteConfig.anchors.map((a) => `${a.time} ${a.title}`).join('、') || '无'}）`
                : '为关闭状态'
            }}。
          </small>
        </div>
        <div class="ta-banner-actions">
          <WaoButton variant="secondary" size="small" :disabled="saving" @click="adoptCloudConfig">
            使用云端最新配置
          </WaoButton>
          <WaoButton variant="primary" size="small" :loading="saving" @click="overwriteWithLocalDraft">
            保留我的修改并覆盖
          </WaoButton>
        </div>
      </div>

      <!-- 顶部总开关 -->
      <label class="ta-toggle-card" :class="{ 'is-readonly': !!store.loadError }">
        <span class="ta-toggle-copy">
          <strong>在日程时间轴显示时间锚点</strong>
          <small>弱感知刻度线，不占日程格子、不触发会议冲突</small>
        </span>
        <WaoSwitch
          v-model="draft.enabled"
          aria-label="在日程时间轴显示时间锚点"
          :disabled="saving || !!store.loadError"
        />
      </label>

      <!-- 锚点列表区 -->
      <section class="ta-section" aria-label="时间锚点列表">
        <div class="ta-section-head">
          <div class="ta-section-title">
            <span>已配置锚点</span>
            <span class="ta-count wao-tabular">{{ draft.anchors.length }} / {{ TIME_ANCHORS_MAX_COUNT }}</span>
          </div>
          <WaoButton
            variant="secondary"
            size="small"
            :disabled="saving || !!store.loadError || isAtLimit"
            @click="addCustomAnchor"
          >
            <i class="ri-add-line" aria-hidden="true" />新增锚点
          </WaoButton>
        </div>

        <p v-if="isAtLimit" class="ta-limit-hint">
          最多设置 {{ TIME_ANCHORS_MAX_COUNT }} 个时间锚点，保持时间轴清爽
        </p>
        <p v-if="validationAttempted && validation.globalError" class="ta-global-error" role="alert">
          {{ validation.globalError }}
        </p>

        <!-- 空态：2 张一键推荐模板卡 + 快捷建议胶囊 -->
        <div v-if="draft.anchors.length === 0" class="ta-empty-box">
          <div class="ta-empty-head">
            <div>
              <strong>从常用作息边界开始</strong>
              <p>点一下即可填入并启用，也可随时自由修改时刻与名称。</p>
            </div>
            <WaoButton
              variant="primary"
              size="small"
              :disabled="saving || !!store.loadError"
              @click="enableRecommendedSet"
            >
              一键启用推荐配置
            </WaoButton>
          </div>
          <div class="ta-template-grid">
            <button
              v-for="tpl in recommendedTemplates"
              :key="tpl.id"
              type="button"
              class="ta-template-card"
              :style="anchorToneCssVars(tpl.tone)"
              :disabled="saving || !!store.loadError"
              @click="addTemplateAnchor(tpl)"
            >
              <span class="ta-template-top">
                <span class="ta-dot" aria-hidden="true" />
                <strong class="ta-template-title">{{ tpl.title }}</strong>
                <span class="ta-template-time wao-tabular">{{ tpl.time }}</span>
              </span>
              <span class="ta-template-meta">
                {{ tpl.kind === 'deadline' ? '底线型 · 呈现轻暮色区 · 工作日' : '节点型 · 过了自动淡出 · 工作日' }}
              </span>
            </button>
          </div>
          <div class="ta-quick-row">
            <span class="ta-quick-label">快捷建议：</span>
            <button
              v-for="item in quickSuggestions"
              :key="item.id"
              type="button"
              class="ta-quick-chip"
              :disabled="saving || !!store.loadError"
              @click="addTemplateAnchor(item)"
            >
              + {{ item.title }} <span class="wao-tabular">{{ item.time }}</span>
            </button>
            <button
              type="button"
              class="ta-quick-chip"
              :disabled="saving || !!store.loadError"
              @click="addCustomAnchor"
            >
              + 自定义锚点
            </button>
          </div>
        </div>

        <!-- 已配置列表 + 原位行内展开编辑 -->
        <div v-else class="ta-list">
          <div
            v-for="anchor in draft.anchors"
            :key="anchor.id"
            class="ta-row-card"
            :class="{
              'is-expanded': expandedId === anchor.id,
              'is-paused': !anchor.enabled,
              'has-error': validationAttempted && !!validation.fieldErrors[anchor.id],
            }"
            :style="anchorToneCssVars(anchor.tone)"
          >
            <div class="ta-row-summary">
              <WaoSwitch
                v-model="anchor.enabled"
                :aria-label="`启用或暂停 ${anchor.title}`"
                :disabled="saving || !!store.loadError"
              />
              <button
                type="button"
                class="ta-row-main"
                :aria-expanded="expandedId === anchor.id"
                @click="toggleExpand(anchor.id)"
              >
                <span class="ta-dot" aria-hidden="true" />
                <span class="ta-row-title">{{ anchor.title || '未命名锚点' }}</span>
                <span class="ta-row-time wao-tabular">{{ anchor.time }}</span>
                <span class="ta-row-kind" :class="`kind-${anchor.kind}`">
                  {{ anchor.kind === 'deadline' ? '底线' : '节点' }}
                </span>
                <span class="ta-row-sched">{{ anchorScheduleSummary(anchor) }}</span>
              </button>
              <div class="ta-row-actions">
                <button
                  type="button"
                  class="ta-icon-btn"
                  :aria-label="expandedId === anchor.id ? `收起编辑 ${anchor.title}` : `编辑 ${anchor.title}`"
                  :title="expandedId === anchor.id ? '收起编辑' : '编辑'"
                  :disabled="saving || !!store.loadError"
                  @click="toggleExpand(anchor.id)"
                >
                  <i :class="expandedId === anchor.id ? 'ri-arrow-up-s-line' : 'ri-edit-line'" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  class="ta-icon-btn is-danger"
                  :aria-label="`删除 ${anchor.title}`"
                  title="删除"
                  :disabled="saving || !!store.loadError"
                  @click="removeAnchor(anchor.id)"
                >
                  <i class="ri-delete-bin-line" aria-hidden="true" />
                </button>
              </div>
            </div>

            <!-- 原位行内编辑表单（严禁弹窗套弹窗） -->
            <div v-if="expandedId === anchor.id" class="ta-inline-editor">
              <div class="ta-inline-grid">
                <WaoField
                  label="名称"
                  required
                  :error="anchorFieldError(anchor.id, 'title')"
                >
                  <template #default="{ id, describedBy, invalid }">
                    <input
                      :id="id"
                      v-model="anchor.title"
                      type="text"
                      :maxlength="TIME_ANCHORS_MAX_TITLE_LENGTH"
                      placeholder="例如：下班 DDL"
                      :aria-describedby="describedBy"
                      :aria-invalid="invalid || undefined"
                      :disabled="saving || !!store.loadError"
                    />
                  </template>
                </WaoField>

                <WaoField
                  label="时刻（北京）"
                  required
                  :error="anchorFieldError(anchor.id, 'time')"
                >
                  <template #default="{ id, describedBy, invalid }">
                    <div class="ta-time-input-row">
                      <input
                        :id="id"
                        v-model="anchor.time"
                        class="ta-time-input wao-tabular"
                        type="time"
                        :aria-describedby="describedBy"
                        :aria-invalid="invalid || undefined"
                        :disabled="saving || !!store.loadError"
                      />
                      <button
                        type="button"
                        class="ta-step-btn"
                        aria-label="提前 5 分钟"
                        title="提前 5 分钟"
                        :disabled="saving || !!store.loadError"
                        @click="nudgeAnchorMinutes(anchor, -5)"
                      >
                        -5m
                      </button>
                      <button
                        type="button"
                        class="ta-step-btn"
                        aria-label="延后 5 分钟"
                        title="延后 5 分钟"
                        :disabled="saving || !!store.loadError"
                        @click="nudgeAnchorMinutes(anchor, 5)"
                      >
                        +5m
                      </button>
                    </div>
                  </template>
                </WaoField>
              </div>

              <div class="ta-inline-block">
                <span class="ta-inline-label">类型</span>
                <div class="ta-segment" role="group" aria-label="锚点类型">
                  <button
                    type="button"
                    class="ta-seg-btn"
                    :class="{ active: anchor.kind === 'node' }"
                    :aria-pressed="anchor.kind === 'node'"
                    :disabled="saving || !!store.loadError"
                    @click="setAnchorKind(anchor, 'node')"
                  >
                    节点（过了自动淡出）
                  </button>
                  <button
                    type="button"
                    class="ta-seg-btn"
                    :class="{ active: anchor.kind === 'deadline' }"
                    :aria-pressed="anchor.kind === 'deadline'"
                    :disabled="saving || !!store.loadError"
                    @click="setAnchorKind(anchor, 'deadline')"
                  >
                    底线（之后呈现轻暮色区）
                  </button>
                </div>
              </div>

              <div class="ta-inline-block">
                <span class="ta-inline-label">生效日</span>
                <div class="ta-segment" role="group" aria-label="锚点生效日">
                  <button
                    type="button"
                    class="ta-seg-btn"
                    :class="{ active: anchor.schedule === 'workday' }"
                    :aria-pressed="anchor.schedule === 'workday'"
                    :disabled="saving || !!store.loadError"
                    @click="setAnchorSchedule(anchor, 'workday')"
                  >
                    工作日
                  </button>
                  <button
                    type="button"
                    class="ta-seg-btn"
                    :class="{ active: anchor.schedule === 'daily' }"
                    :aria-pressed="anchor.schedule === 'daily'"
                    :disabled="saving || !!store.loadError"
                    @click="setAnchorSchedule(anchor, 'daily')"
                  >
                    每天
                  </button>
                  <button
                    type="button"
                    class="ta-seg-btn"
                    :class="{ active: anchor.schedule === 'custom' }"
                    :aria-pressed="anchor.schedule === 'custom'"
                    :disabled="saving || !!store.loadError"
                    @click="setAnchorSchedule(anchor, 'custom')"
                  >
                    自定义星期
                  </button>
                </div>

                <div v-if="anchor.schedule === 'custom'" class="ta-weekday-row" role="group" aria-label="自定义星期">
                  <button
                    v-for="wd in ISO_WEEKDAY_LABELS"
                    :key="wd.value"
                    type="button"
                    class="ta-weekday-chip"
                    :class="{ active: anchor.customDays.includes(wd.value) }"
                    :aria-pressed="anchor.customDays.includes(wd.value)"
                    :aria-label="wd.label"
                    :disabled="saving || !!store.loadError"
                    @click="toggleCustomDay(anchor, wd.value)"
                  >
                    {{ wd.short }}
                  </button>
                </div>
                <p v-if="anchorFieldError(anchor.id, 'customDays')" class="ta-inline-error" role="alert">
                  {{ anchorFieldError(anchor.id, 'customDays') }}
                </p>
              </div>

              <div class="ta-inline-block">
                <div class="ta-inline-tone-head">
                  <span class="ta-inline-label">色调</span>
                  <WaoButton variant="ghost" size="small" @click="toggleExpand(anchor.id)">
                    完成此条编辑
                  </WaoButton>
                </div>
                <div class="ta-tone-row" role="group" aria-label="锚点色调">
                  <button
                    v-for="tone in TIME_ANCHOR_TONES"
                    :key="tone.value"
                    type="button"
                    class="ta-tone-chip"
                    :class="{ active: anchor.tone === tone.value }"
                    :style="anchorToneCssVars(tone.value)"
                    :aria-pressed="anchor.tone === tone.value"
                    :disabled="saving || !!store.loadError"
                    @click="setAnchorTone(anchor, tone.value)"
                  >
                    <span class="ta-dot" aria-hidden="true" />
                    <span>{{ tone.label }}</span>
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div v-if="!isAtLimit && availableQuickSuggestions.length" class="ta-quick-row is-compact">
            <span class="ta-quick-label">快捷补充：</span>
            <button
              v-for="item in availableQuickSuggestions"
              :key="item.id"
              type="button"
              class="ta-quick-chip"
              :disabled="saving || !!store.loadError"
              @click="addTemplateAnchor(item)"
            >
              + {{ item.title }} <span class="wao-tabular">{{ item.time }}</span>
            </button>
          </div>
        </div>
      </section>

      <!-- 智能豁免开关 -->
      <section class="ta-section ta-exemptions" aria-label="智能豁免规则">
        <label class="ta-toggle-row">
          <span class="ta-toggle-copy">
            <strong>工作日自动联动法定节假日与大小周</strong>
            <small v-if="workScheduleEnabled">法定放假自动隐藏，调休补班与大周周日自动生效</small>
            <small v-else>当前按法定节假日+周一至周五计算，可在大小周配置中开启大小周</small>
          </span>
          <WaoSwitch
            v-model="draft.respectHolidayAndWorkWeek"
            aria-label="工作日自动联动法定节假日与大小周"
            :disabled="saving || !!store.loadError"
          />
        </label>

        <label class="ta-toggle-row">
          <span class="ta-toggle-copy">
            <strong>考勤标记请假当日自动静默工作日锚点</strong>
            <small>联动 Moka 考勤请假状态，无考勤数据时静默生效不报错</small>
          </span>
          <WaoSwitch
            v-model="draft.silenceOnLeave"
            aria-label="考勤标记请假当日自动静默工作日锚点"
            :disabled="saving || !!store.loadError"
          />
        </label>
      </section>

      <!-- 今日已忽略轻量条 -->
      <div v-if="dismissedToday.length > 0" class="ta-dismissed-bar">
        <span>
          今天已忽略 {{ dismissedToday.length }} 项（{{ dismissedToday.map((a) => a.title).join('、') }}），明日自动恢复
        </span>
        <WaoButton
          variant="ghost"
          size="small"
          :disabled="saving || !!store.loadError"
          @click="restoreTodayDismissed"
        >
          恢复显示
        </WaoButton>
      </div>
    </div>
    <div v-if="hasMoreBelow" class="ta-scroll-fade" aria-hidden="true" />
    </div>

    <template #footer>
      <div class="ta-footer">
        <div class="ta-footer-status">
          <SaveHint
            :saving="saving"
            :saved-at="store.savedAt"
            :failed="!!saveError"
            :error-message="saveError"
            :draft="isDirty && !saveError"
          />
          <span v-if="!saving && !saveError && !isDirty && !store.savedAt" class="ta-sync-note">
            跨设备同步 · 仅本人可见
          </span>
        </div>
        <div class="ta-footer-actions">
          <WaoButton variant="secondary" :disabled="saving" @click="onCancel">取消</WaoButton>
          <WaoButton
            variant="primary"
            :loading="saving"
            :disabled="!canSave"
            @click="onSave"
          >
            {{ saveError ? '重试保存' : '保存设置' }}
          </WaoButton>
        </div>
      </div>
    </template>
  </SettingsDialogShell>
</template>

<style scoped>
.ta-modal-scroll {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.ta-modal-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: var(--wao-space-1) var(--wao-space-3) 20px;
}
.ta-scroll-fade {
  position: sticky;
  bottom: 0;
  left: 0;
  right: 0;
  height: 24px;
  margin-top: -24px;
  pointer-events: none;
  background: linear-gradient(to bottom, transparent, var(--wao-bg-card));
}
.ta-state-box {
  padding: var(--wao-space-3);
  text-align: center;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
}
.ta-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  padding: 10px 12px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
}
.ta-banner.is-error {
  border-color: var(--wao-danger-line);
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
}
.ta-banner.is-warning {
  border-color: var(--wao-warning-line);
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
}
.ta-banner-copy {
  flex: 1;
  min-width: 180px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.ta-banner-copy strong {
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
}
.ta-banner-copy small {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-2);
  line-height: 1.5;
}
.ta-banner-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--wao-space-1);
}
.ta-toggle-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-2);
  padding: 10px 12px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-sub);
  cursor: pointer;
}
.ta-toggle-card.is-readonly {
  opacity: 0.72;
  cursor: default;
}
.ta-toggle-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.ta-toggle-copy strong {
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
  line-height: var(--wao-line-heading);
}
.ta-toggle-copy small {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  line-height: 1.45;
}
.ta-section {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-1);
}
.ta-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
}
.ta-section-title {
  display: inline-flex;
  align-items: center;
  gap: var(--wao-space-1);
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text-2);
}
.ta-count {
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-body);
  color: var(--wao-text-3);
}
.ta-limit-hint {
  margin: 0;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.ta-global-error,
.ta-inline-error {
  margin: 0;
  font-size: var(--wao-font-caption);
  color: var(--wao-danger-strong);
}
.ta-empty-box {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px;
  border: 1px dashed var(--wao-line-control);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-sub);
}
.ta-empty-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
}
.ta-empty-head strong {
  display: block;
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
}
.ta-empty-head p {
  margin: 2px 0 0;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.ta-template-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--wao-space-1);
}
.ta-template-card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 10px 11px;
  border: 1px solid var(--anchor-pill-border);
  border-radius: var(--wao-radius-control);
  background: var(--anchor-pill-bg);
  color: var(--wao-text);
  text-align: left;
  cursor: pointer;
  transition: border-color 0.14s ease, background-color 0.14s ease;
}
.ta-template-card:hover:not(:disabled) {
  border-color: var(--anchor-line-active);
}
.ta-template-card:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}
.ta-template-top {
  display: flex;
  align-items: center;
  gap: 6px;
}
.ta-template-title {
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
  color: var(--anchor-text);
}
.ta-template-time {
  margin-left: auto;
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
  color: var(--anchor-text);
}
.ta-template-meta {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ta-quick-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.ta-quick-row.is-compact {
  padding-top: 2px;
}
.ta-quick-label {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.ta-quick-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 28px;
  padding: 2px 10px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  cursor: pointer;
}
.ta-quick-chip:hover:not(:disabled) {
  border-color: var(--wao-primary-line);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}
.ta-list {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-1);
}
.ta-row-card {
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  transition: border-color 0.14s ease;
}
.ta-row-card.is-expanded {
  border-color: var(--wao-primary-line);
}
.ta-row-card.has-error {
  border-color: var(--wao-danger-line);
}
.ta-row-card.is-paused .ta-row-main {
  opacity: 0.6;
}
.ta-row-summary {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  padding: 8px 10px;
}
.ta-row-main {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 2px;
  border: 0;
  border-radius: var(--wao-radius-control-inner);
  background: transparent;
  color: var(--wao-text);
  text-align: left;
  cursor: pointer;
}
.ta-row-main:hover {
  background: var(--wao-bg-hover);
}
.ta-row-main:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 1px;
}
.ta-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--anchor-line-active);
  flex-shrink: 0;
}
.ta-row-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
}
.ta-row-time {
  flex-shrink: 0;
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
  color: var(--anchor-text);
}
.ta-row-kind {
  flex-shrink: 0;
  padding: 1px 7px;
  border: 1px solid var(--anchor-pill-border);
  border-radius: var(--wao-radius-pill);
  background: var(--anchor-pill-bg);
  color: var(--anchor-text);
  font-size: var(--wao-font-caption);
  line-height: 1.4;
}
.ta-row-sched {
  margin-left: auto;
  flex-shrink: 0;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.ta-row-actions {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
}
.ta-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  padding: 0;
  border: 0;
  border-radius: var(--wao-radius-control-inner);
  background: transparent;
  color: var(--wao-text-3);
  font-size: var(--wao-font-body);
  cursor: pointer;
}
.ta-icon-btn:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.ta-icon-btn.is-danger:hover:not(:disabled) {
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
}
.ta-inline-editor {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 10px 12px;
  border-top: 1px solid var(--wao-divider);
  background: var(--wao-bg-sub);
  border-bottom-left-radius: var(--wao-radius-control);
  border-bottom-right-radius: var(--wao-radius-control);
}
.ta-inline-editor :deep(.wao-field) {
  gap: 4px;
}
.ta-inline-editor :deep(.wao-field label) {
  font-size: var(--wao-font-help);
  color: var(--wao-text-2);
}
.ta-inline-editor :deep(.wao-field input) {
  min-height: 36px;
  padding: 6px 10px;
}
.ta-inline-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 10px;
}
.ta-time-input-row {
  display: flex;
  align-items: center;
  gap: 6px;
}
.ta-time-input-row input {
  flex: 1;
  min-width: 0;
}
.ta-time-input {
  color-scheme: inherit;
}
.ta-time-input::-webkit-calendar-picker-indicator {
  opacity: 0.78;
  cursor: pointer;
}
.ta-time-input::-webkit-calendar-picker-indicator:hover {
  opacity: 1;
}
.ta-step-btn {
  flex-shrink: 0;
  min-height: 36px;
  padding: 0 8px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  cursor: pointer;
}
.ta-step-btn:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.ta-inline-block {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.ta-inline-label {
  font-size: var(--wao-font-help);
  color: var(--wao-text-2);
}
.ta-segment {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding: 3px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-segment-track);
}
.ta-seg-btn {
  flex: 1;
  min-height: 32px;
  padding: 4px 10px;
  border: 0;
  border-radius: var(--wao-radius-control-inner);
  background: transparent;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  cursor: pointer;
  white-space: nowrap;
}
.ta-seg-btn:hover:not(:disabled) {
  color: var(--wao-text);
}
.ta-seg-btn.active {
  background: var(--wao-segment-active);
  color: var(--wao-text);
  font-weight: var(--wao-weight-heading);
  box-shadow: var(--wao-shadow-card-hover);
}
.ta-weekday-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 2px;
}
.ta-weekday-chip {
  width: 34px;
  height: 34px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  cursor: pointer;
}
.ta-weekday-chip.active {
  border-color: var(--wao-primary);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-weight: var(--wao-weight-heading);
}
.ta-tone-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.ta-tone-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 32px;
  padding: 4px 10px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  cursor: pointer;
}
.ta-tone-chip.active {
  border-color: var(--anchor-line-active);
  background: var(--anchor-pill-bg);
  color: var(--anchor-text);
  font-weight: var(--wao-weight-heading);
}
.ta-inline-tone-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
}
.ta-exemptions {
  border-top: 1px solid var(--wao-divider);
  padding-top: 10px;
  gap: 8px;
}
.ta-toggle-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-2);
  cursor: pointer;
}
.ta-dismissed-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  padding: 8px 12px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  font-size: var(--wao-font-caption);
  color: var(--wao-text-2);
}
.ta-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
}
.ta-footer-status {
  min-width: 0;
  flex: 1;
}
.ta-sync-note {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.ta-footer-actions {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
}
@media (max-width: 650px) {
  .ta-modal-body {
    padding: var(--wao-space-1) var(--wao-space-2) 20px;
  }
  .ta-template-grid,
  .ta-inline-grid {
    grid-template-columns: 1fr;
  }
  .ta-row-sched {
    display: none;
  }
  .ta-icon-btn {
    min-width: 44px;
    min-height: 44px;
  }
  .ta-weekday-row {
    display: grid;
    grid-template-columns: repeat(7, minmax(0, 1fr));
    gap: 4px;
  }
  .ta-weekday-chip {
    width: 100%;
    min-width: 0;
    height: auto;
    min-height: 44px;
    padding: 0;
  }
}
@media (prefers-reduced-motion: reduce) {
  .ta-template-card,
  .ta-row-card {
    transition: none;
  }
}
</style>
