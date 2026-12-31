<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import type { OrcaBotRuntime, OrcaNeedsYouItem } from '@/utils/desktopHost'
import { formatOrcaRelativeTime, orcaShortcutLabel, useOrcaHub } from '@/composables/useOrcaHub'
import { useAutoEvolve } from '@/composables/useAutoEvolve'
import { plainPreview } from '@/utils/plainPreview'
import { toast } from '@/composables/toast'

const emit = defineEmits<{
  interacted: []
}>()

const orca = useOrcaHub()
const autoEvolve = useAutoEvolve()
const idleExpanded = ref(false)
const extraBotsExpanded = ref(false)
const busyActionKey = ref('')
const nowMs = ref(Date.now())
let clockTimer: ReturnType<typeof setInterval> | undefined

onMounted(() => {
  clockTimer = setInterval(() => {
    if (typeof document !== 'undefined' && document.hidden) return
    nowMs.value = Date.now()
  }, 30_000)
})
onBeforeUnmount(() => {
  if (clockTimer) clearInterval(clockTimer)
})

const hasNeedsYou = computed(() => orca.needsYouCount.value > 0)
const remainingNeedsYouCount = computed(() =>
  Math.max(0, orca.needsYouCount.value - orca.needsYouItems.value.length),
)
const shortcutHint = computed(() => orcaShortcutLabel())
const activeBots = computed<OrcaBotRuntime[]>(() =>
  orca.bots.value.filter((bot) => bot.working || bot.state === 'working' || bot.unread || bot.needsYouCount > 0),
)
const idleBots = computed<OrcaBotRuntime[]>(() =>
  orca.bots.value.filter((bot) => !bot.working && bot.state !== 'working' && !bot.unread && bot.needsYouCount === 0),
)
const isAllIdle = computed(
  () =>
    orca.running.value &&
    !hasNeedsYou.value &&
    orca.workingCount.value === 0 &&
    activeBots.value.length === 0,
)

function cleanText(text?: string | null): string {
  return plainPreview(text)
}

function decisionSummary(item: OrcaNeedsYouItem): string {
  const question = cleanText(item.decisions?.[0]?.question || item.questionGist || item.questionText)
  return question
}

function decisionOptions(item: OrcaNeedsYouItem) {
  return item.decisions?.[0]?.replies?.slice(0, 4) ?? []
}

function optionChipLabel(opt: { label: string; recommended: boolean }): string {
  const clean = opt.label.trim()
  if (opt.recommended && !/推荐|首推/.test(clean)) {
    return `${clean} · 推荐`
  }
  return clean
}

function botStateLabel(bot: OrcaBotRuntime): string {
  if (bot.working || bot.state === 'working') return '工作中'
  if (bot.state === 'paused') return '已暂停'
  if (bot.state === 'offline') return '离线'
  return '空闲'
}

async function handleOpenDecision(item: OrcaNeedsYouItem) {
  const key = `item:${item.uid}`
  if (busyActionKey.value === key) return
  busyActionKey.value = key
  try {
    const ok = await orca.openBot({ botId: item.botId, botItem: item.number })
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
    const ok = await orca.openBot({ botId: bot.id })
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
</script>

<template>
  <section
    v-if="orca.isDesktopBridgeAvailable.value"
    class="orca-hub-bucket"
    data-testid="orca-hub-bucket"
    aria-label="Orca 待决与执行状态"
  >
    <div class="orca-hub-topbar">
      <span class="orca-hub-title">
        <i class="ri-robot-2-line" aria-hidden="true"></i>
        <span>Orca 中心</span>
      </span>
      <button
        type="button"
        class="orca-evolve-pill"
        :class="{ 'is-active': autoEvolve.isActive.value }"
        data-testid="orca-auto-evolve-pill"
        :title="autoEvolve.isActive.value ? '查看自进化实时进度与急停' : '启动 WAO 自主进化'"
        @click="handleOpenAutoEvolve"
      >
        <span v-if="autoEvolve.isActive.value" class="orca-evolve-pulse" aria-hidden="true"></span>
        <i v-else class="ri-sparkling-2-line" aria-hidden="true"></i>
        <span class="wao-tabular">{{ autoEvolve.compactCapsuleLabel.value }}</span>
      </button>
    </div>

    <div v-if="orca.error.value" class="orca-inline-error" role="alert">
      <span>{{ orca.error.value }}</span>
      <button type="button" class="orca-retry-btn" @click="orca.refresh({ forceRefresh: true, includeWorktrees: true })">
        重试
      </button>
    </div>

    <div v-if="orca.loading.value && !orca.snapshot.value" class="orca-idle-bar" aria-busy="true">
      <span class="orca-idle-copy">
        <i class="ri-robot-2-line orca-idle-icon" aria-hidden="true"></i>
        <span>正在读取 Orca 状态…</span>
      </span>
    </div>

    <div v-else-if="orca.snapshot.value && !orca.installed.value" class="orca-idle-bar">
      <span class="orca-idle-copy">
        <i class="ri-robot-2-line orca-idle-icon" aria-hidden="true"></i>
        <span>未检测到本机 Orca</span>
      </span>
    </div>

    <div v-else-if="orca.snapshot.value && !orca.running.value" class="orca-idle-bar">
      <span class="orca-idle-copy">
        <i class="ri-robot-2-line orca-idle-icon" aria-hidden="true"></i>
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

    <!-- 0 待决且全空闲：自动平滑收折为 1 行轻态条，支持 160ms 平滑展开 Bot 列表 -->
    <div v-else-if="isAllIdle" class="orca-idle-wrap" data-testid="orca-idle-collapsed">
      <button
        type="button"
        class="orca-idle-bar is-interactive"
        :aria-expanded="idleExpanded"
        aria-controls="orca-idle-bot-drawer"
        data-testid="orca-idle-toggle"
        @click="idleExpanded = !idleExpanded"
      >
        <span class="orca-idle-copy">
          <i class="ri-robot-2-line orca-idle-icon" aria-hidden="true"></i>
          <span>Orca 空闲 · 全部已处理</span>
        </span>
        <span class="orca-idle-action">
          <span>查看 Bot</span>
          <i
            class="ri-arrow-down-s-line orca-chevron"
            :class="{ expanded: idleExpanded }"
            aria-hidden="true"
          ></i>
        </span>
      </button>

      <div
        id="orca-idle-bot-drawer"
        class="orca-collapse-grid"
        :class="{ open: idleExpanded }"
        :aria-hidden="!idleExpanded"
      >
        <div class="orca-collapse-inner">
          <div v-if="orca.bots.value.length" class="orca-bot-list is-drawer">
            <article v-for="bot in orca.bots.value" :key="bot.id" class="orca-bot-row">
              <div class="orca-bot-info">
                <div class="orca-bot-top">
                  <strong class="orca-bot-name">{{ bot.name }}</strong>
                  <span class="orca-state-pill" :class="`is-${bot.state}`">
                    <span class="orca-state-dot" aria-hidden="true"></span>
                    <span>{{ botStateLabel(bot) }}</span>
                  </span>
                </div>
                <p v-if="cleanText(bot.lastSummary)" class="orca-bot-summary">{{ cleanText(bot.lastSummary) }}</p>
              </div>
              <button
                type="button"
                class="orca-mini-btn"
                :disabled="busyActionKey === `bot:${bot.id}`"
                :aria-label="`打开 ${bot.name} 对话`"
                @click="handleOpenBot(bot)"
              >
                打开对话
              </button>
            </article>
          </div>
          <div v-else class="orca-drawer-empty">
            <span>当前暂无活跃 Bot</span>
            <button type="button" class="orca-mini-btn" @click="handleLaunchOrca">打开 Orca</button>
          </div>
        </div>
      </div>
    </div>

    <!-- 高优态：待我决定置顶暖琥珀卡片 + 活跃 Bot 执行态 -->
    <div v-else-if="orca.running.value" class="orca-priority-wrap">
      <template v-if="hasNeedsYou">
        <div class="orca-bucket-head">
          <span class="orca-bucket-label is-amber">
            <i class="ri-robot-2-line" aria-hidden="true"></i>
            <span>Orca · 待我决定</span>
            <span class="orca-bucket-count wao-tabular">{{ orca.needsYouCount.value }}</span>
          </span>
          <button
            type="button"
            class="orca-shortcut-hint"
            :title="`使用 ${shortcutHint} 直达 Orca 待决定`"
            @click="handleTriggerShortcut"
          >
            {{ shortcutHint }} 直达
          </button>
        </div>

        <div class="orca-decision-list">
          <article
            v-for="item in orca.needsYouItems.value"
            :key="item.uid"
            class="orca-decision-card"
            data-testid="orca-decision-card"
          >
            <div class="orca-decision-top">
              <div class="orca-decision-meta">
                <span class="orca-decision-bot">{{ item.botName }}</span>
                <span class="orca-decision-num wao-tabular">#{{ item.number }}</span>
                <span v-if="item.lastActivityAt" class="orca-decision-time">
                  {{ formatOrcaRelativeTime(item.lastActivityAt, nowMs) }}
                </span>
              </div>
              <button
                type="button"
                class="orca-primary-btn"
                :disabled="busyActionKey === `item:${item.uid}`"
                @click="handleOpenDecision(item)"
              >
                {{ busyActionKey === `item:${item.uid}` ? '打开中…' : '去 Orca 处理' }}
              </button>
            </div>
            <p class="orca-decision-title">{{ cleanText(item.title) }}</p>
            <p v-if="decisionSummary(item)" class="orca-decision-gist">{{ decisionSummary(item) }}</p>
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
          </article>
          <button
            v-if="remainingNeedsYouCount > 0"
            type="button"
            class="orca-overflow-btn"
            data-testid="orca-decision-overflow"
            :disabled="busyActionKey === 'trigger'"
            @click="handleTriggerShortcut"
          >
            <span>还有 {{ remainingNeedsYouCount }} 条待决定 · 去 Orca 查看全部</span>
            <i class="ri-arrow-right-s-line" aria-hidden="true"></i>
          </button>
        </div>
      </template>

      <div v-else class="orca-bucket-head">
        <span class="orca-bucket-label is-working">
          <i class="ri-robot-2-line" aria-hidden="true"></i>
          <span>Orca · 执行动态</span>
        </span>
        <span class="orca-bucket-status wao-tabular">
          {{
            orca.workingCount.value > 0
              ? `${orca.workingCount.value} 个 Bot 工作中`
              : `${orca.unreadBotsCount.value} 条未读动态`
          }}
        </span>
      </div>

      <div v-if="activeBots.length" class="orca-bot-list" data-testid="orca-active-bots">
        <article v-for="bot in activeBots" :key="bot.id" class="orca-bot-row">
          <div class="orca-bot-info">
            <div class="orca-bot-top">
              <strong class="orca-bot-name">{{ bot.name }}</strong>
              <span
                class="orca-state-pill"
                :class="{ 'is-working': bot.working || bot.state === 'working', 'is-idle': !bot.working && bot.state !== 'working' }"
              >
                <span class="orca-state-dot" aria-hidden="true"></span>
                <span>{{ botStateLabel(bot) }}</span>
              </span>
              <span v-if="bot.unread" class="orca-bot-unread">未读</span>
            </div>
            <p v-if="cleanText(bot.lastSummary)" class="orca-bot-summary">{{ cleanText(bot.lastSummary) }}</p>
          </div>
          <button
            type="button"
            class="orca-mini-btn"
            :disabled="busyActionKey === `bot:${bot.id}`"
            :aria-label="`打开 ${bot.name} 对话`"
            @click="handleOpenBot(bot)"
          >
            打开对话
          </button>
        </article>
      </div>

      <div v-if="idleBots.length" class="orca-extra-bots">
        <button
          type="button"
          class="orca-extra-toggle"
          :aria-expanded="extraBotsExpanded"
          @click="extraBotsExpanded = !extraBotsExpanded"
        >
          <span>其他 {{ idleBots.length }} 个空闲 Bot</span>
          <i
            class="ri-arrow-down-s-line orca-chevron"
            :class="{ expanded: extraBotsExpanded }"
            aria-hidden="true"
          ></i>
        </button>
        <div
          class="orca-collapse-grid"
          :class="{ open: extraBotsExpanded }"
          :aria-hidden="!extraBotsExpanded"
        >
          <div class="orca-collapse-inner">
            <div class="orca-bot-list is-drawer">
              <article v-for="bot in idleBots" :key="bot.id" class="orca-bot-row">
                <div class="orca-bot-info">
                  <div class="orca-bot-top">
                    <strong class="orca-bot-name">{{ bot.name }}</strong>
                    <span class="orca-state-pill is-idle">
                      <span class="orca-state-dot" aria-hidden="true"></span>
                      <span>{{ botStateLabel(bot) }}</span>
                    </span>
                  </div>
                  <p v-if="cleanText(bot.lastSummary)" class="orca-bot-summary">{{ cleanText(bot.lastSummary) }}</p>
                </div>
                <button
                  type="button"
                  class="orca-mini-btn"
                  :disabled="busyActionKey === `bot:${bot.id}`"
                  :aria-label="`打开 ${bot.name} 对话`"
                  @click="handleOpenBot(bot)"
                >
                  打开对话
                </button>
              </article>
            </div>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.orca-hub-bucket {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-1);
  padding: 12px var(--wao-space-2) 10px;
  border-bottom: 1px solid var(--wao-divider);
  flex: none;
}

.orca-hub-topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px var(--wao-space-1);
  margin-bottom: 4px;
}

.orca-hub-title {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
}

.orca-evolve-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 100%;
  min-height: 26px;
  padding: 0 10px;
  border: 1px solid var(--wao-primary-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}

.orca-evolve-pill:hover {
  border-color: var(--wao-primary);
  background: var(--wao-primary-soft-2);
}

.orca-evolve-pill.is-active {
  border-color: var(--wao-orca-working-dot);
  background: var(--wao-orca-working-bg);
  color: var(--wao-orca-working-fg);
}

.orca-evolve-pulse {
  position: relative;
  isolation: isolate;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--wao-orca-working-dot);
  flex: none;
}

.orca-evolve-pulse::after {
  content: '';
  position: absolute;
  inset: 0;
  z-index: -1;
  border-radius: inherit;
  background: var(--wao-orca-working-dot);
  pointer-events: none;
  will-change: transform, opacity;
  animation: orcaWorkingPulse 2s ease-in-out infinite;
}

.orca-inline-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  padding: 6px 10px;
  border: 1px solid var(--wao-danger-line);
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

.orca-priority-wrap {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-1);
}

.orca-bucket-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 4px var(--wao-space-1);
}

.orca-bucket-label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text-3);
}

.orca-bucket-label.is-amber {
  color: var(--wao-orca-amber-fg);
}

.orca-bucket-label.is-working {
  color: var(--wao-orca-working-fg);
}

.orca-bucket-count {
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

.orca-bucket-status {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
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

.orca-decision-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  border: 1px solid var(--wao-orca-amber-border);
  border-radius: var(--wao-radius-card);
  background: var(--wao-orca-amber-bg);
}

.orca-decision-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px var(--wao-space-1);
  min-width: 0;
}

.orca-decision-meta {
  display: flex;
  align-items: center;
  gap: 6px;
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

.orca-decision-num,
.orca-decision-time {
  flex: none;
  color: var(--wao-text-3);
  white-space: nowrap;
}

.orca-primary-btn {
  flex: none;
  min-height: 28px;
  padding: 0 10px;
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
  line-height: 1.5;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  overflow: hidden;
  overflow-wrap: anywhere;
}

.orca-option-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.orca-option-chip {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-sub);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

.orca-option-chip.recommended {
  border-color: var(--wao-success-line);
  background: var(--wao-success-bg);
  color: var(--wao-success-strong);
  font-weight: var(--wao-weight-heading);
}

.orca-overflow-btn {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  width: 100%;
  min-height: 32px;
  padding: 5px 10px;
  border: 1px solid var(--wao-orca-amber-border);
  border-radius: var(--wao-radius-control);
  background: var(--wao-orca-amber-bg);
  color: var(--wao-orca-amber-fg);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  cursor: pointer;
  transition: background-color 0.15s ease, opacity 0.15s ease;
}

.orca-overflow-btn:hover:not(:disabled) {
  background: var(--wao-orca-amber-bell-bg);
}

.orca-overflow-btn:disabled {
  opacity: 0.65;
  cursor: default;
}

.orca-bot-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.orca-bot-list.is-drawer {
  padding-top: var(--wao-space-1);
}

.orca-bot-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  padding: 8px 10px;
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  min-width: 0;
}

.orca-bot-info {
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
  gap: 6px;
  min-width: 0;
}

.orca-bot-name {
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.orca-state-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 1px 7px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-card);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  white-space: nowrap;
  flex: none;
}

.orca-state-pill.is-working {
  background: var(--wao-orca-working-bg);
  color: var(--wao-orca-working-fg);
}

.orca-state-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--wao-text-3);
  flex: none;
}

.orca-state-pill.is-working .orca-state-dot {
  position: relative;
  isolation: isolate;
  background: var(--wao-orca-working-dot);
}

.orca-state-pill.is-working .orca-state-dot::after {
  content: '';
  position: absolute;
  inset: 0;
  z-index: -1;
  border-radius: inherit;
  background: var(--wao-orca-working-dot);
  pointer-events: none;
  will-change: transform, opacity;
  animation: orcaWorkingPulse 2s ease-in-out infinite;
}

@keyframes orcaWorkingPulse {
  0% {
    transform: scale(1);
    opacity: 0.48;
  }
  50%,
  100% {
    transform: scale(2.2);
    opacity: 0;
  }
}

.orca-bot-unread {
  padding: 1px 6px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  white-space: nowrap;
}

.orca-bot-summary {
  margin: 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  line-height: 1.45;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.orca-mini-btn {
  flex: none;
  min-height: 28px;
  padding: 0 9px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: border-color 0.15s ease, color 0.15s ease, background-color 0.15s ease;
}

.orca-mini-btn:hover:not(:disabled) {
  border-color: var(--wao-primary-line);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}

.orca-mini-btn:disabled {
  opacity: 0.6;
  cursor: default;
}

.orca-idle-wrap,
.orca-extra-bots {
  display: flex;
  flex-direction: column;
}

.orca-idle-bar {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  min-height: 36px;
  padding: 6px 10px;
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
  text-align: left;
  transition: border-color 0.15s ease, background-color 0.15s ease, color 0.15s ease;
}

.orca-idle-bar.is-interactive {
  cursor: pointer;
}

.orca-idle-bar.is-interactive:hover {
  border-color: var(--wao-line-strong);
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.orca-idle-copy {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.orca-idle-icon {
  color: var(--wao-text-3);
  font-size: var(--wao-font-body);
  flex: none;
}

.orca-idle-action {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex: none;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  white-space: nowrap;
}

.orca-extra-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  align-self: flex-start;
  padding: 2px 6px;
  border: 0;
  border-radius: var(--wao-radius-checkbox);
  background: transparent;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  cursor: pointer;
  transition: color 0.15s ease, background-color 0.15s ease;
}

.orca-extra-toggle:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.orca-chevron {
  display: inline-block;
  font-size: var(--wao-font-body);
  transition: transform 0.16s cubic-bezier(0.22, 1, 0.36, 1);
}

.orca-chevron.expanded {
  transform: rotate(180deg);
}

.orca-collapse-grid {
  display: grid;
  grid-template-rows: 0fr;
  opacity: 0;
  transition:
    grid-template-rows 0.16s cubic-bezier(0.22, 1, 0.36, 1),
    opacity 0.16s cubic-bezier(0.22, 1, 0.36, 1);
}

.orca-collapse-grid.open {
  grid-template-rows: 1fr;
  opacity: 1;
}

.orca-collapse-inner {
  overflow: hidden;
  min-height: 0;
}

.orca-drawer-empty {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  padding: var(--wao-space-1) 4px 2px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

button:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}

@media (prefers-reduced-motion: reduce) {
  .orca-state-pill.is-working .orca-state-dot {
    animation: none;
  }
  .orca-collapse-grid,
  .orca-chevron,
  .orca-idle-bar,
  .orca-primary-btn,
  .orca-mini-btn {
    transition: none;
  }
}
</style>
