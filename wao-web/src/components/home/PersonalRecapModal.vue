<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import { ensureSelfRoom, send as sendConversationMessage, type Room } from '@/api/conversations'
import { usePersonalRecap } from '@/composables/usePersonalRecap'
import { toast } from '@/composables/toast'
import { useConversations } from '@/stores/conversations'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import {
  formatRecapMarkdown,
  formatRecapOverviewLine,
  formatRecapPlainText,
  formatRecapSelfChatSummary,
  type RecapPeriod,
} from '@/utils/personalRecap'

const router = useRouter()
const recap = usePersonalRecap()
const data = useDataStore()
const session = useSessionStore()
const conversations = useConversations()

const tasksExpanded = ref(false)
const docsExpanded = ref(false)
const savingNote = ref(false)
const sendingSelf = ref(false)
const copying = ref(false)

const scrollBodyRef = ref<HTMLElement | null>(null)
const scrollInnerRef = ref<HTMLElement | null>(null)
const hasTopFade = ref(false)
const hasBottomFade = ref(false)
let scrollResizeObserver: ResizeObserver | null = null

function updateScrollFade(event?: Event) {
  const el = (event?.currentTarget as HTMLElement | null) ?? scrollBodyRef.value
  if (!el) {
    hasTopFade.value = false
    hasBottomFade.value = false
    return
  }
  const maxScroll = el.scrollHeight - el.clientHeight
  hasTopFade.value = el.scrollTop > 2
  hasBottomFade.value = maxScroll > 2 && maxScroll - el.scrollTop > 2
}

function disconnectScrollObserver() {
  scrollResizeObserver?.disconnect()
  scrollResizeObserver = null
}

function bindScrollObserver() {
  disconnectScrollObserver()
  const el = scrollBodyRef.value
  if (!el) return
  updateScrollFade()
  if (typeof ResizeObserver === 'undefined') return
  scrollResizeObserver = new ResizeObserver(() => {
    updateScrollFade()
  })
  scrollResizeObserver.observe(el)
  if (scrollInnerRef.value) {
    scrollResizeObserver.observe(scrollInnerRef.value)
  }
}

watch(
  () => [recap.modalOpen.value, recap.period.value] as const,
  ([open]) => {
    if (open) {
      tasksExpanded.value = false
      docsExpanded.value = false
      void nextTick(() => {
        if (scrollBodyRef.value) {
          scrollBodyRef.value.scrollTop = 0
        }
        bindScrollObserver()
      })
    } else {
      disconnectScrollObserver()
      hasTopFade.value = false
      hasBottomFade.value = false
    }
  },
)

onBeforeUnmount(() => {
  disconnectScrollObserver()
})

const snap = computed(() => recap.snapshot.value)
const overviewLine = computed(() => formatRecapOverviewLine(snap.value))
const saveNoteLabel = computed(() =>
  snap.value.hasAnyContent ? '一键存为复盘小记' : '新建空白复盘小记',
)

watch(
  () => {
    if (!recap.modalOpen.value) return null
    return [snap.value, tasksExpanded.value, docsExpanded.value, recap.degradedSources.value.length] as const
  },
  (active) => {
    if (!active) return
    void nextTick(() => {
      updateScrollFade()
    })
  },
)

const visibleTasks = computed(() =>
  tasksExpanded.value ? snap.value.tasks.items : snap.value.tasks.items.slice(0, 5),
)
const hiddenTasksCount = computed(() => Math.max(0, snap.value.tasks.total - 5))

const visibleDocs = computed(() =>
  docsExpanded.value ? snap.value.docs.items : snap.value.docs.items.slice(0, 5),
)
const hiddenDocsCount = computed(() => Math.max(0, snap.value.docs.total - 5))

const showWeReadCard = computed(
  () =>
    snap.value.weread.visible &&
    (snap.value.weread.durationSec > 0 || snap.value.weread.books.length > 0),
)

function switchPeriod(next: RecapPeriod) {
  if (recap.period.value === next) return
  recap.setPeriod(next)
}

function onModalKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
    event.preventDefault()
    void handleSaveAsNote()
  }
}

function makeNonce(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `recap-${crypto.randomUUID()}`
  }
  return `recap-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      /* fallback below */
    }
  }
  if (typeof document === 'undefined') return false
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.opacity = '0'
    area.style.pointerEvents = 'none'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(area)
    return ok
  } catch {
    return false
  }
}

async function handleCopyPlainText() {
  if (copying.value) return
  copying.value = true
  try {
    const text = formatRecapPlainText(snap.value)
    const ok = await copyTextToClipboard(text)
    if (ok) {
      toast('已复制纯文本复盘内容', 'ri-file-copy-line')
    } else {
      toast('复制失败，请检查浏览器剪贴板权限', 'ri-error-warning-line')
    }
  } finally {
    copying.value = false
  }
}

async function handleSaveAsNote() {
  if (savingNote.value) return
  savingNote.value = true
  try {
    const current = snap.value
    const markdown = formatRecapMarkdown(current)
    const title = current.window.title
    const tags = ['个人复盘', current.period === 'today' ? '今日复盘' : '本周复盘']
    const noteId = await data.addNote(markdown, title, undefined, undefined, tags)
    if (!noteId) {
      toast('保存复盘小记失败，请重试', 'ri-error-warning-line')
      return
    }
    toast(`已存为复盘小记「${title}」`, 'ri-checkbox-circle-line', {
      duration: 5000,
      action: {
        label: '去查看',
        run: () => {
          recap.closeModal()
          void router.push({ path: '/notes', query: { note: noteId } })
        },
      },
    })
  } catch (err) {
    const msg = err instanceof Error && err.message ? err.message : '保存复盘小记失败，请重试'
    toast(msg, 'ri-error-warning-line')
  } finally {
    savingNote.value = false
  }
}

function findSelfRoom(): Room | undefined {
  const me = session.userId
  const people = conversations.state.people
  return conversations.state.rooms.find(
    (room) =>
      room.isSelfChat ||
      (room.direct && !people.some((person) => person.roomId === room.id && person.memberId !== me)),
  )
}

async function handleSendToSelfChat() {
  if (sendingSelf.value) return
  sendingSelf.value = true
  try {
    let roomId = findSelfRoom()?.id || ''
    if (!roomId) {
      try {
        roomId = await ensureSelfRoom()
      } catch {
        roomId = ''
      }
    }
    if (!roomId) {
      toast('暂未定位到自我对话，可直接复制纯文本发送', 'ri-information-line', {
        duration: 5000,
        action: {
          label: '复制纯文本',
          run: () => handleCopyPlainText(),
        },
      })
      return
    }
    const summary = formatRecapSelfChatSummary(snap.value)
    await sendConversationMessage(roomId, {
      nonce: makeNonce(),
      body: summary,
    })
    toast('已发送复盘摘要到自我对话', 'ri-chat-check-line', {
      duration: 5000,
      action: {
        label: '去查看',
        run: () => {
          recap.closeModal()
          void router.push({ path: '/communication', query: { room: roomId } })
        },
      },
    })
  } catch {
    toast('发送到自我对话失败，可直接复制纯文本保存', 'ri-information-line', {
      duration: 5000,
      action: {
        label: '复制纯文本',
        run: () => handleCopyPlainText(),
      },
    })
  } finally {
    sendingSelf.value = false
  }
}
</script>

<template>
  <SettingsDialogShell
    v-if="recap.modalOpen.value"
    title="个人复盘"
    icon="ri-quill-pen-line"
    width="740px"
    height="min(820px, calc(100dvh - 36px))"
    data-testid="personal-recap-modal"
    @close="recap.closeModal()"
  >
    <div class="recap-shell" @keydown="onModalKeydown">
      <!-- 顶部固定周期切换与时间区间（不随正文滚出视口） -->
      <div class="recap-toolbar" data-testid="recap-toolbar">
        <div class="recap-segment" role="tablist" aria-label="复盘周期">
          <button
            type="button"
            role="tab"
            class="recap-seg-btn"
            :class="{ 'is-active': recap.period.value === 'today' }"
            :aria-selected="recap.period.value === 'today'"
            data-testid="recap-period-today"
            @click="switchPeriod('today')"
          >
            今日
          </button>
          <button
            type="button"
            role="tab"
            class="recap-seg-btn"
            :class="{ 'is-active': recap.period.value === 'week' }"
            :aria-selected="recap.period.value === 'week'"
            data-testid="recap-period-week"
            @click="switchPeriod('week')"
          >
            本周
          </button>
        </div>

        <div class="recap-toolbar-right">
          <span class="recap-range-chip wao-tabular" data-testid="recap-range-label">
            {{ snap.window.rangeLabel }}
          </span>
          <button
            type="button"
            class="recap-icon-btn"
            :class="{ 'is-loading': recap.loading.value }"
            :disabled="recap.loading.value"
            :aria-busy="recap.loading.value"
            :aria-label="recap.loading.value ? '正在同步复盘数据' : '刷新复盘数据'"
            :title="recap.loading.value ? '正在同步复盘数据' : '刷新复盘数据'"
            data-testid="recap-refresh-btn"
            @click="recap.refresh(true)"
          >
            <i :class="recap.loading.value ? 'ri-time-line' : 'ri-refresh-line'" aria-hidden="true"></i>
          </button>
        </div>
      </div>

      <div
        class="recap-scroll-wrap"
        :class="{ 'has-top-fade': hasTopFade, 'has-bottom-fade': hasBottomFade }"
        data-testid="recap-scroll-wrap"
      >
        <div
          ref="scrollBodyRef"
          class="recap-body modal-body"
          data-testid="recap-scroll-body"
          @scroll.passive="updateScrollFade"
        >
          <div ref="scrollInnerRef" class="recap-body-inner">
            <!-- 顶部 1 行高信噪比数字概览条（>0 主色高亮，零值中性次级色降权） -->
            <section class="recap-kpi-bar" aria-label="核心成果概览" data-testid="recap-kpi-bar">
              <div class="recap-kpi-summary wao-tabular">
                <span class="recap-kpi-item">
                  完成
                  <strong
                    class="recap-kpi-num"
                    :class="{ 'is-zero': snap.metrics.completedTasks <= 0 }"
                    data-testid="recap-kpi-tasks"
                  >{{ snap.metrics.completedTasks }}</strong>
                  项待办
                </span>
                <span class="recap-kpi-dot" aria-hidden="true">·</span>
                <span class="recap-kpi-item">
                  记
                  <strong
                    class="recap-kpi-num"
                    :class="{ 'is-zero': snap.metrics.writings <= 0 }"
                    data-testid="recap-kpi-writings"
                  >{{ snap.metrics.writings }}</strong>
                  篇沉淀
                </span>
                <span class="recap-kpi-dot" aria-hidden="true">·</span>
                <span class="recap-kpi-item">
                  读
                  <strong
                    class="recap-kpi-num"
                    :class="{ 'is-zero': snap.metrics.readingSec <= 0 }"
                    data-testid="recap-kpi-reading"
                  >{{ snap.metrics.readingLabel }}</strong>
                </span>
                <span class="recap-kpi-dot" aria-hidden="true">·</span>
                <span class="recap-kpi-item">
                  交付
                  <strong
                    class="recap-kpi-num"
                    :class="{ 'is-zero': snap.metrics.deliveries <= 0 }"
                    data-testid="recap-kpi-deliveries"
                  >{{ snap.metrics.deliveries }}</strong>
                  项
                </span>
              </div>
              <span class="recap-kpi-caption">{{ overviewLine }}</span>
            </section>

      <!-- 单源失败独立降级提示（不阻断整体复盘） -->
      <p
        v-if="recap.degradedSources.value.length > 0"
        class="recap-degraded-tip"
        role="status"
        data-testid="recap-degraded-banner"
      >
        <i class="ri-information-line" aria-hidden="true"></i>
        <span>部分数据源暂未同步：{{ recap.degradedSources.value.join('；') }}，其余维度正常展示。</span>
      </p>

      <!-- 5 维实数据聚合区（0 记录 / 未绑定模块自动静默收折） -->
      <div v-if="snap.hasAnyContent" class="recap-sections">
        <!-- 1. 已完成待办 -->
        <section
          v-if="snap.tasks.total > 0"
          class="recap-card"
          aria-label="已完成待办"
          data-testid="recap-section-tasks"
        >
          <header class="recap-card-head">
            <div class="recap-card-title-group">
              <i class="ri-checkbox-circle-line recap-card-icon is-success" aria-hidden="true"></i>
              <h3 class="recap-card-title">已完成待办</h3>
            </div>
            <span class="recap-card-badge wao-tabular">{{ snap.tasks.total }} 项</span>
          </header>
          <ul class="recap-list">
            <li v-for="task in visibleTasks" :key="task.id" class="recap-list-item">
              <span class="recap-pr-tag" :class="`is-${task.pr.toLowerCase()}`">{{ task.pr }}</span>
              <span class="recap-item-text">{{ task.title }}</span>
            </li>
          </ul>
          <button
            v-if="hiddenTasksCount > 0"
            type="button"
            class="recap-expand-btn"
            data-testid="recap-tasks-expand-btn"
            @click="tasksExpanded = !tasksExpanded"
          >
            {{ tasksExpanded ? '收起部分待办' : `展开其余 ${hiddenTasksCount} 项待办` }}
          </button>
        </section>

        <!-- 2. 新增 / 更新小记与知识库文档 -->
        <section
          v-if="snap.docs.total > 0"
          class="recap-card"
          aria-label="小记与知识库文档"
          data-testid="recap-section-docs"
        >
          <header class="recap-card-head">
            <div class="recap-card-title-group">
              <i class="ri-file-text-line recap-card-icon is-primary" aria-hidden="true"></i>
              <h3 class="recap-card-title">小记与知识库沉淀</h3>
            </div>
            <span class="recap-card-badge wao-tabular">
              小记 {{ snap.docs.noteCount }} · 文档 {{ snap.docs.docCount }}
            </span>
          </header>
          <ul class="recap-list">
            <li v-for="doc in visibleDocs" :key="doc.id" class="recap-list-item">
              <span class="recap-kind-tag" :class="doc.kind === 'note' ? 'is-note' : 'is-doc'">
                {{ doc.kind === 'note' ? '小记' : '文档' }}
              </span>
              <span class="recap-item-text">{{ doc.title }}</span>
              <span class="recap-item-meta">{{ doc.action === 'created' ? '新建' : '更新' }}</span>
            </li>
          </ul>
          <button
            v-if="hiddenDocsCount > 0"
            type="button"
            class="recap-expand-btn"
            data-testid="recap-docs-expand-btn"
            @click="docsExpanded = !docsExpanded"
          >
            {{ docsExpanded ? '收起部分沉淀' : `展开其余 ${hiddenDocsCount} 篇沉淀` }}
          </button>
        </section>

        <!-- 3. 微信读书时长与书摘（未绑定静默隐藏） -->
        <section
          v-if="showWeReadCard"
          class="recap-card"
          aria-label="微信读书时长与书摘"
          data-testid="recap-section-weread"
        >
          <header class="recap-card-head">
            <div class="recap-card-title-group">
              <i class="ri-book-open-line recap-card-icon is-weread" aria-hidden="true"></i>
              <h3 class="recap-card-title">微信读书与书摘</h3>
            </div>
            <span class="recap-card-badge wao-tabular">
              {{ snap.weread.durationLabel }} · 连续 {{ snap.weread.streakDays }} 天
            </span>
          </header>
          <div class="recap-weread-meta wao-tabular">
            <span>{{ recap.period.value === 'today' ? '今日阅读' : '本周阅读' }} {{ snap.weread.durationLabel }}</span>
            <span aria-hidden="true">·</span>
            <span>本周有效 {{ snap.weread.activeDays }} 天</span>
            <span aria-hidden="true">·</span>
            <span>在读书目 {{ snap.weread.noteCount }} 条笔记</span>
          </div>
          <ul v-if="snap.weread.books.length > 0" class="recap-list">
            <li v-for="book in snap.weread.books" :key="book.bookId" class="recap-list-item">
              <span class="recap-item-text">《{{ book.title }}》</span>
              <span class="recap-item-meta wao-tabular">
                {{ book.progress }}% · {{ book.totalNoteCount }} 笔记
              </span>
            </li>
          </ul>
        </section>

        <!-- 4. 录音纪要与行动项 -->
        <section
          v-if="snap.voice.total > 0"
          class="recap-card"
          aria-label="录音纪要与行动项"
          data-testid="recap-section-voice"
        >
          <header class="recap-card-head">
            <div class="recap-card-title-group">
              <i class="ri-mic-line recap-card-icon is-primary" aria-hidden="true"></i>
              <h3 class="recap-card-title">录音纪要与行动项</h3>
            </div>
            <span class="recap-card-badge wao-tabular">
              {{ snap.voice.total }} 条 · {{ snap.voice.totalDurationMin }} 分钟
            </span>
          </header>
          <ul class="recap-list">
            <li v-for="rec in snap.voice.items.slice(0, 5)" :key="rec.id" class="recap-list-item is-voice">
              <div class="recap-voice-row">
                <span class="recap-item-text">{{ rec.title }}</span>
                <span class="recap-item-meta wao-tabular">{{ rec.durationMin }} 分钟</span>
              </div>
              <p v-if="rec.excerpt" class="recap-voice-excerpt">{{ rec.excerpt }}</p>
            </li>
          </ul>
          <div v-if="snap.voice.actionItems.length > 0" class="recap-action-box">
            <span class="recap-action-label">提炼行动项</span>
            <ul class="recap-action-list">
              <li v-for="(action, idx) in snap.voice.actionItems" :key="idx">{{ action }}</li>
            </ul>
          </div>
        </section>

        <!-- 5. 自进化交付战报（0 记录静默隐藏） -->
        <section
          v-if="snap.autoEvolve.visible"
          class="recap-card"
          aria-label="自进化交付战报"
          data-testid="recap-section-autoevolve"
        >
          <header class="recap-card-head">
            <div class="recap-card-title-group">
              <i class="ri-sparkling-2-line recap-card-icon is-primary" aria-hidden="true"></i>
              <h3 class="recap-card-title">自进化交付战报</h3>
            </div>
            <span class="recap-card-badge wao-tabular">
              {{ snap.autoEvolve.totalRounds }} 轮演进 · {{ snap.autoEvolve.deliveredPrs.length }} 项交付
            </span>
          </header>
          <ul v-if="snap.autoEvolve.deliveredPrs.length > 0" class="recap-list">
            <li v-for="pr in snap.autoEvolve.deliveredPrs" :key="pr.url || pr.number" class="recap-list-item">
              <span class="recap-pr-chip wao-tabular">#{{ pr.number }}</span>
              <span class="recap-item-text">{{ pr.title }}</span>
            </li>
          </ul>
          <p v-else class="recap-muted-copy">
            本周期已运行 {{ snap.autoEvolve.runCount }} 次自进化会话（共 {{ snap.autoEvolve.totalRounds }} 轮），暂未产出新 PR。
          </p>
        </section>
      </div>

      <!-- 优雅收折空态 -->
      <section v-else class="recap-empty" data-testid="recap-empty-state">
        <div class="recap-empty-icon" aria-hidden="true">
          <i class="ri-quill-pen-line"></i>
        </div>
        <h3 class="recap-empty-title">
          {{ recap.period.value === 'today' ? '今日暂未汇聚到可复盘的记录' : '本周暂未汇聚到可复盘的记录' }}
        </h3>
        <p class="recap-empty-desc">
          {{
            recap.loading.value
              ? '正在同步待办、小记、阅读、录音与自进化数据…'
              : '完成一项待办、写一条小记或读一会书后，这里会自动聚合为你的一键复盘草稿。'
          }}
        </p>
      </section>
          </div>
        </div>
      </div>
    </div>

    <template #footer>
      <div class="recap-footer" :class="{ 'is-empty': !snap.hasAnyContent }">
        <div class="recap-footer-secondary">
          <WaoButton
            variant="secondary"
            :loading="sendingSelf"
            data-testid="recap-send-self-btn"
            @click="handleSendToSelfChat"
          >
            <i class="ri-chat-forward-line" aria-hidden="true"></i>
            <span>发到自我对话</span>
          </WaoButton>
          <WaoButton
            variant="secondary"
            :loading="copying"
            data-testid="recap-copy-text-btn"
            @click="handleCopyPlainText"
          >
            <i class="ri-file-copy-line" aria-hidden="true"></i>
            <span>复制纯文本</span>
          </WaoButton>
        </div>
        <WaoButton
          variant="primary"
          :loading="savingNote"
          data-testid="recap-save-note-btn"
          @click="handleSaveAsNote"
        >
          <i class="ri-save-3-line" aria-hidden="true"></i>
          <span>{{ saveNoteLabel }}</span>
        </WaoButton>
      </div>
    </template>
  </SettingsDialogShell>
</template>

<style scoped>
.recap-shell {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
}

.recap-toolbar {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
  padding: 12px 26px;
  background: var(--wao-bg-card);
  border-bottom: 1px solid var(--wao-divider);
  z-index: 3;
}

.recap-scroll-wrap {
  position: relative;
  flex: 1;
  min-height: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.recap-scroll-wrap::before,
.recap-scroll-wrap::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  height: 18px;
  pointer-events: none;
  z-index: 2;
  opacity: 0;
  transition: opacity 0.16s ease;
}

.recap-scroll-wrap::before {
  top: 0;
  background: linear-gradient(to bottom, var(--wao-bg-card) 0%, transparent 100%);
}

.recap-scroll-wrap::after {
  bottom: 0;
  background: linear-gradient(to top, var(--wao-bg-card) 0%, transparent 100%);
}

.recap-scroll-wrap.has-top-fade::before,
.recap-scroll-wrap.has-bottom-fade::after {
  opacity: 1;
}

.recap-body {
  flex: 1;
  min-height: 0;
  min-width: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 16px 26px 16px;
}

.recap-body-inner {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}

.recap-segment {
  display: inline-flex;
  align-items: center;
  padding: 3px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  border: 1px solid var(--wao-line);
  gap: 2px;
}

.recap-seg-btn {
  min-height: 30px;
  padding: 4px 16px;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-2);
  font: inherit;
  font-size: var(--wao-font-help);
  font-weight: 500;
  cursor: pointer;
  transition: background-color 0.15s ease, color 0.15s ease, border-color 0.15s ease;
}

.recap-seg-btn:hover:not(.is-active) {
  color: var(--wao-text);
  background: var(--wao-bg-hover);
}

.recap-seg-btn.is-active {
  background: var(--wao-bg-card);
  color: var(--wao-text);
  border-color: var(--wao-line-control);
  font-weight: 600;
}

.recap-seg-btn:focus-visible,
.recap-icon-btn:focus-visible,
.recap-expand-btn:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}

.recap-toolbar-right {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.recap-range-chip {
  display: inline-flex;
  align-items: center;
  min-height: 30px;
  padding: 0 10px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-sub);
  border: 1px solid var(--wao-line);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  white-space: nowrap;
}

.recap-icon-btn {
  display: inline-grid;
  place-items: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-section);
  cursor: pointer;
  transition: background-color 0.15s ease, color 0.15s ease, border-color 0.15s ease;
}

.recap-icon-btn:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
  border-color: var(--wao-line-strong);
}

.recap-icon-btn:disabled {
  opacity: 0.6;
  cursor: wait;
}

.recap-kpi-bar {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 14px 16px;
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-sub);
  border: 1px solid var(--wao-line);
}

.recap-kpi-summary {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px 8px;
  font-size: var(--wao-font-body);
  color: var(--wao-text);
  line-height: 1.5;
}

.recap-kpi-item {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  white-space: nowrap;
}

.recap-kpi-num {
  font-size: var(--wao-font-section);
  font-weight: 700;
  color: var(--wao-primary-text);
}

.recap-kpi-num.is-zero {
  font-weight: 600;
  color: var(--wao-text-3);
}

.recap-kpi-dot {
  color: var(--wao-text-3);
}

.recap-kpi-caption {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}

.recap-degraded-tip {
  margin: 0;
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 10px 12px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-warning-bg);
  border: 1px solid var(--wao-warning-line);
  color: var(--wao-warning-strong);
  font-size: var(--wao-font-caption);
  line-height: 1.5;
}

.recap-sections {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.recap-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px 16px;
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-sub);
  border: 1px solid var(--wao-line);
  min-width: 0;
}

.recap-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.recap-card-title-group {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.recap-card-icon {
  font-size: var(--wao-font-section);
  flex-shrink: 0;
}

.recap-card-icon.is-success {
  color: var(--wao-success-strong);
}

.recap-card-icon.is-primary {
  color: var(--wao-primary-text);
}

.recap-card-icon.is-weread {
  color: var(--wao-weread-accent);
}

.recap-card-title {
  margin: 0;
  font-size: var(--wao-font-body);
  font-weight: 600;
  color: var(--wao-text);
  line-height: 1.4;
}

.recap-card-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 9px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  white-space: nowrap;
}

.recap-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.recap-list-item {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  font-size: var(--wao-font-help);
  color: var(--wao-text);
  line-height: 1.5;
}

.recap-list-item.is-voice {
  flex-direction: column;
  align-items: stretch;
  gap: 4px;
}

.recap-voice-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}

.recap-voice-excerpt {
  margin: 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.recap-item-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.recap-item-meta {
  flex-shrink: 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  white-space: nowrap;
}

.recap-pr-tag,
.recap-kind-tag,
.recap-pr-chip {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: var(--wao-radius-checkbox);
  font-size: var(--wao-font-caption);
  font-weight: 600;
  line-height: 1.4;
}

.recap-pr-tag.is-p0 {
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
  border: 1px solid var(--wao-danger-line);
}

.recap-pr-tag.is-p1 {
  background: var(--wao-warning-bg);
  color: var(--wao-warning-strong);
  border: 1px solid var(--wao-warning-line);
}

.recap-pr-tag.is-p2,
.recap-pr-tag.is-p3 {
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  border: 1px solid var(--wao-line);
}

.recap-kind-tag.is-note {
  background: var(--wao-success-bg);
  color: var(--wao-success-strong);
  border: 1px solid var(--wao-success-line);
}

.recap-kind-tag.is-doc {
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  border: 1px solid var(--wao-primary-line);
}

.recap-pr-chip {
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  border: 1px solid var(--wao-primary-line);
}

.recap-expand-btn {
  align-self: flex-start;
  padding: 3px 10px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font: inherit;
  font-size: var(--wao-font-caption);
  cursor: pointer;
}

.recap-expand-btn:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
  border-color: var(--wao-line-strong);
}

.recap-weread-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
}

.recap-action-box {
  padding-top: 8px;
  border-top: 1px solid var(--wao-divider);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.recap-action-label {
  font-size: var(--wao-font-caption);
  font-weight: 600;
  color: var(--wao-text-2);
}

.recap-action-list {
  margin: 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text);
  line-height: 1.5;
}

.recap-muted-copy {
  margin: 0;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  line-height: 1.5;
}

.recap-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 10px;
  padding: 40px 20px;
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-sub);
  border: 1px solid var(--wao-line);
}

.recap-empty-icon {
  width: 44px;
  height: 44px;
  border-radius: var(--wao-radius-card);
  display: grid;
  place-items: center;
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line);
  color: var(--wao-text-2);
  font-size: var(--wao-font-title);
}

.recap-empty-title {
  margin: 0;
  font-size: var(--wao-font-body);
  font-weight: 600;
  color: var(--wao-text);
}

.recap-empty-desc {
  margin: 0;
  max-width: 400px;
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
  line-height: 1.6;
}

.recap-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
}

.recap-footer-secondary {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.recap-footer.is-empty .recap-footer-secondary :deep(.wao-button) {
  background: var(--wao-bg-card);
  border-color: var(--wao-line-control);
  color: var(--wao-text-2);
}

.recap-footer.is-empty .recap-footer-secondary :deep(.wao-button:hover:not(:disabled)),
.recap-footer.is-empty .recap-footer-secondary :deep(.wao-button:focus-visible:not(:disabled)) {
  background: var(--wao-bg-hover);
  border-color: var(--wao-line-control);
  color: var(--wao-text);
}

@media (max-width: 650px) {
  .recap-toolbar {
    padding: 12px var(--wao-space-2);
  }

  .recap-body {
    padding: 14px var(--wao-space-2) 16px;
  }

  .recap-item-text {
    white-space: normal;
    overflow-wrap: anywhere;
  }

  .recap-footer {
    flex-direction: column-reverse;
    align-items: stretch;
  }

  .recap-footer-secondary {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
