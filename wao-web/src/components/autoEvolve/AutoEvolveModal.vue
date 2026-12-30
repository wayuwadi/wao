<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import type { AutoEvolveScope } from '@/api/autoEvolve'
import {
  AUTO_EVOLVE_GUARDRAILS,
  AUTO_EVOLVE_SCOPE_OPTIONS,
  formatAutoEvolveEventStage,
  formatAutoEvolveScope,
  formatAutoEvolveStopReason,
  formatRemainingShort,
  useAutoEvolve,
} from '@/composables/useAutoEvolve'
import { toast } from '@/composables/toast'

const autoEvolve = useAutoEvolve()

type DurationPreset = '60' | '120' | '240' | 'midnight' | 'custom'
const DURATION_OPTIONS: Array<{ value: DurationPreset; label: string }> = [
  { value: '60', label: '1h' },
  { value: '120', label: '2h' },
  { value: '240', label: '4h' },
  { value: 'midnight', label: '今晚 24:00' },
  { value: 'custom', label: '自定义' },
]
const QUOTA_FLOOR_OPTIONS = [10, 15, 20] as const
const MAX_ROUND_OPTIONS = [3, 5, 8] as const

const durationPreset = ref<DurationPreset>('120')
const customMinutes = ref(180)
const minQuotaPct = ref<number>(15)
const maxRounds = ref<number>(5)
const scope = ref<AutoEvolveScope>('all')
const focusPrompt = ref('')
const autoDecide = ref(true)
const recentExpanded = ref(false)

watch(
  () => autoEvolve.modalOpen.value,
  (open) => {
    if (open) {
      recentExpanded.value = false
    }
  },
)

const activeRun = computed(() => autoEvolve.activeRun.value)
const quotaSummaryItems = computed(() => {
  const hint = autoEvolve.quotaHint.value
  const items: Array<{ label: string; value: string; low: boolean }> = []
  if (hint.agyWeeklyRemainPct !== null && hint.agyWeeklyRemainPct !== undefined) {
    items.push({
      label: 'AGY 周余量',
      value: `${hint.agyWeeklyRemainPct}%`,
      low: hint.agyWeeklyRemainPct <= minQuotaPct.value,
    })
  }
  if (hint.agyFiveHourRemainPct !== null && hint.agyFiveHourRemainPct !== undefined) {
    items.push({
      label: 'AGY 5h',
      value: `${hint.agyFiveHourRemainPct}%`,
      low: hint.agyFiveHourRemainPct <= minQuotaPct.value,
    })
  }
  if (hint.codexRemainPct !== null && hint.codexRemainPct !== undefined) {
    items.push({
      label: 'Codex 周余量',
      value: `${hint.codexRemainPct}%`,
      low: hint.codexRemainPct <= minQuotaPct.value,
    })
  }
  return items
})

const reversedEvents = computed(() => {
  const list = activeRun.value?.events ?? []
  return [...list].reverse()
})

function formatClock(raw: string | null | undefined): string {
  if (!raw) return '--'
  const normalized = /(?:Z|[+-]\d{2}:\d{2})$/.test(raw) ? raw : `${raw}+08:00`
  const ms = Date.parse(normalized)
  if (!Number.isFinite(ms)) return raw
  return new Date(ms).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
}

function formatDateTimeShort(raw: string | null | undefined): string {
  if (!raw) return '--'
  const normalized = /(?:Z|[+-]\d{2}:\d{2})$/.test(raw) ? raw : `${raw}+08:00`
  const ms = Date.parse(normalized)
  if (!Number.isFinite(ms)) return raw
  return new Date(ms).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
}

function resolveMidnightIso(): string {
  const now = new Date()
  const target = new Date(now)
  target.setHours(24, 0, 0, 0)
  if (target.getTime() - now.getTime() < 20 * 60_000) {
    target.setDate(target.getDate() + 1)
  }
  return target.toISOString()
}

async function handleStart() {
  const payload =
    durationPreset.value === 'midnight'
      ? {
          stopAt: resolveMidnightIso(),
          maxRounds: maxRounds.value,
          minQuotaPct: minQuotaPct.value,
          scope: scope.value,
          focusPrompt: focusPrompt.value.trim() || undefined,
          autoDecide: autoDecide.value,
        }
      : {
          durationMinutes:
            durationPreset.value === 'custom'
              ? Math.max(15, Math.min(720, Number(customMinutes.value) || 120))
              : Number(durationPreset.value),
          maxRounds: maxRounds.value,
          minQuotaPct: minQuotaPct.value,
          scope: scope.value,
          focusPrompt: focusPrompt.value.trim() || undefined,
          autoDecide: autoDecide.value,
        }

  const created = await autoEvolve.start(payload)
  if (created) {
    toast(created.orcaOnline ? '自进化已启动，已通过 Orca 中继下发' : '自进化会话已创建（待本机 Orca 上线承接）')
  }
}

async function handleStop() {
  const stopped = await autoEvolve.stop()
  if (stopped) {
    toast(stopped.status === 'STOPPED' ? '自进化已立即停止并生成收口战报' : '已触发一键急停，正在安全收口')
  }
}
</script>

<template>
  <SettingsDialogShell
    v-if="autoEvolve.modalOpen.value"
    title="自进化（Auto-Evolve）"
    description="在额度盈余窗口内，按安全护栏自动编排个人域 WAO 持续深化迭代"
    icon="ri-sparkling-2-line"
    width="720px"
    height="min(820px, calc(100dvh - 36px))"
    data-testid="auto-evolve-modal"
    @close="autoEvolve.closeModal()"
  >
    <div class="ae-body">
      <!-- 顶部额度与 Orca 在线态提示条 -->
      <div class="ae-status-strip" data-testid="ae-quota-strip">
        <div class="ae-quota-chips">
          <span v-if="!quotaSummaryItems.length" class="ae-quota-chip is-muted">
            <i class="ri-pie-chart-2-line" aria-hidden="true"></i>
            <span>AI 额度快照待同步</span>
          </span>
          <span
            v-for="item in quotaSummaryItems"
            :key="item.label"
            class="ae-quota-chip"
            :class="{ 'is-low': item.low }"
          >
            <span>{{ item.label }}</span>
            <strong class="wao-tabular">{{ item.value }}</strong>
          </span>
        </div>
        <span
          class="ae-node-pill"
          :class="autoEvolve.orcaOnline.value ? 'is-online' : 'is-offline'"
          data-testid="ae-orca-online-badge"
        >
          <span class="ae-dot" aria-hidden="true"></span>
          <span>{{ autoEvolve.orcaOnline.value ? '本机 Orca 在线' : '本机 Orca 离线' }}</span>
        </span>
      </div>

      <p v-if="autoEvolve.error.value" class="ae-alert is-danger" role="alert" data-testid="ae-error-banner">
        <i class="ri-error-warning-line" aria-hidden="true"></i>
        <span>{{ autoEvolve.error.value }}</span>
      </p>
      <p v-if="autoEvolve.notice.value" class="ae-alert is-warning" role="status" data-testid="ae-notice-banner">
        <i class="ri-information-line" aria-hidden="true"></i>
        <span>{{ autoEvolve.notice.value }}</span>
      </p>

      <!-- 运行中 / 收口中实时态 -->
      <template v-if="activeRun">
        <section class="ae-live-card" data-testid="ae-live-panel">
          <div class="ae-live-head">
            <div class="ae-live-title-group">
              <span
                class="ae-live-badge"
                :class="activeRun.status === 'STOPPING' ? 'is-stopping' : 'is-running'"
              >
                <span class="ae-pulse-dot" aria-hidden="true"></span>
                <span>{{ activeRun.status === 'STOPPING' ? '正在安全收口…' : '自进化运行中' }}</span>
              </span>
              <span class="ae-meta-chip">{{ formatAutoEvolveScope(activeRun.scope) }}</span>
              <span v-if="activeRun.autoDecide" class="ae-meta-chip">首推自动拍板</span>
            </div>
            <button
              type="button"
              class="ae-refresh-btn"
              :disabled="autoEvolve.loading.value"
              aria-label="刷新实时进度"
              @click="autoEvolve.refresh()"
            >
              <i class="ri-refresh-line" aria-hidden="true"></i>
              <span>刷新</span>
            </button>
          </div>

          <div class="ae-kpi-grid">
            <div class="ae-kpi-card">
              <span class="ae-kpi-label">剩余时长</span>
              <strong class="ae-kpi-val wao-tabular" data-testid="ae-remaining-time">
                {{ formatRemainingShort(activeRun.stopAt, autoEvolve.nowMs.value) }}
              </strong>
              <span class="ae-kpi-sub wao-tabular">截止 {{ formatDateTimeShort(activeRun.stopAt) }}</span>
            </div>
            <div class="ae-kpi-card">
              <span class="ae-kpi-label">当前轮次</span>
              <strong class="ae-kpi-val wao-tabular" data-testid="ae-round-progress">
                {{ activeRun.currentRound }} / {{ activeRun.maxRounds }} 轮
              </strong>
              <span class="ae-kpi-sub wao-tabular">额度底线 ≤{{ activeRun.minQuotaPct }}%</span>
            </div>
            <div class="ae-kpi-card">
              <span class="ae-kpi-label">已交付 PR</span>
              <strong class="ae-kpi-val wao-tabular" data-testid="ae-pr-count">
                {{ activeRun.deliveredPrs.length }} 个
              </strong>
              <span class="ae-kpi-sub">启动于 {{ formatClock(activeRun.startedAt) }}</span>
            </div>
          </div>

          <p v-if="activeRun.focusPrompt" class="ae-focus-summary">
            <span class="ae-focus-tag">本次焦点</span>
            <span>{{ activeRun.focusPrompt }}</span>
          </p>

          <!-- 已交付 PR 列表 -->
          <div class="ae-section">
            <h3 class="ae-section-title">已交付 PR</h3>
            <ul v-if="activeRun.deliveredPrs.length" class="ae-pr-list" data-testid="ae-pr-list">
              <li v-for="pr in activeRun.deliveredPrs" :key="pr.number" class="ae-pr-row">
                <span class="ae-pr-num wao-tabular">#{{ pr.number }}</span>
                <span class="ae-pr-title">{{ pr.title }}</span>
                <code v-if="pr.sha" class="ae-pr-sha">{{ pr.sha.slice(0, 7) }}</code>
                <a
                  v-if="pr.url"
                  class="ae-pr-link"
                  :href="pr.url"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  查看 ↗
                </a>
              </li>
            </ul>
            <p v-else class="ae-empty-copy">暂未合入新 PR，Orca 正在编排执行中…</p>
          </div>

          <!-- 实时事件时间线 -->
          <div class="ae-section">
            <h3 class="ae-section-title">事件时间线</h3>
            <ul v-if="reversedEvents.length" class="ae-timeline" data-testid="ae-event-timeline">
              <li v-for="(ev, idx) in reversedEvents" :key="`${ev.at}-${idx}`" class="ae-timeline-item">
                <span class="ae-timeline-time wao-tabular">{{ formatClock(ev.at) }}</span>
                <span class="ae-timeline-stage">{{ formatAutoEvolveEventStage(ev.stage) }}</span>
                <span class="ae-timeline-text">{{ ev.summary }}</span>
              </li>
            </ul>
            <p v-else class="ae-empty-copy">等待首条心跳事件…</p>
          </div>

          <div v-if="activeRun.summaryMarkdown" class="ae-section">
            <h3 class="ae-section-title">收口战报</h3>
            <pre class="ae-summary-box">{{ activeRun.summaryMarkdown }}</pre>
          </div>
        </section>
      </template>

      <!-- 3 秒配置态 -->
      <template v-else>
        <div class="ae-form" data-testid="ae-config-panel">
          <div class="ae-field">
            <div class="ae-field-head">
              <label class="ae-label">时长 / 截止时刻</label>
              <span class="ae-field-hint">先触发先停 · 截止前自动收口</span>
            </div>
            <div class="ae-chip-group" role="radiogroup" aria-label="自进化时长">
              <button
                v-for="opt in DURATION_OPTIONS"
                :key="opt.value"
                type="button"
                class="ae-choice-chip"
                :class="{ active: durationPreset === opt.value }"
                :aria-pressed="durationPreset === opt.value"
                @click="durationPreset = opt.value"
              >
                {{ opt.label }}
              </button>
            </div>
            <div v-if="durationPreset === 'custom'" class="ae-custom-row">
              <label class="ae-custom-label" for="ae-custom-minutes">自定义时长（分钟，15–720）</label>
              <input
                id="ae-custom-minutes"
                v-model.number="customMinutes"
                type="number"
                min="15"
                max="720"
                step="15"
                class="ae-number-input wao-tabular"
              />
            </div>
          </div>

          <div class="ae-two-col">
            <div class="ae-field">
              <div class="ae-field-head">
                <label class="ae-label">剩余额度保护底线</label>
                <span class="ae-field-hint">留足白天保底额度</span>
              </div>
              <div class="ae-chip-group" role="radiogroup" aria-label="剩余额度保护底线">
                <button
                  v-for="pct in QUOTA_FLOOR_OPTIONS"
                  :key="pct"
                  type="button"
                  class="ae-choice-chip wao-tabular"
                  :class="{ active: minQuotaPct === pct }"
                  :aria-pressed="minQuotaPct === pct"
                  @click="minQuotaPct = pct"
                >
                  ≤{{ pct }}%
                </button>
              </div>
            </div>

            <div class="ae-field">
              <div class="ae-field-head">
                <label class="ae-label">最大演进轮次</label>
                <span class="ae-field-hint">服务端硬上限 10 轮</span>
              </div>
              <div class="ae-chip-group" role="radiogroup" aria-label="最大演进轮次">
                <button
                  v-for="cnt in MAX_ROUND_OPTIONS"
                  :key="cnt"
                  type="button"
                  class="ae-choice-chip wao-tabular"
                  :class="{ active: maxRounds === cnt }"
                  :aria-pressed="maxRounds === cnt"
                  @click="maxRounds = cnt"
                >
                  {{ cnt }} 轮
                </button>
              </div>
            </div>
          </div>

          <div class="ae-field">
            <div class="ae-field-head">
              <label class="ae-label">进化范围（硬锁仅限个人域 WAO）</label>
            </div>
            <div class="ae-scope-grid" role="radiogroup" aria-label="进化范围">
              <button
                v-for="opt in AUTO_EVOLVE_SCOPE_OPTIONS"
                :key="opt.value"
                type="button"
                class="ae-scope-card"
                :class="{ active: scope === opt.value }"
                :aria-pressed="scope === opt.value"
                @click="scope = opt.value"
              >
                <span class="ae-scope-title">{{ opt.label }}</span>
                <span class="ae-scope-hint">{{ opt.hint }}</span>
              </button>
            </div>
          </div>

          <div class="ae-field">
            <div class="ae-field-head">
              <label class="ae-label" for="ae-focus-input">可选焦点（选填）</label>
              <span class="ae-field-hint">留空则由 Orca 自主挑选高优短板</span>
            </div>
            <input
              id="ae-focus-input"
              v-model="focusPrompt"
              type="text"
              maxlength="500"
              class="ae-text-input"
              placeholder="留空由 Orca 自主挑选未完 Batch 2、达芬奇留档 P1/P2、测试债与体验短板"
            />
          </div>

          <label class="ae-toggle-row">
            <input v-model="autoDecide" type="checkbox" class="ae-checkbox" />
            <span class="ae-toggle-copy">
              <strong>按首推方案自动拍板（跳过人工等待）</strong>
              <small>遇到常规设计与实现抉择时直接采用首推方案推进，保留高风险人工门禁</small>
            </span>
          </label>
        </div>
      </template>

      <!-- 底部固定 4 条不可关闭安全护栏徽章 -->
      <section class="ae-guardrails" aria-label="不可关闭安全护栏" data-testid="ae-guardrails">
        <span class="ae-guardrails-title">
          <i class="ri-shield-check-line" aria-hidden="true"></i>
          <span>内置不可关闭安全护栏</span>
        </span>
        <div class="ae-guardrail-badges">
          <span v-for="rule in AUTO_EVOLVE_GUARDRAILS" :key="rule" class="ae-guardrail-badge">
            <i class="ri-lock-2-line" aria-hidden="true"></i>
            <span>{{ rule }}</span>
          </span>
        </div>
      </section>

      <!-- 最近战报记录（如有） -->
      <section v-if="!activeRun && autoEvolve.recentRuns.value.length" class="ae-recent-wrap">
        <button
          type="button"
          class="ae-recent-toggle"
          :aria-expanded="recentExpanded"
          @click="recentExpanded = !recentExpanded"
        >
          <span>最近自进化记录（{{ autoEvolve.recentRuns.value.length }}）</span>
          <i :class="recentExpanded ? 'ri-arrow-up-s-line' : 'ri-arrow-down-s-line'" aria-hidden="true"></i>
        </button>
        <div v-if="recentExpanded" class="ae-recent-list">
          <article v-for="run in autoEvolve.recentRuns.value.slice(0, 5)" :key="run.id" class="ae-recent-row">
            <div class="ae-recent-top">
              <strong class="ae-recent-scope">{{ formatAutoEvolveScope(run.scope) }}</strong>
              <span class="ae-recent-meta wao-tabular">
                {{ run.currentRound }}/{{ run.maxRounds }} 轮 · {{ run.deliveredPrs.length }} PR ·
                {{ formatDateTimeShort(run.startedAt) }}
              </span>
            </div>
            <p v-if="run.stopReason" class="ae-recent-reason">{{ formatAutoEvolveStopReason(run.stopReason) }}</p>
          </article>
        </div>
      </section>
    </div>

    <template #footer>
      <div class="ae-footer">
        <template v-if="activeRun">
          <WaoButton variant="secondary" @click="autoEvolve.closeModal()">先收起面板</WaoButton>
          <WaoButton
            variant="danger"
            :loading="autoEvolve.stopping.value"
            :disabled="activeRun.status === 'STOPPING' && autoEvolve.stopping.value"
            data-testid="ae-kill-switch-btn"
            @click="handleStop"
          >
            <i class="ri-stop-circle-line" aria-hidden="true"></i>
            <span>{{ activeRun.status === 'STOPPING' ? '再次确认急停' : '一键紧急停止' }}</span>
          </WaoButton>
        </template>
        <template v-else>
          <WaoButton variant="secondary" @click="autoEvolve.closeModal()">取消</WaoButton>
          <WaoButton
            variant="primary"
            :loading="autoEvolve.submitting.value"
            data-testid="ae-start-btn"
            @click="handleStart"
          >
            <i class="ri-sparkling-2-line" aria-hidden="true"></i>
            <span>立即启动自进化</span>
          </WaoButton>
        </template>
      </div>
    </template>
  </SettingsDialogShell>
</template>

<style scoped>
.ae-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 26px;
}

.ae-status-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--wao-space-1);
  padding: 8px 12px;
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
}

.ae-quota-chips {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--wao-space-1);
}

.ae-quota-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 10px;
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
}

.ae-quota-chip.is-muted {
  color: var(--wao-text-3);
}

.ae-quota-chip.is-low {
  border-color: var(--wao-warning-line);
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
}

.ae-node-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 10px;
  border-radius: var(--wao-radius-pill);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
}

.ae-node-pill.is-online {
  background: var(--wao-success-bg);
  color: var(--wao-success-strong);
}

.ae-node-pill.is-offline {
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
}

.ae-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}

.ae-alert {
  margin: 0;
  display: flex;
  align-items: flex-start;
  gap: var(--wao-space-1);
  padding: 10px 12px;
  border-radius: var(--wao-radius-control);
  font-size: var(--wao-font-help);
  line-height: 1.5;
}

.ae-alert.is-danger {
  border: 1px solid var(--wao-danger-line);
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
}

.ae-alert.is-warning {
  border: 1px solid var(--wao-warning-line);
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
}

.ae-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.ae-two-col {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.ae-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ae-field-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 4px var(--wao-space-1);
}

.ae-label {
  color: var(--wao-text);
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
}

.ae-field-hint {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

.ae-chip-group {
  display: flex;
  flex-wrap: wrap;
  gap: var(--wao-space-1);
}

.ae-choice-chip {
  min-height: 32px;
  padding: 0 11px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
  font-weight: 500;
  cursor: pointer;
  transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}

.ae-choice-chip:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.ae-choice-chip.active {
  border-color: var(--wao-primary);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-weight: var(--wao-weight-heading);
}

.ae-custom-row {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
}

.ae-custom-label {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

.ae-number-input,
.ae-text-input {
  width: 100%;
  min-height: 38px;
  padding: 6px 12px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font-size: var(--wao-font-body);
}

.ae-number-input {
  width: 112px;
}

.ae-number-input:focus-visible,
.ae-text-input:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 1px;
}

.ae-scope-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--wao-space-1);
}

.ae-scope-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 8px 10px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  text-align: left;
  cursor: pointer;
  transition: background-color 0.15s ease, border-color 0.15s ease;
}

.ae-scope-card:hover {
  background: var(--wao-bg-hover);
}

.ae-scope-card.active {
  border-color: var(--wao-primary);
  background: var(--wao-primary-soft);
}

.ae-scope-title {
  color: var(--wao-text);
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
}

.ae-scope-card.active .ae-scope-title {
  color: var(--wao-primary-text);
}

.ae-scope-hint {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

.ae-toggle-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 8px 12px;
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  cursor: pointer;
}

.ae-checkbox {
  margin-top: 3px;
  accent-color: var(--wao-primary);
}

.ae-toggle-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.ae-toggle-copy strong {
  color: var(--wao-text);
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
}

.ae-toggle-copy small {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

.ae-guardrails {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 12px;
  border: 1px solid var(--wao-primary-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-primary-tint);
}

.ae-guardrails-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
}

.ae-guardrail-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.ae-guardrail-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  padding: 3px 9px;
  border: 1px solid var(--wao-primary-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  line-height: 1.4;
}

.ae-guardrail-badge span {
  min-width: 0;
  overflow-wrap: anywhere;
}

.ae-live-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ae-live-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--wao-space-1);
}

.ae-live-title-group {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.ae-live-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: var(--wao-radius-pill);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
}

.ae-live-badge.is-running {
  background: var(--wao-orca-working-bg);
  color: var(--wao-orca-working-fg);
}

.ae-live-badge.is-stopping {
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
}

.ae-pulse-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--wao-orca-working-dot);
  box-shadow: var(--wao-orca-working-pulse-rest);
  animation: aePulse 2s ease-in-out infinite;
}

.ae-live-badge.is-stopping .ae-pulse-dot {
  background: var(--wao-warning-strong);
  box-shadow: none;
  animation: none;
}

@keyframes aePulse {
  0%,
  100% {
    box-shadow: var(--wao-orca-working-pulse-rest);
  }
  50% {
    box-shadow: var(--wao-orca-working-pulse-peak);
  }
}

.ae-meta-chip {
  padding: 3px 9px;
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-sub);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

.ae-refresh-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 28px;
  padding: 0 10px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  cursor: pointer;
}

.ae-refresh-btn:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}

.ae-kpi-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--wao-space-1);
}

.ae-kpi-card {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 10px 12px;
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-sub);
}

.ae-kpi-label {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

.ae-kpi-val {
  color: var(--wao-text);
  font-size: var(--wao-font-section);
  font-weight: var(--wao-weight-heading);
  line-height: 1.3;
}

.ae-kpi-sub {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

.ae-focus-summary {
  margin: 0;
  display: flex;
  align-items: baseline;
  gap: var(--wao-space-1);
  padding: 8px 12px;
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
}

.ae-focus-tag {
  flex: none;
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
}

.ae-section {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-1);
}

.ae-section-title {
  margin: 0;
  color: var(--wao-text);
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
}

.ae-pr-list,
.ae-timeline {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ae-pr-row {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  padding: 8px 10px;
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  font-size: var(--wao-font-help);
}

.ae-pr-num {
  flex: none;
  color: var(--wao-primary-text);
  font-weight: var(--wao-weight-heading);
}

.ae-pr-title {
  flex: 1;
  min-width: 0;
  color: var(--wao-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ae-pr-sha {
  flex: none;
  padding: 1px 6px;
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-bg-sub);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

.ae-pr-link {
  flex: none;
  color: var(--wao-link);
  font-size: var(--wao-font-caption);
  text-decoration: none;
}

.ae-pr-link:hover {
  text-decoration: underline;
}

.ae-timeline-item {
  display: flex;
  align-items: baseline;
  gap: var(--wao-space-1);
  padding: 6px 10px;
  border-left: 2px solid var(--wao-primary-line);
  background: var(--wao-bg-sub);
  border-radius: var(--wao-radius-checkbox);
  font-size: var(--wao-font-caption);
}

.ae-timeline-time {
  flex: none;
  color: var(--wao-text-3);
}

.ae-timeline-stage {
  flex: none;
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-weight: var(--wao-weight-heading);
}

.ae-timeline-text {
  color: var(--wao-text-2);
  overflow-wrap: anywhere;
}

.ae-empty-copy {
  margin: 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
}

.ae-summary-box {
  margin: 0;
  padding: 10px 12px;
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  white-space: pre-wrap;
  word-break: break-word;
}

.ae-recent-wrap {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-1);
}

.ae-recent-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  padding: 6px 10px;
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  cursor: pointer;
}

.ae-recent-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ae-recent-row {
  padding: 8px 10px;
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
}

.ae-recent-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
}

.ae-recent-scope {
  color: var(--wao-text);
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
}

.ae-recent-meta {
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

.ae-recent-reason {
  margin: 4px 0 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}

.ae-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--wao-space-1);
  width: 100%;
}

@media (max-width: 760px) {
  .ae-body {
    padding: 12px var(--wao-space-2);
  }
  .ae-guardrails {
    padding: 10px 12px;
  }
  .ae-guardrail-badges {
    gap: 6px 8px;
  }
  .ae-recent-top,
  .ae-footer {
    flex-wrap: wrap;
  }
}

@media (max-width: 640px) {
  .ae-two-col,
  .ae-scope-grid,
  .ae-kpi-grid {
    grid-template-columns: 1fr;
  }
}

@media (prefers-reduced-motion: reduce) {
  .ae-pulse-dot {
    animation: none;
  }
}
</style>
