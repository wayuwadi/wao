<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import {
  BRAND_LOGO_URL,
  SHOWCASE_EXTRA_MM_LEAVES,
  SHOWCASE_INITIAL_MM_LEAVES,
  SHOWCASE_INITIAL_TODOS,
  SHOWCASE_SCENES,
  type ShowcaseSceneId,
  type ShowcaseTodoItem,
} from '@/data/introLanding'

interface MindmapTrunkPath {
  id: number
  cls: string
  d: string
  endX: number
  endY: number
}

const activeIndex = ref(0)
const tabRefs = ref<HTMLButtonElement[]>([])
const tabsScrollRef = ref<HTMLDivElement | null>(null)
const tabsFadeLeft = ref(false)
const tabsFadeRight = ref(false)

const mmStageRef = ref<HTMLDivElement | null>(null)
const mmRootRef = ref<HTMLDivElement | null>(null)
const mmNodeRefs = ref<Array<HTMLDivElement | null>>([null, null, null])
const mmTrunk = reactive<{ width: number; height: number; paths: MindmapTrunkPath[] }>({
  width: 720,
  height: 240,
  paths: [
    { id: 0, cls: 'mm-curve-c1', d: 'M160 120 C190 120, 196 42, 224 42', endX: 224, endY: 42 },
    { id: 1, cls: 'mm-curve-c2', d: 'M160 120 C190 120, 196 132, 224 132', endX: 224, endY: 132 },
    { id: 2, cls: 'mm-curve-c3', d: 'M160 120 C190 120, 196 206, 224 206', endX: 224, endY: 206 },
  ],
})

const LOOKUP_HISTORY_CHIPS = [
  { word: 'announcement', note: '公告 · 已沉淀', drillable: true },
  { word: 'rollback plan', note: '回滚方案', drillable: false },
  { word: 'calm cadence', note: '克制节奏', drillable: false },
] as const

const state = reactive({
  todos: SHOWCASE_INITIAL_TODOS.map((item) => ({ ...item })) as ShowcaseTodoItem[],
  rhythmMode: 'ready' as 'ready' | 'meditation',
  pipMinimized: false,
  pipPinned: false,
  copyNotice: '' as '' | 'plain' | 'markdown',
  mmCollapsed: false,
  mmLeaves: [...SHOWCASE_INITIAL_MM_LEAVES],
  mmAddedCount: 0,
  mmBranch2Collapsed: false,
  mmBranch2Leaves: ['去灰框三级无框导图', '⌘⇧C 复制高清 @2x PNG'],
  lookupDrilled: false,
  wereadNotice: '',
  syncCount: 0,
  phoneTitle: '等待桌面端实时操作…',
  phoneBody: '在左侧 Mac 窗点击同步按钮，右侧 iPhone 200ms 内实时亮起',
  phoneFlashing: false,
})

const feedbackText = ref('')
let feedbackTimer: ReturnType<typeof setTimeout> | null = null
let flashTimer: ReturnType<typeof setTimeout> | null = null
let flashRaf = 0
let mmCurveRaf = 0
let mmResizeObserver: ResizeObserver | null = null

const currentScene = computed(() => SHOWCASE_SCENES[activeIndex.value] ?? SHOWCASE_SCENES[0]!)
const activeSceneId = computed<ShowcaseSceneId>(() => currentScene.value.id)
const hasPhoneOverlay = computed(() => activeSceneId.value === 'cross-device')
const completedTodoCount = computed(() => state.todos.filter((item) => item.done).length)

function setTabRef(el: unknown, index: number) {
  if (el instanceof HTMLButtonElement) {
    tabRefs.value[index] = el
  }
}

function setMmNodeRef(el: unknown, index: number) {
  mmNodeRefs.value[index] = el instanceof HTMLDivElement ? el : null
}

function syncTabsFade() {
  const el = tabsScrollRef.value
  if (!el) return
  const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth)
  if (maxScroll <= 4) {
    tabsFadeLeft.value = false
    tabsFadeRight.value = false
    return
  }
  tabsFadeLeft.value = el.scrollLeft > 4
  tabsFadeRight.value = el.scrollLeft < maxScroll - 4
}

function updateMindmapCurves() {
  const stage = mmStageRef.value
  const root = mmRootRef.value
  if (!stage || !root) return

  const stageRect = stage.getBoundingClientRect()
  const rootRect = root.getBoundingClientRect()
  if (stageRect.width <= 0 || stageRect.height <= 0 || rootRect.width <= 0) return

  const sx = Number((rootRect.right - stageRect.left).toFixed(2))
  const sy = Number((rootRect.top - stageRect.top + rootRect.height / 2).toFixed(2))
  const classes = ['mm-curve-c1', 'mm-curve-c2', 'mm-curve-c3']
  const nextPaths: MindmapTrunkPath[] = []

  for (let i = 0; i < 3; i++) {
    const node = mmNodeRefs.value[i]
    if (!node) continue
    const nodeRect = node.getBoundingClientRect()
    if (nodeRect.width <= 0 || nodeRect.height <= 0) continue

    const innerCtrl = node.querySelector<HTMLElement>('.mm-ctrl-in')
    const ctrlRect = innerCtrl?.getBoundingClientRect()
    const ex = Number(
      (ctrlRect && ctrlRect.width > 0
        ? ctrlRect.left - stageRect.left - 3
        : nodeRect.left - stageRect.left - 2
      ).toFixed(2),
    )
    const ey = Number((nodeRect.top - stageRect.top + nodeRect.height / 2).toFixed(2))
    const dx = Math.max(16, ex - sx)
    const cp1x = Number((sx + dx * 0.48).toFixed(2))
    const cp2x = Number((ex - dx * 0.45).toFixed(2))

    nextPaths.push({
      id: i,
      cls: classes[i] ?? 'mm-curve-c1',
      d: `M${sx} ${sy} C${cp1x} ${sy}, ${cp2x} ${ey}, ${ex} ${ey}`,
      endX: ex,
      endY: ey,
    })
  }

  if (nextPaths.length > 0) {
    mmTrunk.width = Math.max(1, Math.round(stageRect.width))
    mmTrunk.height = Math.max(1, Math.round(stageRect.height))
    mmTrunk.paths = nextPaths
  }
}

function scheduleMindmapCurveUpdate() {
  nextTick(() => {
    if (mmCurveRaf) cancelAnimationFrame(mmCurveRaf)
    mmCurveRaf = requestAnimationFrame(() => {
      mmCurveRaf = 0
      updateMindmapCurves()
    })
  })
}

function showFeedback(message: string) {
  feedbackText.value = message
  if (feedbackTimer) clearTimeout(feedbackTimer)
  feedbackTimer = setTimeout(() => {
    feedbackText.value = ''
    feedbackTimer = null
  }, 2400)
}

function selectScene(index: number) {
  const clamped = ((index % SHOWCASE_SCENES.length) + SHOWCASE_SCENES.length) % SHOWCASE_SCENES.length
  activeIndex.value = clamped
  const btn = tabRefs.value[clamped]
  if (btn && typeof btn.scrollIntoView === 'function') {
    btn.scrollIntoView({ behavior: 'auto', inline: 'center', block: 'nearest' })
  }
  nextTick(syncTabsFade)
}

function onTabKeydown(event: KeyboardEvent, index: number) {
  if (event.key === 'ArrowRight') {
    event.preventDefault()
    event.stopPropagation()
    const next = (index + 1) % SHOWCASE_SCENES.length
    selectScene(next)
    tabRefs.value[next]?.focus()
  } else if (event.key === 'ArrowLeft') {
    event.preventDefault()
    event.stopPropagation()
    const prev = (index - 1 + SHOWCASE_SCENES.length) % SHOWCASE_SCENES.length
    selectScene(prev)
    tabRefs.value[prev]?.focus()
  } else if (event.key === 'Home') {
    event.preventDefault()
    event.stopPropagation()
    selectScene(0)
    tabRefs.value[0]?.focus()
  } else if (event.key === 'End') {
    event.preventDefault()
    event.stopPropagation()
    const last = SHOWCASE_SCENES.length - 1
    selectScene(last)
    tabRefs.value[last]?.focus()
  }
}

// Scene 01 interactions
function toggleTodo(id: number) {
  const target = state.todos.find((item) => item.id === id)
  if (!target) return
  target.done = !target.done
  showFeedback(
    target.done
      ? `已完成「${target.text.slice(0, 10)}…」· 进度 ${completedTodoCount.value}/${state.todos.length}`
      : `已恢复待办 · 进度 ${completedTodoCount.value}/${state.todos.length}`,
  )
}

function setRhythmMode(mode: 'ready' | 'meditation') {
  state.rhythmMode = mode
  showFeedback(
    mode === 'ready'
      ? '节奏状态切换为「● 已就位」'
      : '节奏状态切换为「🍃 5 分钟闭眼冥想 · 04:32」',
  )
}

// Scene 02 interactions
function copyChatSample(mode: 'plain' | 'markdown') {
  state.copyNotice = mode
  showFeedback(
    mode === 'plain' ? '已复制干净纯文本（零 Markdown 符号）' : '已复制 Markdown 原文（保留标题与代码）',
  )
}

function togglePipMinimize() {
  state.pipMinimized = !state.pipMinimized
  showFeedback(
    state.pipMinimized ? '已坍缩为 1 行隐私微胶囊 · 藏画面不断流' : '已展开伴随视频浮窗',
  )
}

function togglePipPin() {
  state.pipPinned = !state.pipPinned
  showFeedback(
    state.pipPinned ? '已钉住：切去其他应用仍保持悬浮' : '已切回默认：仅 WAO 内显示',
  )
}

// Scene 03 interactions
function toggleMindmapCollapse() {
  state.mmCollapsed = !state.mmCollapsed
  showFeedback(
    state.mmCollapsed
      ? `已折叠分支 · 外侧显示计数徽章「${state.mmLeaves.length}」`
      : '已展开「核心交付主线」分支',
  )
}

function addMindmapLeaf() {
  if (state.mmCollapsed) {
    state.mmCollapsed = false
    showFeedback('已展开「核心交付主线」分支')
    return
  }
  const nextLabel =
    SHOWCASE_EXTRA_MM_LEAVES[state.mmAddedCount % SHOWCASE_EXTRA_MM_LEAVES.length] ??
    `新灵感节点 #${state.mmAddedCount + 1}`
  state.mmAddedCount += 1
  const label = state.mmLeaves.includes(nextLabel)
    ? `${nextLabel} #${state.mmAddedCount}`
    : nextLabel
  if (state.mmLeaves.length >= 4) {
    state.mmLeaves = [...state.mmLeaves.slice(1), label]
  } else {
    state.mmLeaves = [...state.mmLeaves, label]
  }
  showFeedback(`已无框生长子主题「${label}」`)
}

function handleMindmapOuterAction() {
  if (state.mmCollapsed) {
    toggleMindmapCollapse()
  } else {
    addMindmapLeaf()
  }
}

function toggleMindmapBranch2Collapse() {
  state.mmBranch2Collapsed = !state.mmBranch2Collapsed
  showFeedback(
    state.mmBranch2Collapsed
      ? `已折叠「体验减噪打磨」· 外侧计数徽章「${state.mmBranch2Leaves.length}」`
      : '已展开「体验减噪打磨」分支',
  )
}

// Scene 04 interactions
function drillLookupWord() {
  state.lookupDrilled = true
  showFeedback('已 0ms 下钻单词「announcement」释义')
}

function returnLookupPhrase() {
  state.lookupDrilled = false
  showFeedback('已 0ms 返回短语「See announcement」')
}

function shareWeReadQuote() {
  state.wereadNotice = '✓ 金句卡已分享进林舟私聊（私密书严格隐藏）'
  showFeedback('已生成微信读书金句分享卡')
}

function saveWeReadToKb() {
  state.wereadNotice = '✓ 已归档至「云帆协作 · 阅读沉淀」知识库'
  showFeedback('已收入知识库书摘')
}

function handleHistoryChipClick(word: string, drillable: boolean) {
  if (drillable) {
    drillLookupWord()
  } else {
    showFeedback(`已快速回看历史查词「${word}」`)
  }
}

// Scene 05 interactions
function syncToIphone(kind: 'quote' | 'orca-done' | 'todo') {
  state.syncCount += 1
  if (kind === 'quote') {
    state.phoneTitle = `📖 新读书金句卡 · 刚刚 (#${state.syncCount})`
    state.phoneBody = '“把复杂留给系统，把安静留给用户。”'
    showFeedback('已推送读书金句至右侧 iPhone（<200ms 同步）')
  } else if (kind === 'orca-done') {
    state.phoneTitle = `⚡ Orca Done 回执 · 刚刚 (#${state.syncCount})`
    state.phoneBody = '云帆协作 Q4 发布复盘清单已自动核验完成'
    showFeedback('已同步 Orca Done 回执至右侧 iPhone（<200ms 同步）')
  } else {
    state.phoneTitle = `✓ 桌面端实时同步 · 刚刚 (#${state.syncCount})`
    state.phoneBody = '待办「核对 Q4 回滚方案」状态已双向更新'
    showFeedback('已触发跨端状态同步（<200ms 可见）')
  }
  state.phoneFlashing = false
  if (flashRaf) {
    cancelAnimationFrame(flashRaf)
    flashRaf = 0
  }
  if (flashTimer) clearTimeout(flashTimer)
  flashRaf = requestAnimationFrame(() => {
    flashRaf = 0
    state.phoneFlashing = true
    flashTimer = setTimeout(() => {
      state.phoneFlashing = false
      flashTimer = null
    }, 900)
  })
}

watch(
  () => [
    activeSceneId.value,
    state.mmCollapsed,
    state.mmLeaves.length,
    state.mmBranch2Collapsed,
  ],
  () => {
    if (activeSceneId.value === 'mindmap') {
      scheduleMindmapCurveUpdate()
    }
  },
)

watch(mmStageRef, (stageEl) => {
  if (mmResizeObserver) {
    mmResizeObserver.disconnect()
    mmResizeObserver = null
  }
  if (stageEl && typeof ResizeObserver !== 'undefined') {
    mmResizeObserver = new ResizeObserver(() => updateMindmapCurves())
    mmResizeObserver.observe(stageEl)
  }
  if (stageEl) {
    scheduleMindmapCurveUpdate()
  }
})

function onWindowResize() {
  syncTabsFade()
  if (activeSceneId.value === 'mindmap') {
    scheduleMindmapCurveUpdate()
  }
}

onMounted(() => {
  syncTabsFade()
  window.addEventListener('resize', onWindowResize, { passive: true })
  if (activeSceneId.value === 'mindmap') {
    scheduleMindmapCurveUpdate()
  }
})

onBeforeUnmount(() => {
  if (feedbackTimer) clearTimeout(feedbackTimer)
  if (flashRaf) {
    cancelAnimationFrame(flashRaf)
    flashRaf = 0
  }
  if (flashTimer) clearTimeout(flashTimer)
  if (mmCurveRaf) cancelAnimationFrame(mmCurveRaf)
  if (mmResizeObserver) {
    mmResizeObserver.disconnect()
    mmResizeObserver = null
  }
  window.removeEventListener('resize', onWindowResize)
})
</script>

<template>
  <div class="showcase-root" data-testid="intro-live-showcase">
    <!-- Top Centered Pill Segmented Tab Bar -->
    <div
      ref="tabsScrollRef"
      class="showcase-tabs-scroll"
      :class="{
        'fade-left': tabsFadeLeft && !tabsFadeRight,
        'fade-right': !tabsFadeLeft && tabsFadeRight,
        'fade-both': tabsFadeLeft && tabsFadeRight,
      }"
      data-scroll-exempt="true"
      data-testid="showcase-tabs-scroll"
      @scroll.passive="syncTabsFade"
    >
      <div
        class="showcase-tabs-bar"
        role="tablist"
        aria-label="WAO 实景演播台 5 场景切换"
        data-testid="showcase-tablist"
      >
        <button
          v-for="(scene, idx) in SHOWCASE_SCENES"
          :key="scene.id"
          :ref="(el) => setTabRef(el, idx)"
          type="button"
          role="tab"
          class="showcase-tab-pill"
          :class="{ active: activeIndex === idx }"
          :aria-selected="activeIndex === idx"
          :tabindex="activeIndex === idx ? 0 : -1"
          :data-testid="`showcase-tab-${scene.id}`"
          @click="selectScene(idx)"
          @keydown="onTabKeydown($event, idx)"
        >
          {{ scene.tabLabel }}
        </button>
      </div>
    </div>

    <!-- 1-Line Pilot Hint -->
    <div class="showcase-pilot-hint" data-testid="showcase-pilot-hint">
      <span class="pilot-dot" aria-hidden="true" />
      <span>{{ currentScene.pilotTip }}</span>
    </div>

    <!-- Fixed-Height macOS Window + Slide-Out iPhone Overlay -->
    <div
      class="stage-shell"
      :class="{ 'has-phone': hasPhoneOverlay }"
      data-testid="showcase-stage-shell"
    >
      <div class="mac-window" data-testid="showcase-mac-window">
        <!-- macOS Traffic Lights Titlebar -->
        <div class="mac-titlebar">
          <div class="mac-traffic" aria-hidden="true">
            <span class="tl-dot tl-red" />
            <span class="tl-dot tl-yellow" />
            <span class="tl-dot tl-green" />
          </div>
          <div class="mac-url wao-mono" data-testid="showcase-mac-url">
            {{ currentScene.macUrl }}
          </div>
          <div class="mac-meta wao-mono">100% 脱敏示例</div>
        </div>

        <div class="mac-body">
          <!-- Left Narrow WAO Navigation Rail -->
          <aside class="app-rail" aria-label="WAO 窄导航栏">
            <div class="rail-brand" aria-hidden="true">
              <img :src="BRAND_LOGO_URL" alt="" class="rail-brand-img" width="20" height="20" />
            </div>

            <button
              v-for="(scene, idx) in SHOWCASE_SCENES"
              :key="scene.id"
              type="button"
              class="rail-btn"
              :class="{ active: activeIndex === idx }"
              :title="scene.railTitle"
              :aria-label="scene.railTitle"
              :data-testid="`showcase-rail-${scene.id}`"
              @click="selectScene(idx)"
            >
              <svg v-if="scene.id === 'cockpit'" class="rail-svg" viewBox="0 0 18 18" aria-hidden="true">
                <rect x="2.5" y="2.5" width="13" height="13" rx="3" fill="none" stroke="currentColor" stroke-width="1.4" />
                <path d="M6 9.2 8.2 11.4 12.2 6.8" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
              <svg v-else-if="scene.id === 'chat-pip'" class="rail-svg" viewBox="0 0 18 18" aria-hidden="true">
                <path d="M3 4.2h12a1.2 1.2 0 0 1 1.2 1.2v6.4A1.2 1.2 0 0 1 15 13H7.2L3.5 15.5V13H3a1.2 1.2 0 0 1-1.2-1.2V5.4A1.2 1.2 0 0 1 3 4.2Z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" />
              </svg>
              <svg v-else-if="scene.id === 'mindmap'" class="rail-svg" viewBox="0 0 18 18" aria-hidden="true">
                <rect x="2" y="7" width="4.4" height="4" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.4" />
                <rect x="11.6" y="3" width="4.4" height="3.6" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.4" />
                <rect x="11.6" y="11.4" width="4.4" height="3.6" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.4" />
                <path d="M6.4 9C9 9 9 4.8 11.6 4.8M6.4 9C9 9 9 13.2 11.6 13.2" fill="none" stroke="currentColor" stroke-width="1.35" />
              </svg>
              <svg v-else-if="scene.id === 'lookup-weread'" class="rail-svg" viewBox="0 0 18 18" aria-hidden="true">
                <path d="M2.5 3.8h4.8c1.1 0 1.7.5 1.7 1.4v9c-.6-.5-1.4-.7-2.4-.7H2.5V3.8Zm13 0h-4.8c-1.1 0-1.7.5-1.7 1.4v9c.6-.5 1.4-.7 2.4-.7h4.1V3.8Z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" />
              </svg>
              <svg v-else class="rail-svg" viewBox="0 0 18 18" aria-hidden="true">
                <rect x="5" y="2.2" width="8" height="13.6" rx="2" fill="none" stroke="currentColor" stroke-width="1.4" />
                <path d="M8 13.2h2" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
              </svg>
            </button>
          </aside>

          <!-- Main Scene Workspace -->
          <div class="workspace" role="tabpanel" :data-active-scene="activeSceneId">
            <!-- SCENE 01: Cockpit & Todos -->
            <div v-if="activeSceneId === 'cockpit'" class="scene-split" data-testid="scene-cockpit">
              <div class="pane">
                <div class="pane-head">
                  <div class="pane-title">
                    <span>今日焦点待办</span>
                    <span class="scene-badge" data-testid="cockpit-todo-count">
                      {{ completedTodoCount }}/{{ state.todos.length }} 已完成
                    </span>
                  </div>
                  <span class="pane-meta">双向溯源原消息</span>
                </div>

                <div class="todo-stack">
                  <button
                    v-for="todo in state.todos"
                    :key="todo.id"
                    type="button"
                    class="todo-row"
                    :class="{ done: todo.done }"
                    :aria-pressed="todo.done"
                    :data-testid="`cockpit-todo-${todo.id}`"
                    @click="toggleTodo(todo.id)"
                  >
                    <span class="todo-box" aria-hidden="true">{{ todo.done ? '✓' : '' }}</span>
                    <span class="todo-content">
                      <span class="todo-title">{{ todo.text }}</span>
                      <span class="todo-sub">
                        <span class="source-capsule">↩ {{ todo.source }}</span>
                        <span class="todo-hint">点击勾选试玩</span>
                      </span>
                    </span>
                  </button>
                </div>
              </div>

              <div class="pane pane-right">
                <div class="pane-head">
                  <div class="pane-title">晨间节奏与顶栏聚合</div>
                  <span
                    class="scene-badge"
                    :class="state.rhythmMode === 'ready' ? 'scene-badge-green' : 'scene-badge-amber'"
                    data-testid="cockpit-rhythm-badge"
                  >
                    {{ state.rhythmMode === 'ready' ? '● 已就位' : '🍃 冥想 04:32' }}
                  </span>
                </div>

                <div class="work-card">
                  <div class="work-card-head">
                    <span class="work-card-title">低侵入晨间轻胶囊</span>
                    <span class="capsule-tag wao-mono">12s 自动退隐</span>
                  </div>
                  <p class="work-card-desc">
                    上午开工温和浮现今日重点，12 秒自然收敛为侧栏微呼吸点，绝不弹窗抢焦。
                  </p>
                  <div class="btn-row">
                    <button
                      type="button"
                      class="mini-btn"
                      :class="{ active: state.rhythmMode === 'ready' }"
                      data-testid="cockpit-rhythm-ready"
                      @click="setRhythmMode('ready')"
                    >
                      ● 已就位
                    </button>
                    <button
                      type="button"
                      class="mini-btn"
                      :class="{ active: state.rhythmMode === 'meditation' }"
                      data-testid="cockpit-rhythm-meditation"
                      @click="setRhythmMode('meditation')"
                    >
                      🍃 5 分钟闭眼冥想
                    </button>
                  </div>
                </div>

                <div class="work-card">
                  <div class="work-card-title">今日时间锚点 · 云帆协作</div>
                  <div class="anchor-list">
                    <div class="anchor-row">
                      <span class="anchor-time wao-mono">10:00</span>
                      <span class="anchor-text">云帆协作迭代评审（已同步日历）</span>
                    </div>
                    <div class="anchor-row">
                      <span class="anchor-time wao-mono">15:30</span>
                      <span class="anchor-text">Q4 发布复盘文档与验收定稿</span>
                    </div>
                    <div class="anchor-row">
                      <span class="anchor-time wao-mono">19:30</span>
                      <span class="anchor-text">下班底线轻暮区 · 自动柔和护眼</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <!-- SCENE 02: DM Digital Twin & Companion Video PiP -->
            <div v-else-if="activeSceneId === 'chat-pip'" class="chat-scene" data-testid="scene-chat-pip">
              <div class="chat-topbar">
                <div class="chat-peer">
                  <span class="peer-avatar" aria-hidden="true">舟</span>
                  <span class="peer-name">林舟</span>
                  <span class="peer-presence">● 电脑活跃</span>
                </div>
                <div class="chat-topbar-right" aria-label="1 节奏加 1 摄像头极简顶栏">
                  <span class="scene-badge scene-badge-green">● 已就位 ⌄</span>
                  <button
                    type="button"
                    class="cam-pill-btn"
                    :aria-pressed="!state.pipMinimized"
                    data-testid="chat-cam-toggle"
                    @click="togglePipMinimize"
                  >
                    📹 伴随中
                  </button>
                </div>
              </div>

              <div class="chat-body">
                <div class="chat-messages">
                  <div class="msg-block">
                    <div class="msg-sender">林舟 · 09:42</div>
                    <div class="msg-bubble">
                      <div class="md-h">Q4 发布复盘核对要点</div>
                      <p class="md-p">
                        今天把 <code class="md-code">/intro</code> 实景演播台跑一遍，确保暗黑、浅色与赛博都干净利落。
                      </p>
                      <div class="copy-bar">
                        <button
                          type="button"
                          class="copy-btn"
                          :class="{ active: state.copyNotice === 'plain' }"
                          data-testid="chat-copy-plain"
                          @click="copyChatSample('plain')"
                        >
                          {{ state.copyNotice === 'plain' ? '✓ 已复制纯文本' : '复制纯文本' }}
                        </button>
                        <button
                          type="button"
                          class="copy-btn"
                          :class="{ active: state.copyNotice === 'markdown' }"
                          data-testid="chat-copy-md"
                          @click="copyChatSample('markdown')"
                        >
                          {{ state.copyNotice === 'markdown' ? '✓ 已复制 Markdown' : '复制 Markdown 原文' }}
                        </button>
                      </div>
                    </div>
                  </div>

                  <div class="msg-block msg-me">
                    <div class="msg-sender">陈禾（我）· 09:44</div>
                    <div class="msg-bubble msg-bubble-me">
                      <span class="mention-tag">@数字分身</span> 帮我把这份云帆协作 Q4 发布复盘整理成 3 条待办并归档到知识库。
                    </div>
                    <span class="orca-receipt" data-testid="chat-orca-receipt">
                      ⚡ Orca Done · 任务已完成（已同步 iPhone）
                    </span>
                  </div>
                </div>

                <!-- FaceTime-grade Companion Video PiP -->
                <div
                  class="pip-float"
                  :class="{ minimized: state.pipMinimized }"
                  data-testid="chat-pip-float"
                >
                  <div class="pip-top">
                    <span class="pip-title-wrap">
                      <span class="pip-live-dot" aria-hidden="true" />
                      <span class="pip-status-text" data-testid="chat-pip-status">
                        {{
                          state.pipMinimized
                            ? '林舟 · 伴随中（画面已藏）'
                            : state.pipPinned
                              ? '林舟 · 跨应用悬浮'
                              : '林舟 · 仅 WAO 内显示'
                        }}
                      </span>
                    </span>
                    <div class="pip-actions">
                      <button
                        v-if="!state.pipMinimized"
                        type="button"
                        class="pip-btn"
                        :class="{ pinned: state.pipPinned }"
                        :aria-pressed="state.pipPinned"
                        aria-label="切换跨应用悬浮"
                        data-testid="chat-pip-pin"
                        @click="togglePipPin"
                      >
                        📌
                      </button>
                      <button
                        type="button"
                        class="pip-btn"
                        :aria-label="state.pipMinimized ? '展开伴随视频' : '坍缩为 1 行隐私微胶囊'"
                        data-testid="chat-pip-min"
                        @click="togglePipMinimize"
                      >
                        {{ state.pipMinimized ? '⤢' : '−' }}
                      </button>
                    </div>
                  </div>

                  <div v-show="!state.pipMinimized" class="pip-video" data-testid="chat-pip-video">
                    <div class="pip-avatar" aria-hidden="true">舟</div>
                    <div class="pip-video-note">主动伴随摄像头 · 默认静音防打扰</div>
                    <div class="pip-dock" aria-hidden="true">
                      <span class="pip-dock-ic">🎙</span>
                      <span class="pip-dock-ic">📹</span>
                      <span class="pip-dock-ic">↩</span>
                      <span class="pip-dock-ic">⤢</span>
                      <span class="pip-dock-ic pip-dock-hang">✕</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <!-- SCENE 03: Xmind Frameless Symbiotic Mindmap -->
            <div v-else-if="activeSceneId === 'mindmap'" class="pane pane-full" data-testid="scene-mindmap">
              <div class="pane-head">
                <div class="pane-title">
                  <span>画板 · Xmind 级无框共生导图</span>
                  <span class="scene-badge">内侧 − 折叠 / 外侧 + 新增</span>
                </div>
                <span class="pane-meta wao-mono">6 色彩虹曲线 · Tab / Enter</span>
              </div>

              <div class="mm-canvas" data-testid="mm-canvas">
                <div ref="mmStageRef" class="mm-stage" data-testid="mm-stage">
                  <!-- Dynamic DOM-measured Rainbow SVG Bezier Curves -->
                  <svg
                    class="mm-trunk-svg"
                    :viewBox="`0 0 ${mmTrunk.width} ${mmTrunk.height}`"
                    preserveAspectRatio="none"
                    aria-hidden="true"
                    data-testid="mm-trunk-svg"
                  >
                    <path
                      v-for="curve in mmTrunk.paths"
                      :key="curve.id"
                      class="mm-curve"
                      :class="curve.cls"
                      :d="curve.d"
                      :data-curve-branch="curve.id"
                      :data-end-x="curve.endX"
                      :data-end-y="curve.endY"
                    />
                  </svg>

                  <!-- Root Topic -->
                  <div class="mm-root-col">
                    <div ref="mmRootRef" class="mm-root">云帆协作 Q4 复盘</div>
                  </div>

                  <!-- 3 Rainbow Branches -->
                  <div class="mm-branches">
                    <!-- Interactive Primary Branch 1 -->
                    <div class="mm-branch mm-branch-c1">
                      <div :ref="(el) => setMmNodeRef(el, 0)" class="mm-node mm-node-c1" data-testid="mm-node-0">
                        <button
                          type="button"
                          class="mm-ctrl mm-ctrl-in"
                          :aria-label="state.mmCollapsed ? '展开核心交付主线' : '折叠核心交付主线'"
                          data-testid="mm-collapse-btn"
                          @click="toggleMindmapCollapse"
                        >
                          {{ state.mmCollapsed ? '+' : '−' }}
                        </button>
                        <span class="mm-node-label">核心交付主线</span>
                        <button
                          type="button"
                          class="mm-ctrl mm-ctrl-out"
                          :class="{ 'is-count': state.mmCollapsed }"
                          :aria-label="state.mmCollapsed ? '展开已折叠子主题' : '新增一条子主题'"
                          data-testid="mm-add-btn"
                          @click="handleMindmapOuterAction"
                        >
                          {{ state.mmCollapsed ? state.mmLeaves.length : '+' }}
                        </button>
                      </div>

                      <div v-if="!state.mmCollapsed" class="mm-leaf-group" data-testid="mm-leaves-list">
                        <div
                          v-for="(leaf, leafIdx) in state.mmLeaves"
                          :key="`${leaf}-${leafIdx}`"
                          class="mm-leaf-item"
                          :class="leafIdx % 2 === 0 ? 'leaf-c1' : 'leaf-c6'"
                        >
                          <span class="mm-leaf-stem" aria-hidden="true" />
                          <span class="mm-leaf-text">{{ leaf }}</span>
                        </div>
                      </div>
                      <span v-else class="mm-collapsed-note" data-testid="mm-collapsed-note">
                        已折叠 {{ state.mmLeaves.length }} 项 · 点外侧数字展开
                      </span>
                    </div>

                    <!-- Primary Branch 2 -->
                    <div class="mm-branch mm-branch-c2">
                      <div :ref="(el) => setMmNodeRef(el, 1)" class="mm-node mm-node-c2" data-testid="mm-node-1">
                        <button
                          type="button"
                          class="mm-ctrl mm-ctrl-in mm-ctrl-c2"
                          :aria-label="state.mmBranch2Collapsed ? '展开体验减噪打磨' : '折叠体验减噪打磨'"
                          data-testid="mm-branch2-collapse-btn"
                          @click="toggleMindmapBranch2Collapse"
                        >
                          {{ state.mmBranch2Collapsed ? '+' : '−' }}
                        </button>
                        <span class="mm-node-label">体验减噪打磨</span>
                        <button
                          v-if="state.mmBranch2Collapsed"
                          type="button"
                          class="mm-ctrl mm-ctrl-out mm-ctrl-c2 is-count"
                          aria-label="展开体验减噪打磨已折叠子主题"
                          data-testid="mm-branch2-count-btn"
                          @click="toggleMindmapBranch2Collapse"
                        >
                          {{ state.mmBranch2Leaves.length }}
                        </button>
                      </div>
                      <div v-if="!state.mmBranch2Collapsed" class="mm-leaf-group">
                        <div class="mm-leaf-item leaf-c2">
                          <span class="mm-leaf-stem" aria-hidden="true" />
                          <span class="mm-leaf-text">{{ state.mmBranch2Leaves[0] }}</span>
                        </div>
                        <div class="mm-leaf-item leaf-c4">
                          <span class="mm-leaf-stem" aria-hidden="true" />
                          <span class="mm-leaf-text">{{ state.mmBranch2Leaves[1] }}</span>
                        </div>
                      </div>
                      <span v-else class="mm-collapsed-note" data-testid="mm-branch2-collapsed-note">
                        已折叠 {{ state.mmBranch2Leaves.length }} 项 · 点计数展开
                      </span>
                    </div>

                    <!-- Primary Branch 3 -->
                    <div class="mm-branch mm-branch-c3">
                      <div :ref="(el) => setMmNodeRef(el, 2)" class="mm-node mm-node-c3" data-testid="mm-node-2">
                        <span class="mm-node-label">多端接力与隐私</span>
                      </div>
                      <div class="mm-leaf-group">
                        <div class="mm-leaf-item leaf-c3">
                          <span class="mm-leaf-stem" aria-hidden="true" />
                          <span class="mm-leaf-text">Web · macOS · iOS 实时同步</span>
                        </div>
                        <div class="mm-leaf-item leaf-c5">
                          <span class="mm-leaf-stem" aria-hidden="true" />
                          <span class="mm-leaf-text">AES-256-GCM 密钥隔离</span>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <!-- SCENE 04: Phrase Drill-Down Lookup & WeRead Study -->
            <div v-else-if="activeSceneId === 'lookup-weread'" class="scene-split" data-testid="scene-lookup-weread">
              <div class="pane">
                <div class="pane-head">
                  <div class="pane-title">
                    <span>WAO 查词浮窗 · 短语单词下钻</span>
                    <span class="scene-badge">0ms 回退栈</span>
                  </div>
                </div>

                <div class="lookup-card" data-testid="lookup-card">
                  <div class="lookup-top">
                    <button
                      v-if="state.lookupDrilled"
                      type="button"
                      class="lookup-back-btn"
                      data-testid="lookup-back-btn"
                      @click="returnLookupPhrase"
                    >
                      ← See announcement
                    </button>
                    <span v-else class="lookup-brand">WAO · 快捷查词</span>
                    <span class="lookup-open-hint">↗ 主查词面板</span>
                  </div>

                  <div v-if="!state.lookupDrilled" class="lookup-body" data-testid="lookup-phrase-view">
                    <div class="phrase-tokens">
                      <button
                        type="button"
                        class="word-token"
                        @click="drillLookupWord"
                      >
                        See
                      </button>
                      <button
                        type="button"
                        class="word-token word-token-hot"
                        data-testid="lookup-word-announcement"
                        @click="drillLookupWord"
                      >
                        announcement
                      </button>
                    </div>
                    <p class="lookup-def">
                      <strong>短语释义：</strong>查看公告 / 详见发布通告。
                    </p>
                    <p class="lookup-tip">
                      点击上方「announcement」0ms 下钻单词释义，顶栏零增高一键回退。
                    </p>
                  </div>

                  <div v-else class="lookup-body" data-testid="lookup-word-view">
                    <div class="word-head">
                      <span class="word-title">announcement</span>
                      <span class="word-ipa wao-mono">/əˈnaʊnsmənt/</span>
                    </div>
                    <p class="lookup-def">
                      <strong>n.</strong> 公告；通告；正式声明。
                    </p>
                    <p class="lookup-example">
                      例句：Please review the Q4 release announcement with Lin Zhou.
                    </p>
                    <p class="lookup-ok">✓ 已从短语 0ms 无刷新下钻，点击左上角一键退回</p>
                  </div>
                </div>

                <div class="work-card lookup-history-card" data-testid="lookup-history-card">
                  <div class="work-card-head">
                    <span class="work-card-title">生词本与最近查词</span>
                    <span class="capsule-tag wao-mono">10 层回退栈</span>
                  </div>
                  <div class="history-chips">
                    <button
                      v-for="item in LOOKUP_HISTORY_CHIPS"
                      :key="item.word"
                      type="button"
                      class="history-chip"
                      :class="{ active: item.drillable && state.lookupDrilled }"
                      @click="handleHistoryChipClick(item.word, item.drillable)"
                    >
                      <span class="history-word wao-mono">{{ item.word }}</span>
                      <span class="history-note">{{ item.note }}</span>
                    </button>
                  </div>
                  <div class="book-meta">⌘⇧D 全局查词浮窗 · 查询记录自动归集个人生词本</div>
                </div>
              </div>

              <div class="pane pane-right">
                <div class="pane-head">
                  <div class="pane-title">微信读书书房 · 双向飞轮</div>
                  <span class="scene-badge scene-badge-green">已同步书架</span>
                </div>

                <div class="work-card">
                  <div class="work-card-head">
                    <span class="work-card-title">《简约至上：交互式设计四策略》</span>
                    <span class="capsule-tag wao-mono">68%</span>
                  </div>
                  <div class="reading-bar-track" aria-hidden="true">
                    <span class="reading-bar-fill reading-bar-68" />
                  </div>
                  <div class="book-meta">本周新增 6 条划线 · 陈禾书房</div>
                  <blockquote class="quote-box">
                    “简单的体验，是把复杂留给系统，把安静留给用户。”
                  </blockquote>
                  <div class="btn-row">
                    <button
                      type="button"
                      class="mini-btn active"
                      data-testid="weread-share-quote"
                      @click="shareWeReadQuote"
                    >
                      分享金句卡进私聊
                    </button>
                    <button
                      type="button"
                      class="mini-btn"
                      data-testid="weread-save-kb"
                      @click="saveWeReadToKb"
                    >
                      收入知识库
                    </button>
                  </div>
                  <div v-if="state.wereadNotice" class="inline-notice" data-testid="weread-notice">
                    {{ state.wereadNotice }}
                  </div>
                </div>

                <div class="work-card book-secondary-card" data-testid="weread-secondary-card">
                  <div class="work-card-head">
                    <span class="work-card-title">《设计心理学》· 在读划线</span>
                    <span class="capsule-tag wao-mono">42%</span>
                  </div>
                  <div class="reading-bar-track" aria-hidden="true">
                    <span class="reading-bar-fill reading-bar-42" />
                  </div>
                  <blockquote class="quote-box">
                    “好设计让复杂规则自然隐身于直觉交互背后。”
                  </blockquote>
                </div>
              </div>
            </div>

            <!-- SCENE 05: Multi-Device Seamless Sync (Run anywhere + iPhone Overlay) -->
            <div v-else class="pane pane-cross" data-testid="scene-cross-device">
              <div class="pane-head">
                <div class="pane-title">
                  <span>Mac 桌面端 × iOS 原生端实时联动</span>
                  <span class="scene-badge scene-badge-green">Run anywhere</span>
                </div>
              </div>

              <div class="work-card">
                <div class="work-card-title">桌面上派发，手机上毫秒级收结果</div>
                <p class="work-card-desc">
                  在 Mac 桌面端 @数字分身跑任务、沉淀 Q4 复盘纪要或分享微信读书金句，右侧叠层展示的 iPhone 原生 WAO 界面都会实时亮起新消息与回执。
                </p>
                <div class="btn-row">
                  <button
                    type="button"
                    class="mini-btn active"
                    data-testid="sync-quote-btn"
                    @click="syncToIphone('quote')"
                  >
                    📖 推送读书金句
                  </button>
                  <button
                    type="button"
                    class="mini-btn"
                    data-testid="sync-done-btn"
                    @click="syncToIphone('orca-done')"
                  >
                    ⚡ 同步 Orca Done 回执
                  </button>
                </div>
              </div>

              <div class="work-card">
                <div class="work-card-title">三端同源的克制原则</div>
                <ul class="platform-list">
                  <li><strong>macOS</strong>：全局查词、伴随视频原生浮窗、⌘⇧Y 录音直达</li>
                  <li><strong>Web</strong>：三主题工作台、块级文档与无框共生导图</li>
                  <li><strong>iOS</strong>：浅色纯净阅读流、单胶囊节奏面板与实时回执</li>
                </ul>
              </div>
            </div>

            <!-- Feedback Pill (inside workspace so visible during interaction & captures) -->
            <div
              v-if="feedbackText"
              class="workspace-feedback"
              :class="{ 'dock-shifted': hasPhoneOverlay }"
              role="status"
              aria-live="polite"
              data-testid="showcase-feedback"
            >
              {{ feedbackText }}
            </div>

            <!-- Bottom Floating Micro-Dock -->
            <div class="micro-dock" :class="{ 'dock-shifted': hasPhoneOverlay }" data-testid="showcase-micro-dock">
              <template v-if="activeSceneId === 'cockpit'">
                <button type="button" class="dock-chip accent" @click="toggleTodo(1)">
                  /todo 切换焦点待办
                </button>
                <button
                  type="button"
                  class="dock-chip"
                  @click="setRhythmMode(state.rhythmMode === 'ready' ? 'meditation' : 'ready')"
                >
                  {{ state.rhythmMode === 'ready' ? '🍃 切至闭眼冥想' : '● 切回已就位' }}
                </button>
                <span class="dock-kbd wao-mono">⌘K 直达</span>
              </template>

              <template v-else-if="activeSceneId === 'chat-pip'">
                <button type="button" class="dock-chip accent" data-testid="dock-pip-min" @click="togglePipMinimize">
                  {{ state.pipMinimized ? '展开伴随视频' : '坍缩 1 行隐私微胶囊' }}
                </button>
                <button type="button" class="dock-chip" data-testid="dock-pip-pin" @click="togglePipPin">
                  📌 {{ state.pipPinned ? '跨应用悬浮' : '仅 WAO 内显示' }}
                </button>
              </template>

              <template v-else-if="activeSceneId === 'mindmap'">
                <button type="button" class="dock-chip accent" data-testid="dock-mm-add" @click="addMindmapLeaf">
                  + 生长子主题
                </button>
                <button type="button" class="dock-chip" data-testid="dock-mm-fold" @click="toggleMindmapCollapse">
                  {{ state.mmCollapsed ? '展开分支' : '折叠分支' }}
                </button>
                <button type="button" class="dock-chip" @click="showFeedback('已将导图写入高清 @2x PNG 剪贴板')">
                  ⌘⇧C 导出 @2x
                </button>
              </template>

              <template v-else-if="activeSceneId === 'lookup-weread'">
                <button
                  type="button"
                  class="dock-chip accent"
                  data-testid="dock-lookup-toggle"
                  @click="state.lookupDrilled ? returnLookupPhrase() : drillLookupWord()"
                >
                  {{ state.lookupDrilled ? '← 0ms 返回短语' : '下钻 announcement' }}
                </button>
                <button type="button" class="dock-chip" @click="shareWeReadQuote">
                  📖 分享金句卡
                </button>
              </template>

              <template v-else>
                <button type="button" class="dock-chip accent" data-testid="dock-sync-btn" @click="syncToIphone('todo')">
                  触发跨端实时同步 →
                </button>
              </template>
            </div>
          </div>
        </div>
      </div>

      <!-- High-Fidelity Overlapping iPhone Frame (Light-Locked Native WAO iOS UI) -->
      <aside
        class="iphone-overlay"
        :aria-hidden="!hasPhoneOverlay"
        aria-label="WAO iOS 实机同步预览"
        data-testid="showcase-iphone-overlay"
      >
        <div class="iphone-screen">
          <div class="iphone-island-bar" aria-hidden="true">
            <span class="iphone-island" />
          </div>
          <div class="iphone-head">
            <span class="iphone-head-title">林舟 · 私聊</span>
            <span class="iphone-head-status">● 已就位</span>
          </div>
          <div class="iphone-body">
            <div class="ios-card">
              <div class="ios-card-meta">@数字分身 · 任务回执</div>
              <div class="ios-card-title">整理云帆协作 Q4 发布检查清单</div>
              <span class="ios-done-pill">⚡ Orca Done · 刚刚完成</span>
            </div>

            <div class="ios-card">
              <div class="ios-card-brand">📖 最近在读 · 微信读书</div>
              <div class="ios-card-desc">《简约至上》· 进度 68%</div>
            </div>

            <div
              class="ios-card ios-live-card"
              :class="{ 'is-flashing': state.phoneFlashing, 'is-synced': state.syncCount > 0 }"
              data-testid="iphone-live-slot"
            >
              <div class="ios-live-title">{{ state.phoneTitle }}</div>
              <div class="ios-live-body">{{ state.phoneBody }}</div>
            </div>
          </div>

          <div class="iphone-tabbar" aria-label="iOS 底部 5 标签栏">
            <span class="ios-tab active">消息</span>
            <span class="ios-tab">待办</span>
            <span class="ios-tab">知识库</span>
            <span class="ios-tab">日程</span>
            <span class="ios-tab">我的</span>
          </div>
        </div>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.showcase-root {
  margin-top: 22px;
  width: 100%;
  max-width: 1040px;
  display: flex;
  flex-direction: column;
  align-items: center;
}

/* Centered Pill Segmented Tab Bar */
.showcase-tabs-scroll {
  max-width: 100%;
  overflow-x: auto;
  scrollbar-width: none;
  padding: 2px 2px 4px;
}

.showcase-tabs-scroll.fade-right {
  -webkit-mask-image: var(--wao-intro-tabs-mask-right);
  mask-image: var(--wao-intro-tabs-mask-right);
}

.showcase-tabs-scroll.fade-left {
  -webkit-mask-image: var(--wao-intro-tabs-mask-left);
  mask-image: var(--wao-intro-tabs-mask-left);
}

.showcase-tabs-scroll.fade-both {
  -webkit-mask-image: var(--wao-intro-tabs-mask-both);
  mask-image: var(--wao-intro-tabs-mask-both);
}

.showcase-tabs-scroll::-webkit-scrollbar {
  display: none;
}

.showcase-tabs-bar {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 5px;
  border-radius: var(--wao-intro-radius-pill);
  background: var(--wao-intro-tab-track-bg);
  border: 1px solid var(--wao-intro-border-strong);
  backdrop-filter: blur(16px);
}

.showcase-tab-pill {
  position: relative;
  border: 1px solid transparent;
  background: transparent;
  color: var(--wao-intro-text-2);
  font-size: var(--wao-intro-text-xs);
  font-weight: 500;
  min-height: 34px;
  padding: 0 14px;
  border-radius: var(--wao-intro-radius-pill);
  cursor: pointer;
  white-space: nowrap;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition:
    background-color 0.2s ease,
    color 0.2s ease,
    border-color 0.2s ease,
    box-shadow 0.2s ease;
}

.showcase-tab-pill:hover {
  color: var(--wao-intro-text);
  background: var(--wao-intro-win-card-hover);
}

.showcase-tab-pill.active {
  background: var(--wao-intro-tab-active-bg);
  color: var(--wao-intro-tab-active-fg);
  border-color: var(--wao-intro-tab-active-border);
  box-shadow: var(--wao-intro-tab-active-shadow);
  font-weight: 600;
}

.showcase-tab-pill.active::after {
  content: '';
  position: absolute;
  left: 20%;
  right: 20%;
  bottom: 2px;
  height: 2px;
  border-radius: var(--wao-intro-radius-pill);
  background: var(--wao-intro-tab-active-line);
}

.showcase-pilot-hint {
  margin-top: 10px;
  font-size: var(--wao-intro-text-xs);
  color: var(--wao-intro-text-3);
  display: inline-flex;
  align-items: flex-start;
  justify-content: center;
  gap: 7px;
  text-align: center;
  line-height: 1.45;
  max-width: 100%;
}

.pilot-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--wao-intro-success);
  flex-shrink: 0;
  margin-top: 6px;
}

/* Fixed-Height Stage Shell (0.0px vertical jump across all 5 tabs) */
.stage-shell {
  margin-top: 16px;
  width: 100%;
  position: relative;
  text-align: left;
  transition: padding-right 0.34s cubic-bezier(0.22, 1, 0.36, 1);
}

.stage-shell.has-phone {
  padding-right: 112px;
}

.mac-window {
  width: 100%;
  height: 544px;
  border-radius: var(--wao-intro-radius-lg);
  background: var(--wao-intro-win-bg);
  border: 1px solid var(--wao-intro-border-strong);
  box-shadow: var(--wao-intro-shadow-window);
  overflow: hidden;
  display: flex;
  flex-direction: column;
  position: relative;
}

.mac-titlebar {
  height: 40px;
  padding: 0 14px;
  border-bottom: 1px solid var(--wao-intro-border);
  background: var(--wao-intro-win-side);
  display: grid;
  grid-template-columns: auto 1fr auto;
  align-items: center;
  gap: 12px;
  flex-shrink: 0;
}

.mac-traffic {
  display: inline-flex;
  align-items: center;
  gap: 7px;
}

.tl-dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  display: block;
}

.tl-red {
  background: var(--wao-intro-dot-close);
}

.tl-yellow {
  background: var(--wao-intro-dot-minimize);
}

.tl-green {
  background: var(--wao-intro-dot-zoom);
}

.mac-url {
  justify-self: center;
  font-size: var(--wao-intro-text-2xs);
  color: var(--wao-intro-text-2);
  padding: 3px 12px;
  border-radius: var(--wao-intro-radius-pill);
  background: var(--wao-intro-win-card);
  border: 1px solid var(--wao-intro-border);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
}

.mac-meta {
  font-size: var(--wao-intro-text-2xs);
  color: var(--wao-intro-text-3);
  white-space: nowrap;
}

.mac-body {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 60px minmax(0, 1fr);
}

/* Narrow WAO Navigation Rail */
.app-rail {
  background: var(--wao-intro-win-side);
  border-right: 1px solid var(--wao-intro-border);
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 14px 0;
  gap: 10px;
}

.rail-brand {
  width: 32px;
  height: 32px;
  border-radius: var(--wao-intro-radius-sm);
  background: var(--wao-intro-brand-soft);
  border: 1px solid var(--wao-intro-brand-line);
  display: grid;
  place-items: center;
  margin-bottom: 4px;
}

.rail-brand-img {
  width: 20px;
  height: 20px;
  display: block;
}

.rail-btn {
  width: 36px;
  height: 36px;
  border-radius: var(--wao-intro-radius-sm);
  border: 1px solid transparent;
  background: transparent;
  color: var(--wao-intro-text-3);
  display: grid;
  place-items: center;
  cursor: pointer;
  transition:
    background-color 0.18s ease,
    border-color 0.18s ease,
    color 0.18s ease;
}

.rail-btn:hover {
  color: var(--wao-intro-text);
  background: var(--wao-intro-win-card-hover);
}

.rail-btn.active {
  background: var(--wao-intro-brand-soft);
  color: var(--wao-intro-brand-text);
  border-color: var(--wao-intro-brand-line);
}

.rail-svg {
  width: 17px;
  height: 17px;
}

/* Workspace Panes */
.workspace {
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  position: relative;
  overflow: hidden;
}

.scene-split {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 1.18fr 0.96fr;
}

.pane {
  padding: 18px 20px 64px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}

.pane-right {
  border-left: 1px solid var(--wao-intro-border);
  background: var(--wao-intro-win-pane-right);
}

.pane-full {
  flex: 1;
  height: 100%;
  padding: 16px 20px 102px;
}

.pane-cross {
  flex: 1;
  height: 100%;
  padding-right: 160px;
}

.pane-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--wao-intro-border);
  flex-shrink: 0;
}

.pane-title {
  font-size: var(--wao-intro-text-base);
  font-weight: 700;
  color: var(--wao-intro-text);
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.pane-meta {
  font-size: var(--wao-intro-text-2xs);
  color: var(--wao-intro-text-3);
  white-space: nowrap;
}

.scene-badge {
  font-size: var(--wao-intro-text-2xs);
  padding: 2px 9px;
  border-radius: var(--wao-intro-radius-pill);
  background: var(--wao-intro-brand-soft);
  color: var(--wao-intro-brand-text);
  border: 1px solid var(--wao-intro-brand-line);
  font-weight: 600;
  white-space: nowrap;
}

.scene-badge-green {
  background: var(--wao-intro-success-soft);
  color: var(--wao-intro-success);
  border-color: var(--wao-intro-success-line);
}

.scene-badge-amber {
  background: var(--wao-intro-amber-soft);
  color: var(--wao-intro-amber);
  border-color: var(--wao-intro-amber-line);
}

/* Scene 01: Todos & Rhythm */
.todo-stack {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.todo-row {
  width: 100%;
  text-align: left;
  display: flex;
  align-items: flex-start;
  gap: 11px;
  padding: 12px 13px;
  border-radius: var(--wao-intro-radius-md);
  background: var(--wao-intro-win-card);
  border: 1px solid var(--wao-intro-border);
  color: var(--wao-intro-text);
  cursor: pointer;
  transition:
    border-color 0.18s ease,
    background-color 0.18s ease;
}

.todo-row:hover {
  border-color: var(--wao-intro-brand-line);
  background: var(--wao-intro-win-card-hover);
}

.todo-box {
  width: 18px;
  height: 18px;
  border-radius: var(--wao-intro-radius-2xs);
  border: 1px solid var(--wao-intro-border-strong);
  background: var(--wao-intro-win-bg);
  color: var(--wao-intro-check-fg);
  font-size: var(--wao-intro-text-2xs);
  font-weight: 700;
  display: grid;
  place-items: center;
  flex-shrink: 0;
  margin-top: 2px;
}

.todo-row.done .todo-box {
  background: var(--wao-intro-success);
  border-color: var(--wao-intro-success);
}

.todo-content {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.todo-title {
  font-size: var(--wao-intro-text-sm);
  font-weight: 600;
  color: var(--wao-intro-text);
  line-height: 1.45;
}

.todo-row.done .todo-title {
  text-decoration: line-through;
  color: var(--wao-intro-text-3);
}

.todo-sub {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.source-capsule {
  font-size: var(--wao-intro-text-2xs);
  padding: 2px 8px;
  border-radius: var(--wao-intro-radius-xs);
  background: var(--wao-intro-brand-soft);
  color: var(--wao-intro-brand-text);
  font-weight: 600;
}

.todo-hint {
  font-size: var(--wao-intro-text-2xs);
  color: var(--wao-intro-text-3);
}

.work-card {
  padding: 14px 15px;
  border-radius: var(--wao-intro-radius-md);
  background: var(--wao-intro-win-card);
  border: 1px solid var(--wao-intro-border);
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.work-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.work-card-title {
  font-size: var(--wao-intro-text-sm);
  font-weight: 700;
  color: var(--wao-intro-text);
}

.capsule-tag {
  font-size: var(--wao-intro-text-2xs);
  color: var(--wao-intro-text-2);
  padding: 2px 8px;
  border-radius: var(--wao-intro-radius-pill);
  background: var(--wao-intro-surface-2);
  border: 1px solid var(--wao-intro-border);
}

.work-card-desc {
  margin: 0;
  font-size: var(--wao-intro-text-xs);
  color: var(--wao-intro-text-2);
  line-height: 1.6;
}

.btn-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.mini-btn {
  min-height: 32px;
  padding: 0 11px;
  border-radius: var(--wao-intro-radius-sm);
  border: 1px solid var(--wao-intro-border-strong);
  background: var(--wao-intro-win-bg);
  color: var(--wao-intro-text);
  font-size: var(--wao-intro-text-xs);
  font-weight: 600;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  transition:
    border-color 0.16s ease,
    background-color 0.16s ease,
    color 0.16s ease;
}

.mini-btn:hover {
  border-color: var(--wao-intro-brand-line);
  color: var(--wao-intro-brand-text);
}

.mini-btn.active {
  background: var(--wao-intro-success-soft);
  border-color: var(--wao-intro-success-line);
  color: var(--wao-intro-success);
}

.anchor-list {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.anchor-row {
  display: flex;
  align-items: baseline;
  gap: 9px;
  font-size: var(--wao-intro-text-xs);
}

.anchor-time {
  color: var(--wao-intro-brand-text);
  font-weight: 600;
  flex-shrink: 0;
}

.anchor-text {
  color: var(--wao-intro-text-2);
}

/* Scene 02: DM Digital Twin & Companion Video */
.chat-scene {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.chat-topbar {
  padding: 11px 18px;
  border-bottom: 1px solid var(--wao-intro-border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-shrink: 0;
}

.chat-peer {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.peer-avatar {
  width: 24px;
  height: 24px;
  border-radius: 50%;
  background: var(--wao-intro-pip-avatar-bg);
  color: var(--wao-intro-pip-fg);
  font-size: var(--wao-intro-text-2xs);
  font-weight: 700;
  display: grid;
  place-items: center;
}

.peer-name {
  font-size: var(--wao-intro-text-base);
  font-weight: 700;
  color: var(--wao-intro-text);
}

.peer-presence {
  font-size: var(--wao-intro-text-2xs);
  color: var(--wao-intro-success);
  font-weight: 600;
}

.chat-topbar-right {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.cam-pill-btn {
  min-height: 28px;
  padding: 0 10px;
  border-radius: var(--wao-intro-radius-pill);
  border: 1px solid var(--wao-intro-brand-line);
  background: var(--wao-intro-brand-soft);
  color: var(--wao-intro-brand-text);
  font-size: var(--wao-intro-text-2xs);
  font-weight: 600;
  cursor: pointer;
}

.chat-body {
  flex: 1;
  min-height: 0;
  padding: 16px 18px 64px;
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.chat-messages {
  max-width: 64%;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.msg-block {
  display: flex;
  flex-direction: column;
  gap: 5px;
  align-items: flex-start;
}

.msg-me {
  align-items: flex-end;
}

.msg-sender {
  font-size: var(--wao-intro-text-2xs);
  color: var(--wao-intro-text-3);
}

.msg-bubble {
  padding: 11px 14px;
  border-radius: var(--wao-intro-radius-md);
  background: var(--wao-intro-win-card);
  border: 1px solid var(--wao-intro-border);
  color: var(--wao-intro-text);
  font-size: var(--wao-intro-text-xs);
  line-height: 1.65;
}

.msg-bubble-me {
  background: var(--wao-intro-brand-soft);
  border-color: var(--wao-intro-brand-line);
}

.md-h {
  font-weight: 700;
  color: var(--wao-intro-text);
  margin-bottom: 4px;
}

.md-p {
  margin: 0;
  color: var(--wao-intro-text-2);
}

.md-code {
  font-family: var(--wao-font-mono);
  font-size: var(--wao-intro-text-2xs);
  padding: 1px 6px;
  border-radius: var(--wao-intro-radius-2xs);
  background: var(--wao-intro-code-inline-bg);
  color: var(--wao-intro-code-inline-fg);
}

.mention-tag {
  color: var(--wao-intro-brand-text);
  font-weight: 700;
}

.copy-bar {
  margin-top: 9px;
  display: flex;
  gap: 7px;
  flex-wrap: wrap;
}

.copy-btn {
  min-height: 28px;
  padding: 0 9px;
  border-radius: var(--wao-intro-radius-xs);
  border: 1px solid var(--wao-intro-border-strong);
  background: var(--wao-intro-win-bg);
  color: var(--wao-intro-text-2);
  font-size: var(--wao-intro-text-2xs);
  font-weight: 600;
  cursor: pointer;
}

.copy-btn:hover,
.copy-btn.active {
  border-color: var(--wao-intro-brand-line);
  color: var(--wao-intro-brand-text);
  background: var(--wao-intro-brand-soft);
}

.orca-receipt {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 10px;
  border-radius: var(--wao-intro-radius-pill);
  background: var(--wao-intro-success-soft);
  border: 1px solid var(--wao-intro-success-line);
  color: var(--wao-intro-success);
  font-size: var(--wao-intro-text-2xs);
  font-weight: 600;
}

/* FaceTime-grade Companion Video PiP */
.pip-float {
  position: absolute;
  right: 18px;
  top: 16px;
  width: 274px;
  border-radius: var(--wao-intro-radius-md);
  background: var(--wao-intro-pip-bg);
  color: var(--wao-intro-pip-fg);
  border: 1px solid var(--wao-intro-pip-border);
  box-shadow: var(--wao-intro-pip-shadow);
  overflow: hidden;
  z-index: 4;
  transition:
    width 0.24s cubic-bezier(0.22, 1, 0.36, 1),
    border-radius 0.24s ease;
}

.pip-float.minimized {
  width: 248px;
  border-radius: var(--wao-intro-radius-pill);
}

.pip-top {
  height: 36px;
  padding: 0 10px 0 12px;
  background: var(--wao-intro-pip-top-bg);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.pip-title-wrap {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.pip-live-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--wao-intro-pip-dot);
  flex-shrink: 0;
}

.pip-status-text {
  font-size: var(--wao-intro-text-2xs);
  color: var(--wao-intro-pip-fg);
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.pip-actions {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}

.pip-btn {
  width: 24px;
  height: 24px;
  border-radius: 50%;
  border: 0;
  background: var(--wao-intro-pip-btn-bg);
  color: var(--wao-intro-pip-fg);
  font-size: var(--wao-intro-text-2xs);
  display: grid;
  place-items: center;
  cursor: pointer;
}

.pip-btn:hover {
  background: var(--wao-intro-pip-btn-hover);
}

.pip-btn.pinned {
  background: var(--wao-intro-pip-pin-bg);
  color: var(--wao-intro-pip-pin-fg);
}

.pip-video {
  height: 158px;
  position: relative;
  background: var(--wao-intro-pip-video-bg);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding-bottom: 24px;
}

.pip-avatar {
  width: 48px;
  height: 48px;
  border-radius: 50%;
  background: var(--wao-intro-pip-avatar-bg);
  color: var(--wao-intro-pip-fg);
  font-size: var(--wao-intro-text-lg);
  font-weight: 700;
  display: grid;
  place-items: center;
  box-shadow: var(--wao-intro-pip-avatar-ring);
}

.pip-video-note {
  font-size: var(--wao-intro-text-2xs);
  color: var(--wao-intro-pip-muted);
}

.pip-dock {
  position: absolute;
  bottom: 10px;
  left: 50%;
  transform: translateX(-50%);
  display: inline-flex;
  gap: 6px;
  padding: 4px 8px;
  border-radius: var(--wao-intro-radius-pill);
  background: var(--wao-intro-pip-dock-bg);
  border: 1px solid var(--wao-intro-pip-border);
}

.pip-dock-ic {
  width: 24px;
  height: 24px;
  border-radius: 50%;
  background: var(--wao-intro-pip-btn-bg);
  color: var(--wao-intro-pip-fg);
  font-size: var(--wao-intro-text-2xs);
  display: grid;
  place-items: center;
}

.pip-dock-hang {
  background: var(--wao-intro-pip-hang-bg);
  color: var(--wao-intro-pip-hang-fg);
}

/* Scene 03: Xmind Frameless Symbiotic Mindmap */
.mm-canvas {
  flex: 1;
  min-height: 0;
  border-radius: var(--wao-intro-radius-md);
  border: 1px solid var(--wao-intro-border);
  background-image: var(--wao-intro-mm-dot-bg);
  background-size: 20px 20px;
  padding: 20px 24px;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}

.mm-stage {
  position: relative;
  display: flex;
  align-items: center;
  gap: 68px;
  width: 100%;
  max-width: 780px;
}

.mm-root-col {
  position: relative;
  z-index: 2;
  flex-shrink: 0;
}

.mm-root {
  padding: 12px 18px;
  border-radius: var(--wao-intro-radius-md);
  background: var(--wao-intro-mm-root-bg);
  color: var(--wao-intro-mm-root-fg);
  box-shadow: var(--wao-intro-mm-root-shadow);
  font-size: var(--wao-intro-text-base);
  font-weight: 700;
  white-space: nowrap;
}

.mm-trunk-svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  overflow: visible;
  z-index: 1;
}

.mm-curve {
  fill: none;
  stroke-width: 2.2;
  stroke-linecap: round;
}

.mm-curve-c1 {
  stroke: var(--wao-intro-mm-c1);
}

.mm-curve-c2 {
  stroke: var(--wao-intro-mm-c2);
}

.mm-curve-c3 {
  stroke: var(--wao-intro-mm-c3);
}

.mm-branches {
  position: relative;
  z-index: 2;
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.mm-branch {
  display: flex;
  align-items: center;
  gap: 24px;
  min-width: 0;
}

.mm-node {
  position: relative;
  padding: 7px 16px;
  border-radius: var(--wao-intro-radius-sm);
  border: 1px solid var(--wao-intro-mm-c1);
  background: var(--wao-intro-mm-c1-soft);
  color: var(--wao-intro-text);
  font-size: var(--wao-intro-text-xs);
  font-weight: 700;
  white-space: nowrap;
  flex-shrink: 0;
}

.mm-node-c1 {
  border-color: var(--wao-intro-mm-c1);
  background: var(--wao-intro-mm-c1-soft);
}

.mm-node-c2 {
  border-color: var(--wao-intro-mm-c2);
  background: var(--wao-intro-mm-c2-soft);
}

.mm-node-c3 {
  border-color: var(--wao-intro-mm-c3);
  background: var(--wao-intro-mm-c3-soft);
}

.mm-ctrl {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  width: 22px;
  height: 22px;
  border-radius: 50%;
  border: 1px solid var(--wao-intro-mm-c1);
  background: var(--wao-intro-mm-ctrl-bg);
  color: var(--wao-intro-mm-c1);
  font-size: var(--wao-intro-text-xs);
  font-weight: 700;
  display: grid;
  place-items: center;
  cursor: pointer;
  padding: 0;
}

.mm-ctrl:hover {
  background: var(--wao-intro-mm-c1);
  color: var(--wao-intro-mm-ctrl-bg);
}

.mm-ctrl-in {
  left: -12px;
}

.mm-ctrl-out {
  right: -12px;
}

.mm-ctrl-out.is-count {
  background: var(--wao-intro-mm-c1);
  color: var(--wao-intro-mm-ctrl-bg);
}

.mm-ctrl-c2 {
  border-color: var(--wao-intro-mm-c2);
  color: var(--wao-intro-mm-c2);
}

.mm-ctrl-c2:hover,
.mm-ctrl-c2.is-count {
  background: var(--wao-intro-mm-c2);
  color: var(--wao-intro-mm-ctrl-bg);
}

.mm-leaf-group {
  display: flex;
  flex-direction: column;
  gap: 7px;
  min-width: 0;
}

.mm-leaf-item {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.mm-leaf-stem {
  width: 18px;
  height: 2px;
  border-radius: var(--wao-intro-radius-pill);
  flex-shrink: 0;
}

.mm-leaf-text {
  font-size: var(--wao-intro-text-xs);
  color: var(--wao-intro-text);
  padding: 2px 4px 3px;
  border-bottom: 2px solid transparent;
  white-space: nowrap;
}

.leaf-c1 .mm-leaf-stem {
  background: var(--wao-intro-mm-c1);
}
.leaf-c1 .mm-leaf-text {
  border-bottom-color: var(--wao-intro-mm-c1);
}

.leaf-c2 .mm-leaf-stem {
  background: var(--wao-intro-mm-c2);
}
.leaf-c2 .mm-leaf-text {
  border-bottom-color: var(--wao-intro-mm-c2);
}

.leaf-c3 .mm-leaf-stem {
  background: var(--wao-intro-mm-c3);
}
.leaf-c3 .mm-leaf-text {
  border-bottom-color: var(--wao-intro-mm-c3);
}

.leaf-c4 .mm-leaf-stem {
  background: var(--wao-intro-mm-c4);
}
.leaf-c4 .mm-leaf-text {
  border-bottom-color: var(--wao-intro-mm-c4);
}

.leaf-c5 .mm-leaf-stem {
  background: var(--wao-intro-mm-c5);
}
.leaf-c5 .mm-leaf-text {
  border-bottom-color: var(--wao-intro-mm-c5);
}

.leaf-c6 .mm-leaf-stem {
  background: var(--wao-intro-mm-c6);
}
.leaf-c6 .mm-leaf-text {
  border-bottom-color: var(--wao-intro-mm-c6);
}

.mm-collapsed-note {
  font-size: var(--wao-intro-text-xs);
  color: var(--wao-intro-text-2);
  padding: 4px 10px;
  border-radius: var(--wao-intro-radius-pill);
  border: 1px dashed var(--wao-intro-brand-line);
  background: var(--wao-intro-brand-soft);
}

/* Scene 04: Phrase Lookup & WeRead */
.lookup-card {
  border-radius: var(--wao-intro-radius-md);
  background: var(--wao-intro-win-card);
  border: 1px solid var(--wao-intro-border-strong);
  overflow: hidden;
}

.lookup-top {
  height: 42px;
  padding: 0 14px;
  border-bottom: 1px solid var(--wao-intro-border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.lookup-brand {
  font-size: var(--wao-intro-text-xs);
  font-weight: 600;
  color: var(--wao-intro-text-2);
}

.lookup-back-btn {
  border: 1px solid var(--wao-intro-brand-line);
  background: var(--wao-intro-brand-soft);
  color: var(--wao-intro-brand-text);
  font-size: var(--wao-intro-text-xs);
  font-weight: 600;
  padding: 4px 11px;
  border-radius: var(--wao-intro-radius-pill);
  cursor: pointer;
}

.lookup-open-hint {
  font-size: var(--wao-intro-text-2xs);
  color: var(--wao-intro-text-3);
}

.lookup-body {
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.phrase-tokens {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.word-token {
  border: 0;
  border-bottom: 2px dashed var(--wao-intro-brand-line);
  background: transparent;
  color: var(--wao-intro-text);
  font-size: var(--wao-intro-text-xl);
  font-weight: 700;
  padding: 2px 7px;
  border-radius: var(--wao-intro-radius-xs);
  cursor: pointer;
  transition:
    background-color 0.16s ease,
    color 0.16s ease;
}

.word-token:hover,
.word-token-hot {
  background: var(--wao-intro-brand-soft);
  color: var(--wao-intro-brand-text);
}

.word-head {
  display: flex;
  align-items: baseline;
  gap: 10px;
  flex-wrap: wrap;
}

.word-title {
  font-size: var(--wao-intro-text-xl);
  font-weight: 700;
  color: var(--wao-intro-text);
}

.word-ipa {
  font-size: var(--wao-intro-text-sm);
  color: var(--wao-intro-text-3);
}

.lookup-def {
  margin: 0;
  font-size: var(--wao-intro-text-sm);
  color: var(--wao-intro-text-2);
  line-height: 1.6;
}

.lookup-example {
  margin: 0;
  font-size: var(--wao-intro-text-xs);
  color: var(--wao-intro-text-2);
  line-height: 1.6;
}

.lookup-tip {
  margin: 0;
  font-size: var(--wao-intro-text-xs);
  color: var(--wao-intro-brand-text);
  font-weight: 600;
}

.lookup-ok {
  margin: 0;
  font-size: var(--wao-intro-text-xs);
  color: var(--wao-intro-success);
  font-weight: 600;
}

.book-meta {
  font-size: var(--wao-intro-text-2xs);
  color: var(--wao-intro-text-3);
}

.quote-box {
  margin: 0;
  border-left: 3px solid var(--wao-intro-brand);
  padding: 2px 0 2px 11px;
  font-size: var(--wao-intro-text-sm);
  color: var(--wao-intro-text-2);
  line-height: 1.65;
}

.inline-notice {
  font-size: var(--wao-intro-text-xs);
  color: var(--wao-intro-success);
  font-weight: 600;
}

.lookup-history-card,
.book-secondary-card {
  gap: 6px;
  padding: 10px 13px;
}

.history-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
}

.history-chip {
  border: 1px solid var(--wao-intro-border-strong);
  background: var(--wao-intro-win-bg);
  color: var(--wao-intro-text);
  border-radius: var(--wao-intro-radius-pill);
  padding: 4px 10px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--wao-intro-text-2xs);
  cursor: pointer;
  transition:
    border-color 0.16s ease,
    background-color 0.16s ease;
}

.history-chip:hover,
.history-chip.active {
  border-color: var(--wao-intro-brand-line);
  background: var(--wao-intro-brand-soft);
}

.history-word {
  color: var(--wao-intro-brand-text);
  font-weight: 600;
}

.history-note {
  color: var(--wao-intro-text-2);
}

.reading-bar-track {
  width: 100%;
  height: 5px;
  border-radius: var(--wao-intro-radius-pill);
  background: var(--wao-intro-surface-2);
  overflow: hidden;
}

.reading-bar-fill {
  display: block;
  height: 100%;
  border-radius: var(--wao-intro-radius-pill);
  background: var(--wao-intro-brand);
}

.reading-bar-68 {
  width: 68%;
}

.reading-bar-42 {
  width: 42%;
}

/* Scene 05: Multi-device Sync */
.platform-list {
  margin: 0;
  padding-left: 16px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: var(--wao-intro-text-xs);
  color: var(--wao-intro-text-2);
  line-height: 1.55;
}

/* Feedback Pill & Bottom Micro-Dock */
.workspace-feedback {
  position: absolute;
  left: 50%;
  bottom: 56px;
  transform: translateX(-50%);
  z-index: 6;
  padding: 5px 13px;
  border-radius: var(--wao-intro-radius-pill);
  background: var(--wao-intro-toast-bg);
  color: var(--wao-intro-toast-fg);
  border: 1px solid var(--wao-intro-toast-border);
  box-shadow: var(--wao-intro-shadow-toast);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  font-size: var(--wao-intro-text-2xs);
  font-weight: 600;
  white-space: nowrap;
  max-width: calc(100% - 24px);
  overflow: hidden;
  text-overflow: ellipsis;
}

.workspace-feedback.dock-shifted {
  left: 41%;
}

.micro-dock {
  position: absolute;
  left: 50%;
  bottom: 14px;
  transform: translateX(-50%);
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 8px;
  border-radius: var(--wao-intro-radius-pill);
  background: var(--wao-intro-dock-bg);
  border: 1px solid var(--wao-intro-border-strong);
  box-shadow: var(--wao-intro-shadow-dock);
  backdrop-filter: blur(14px);
  z-index: 5;
  max-width: calc(100% - 24px);
}

.micro-dock.dock-shifted {
  left: 41%;
}

.dock-chip {
  border: 0;
  background: transparent;
  color: var(--wao-intro-text-2);
  min-height: 28px;
  padding: 0 11px;
  border-radius: var(--wao-intro-radius-pill);
  font-size: var(--wao-intro-text-2xs);
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition:
    background-color 0.16s ease,
    color 0.16s ease;
}

.dock-chip:hover {
  background: var(--wao-intro-win-card-hover);
  color: var(--wao-intro-text);
}

.dock-chip.accent {
  background: var(--wao-intro-brand-soft);
  color: var(--wao-intro-brand-text);
}

.dock-kbd {
  font-size: var(--wao-intro-text-2xs);
  color: var(--wao-intro-text-3);
  padding: 0 8px;
  white-space: nowrap;
}

/* High-Fidelity Overlapping iPhone Frame (Light-Locked Native iOS UI) */
.iphone-overlay {
  position: absolute;
  right: 0;
  bottom: 10px;
  width: 244px;
  height: 472px;
  border-radius: var(--wao-intro-radius-iphone);
  padding: 9px;
  background: var(--wao-intro-iphone-shell-bg);
  border: 1px solid var(--wao-intro-iphone-shell-border);
  box-shadow: var(--wao-intro-iphone-shadow);
  z-index: 10;
  opacity: 0;
  transform: translateX(32px) scale(0.96);
  pointer-events: none;
  transition:
    opacity 0.34s cubic-bezier(0.22, 1, 0.36, 1),
    transform 0.34s cubic-bezier(0.22, 1, 0.36, 1);
}

.stage-shell.has-phone .iphone-overlay {
  opacity: 1;
  transform: translateX(0) scale(1);
  pointer-events: auto;
}

.iphone-screen {
  width: 100%;
  height: 100%;
  border-radius: var(--wao-intro-radius-iphone-screen);
  background: var(--wao-intro-iphone-screen-bg);
  color: var(--wao-intro-iphone-fg);
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.iphone-island-bar {
  height: 26px;
  display: flex;
  align-items: center;
  justify-content: center;
  padding-top: 6px;
  flex-shrink: 0;
}

.iphone-island {
  width: 66px;
  height: 16px;
  border-radius: var(--wao-intro-radius-pill);
  background: var(--wao-intro-iphone-notch-bg);
}

.iphone-head {
  padding: 8px 14px;
  border-bottom: 1px solid var(--wao-intro-iphone-line);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.iphone-head-title {
  font-size: var(--wao-intro-text-xs);
  font-weight: 700;
  color: var(--wao-intro-iphone-fg);
}

.iphone-head-status {
  font-size: var(--wao-intro-text-2xs);
  font-weight: 600;
  color: var(--wao-intro-iphone-success);
}

.iphone-body {
  flex: 1;
  padding: 10px 11px;
  display: flex;
  flex-direction: column;
  gap: 9px;
  min-height: 0;
}

.ios-card {
  background: var(--wao-intro-iphone-card-bg);
  border: 1px solid var(--wao-intro-iphone-line);
  border-radius: var(--wao-intro-radius-md);
  padding: 9px 10px;
  box-shadow: var(--wao-intro-iphone-card-shadow);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ios-card-meta {
  font-size: var(--wao-intro-text-2xs);
  color: var(--wao-intro-iphone-fg-3);
}

.ios-card-title {
  font-size: var(--wao-intro-text-xs);
  font-weight: 600;
  color: var(--wao-intro-iphone-fg);
  line-height: 1.4;
}

.ios-done-pill {
  align-self: flex-start;
  margin-top: 2px;
  padding: 2px 8px;
  border-radius: var(--wao-intro-radius-pill);
  background: var(--wao-intro-iphone-success-soft);
  color: var(--wao-intro-iphone-success);
  font-size: var(--wao-intro-text-2xs);
  font-weight: 700;
}

.ios-card-brand {
  font-size: var(--wao-intro-text-2xs);
  font-weight: 700;
  color: var(--wao-intro-iphone-brand);
}

.ios-card-desc {
  font-size: var(--wao-intro-text-xs);
  color: var(--wao-intro-iphone-fg-2);
}

.ios-live-card {
  transition:
    border-color 0.2s ease,
    box-shadow 0.2s ease,
    background-color 0.2s ease;
}

.ios-live-card.is-synced {
  border-color: var(--wao-intro-iphone-brand);
  background: var(--wao-intro-iphone-brand-soft);
}

.ios-live-card.is-flashing {
  border-color: var(--wao-intro-iphone-brand);
  box-shadow: var(--wao-intro-iphone-flash-shadow);
}

.ios-live-title {
  font-size: var(--wao-intro-text-2xs);
  font-weight: 700;
  color: var(--wao-intro-iphone-brand);
}

.ios-live-body {
  font-size: var(--wao-intro-text-xs);
  font-weight: 600;
  color: var(--wao-intro-iphone-fg);
  line-height: 1.45;
}

.iphone-tabbar {
  height: 44px;
  border-top: 1px solid var(--wao-intro-iphone-line);
  background: var(--wao-intro-iphone-card-bg);
  display: grid;
  grid-template-columns: repeat(5, 1fr);
  place-items: center;
  flex-shrink: 0;
}

.ios-tab {
  font-size: var(--wao-intro-text-2xs);
  color: var(--wao-intro-iphone-fg-3);
}

.ios-tab.active {
  color: var(--wao-intro-iphone-brand);
  font-weight: 700;
}

/* Responsive Mobile & Tablet (<1024px) */
@media (max-width: 1023px) {
  .stage-shell.has-phone {
    padding-right: 0;
  }

  .mac-window {
    height: auto;
    min-height: 480px;
  }

  .mac-body {
    grid-template-columns: 1fr;
  }

  .app-rail {
    display: none;
  }

  .scene-split {
    grid-template-columns: 1fr;
  }

  .pane {
    padding: 16px 14px 20px;
    overflow: visible;
  }

  .pane-right {
    border-left: 0;
    border-top: 1px solid var(--wao-intro-border);
    padding-bottom: 98px;
  }

  .pane-full,
  .pane-cross {
    padding: 16px 14px 98px;
  }

  .chat-body {
    padding: 14px 14px 98px;
  }

  .chat-messages {
    max-width: 100%;
  }

  .pip-float,
  .pip-float.minimized {
    position: static;
    width: 100%;
  }

  .mm-canvas {
    padding: 14px 12px;
    justify-content: flex-start;
  }

  .mm-stage {
    flex-direction: column;
    align-items: flex-start;
    gap: 14px;
  }

  .mm-trunk-svg {
    display: none;
  }

  .mm-branches {
    width: 100%;
    gap: 14px;
  }

  .mm-branch {
    flex-direction: column;
    align-items: flex-start;
    gap: 10px;
    padding-left: 10px;
  }

  .mm-leaf-text {
    white-space: normal;
  }

  .workspace-feedback,
  .workspace-feedback.dock-shifted,
  .micro-dock,
  .micro-dock.dock-shifted {
    left: 50%;
  }

  .micro-dock,
  .micro-dock.dock-shifted {
    flex-wrap: wrap;
    justify-content: center;
  }

  .dock-chip {
    min-height: 32px;
  }

  .iphone-overlay {
    position: static;
    margin: 18px auto 0;
    transform: none;
    display: none;
  }

  .stage-shell.has-phone .iphone-overlay {
    display: block;
    opacity: 1;
  }
}

@media (max-width: 640px) {
  .showcase-tabs-scroll {
    padding: 2px 14px 4px;
  }

  .showcase-pilot-hint {
    text-align: left;
  }

  .mac-meta {
    display: none;
  }

  .mac-titlebar {
    grid-template-columns: auto 1fr;
    padding: 0 12px;
  }

  .mac-url {
    justify-self: end;
  }

  .showcase-tab-pill {
    min-height: 36px;
    padding: 0 13px;
  }

  .iphone-overlay {
    width: 244px;
    max-width: 100%;
  }
}

@media (prefers-reduced-motion: reduce) {
  .stage-shell,
  .iphone-overlay,
  .pip-float,
  .showcase-tab-pill,
  .rail-btn,
  .todo-row,
  .ios-live-card {
    transition: none;
  }
}
</style>
