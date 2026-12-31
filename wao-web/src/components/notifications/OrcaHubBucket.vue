<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import type { OrcaBotRuntime, OrcaNeedsYouItem } from '@/utils/desktopHost'
import { formatOrcaRelativeTime, orcaShortcutLabel, useOrcaHub } from '@/composables/useOrcaHub'
import { useAutoEvolve } from '@/composables/useAutoEvolve'
import { formatRegiaHostShort } from '@/utils/regiaDeck'
import { plainPreview } from '@/utils/plainPreview'
import { toast } from '@/composables/toast'

const MAX_COMPACT_BOTS = 4

const emit = defineEmits<{
  interacted: []
  'open-panorama': []
}>()

const orca = useOrcaHub()
const autoEvolve = useAutoEvolve()
const busyActionKey = ref('')
const nowMs = ref(Date.now())
const decisionsSectionRef = ref<HTMLElement | null>(null)
const botsSectionRef = ref<HTMLElement | null>(null)

let clockTimer: ReturnType<typeof setInterval> | undefined
let windowBlurred = false

function onWindowBlur() {
  windowBlurred = true
}
function onWindowFocus() {
  windowBlurred = false
  nowMs.value = Date.now()
}

onMounted(() => {
  window.addEventListener('blur', onWindowBlur)
  window.addEventListener('focus', onWindowFocus)
  if (!autoEvolve.loaded.value) {
    void autoEvolve.refresh(true)
  }
  clockTimer = setInterval(() => {
    if ((typeof document !== 'undefined' && document.hidden) || windowBlurred) return
    nowMs.value = Date.now()
  }, 30_000)
})
onBeforeUnmount(() => {
  if (clockTimer) {
    clearInterval(clockTimer)
    clockTimer = undefined
  }
  window.removeEventListener('blur', onWindowBlur)
  window.removeEventListener('focus', onWindowFocus)
})

const hasNeedsYou = computed(() => orca.needsYouCount.value > 0)
const remainingNeedsYouCount = computed(() =>
  Math.max(0, orca.needsYouCount.value - orca.needsYouItems.value.length),
)
const shortcutHint = computed(() => orcaShortcutLabel())

const sortedBots = computed<OrcaBotRuntime[]>(() => {
  return [...orca.bots.value].sort((a, b) => {
    const rank = (bot: OrcaBotRuntime) => {
      if (bot.needsYouCount > 0) return 0
      if (bot.working || bot.state === 'working') return 1
      if (bot.unread) return 2
      if (bot.state === 'idle') return 3
      if (bot.state === 'paused') return 4
      return 5
    }
    const diff = rank(a) - rank(b)
    if (diff !== 0) return diff
    if ((b.workerCount || 0) !== (a.workerCount || 0)) return (b.workerCount || 0) - (a.workerCount || 0)
    return (b.lastActivityAt || 0) - (a.lastActivityAt || 0)
  })
})

const visibleBots = computed(() => sortedBots.value.slice(0, MAX_COMPACT_BOTS))
const hiddenBotsCount = computed(() => Math.max(0, sortedBots.value.length - MAX_COMPACT_BOTS))

function cleanText(text?: string | null): string {
  return plainPreview(text)
}

function decisionSummary(item: OrcaNeedsYouItem): string {
  const question = cleanText(item.decisions?.[0]?.question || item.questionGist || item.questionText)
  if (!question || question === cleanText(item.title)) return ''
  return question
}

function decisionOptions(item: OrcaNeedsYouItem) {
  return item.decisions?.[0]?.replies?.slice(0, 3) ?? []
}

function optionChipLabel(opt: { label: string; recommended: boolean }): string {
  const clean = opt.label.trim()
  if (opt.recommended && !/推荐|首推/.test(clean)) {
    return `${clean} · 推荐`
  }
  return clean
}

function itemHostShort(item: OrcaNeedsYouItem): string {
  return formatRegiaHostShort(item.hostName, item.environment)
}

function botHostShort(bot: OrcaBotRuntime): string {
  const label = formatRegiaHostShort(bot.hostName, bot.environment)
  return label === '本机' ? '' : label
}

function botDotClass(bot: OrcaBotRuntime): string {
  if (bot.needsYouCount > 0) return 'is-amber'
  if (bot.working || bot.state === 'working') return 'is-working'
  if (bot.state === 'paused') return 'is-paused'
  return 'is-idle'
}

function botStateLabel(bot: OrcaBotRuntime): string {
  if (bot.needsYouCount > 0) return `待决 ${bot.needsYouCount}`
  if (bot.working || bot.state === 'working') return '工作中'
  if (bot.state === 'paused') return '已暂停'
  if (bot.state === 'offline') return '离线'
  return '待命'
}

function focusSection(target: 'decisions' | 'bots') {
  const el = target === 'decisions' ? decisionsSectionRef.value : botsSectionRef.value
  el?.scrollIntoView?.({ block: 'start', behavior: 'smooth' })
}

async function handleOpenDecision(item: OrcaNeedsYouItem) {
  const key = `item:${item.uid}`
  if (busyActionKey.value === key) return
  busyActionKey.value = key
  try {
    const ok = await orca.openBot({
      botId: item.botId,
      botItem: item.number,
      ...(item.environment ? { environment: item.environment } : {}),
    })
    if (ok) {
      toast(`已在 Orca 打开 ${item.botName} #${item.number}`)
      emit('interacted')
    } else if (typeof window !== 'undefined' && typeof window.waoOrcaBridge?.triggerNeedsYou === 'function') {
      const triggered = await orca.triggerNeedsYou()
      if (triggered) {
        toast('已唤起 Orca 待决定处理')
        emit('interacted')
      }
    }
  } finally {
    busyActionKey.value = ''
  }
}

async function handleTriggerShortcut() {
  if (busyActionKey.value === 'trigger') return
  busyActionKey.value = 'trigger'
  try {
    const result = await orca.triggerNeedsYou()
    if (result) {
      toast('已唤起 Orca 待决定')
      emit('interacted')
    }
  } finally {
    busyActionKey.value = ''
  }
}

async function handleOpenBot(bot: OrcaBotRuntime) {
  const key = `bot:${bot.id}`
  if (busyActionKey.value === key) return
  busyActionKey.value = key
  try {
    const ok = await orca.openBot({
      botId: bot.id,
      ...(bot.environment ? { environment: bot.environment } : {}),
    })
    if (ok) {
      toast(`已打开 ${bot.name} 对话`)
      emit('interacted')
    }
  } finally {
    busyActionKey.value = ''
  }
}

async function handleLaunchOrca() {
  if (busyActionKey.value === 'launch') return
  busyActionKey.value = 'launch'
  try {
    const ok = await orca.openBot({ launchOnly: true })
    if (ok) {
      toast('正在打开 Orca 桌面端')
      emit('interacted')
    }
  } finally {
    busyActionKey.value = ''
  }
}

function handleOpenAutoEvolve() {
  autoEvolve.openModal()
  emit('interacted')
}

defineExpose({
  focusSection,
})
</script>

<template>
  <section
    v-if="orca.isDesktopBridgeAvailable.value"
    class="orca-hub-bucket"
    data-testid="orca-hub-bucket"
    aria-label="Orca 决策与 Bot 实时态"
  >
    <div v-if="orca.error.value" class="orca-inline-error" role="alert">
      <span>{{ orca.error.value }}</span>
      <button
        type="button"
        class="orca-retry-btn"
        @click="orca.refresh({ forceRefresh: true, forceRemote: true, includeWorktrees: true })"
      >
        重试
      </button>
    </div>

    <div v-if="orca.loading.value && !orca.snapshot.value" class="orca-status-bar" aria-busy="true">
      <i class="ri-robot-2-line orca-status-icon" aria-hidden="true"></i>
      <span>正在读取 Orca 实时状态…</span>
    </div>

    <div v-else-if="orca.snapshot.value && !orca.installed.value" class="orca-status-bar">
      <i class="ri-robot-2-line orca-status-icon" aria-hidden="true"></i>
      <span>未检测到本机 Orca</span>
    </div>

    <div v-else-if="orca.snapshot.value && !orca.running.value" class="orca-status-bar is-between">
      <span class="orca-status-copy">
        <i class="ri-robot-2-line orca-status-icon" aria-hidden="true"></i>
        <span>Orca 当前未运行</span>
      </span>
      <button
        type="button"
        class="orca-mini-btn"
        :disabled="busyActionKey === 'launch'"
        @click="handleLaunchOrca"
      >
        打开 Orca
      </button>
    </div>

    <template v-else-if="orca.running.value">
      <!-- 唯一视觉主角：待我决定置顶区（单层柔和浅底，0 嵌套边框） -->
      <section ref="decisionsSectionRef" class="orca-decisions-section" aria-label="待我决定">
        <div class="orca-section-head">
          <span class="orca-section-label" :class="{ 'is-amber': hasNeedsYou }">
            <span>待我决定</span>
            <span v-if="hasNeedsYou" class="orca-count-pill wao-tabular">{{ orca.needsYouCount.value }}</span>
          </span>
          <button
            v-if="hasNeedsYou"
            type="button"
            class="orca-shortcut-hint"
            :title="`使用 ${shortcutHint} 直达 Orca 待决定`"
            @click="handleTriggerShortcut"
          >
            {{ shortcutHint }} 直达
          </button>
        </div>

        <TransitionGroup
          v-if="hasNeedsYou"
          name="orca-decision-fade"
          tag="div"
          class="orca-decision-list"
        >
          <article
            v-for="item in orca.needsYouItems.value"
            :key="item.uid"
            class="orca-decision-card"
            :class="{ 'is-syncing': orca.isItemSyncing(item) }"
            data-testid="orca-decision-card"
          >
            <div class="orca-decision-top">
              <div class="orca-decision-meta">
                <span class="orca-decision-bot">{{ item.botName }}</span>
                <span class="orca-meta-sep" aria-hidden="true">·</span>
                <span class="orca-decision-host">{{ itemHostShort(item) }}</span>
              </div>
              <span
                v-if="orca.isItemSyncing(item)"
                class="orca-syncing-label"
                data-testid="orca-item-syncing"
                aria-live="polite"
              >
                同步中…
              </span>
              <span v-else-if="item.lastActivityAt" class="orca-decision-time wao-tabular">
                {{ formatOrcaRelativeTime(item.lastActivityAt, nowMs) }}
              </span>
            </div>

            <p class="orca-decision-title">{{ cleanText(item.title) }}</p>
            <p v-if="decisionSummary(item)" class="orca-decision-gist">{{ decisionSummary(item) }}</p>

            <div class="orca-decision-foot">
              <div v-if="decisionOptions(item).length" class="orca-option-row">
                <span
                  v-for="opt in decisionOptions(item)"
                  :key="opt.label"
                  class="orca-option-chip"
                  :class="{ recommended: opt.recommended }"
                >
                  {{ optionChipLabel(opt) }}
                </span>
              </div>
              <span v-else class="orca-decision-num wao-tabular">#{{ item.number }}</span>
              <button
                type="button"
                class="orca-primary-btn"
                :disabled="busyActionKey === `item:${item.uid}`"
                @click="handleOpenDecision(item)"
              >
                {{ busyActionKey === `item:${item.uid}` ? '打开中…' : '去 Orca 处理 ↗' }}
              </button>
            </div>
          </article>
        </TransitionGroup>

        <button
          v-if="hasNeedsYou && remainingNeedsYouCount > 0"
          type="button"
          class="orca-overflow-btn"
          data-testid="orca-decision-overflow"
          :disabled="busyActionKey === 'trigger'"
          @click="handleTriggerShortcut"
        >
          <span>还有 {{ remainingNeedsYouCount }} 条待决定 · 去 Orca 查看全部</span>
          <i class="ri-arrow-right-s-line" aria-hidden="true"></i>
        </button>

        <p v-if="!hasNeedsYou" class="orca-decisions-empty" data-testid="orca-decisions-empty">
          <i class="ri-checkbox-circle-line" aria-hidden="true"></i>
          <span>当前暂无待决事项</span>
        </p>
      </section>

      <!-- 紧凑「Bot 实时态」速览区（最多显示 4 行，超出走全景，点击直达对应 Bot 对话） -->
      <section ref="botsSectionRef" class="orca-bots-section" aria-label="Bot 实时态">
        <div class="orca-section-head">
          <span class="orca-section-label">
            <span>Bot 实时态</span>
            <span class="orca-section-sub wao-tabular">{{ sortedBots.length }}</span>
          </span>
          <button
            type="button"
            class="orca-evolve-pill"
            :class="{ 'is-active': autoEvolve.isActive.value }"
            data-testid="orca-auto-evolve-pill"
            :title="autoEvolve.isActive.value ? '查看自进化实时进度与急停' : '启动 WAO 自主进化'"
            @click="handleOpenAutoEvolve"
          >
            <span v-if="autoEvolve.isActive.value" class="orca-evolve-dot" aria-hidden="true"></span>
            <i v-else class="ri-sparkling-2-line" aria-hidden="true"></i>
            <span class="wao-tabular">{{ autoEvolve.compactCapsuleLabel.value }}</span>
          </button>
        </div>

        <div v-if="visibleBots.length" class="orca-bot-list" data-testid="orca-compact-bots">
          <button
            v-for="bot in visibleBots"
            :key="bot.id"
            type="button"
            class="orca-bot-row"
            :disabled="busyActionKey === `bot:${bot.id}`"
            :aria-label="`打开 ${bot.name} 对话`"
            data-testid="orca-bot-row"
            @click="handleOpenBot(bot)"
          >
            <span class="orca-bot-dot" :class="botDotClass(bot)" aria-hidden="true"></span>
            <span class="orca-bot-main">
              <span class="orca-bot-top">
                <strong class="orca-bot-name">{{ bot.name }}</strong>
                <span v-if="botHostShort(bot)" class="orca-bot-host">{{ botHostShort(bot) }}</span>
                <span v-if="bot.workerCount && bot.workerCount > 0" class="orca-bot-workers wao-tabular">
                  {{ bot.workerCount }} Worker
                </span>
                <span v-else class="orca-bot-state">{{ botStateLabel(bot) }}</span>
              </span>
              <span v-if="cleanText(bot.lastSummary)" class="orca-bot-summary">
                {{ cleanText(bot.lastSummary) }}
              </span>
            </span>
            <i class="ri-arrow-right-up-line orca-bot-arrow" aria-hidden="true"></i>
          </button>
        </div>

        <p v-else class="orca-bots-empty">当前暂无在线 Bot</p>

        <button
          v-if="hiddenBotsCount > 0"
          type="button"
          class="orca-panorama-more"
          data-testid="orca-bots-overflow-panorama"
          @click="emit('open-panorama')"
        >
          <span>还有 {{ hiddenBotsCount }} 个 Bot · 查看全景监控 ↗</span>
        </button>
      </section>
    </template>
  </section>
</template>

<style scoped>
.orca-hub-bucket {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-2);
  padding: 12px var(--wao-space-2) var(--wao-space-2);
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: var(--wao-hub-scroll-thumb) transparent;
}

.orca-hub-bucket::-webkit-scrollbar {
  width: 6px;
}

.orca-hub-bucket::-webkit-scrollbar-track {
  background: transparent;
}

.orca-hub-bucket::-webkit-scrollbar-thumb {
  background: var(--wao-hub-scroll-thumb);
  border-radius: var(--wao-radius-pill);
}

.orca-hub-bucket::-webkit-scrollbar-button {
  display: none;
  width: 0;
  height: 0;
}

.orca-inline-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  padding: 8px 10px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-caption);
}

.orca-retry-btn {
  flex: none;
  padding: 2px 8px;
  border: 1px solid currentColor;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: inherit;
  font-size: var(--wao-font-caption);
  cursor: pointer;
}

.orca-status-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 10px 12px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
}

.orca-status-bar.is-between {
  justify-content: space-between;
}

.orca-status-copy {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.orca-status-icon {
  color: var(--wao-text-3);
  font-size: var(--wao-font-body);
}

.orca-decisions-section,
.orca-bots-section {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-1);
}

.orca-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px var(--wao-space-1);
}

.orca-section-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text-3);
}

.orca-section-label.is-amber {
  color: var(--wao-orca-amber-fg);
}

.orca-section-sub {
  color: var(--wao-text-3);
  font-weight: var(--wao-weight-body);
}

.orca-count-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-orca-amber-badge-bg);
  color: var(--wao-orca-amber-badge-fg);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  line-height: 1;
}

.orca-shortcut-hint {
  border: 0;
  padding: 2px 6px;
  border-radius: var(--wao-radius-checkbox);
  background: transparent;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  cursor: pointer;
  transition: background-color 0.15s ease, color 0.15s ease;
}

.orca-shortcut-hint:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.orca-decision-list {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-1);
}

/* 单层柔和浅底，严格 0 嵌套边框 */
.orca-decision-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 11px 12px;
  border: 0;
  border-radius: var(--wao-radius-card);
  background: var(--wao-orca-amber-bg);
  transition: opacity 0.18s ease;
}

.orca-decision-card.is-syncing {
  opacity: 0.78;
}

.orca-decision-fade-leave-active {
  transition: opacity 0.18s ease, transform 0.18s ease;
}

.orca-decision-fade-leave-to {
  opacity: 0;
  transform: translateY(-4px);
}

.orca-decision-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 4px var(--wao-space-1);
  min-width: 0;
}

.orca-decision-meta {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  flex: 1;
  font-size: var(--wao-font-caption);
  color: var(--wao-orca-amber-fg);
}

.orca-decision-bot {
  font-weight: var(--wao-weight-heading);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.orca-meta-sep {
  flex: none;
  color: var(--wao-text-3);
}

.orca-decision-host,
.orca-decision-time,
.orca-decision-num {
  flex: none;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  white-space: nowrap;
}

.orca-syncing-label {
  flex: none;
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  white-space: nowrap;
}

.orca-decision-title {
  margin: 0;
  color: var(--wao-text);
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
  line-height: var(--wao-line-heading);
  overflow-wrap: anywhere;
}

.orca-decision-gist {
  margin: 0;
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
  line-height: 1.45;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  overflow: hidden;
  overflow-wrap: anywhere;
}

.orca-decision-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px var(--wao-space-1);
  margin-top: 2px;
}

.orca-option-row {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  min-width: 0;
  flex: 1;
}

.orca-option-chip {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border: 0;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-card);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.orca-option-chip.recommended {
  background: var(--wao-success-bg);
  color: var(--wao-success-strong);
  font-weight: var(--wao-weight-heading);
}

.orca-primary-btn {
  flex: none;
  min-height: 28px;
  padding: 0 11px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: var(--wao-orca-amber-badge-bg);
  color: var(--wao-orca-amber-badge-fg);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 0.15s ease, opacity 0.15s ease;
}

.orca-primary-btn:hover:not(:disabled) {
  background: var(--wao-orca-amber-badge-hover);
}

.orca-primary-btn:disabled {
  opacity: 0.65;
  cursor: default;
}

.orca-overflow-btn {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  width: 100%;
  min-height: 30px;
  padding: 4px 10px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: var(--wao-orca-amber-bg);
  color: var(--wao-orca-amber-fg);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  cursor: pointer;
}

.orca-overflow-btn:hover:not(:disabled) {
  background: var(--wao-orca-amber-bell-bg);
}

.orca-decisions-empty {
  margin: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 9px 12px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
}

.orca-evolve-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 100%;
  min-height: 24px;
  padding: 0 9px;
  border: 0;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 0.15s ease, color 0.15s ease;
}

.orca-evolve-pill:hover {
  background: var(--wao-primary-soft-2);
}

.orca-evolve-pill.is-active {
  background: var(--wao-orca-working-bg);
  color: var(--wao-orca-working-fg);
}

.orca-evolve-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--wao-orca-working-dot);
  flex: none;
}

.orca-bot-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.orca-bot-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  width: 100%;
  padding: 8px 10px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text);
  text-align: left;
  cursor: pointer;
  min-width: 0;
  transition: background-color 0.14s ease;
}

.orca-bot-row:hover:not(:disabled) {
  background: var(--wao-bg-hover);
}

.orca-bot-row:focus-visible,
.orca-primary-btn:focus-visible,
.orca-evolve-pill:focus-visible,
.orca-panorama-more:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 1px;
}

.orca-bot-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  margin-top: 6px;
  flex: none;
  background: var(--wao-bell-muted-dot);
}

.orca-bot-dot.is-amber {
  background: var(--wao-orca-amber-badge-bg);
}

.orca-bot-dot.is-working {
  background: var(--wao-orca-working-dot);
}

.orca-bot-dot.is-paused {
  background: var(--wao-warning);
}

.orca-bot-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.orca-bot-top {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  min-width: 0;
}

.orca-bot-name {
  flex: 1 1 auto;
  min-width: 0;
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.orca-bot-host,
.orca-bot-state {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  white-space: nowrap;
}

.orca-bot-workers {
  padding: 0 6px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-orca-working-bg);
  color: var(--wao-orca-working-fg);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  white-space: nowrap;
}

.orca-bot-summary {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  line-height: 1.4;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.orca-bot-arrow {
  flex: none;
  margin-top: 2px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-body);
}

.orca-bots-empty {
  margin: 0;
  padding: 8px 10px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

.orca-panorama-more {
  width: 100%;
  min-height: 30px;
  padding: 4px 10px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  text-align: center;
  cursor: pointer;
}

.orca-panorama-more:hover {
  background: var(--wao-primary-soft);
}

.orca-mini-btn {
  flex: none;
  min-height: 28px;
  padding: 0 10px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  cursor: pointer;
}

.orca-mini-btn:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

@media (prefers-reduced-motion: reduce) {
  .orca-decision-card,
  .orca-decision-fade-leave-active,
  .orca-bot-row,
  .orca-primary-btn,
  .orca-evolve-pill {
    transition: none;
  }
}
</style>
