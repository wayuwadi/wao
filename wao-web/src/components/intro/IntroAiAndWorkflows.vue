<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  AI_SCENES,
  WORKFLOW_MODULES,
  type AiSceneId,
  type WorkflowId,
} from '@/data/introLanding'

const activeAi = ref<AiSceneId>('mention')
const activeWorkflow = ref<WorkflowId>('im')
const selectedDecision = ref<'three-themes' | 'dark-only'>('three-themes')

const currentWorkflow = computed(
  () => WORKFLOW_MODULES.find((item) => item.id === activeWorkflow.value) ?? WORKFLOW_MODULES[0]!,
)
</script>

<template>
  <!-- Section 2: AI Teammates -->
  <section id="ai-teammates" class="intro-section">
    <div class="sec-head">
      <div class="sec-kicker">AI Teammates</div>
      <h2 class="sec-title">数字分身，就在聊天框里</h2>
      <p class="sec-desc">
        无需跳去独立网页或重新粘贴背景，在双人私聊、群聊与自我空间里直接 @ 数字分身或一键派单
        Orca，从执行态到拍板与结单回执全程双端同步。
      </p>
    </div>

    <div class="split-layout">
      <div class="scene-list" role="tablist" aria-label="AI 协同场景切换">
        <button
          v-for="scene in AI_SCENES"
          :key="scene.id"
          type="button"
          role="tab"
          class="selector-card"
          :class="{ active: activeAi === scene.id }"
          :aria-selected="activeAi === scene.id"
          :data-testid="`ai-scene-${scene.id}`"
          @click="activeAi = scene.id"
        >
          <div class="selector-top">
            <span class="selector-index wao-mono">{{ scene.index }}</span>
            <span class="mini-pill" :class="`mini-pill-${scene.badgeTone}`">{{ scene.badge }}</span>
          </div>
          <strong class="selector-title">{{ scene.title }}</strong>
          <span class="selector-sub">{{ scene.subtitle }}</span>
        </button>
      </div>

      <div class="stage-window" data-testid="ai-stage-window">
        <div class="stage-chrome">
          <div class="chrome-lights" aria-hidden="true">
            <span class="dot-red" />
            <span class="dot-yellow" />
            <span class="dot-green" />
          </div>
          <span class="chrome-title wao-mono">WAO · 原生 Orca 协同总线</span>
          <span class="mini-pill mini-pill-brand">隐私强制脱敏</span>
        </div>

        <div class="stage-content" role="tabpanel" :data-active-ai="activeAi">
          <!-- Scene 1: @数字分身 -->
          <div v-if="activeAi === 'mention'" class="scene-pane">
            <div class="chat-bubble">
              <div class="bubble-meta">
                <strong>沈川</strong>
                <span class="wao-mono meta-time">14:06</span>
              </div>
              <p class="bubble-text">
                <span class="mention-tag">@数字分身</span>
                把刚才关于季度复盘的三段讨论整理成可执行清单，并标出依赖项。
              </p>
            </div>

            <div class="chat-bubble bubble-ai">
              <div class="bubble-meta">
                <span class="mini-pill mini-pill-brand">数字分身</span>
                <span class="meta-hint">已梳理 · 脱敏上下文</span>
                <span class="wao-mono meta-time">14:06</span>
              </div>
              <ul class="bubble-list">
                <li>1. 收敛官网三主题 Token，确保所有正文与胶囊满足 WCAG AA ≥ 4.5:1</li>
                <li>2. 复用现有路由与合规页脚，保证已登录用户直进工作台零变化</li>
                <li>3. 验收通过后自动同步桌面端与 iOS 端结单摘要</li>
              </ul>
            </div>

            <div class="quote-reply">
              <div class="quote-bar">引用自 数字分身：已梳理 3 条可执行清单…</div>
              <div class="quote-body">
                <span><strong>沈川</strong>：把第 1 条直接转为今天的待办，免重复 @ 自动续聊。</span>
                <span class="mini-pill mini-pill-green">已自动续聊</span>
              </div>
            </div>
          </div>

          <!-- Scene 2: Orca Receipt Transition -->
          <div v-else-if="activeAi === 'receipt'" class="scene-pane">
            <div class="chat-bubble">
              <div class="bubble-meta">
                <strong>周宁</strong>
                <span class="mini-pill">派单至本机 Orca</span>
                <span class="wao-mono meta-time">16:22</span>
              </div>
              <p class="bubble-text">
                移动端从后台切回时偶发未读角标延迟刷新，交给 Orca 定位并补上回归测试。
              </p>
            </div>

            <div class="receipt-flow" aria-label="Orca 任务回执状态跃迁">
              <div class="receipt-step">
                <span class="mini-pill mini-pill-teal">✨ Orca</span>
                <span class="step-label">已送达执行</span>
              </div>
              <span class="receipt-arrow" aria-hidden="true">→</span>
              <div class="receipt-step">
                <span class="mini-pill mini-pill-amber">● 待确认</span>
                <span class="step-label">关键分叉待拍板</span>
              </div>
              <span class="receipt-arrow" aria-hidden="true">→</span>
              <div class="receipt-step receipt-step-done">
                <span class="mini-pill mini-pill-green">✓ Orca Done</span>
                <span class="step-label">双端实时变绿</span>
              </div>
            </div>

            <div class="chat-bubble bubble-done">
              <div class="bubble-meta">
                <span class="mini-pill mini-pill-green">✓ Orca Done</span>
                <span class="meta-hint">脱敏结单摘要 · 仅发起人可见</span>
              </div>
              <p class="bubble-text">
                已修复前台恢复时的重连节流边界，新增 2 条回归单测全部通过，桌面与 iOS 聊天框已通过
                SSE 同步状态。
              </p>
            </div>
          </div>

          <!-- Scene 3: Needs you decision card -->
          <div v-else class="scene-pane">
            <div class="decision-card">
              <div class="decision-head">
                <span class="mini-pill mini-pill-amber">● Needs you · 待拍板</span>
                <span class="wao-mono meta-time">macOS · iOS 同步</span>
              </div>
              <strong class="decision-title">官网视觉主题策略确认</strong>
              <p class="bubble-text">
                关键决策一次性收敛到拍板卡片，由你亲自确认后再推进研发，绝不擅自替你做决定。
              </p>

              <div class="decision-options" role="radiogroup" aria-label="模拟拍板选项">
                <button
                  type="button"
                  class="decision-opt"
                  :class="{ selected: selectedDecision === 'three-themes' }"
                  @click="selectedDecision = 'three-themes'"
                >
                  <span class="opt-radio" aria-hidden="true" />
                  <span class="opt-text">默认纯粹暗黑 + 右上角支持暗黑 / 浅色 / 赛博三主题切换</span>
                  <span class="mini-pill mini-pill-brand">推荐</span>
                </button>
                <button
                  type="button"
                  class="decision-opt"
                  :class="{ selected: selectedDecision === 'dark-only' }"
                  @click="selectedDecision = 'dark-only'"
                >
                  <span class="opt-radio" aria-hidden="true" />
                  <span class="opt-text">仅保留单一暗黑模式，不提供主题切换入口</span>
                </button>
              </div>

              <div class="decision-foot">
                <span class="meta-hint">
                  当前选择：{{
                    selectedDecision === 'three-themes'
                      ? '默认暗黑 + 三主题可切（不污染主应用偏好）'
                      : '仅单一暗黑模式'
                  }}
                </span>
                <span class="mini-pill mini-pill-green">确认后双端消红点</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </section>

  <!-- Section 3: Core Workflow 6 Modules -->
  <section id="workflows" class="intro-section">
    <div class="sec-head">
      <div class="sec-kicker">Your Life Loop, Unified</div>
      <h2 class="sec-title">你的工作与生活闭环，一气呵成。</h2>
      <p class="sec-desc">
        6 大高频日常工作流原生打通，点击左侧任一模块即可切入对应的真实体验窗口。
      </p>
    </div>

    <div class="split-layout workflow-layout">
      <div class="workflow-list" role="tablist" aria-label="核心工作流 6 模块切换">
        <button
          v-for="wf in WORKFLOW_MODULES"
          :key="wf.id"
          type="button"
          role="tab"
          class="workflow-btn"
          :class="{ active: activeWorkflow === wf.id }"
          :aria-selected="activeWorkflow === wf.id"
          :data-testid="`workflow-tab-${wf.id}`"
          @click="activeWorkflow = wf.id"
        >
          <div class="workflow-btn-head">
            <strong class="selector-title">{{ wf.title }}</strong>
            <span class="wf-tag wao-mono">{{ wf.tag }}</span>
          </div>
          <span class="selector-sub">{{ wf.subtitle }}</span>
        </button>
      </div>

      <div class="stage-window workflow-stage" data-testid="workflow-stage-window">
        <div class="stage-chrome">
          <div class="chrome-lights" aria-hidden="true">
            <span class="dot-red" />
            <span class="dot-yellow" />
            <span class="dot-green" />
          </div>
          <span class="chrome-title wao-mono" data-testid="workflow-window-title">
            {{ currentWorkflow.windowTitle }}
          </span>
          <span class="mini-pill mini-pill-green">{{ currentWorkflow.statusLabel }}</span>
        </div>

        <div class="stage-content" role="tabpanel" :data-active-workflow="activeWorkflow">
          <!-- 1. IM + Media -->
          <div v-if="activeWorkflow === 'im'" class="wf-pane">
            <div class="media-strip">
              <div class="media-tile">
                <span class="live-dot live-green" aria-hidden="true" />
                <div>
                  <strong>伴随摄像头 · 默认静音</strong>
                  <div class="meta-hint">主动开启 / 主动关闭 · 零打扰陪伴</div>
                </div>
              </div>
              <div class="media-tile">
                <span class="live-dot live-amber" aria-hidden="true" />
                <div>
                  <strong>共享屏幕 1080p 缩放</strong>
                  <div class="meta-hint">跨页置顶小窗防忘关</div>
                </div>
              </div>
            </div>
            <div class="chat-bubble">
              <div class="bubble-meta">
                <strong>飞书风 Markdown 渲染 &amp; 双模式复制</strong>
                <span class="mini-pill mini-pill-brand">去符号 ｜ 原文</span>
              </div>
              <p class="bubble-text">
                粘贴 AI 回复自动呈现清晰标题、列表与代码块；点一下复制纯文本发给外部，再也不必手动删星号和井号。
              </p>
            </div>
            <div class="wf-telemetry">
              <div class="wf-metric-box">
                <span class="wf-metric-label wao-mono">COPY MODE</span>
                <strong class="wf-metric-val">去符号纯文本 / Markdown 原文</strong>
              </div>
              <div class="wf-metric-box">
                <span class="wf-metric-label wao-mono">MEDIA GUARD</span>
                <strong class="wf-metric-val">跨页置顶小窗 · 主动开关</strong>
              </div>
            </div>
          </div>

          <!-- 2. Docs & Quick Notes -->
          <div v-else-if="activeWorkflow === 'doc'" class="wf-pane">
            <div class="chat-bubble">
              <div class="bubble-meta">
                <span class="wao-mono meta-hint">⋮⋮ 6 点块手柄</span>
                <strong>单击转换块类型 · ⌥↑↓ 键盘直调顺序</strong>
              </div>
              <p class="bubble-text">
                粘贴 Markdown 自动排版并浮现 4 秒「改回纯文本」撤销胶囊；高亮块就地换色，长代码块自动支持行号与折叠。
              </p>
            </div>
            <div class="doc-feature-row">
              <div class="mini-card">
                <span class="mini-pill mini-pill-brand">Mermaid 三主题</span>
                <p class="mini-card-text">左码右图实时渲染，浅色 / 深色 / 赛博自动配色无黑块。</p>
              </div>
              <div class="mini-card">
                <span class="mini-pill mini-pill-teal">快捷小记秒记</span>
                <p class="mini-card-text">零层级即开即写，离线本地落盘守护，随时一键升格为文档。</p>
              </div>
            </div>
            <div class="quote-reply">
              <div class="quote-bar">智能粘贴：已自动排版 Markdown 标题与任务清单</div>
              <div class="quote-body">
                <span>右下角保留 4 秒轻量撤销胶囊，表格内置 6 色柔底与长代码折叠。</span>
                <span class="mini-pill mini-pill-green">改回纯文本</span>
              </div>
            </div>
          </div>

          <!-- 3. Mindmap & Flowchart -->
          <div v-else-if="activeWorkflow === 'draw'" class="wf-pane">
            <div class="chat-bubble">
              <div class="bubble-meta">
                <strong>无框思维导图 + 流程图四向「+」生长柄</strong>
                <span class="mini-pill mini-pill-brand">⌘⇧C @2x PNG</span>
              </div>
              <p class="bubble-text">
                彻底告别厚重灰框：Tab 生子主题、Enter 生同级、中文 IME 零吞字；流程图节点悬浮四向「+」柄点一下长节点、拖一下磁吸连线。
              </p>
            </div>
            <div class="draw-demo-bar">
              <span class="draw-node draw-node-root">需求拆解</span>
              <span class="receipt-arrow">→</span>
              <span class="draw-node">原型推演</span>
              <span class="draw-plus" aria-hidden="true">+</span>
              <span class="receipt-arrow">→</span>
              <span class="draw-node draw-node-green">验收上线</span>
            </div>
            <div class="doc-feature-row">
              <div class="mini-card">
                <span class="mini-pill mini-pill-amber">6 套飞书语义配色</span>
                <p class="mini-card-text">一键套用柔色边框与底纹，节点视觉层次瞬间清晰。</p>
              </div>
              <div class="mini-card">
                <span class="mini-pill mini-pill-teal">选区高清导出</span>
                <p class="mini-card-text">框选局部架构图 ⌘⇧C 直接复制 @2x 高清 PNG 进剪贴板。</p>
              </div>
            </div>
          </div>

          <!-- 4. Voice Recordings -->
          <div v-else-if="activeWorkflow === 'voice'" class="wf-pane">
            <div class="voice-header-card">
              <div class="voice-wave" aria-hidden="true">
                <span class="wave-bar wave-1" />
                <span class="wave-bar wave-2" />
                <span class="wave-bar wave-3" />
                <span class="wave-bar wave-4" />
                <span class="wave-bar wave-5" />
              </div>
              <div class="voice-info">
                <strong>晨间散步产品复盘 · AI 录音纪要</strong>
                <span class="meta-hint wao-tabular">微信输入法静默同步 · 06:42 · ⌘⇧Y 全局直达</span>
              </div>
              <span class="mini-pill mini-pill-green">已归档</span>
            </div>
            <div class="chat-bubble">
              <div class="bubble-meta">
                <strong>满屏单滚动条通读 · 原版分模块总结</strong>
              </div>
              <p class="bubble-text">
                自动保留结构化要点与原文逐字对照，支持极简三层左栏检索，并可一键转为可编辑知识库文档继续补充。
              </p>
            </div>
            <div class="wf-telemetry">
              <div class="wf-metric-box">
                <span class="wf-metric-label wao-mono">SYNC ENGINE</span>
                <strong class="wf-metric-val">本机微信输入法静默同步</strong>
              </div>
              <div class="wf-metric-box">
                <span class="wf-metric-label wao-mono">OUTPUT</span>
                <strong class="wf-metric-val">结构化摘要 + 原文一键入库</strong>
              </div>
            </div>
            <div class="quote-reply">
              <div class="quote-bar">分模块纪要：1. 体验优先级 · 2. 行动项拆解 · 3. 风险备忘</div>
              <div class="quote-body">
                <span>支持全局快捷键 ⌘⇧Y 随时呼出最新纪要，零切换路径。</span>
                <span class="mini-pill mini-pill-brand">可转文档</span>
              </div>
            </div>
          </div>

          <!-- 5. Daily Todo & Rhythm -->
          <div v-else-if="activeWorkflow === 'rhythm'" class="wf-pane">
            <div class="chat-bubble">
              <div class="bubble-meta">
                <span class="mini-pill mini-pill-amber">晨间整理胶囊</span>
                <span class="meta-hint wao-tabular">早间浮现 12s · 静默退隐为微点</span>
              </div>
              <p class="bubble-text">
                不抢输入焦点、不发刺耳推送，帮你用 30 秒挑出今日最关键的 3 件事，并关联原聊天消息上下文。
              </p>
            </div>
            <div class="rhythm-scale wao-tabular">
              <div class="scale-row">
                <span class="scale-time">10:00</span>
                <span class="scale-block scale-brand">深度创作区块 · 90 min</span>
              </div>
              <div class="scale-row scale-anchor">
                <span class="scale-time">19:30</span>
                <span class="scale-divider" />
                <span class="mini-pill mini-pill-amber">下班底线轻暮区</span>
              </div>
              <div class="scale-row">
                <span class="scale-time">21:30</span>
                <span class="scale-block">温和收尾 · 冥想与阅读</span>
              </div>
            </div>
            <div class="wf-telemetry">
              <div class="wf-metric-box">
                <span class="wf-metric-label wao-mono">MORNING NUDGE</span>
                <strong class="wf-metric-val">早间 12s 轻浮现 · 零抢焦</strong>
              </div>
              <div class="wf-metric-box">
                <span class="wf-metric-label wao-mono">BACKLINK</span>
                <strong class="wf-metric-val">待办一键跳回原聊天上下文</strong>
              </div>
            </div>
          </div>

          <!-- 6. WeRead Two-way Flywheel -->
          <div v-else class="wf-pane">
            <div class="weread-hero-card">
              <div class="weread-stat wao-tabular">
                <span class="mini-pill mini-pill-teal">本周阅读 6.4h</span>
                <span class="meta-hint">在读《设计心理学》· 68%</span>
              </div>
              <blockquote class="weread-quote">
                “好的工具不是把所有按钮都摊在桌面上，而是在你伸手的那一刻，恰好就在手边。”
              </blockquote>
              <div class="weread-actions">
                <span class="mini-pill mini-pill-brand">划线一键转小记</span>
                <span class="mini-pill mini-pill-green">想法一键转待办</span>
              </div>
            </div>
            <div class="chat-bubble">
              <div class="bubble-meta">
                <strong>长文与录音纪要一键送到微信读书</strong>
                <span class="wao-mono meta-hint">/file/import</span>
              </div>
              <p class="bubble-text">
                在 WAO 写完的长文、技术文档或 AI 录音纪要，可一键推送至微信读书书架，通勤路上用手机沉浸精读。
              </p>
            </div>
            <div class="wf-telemetry">
              <div class="wf-metric-box">
                <span class="wf-metric-label wao-mono">HOME CAPSULE</span>
                <strong class="wf-metric-val">本周阅读 6.4h · 实时微胶囊</strong>
              </div>
              <div class="wf-metric-box">
                <span class="wf-metric-label wao-mono">TWO-WAY SYNC</span>
                <strong class="wf-metric-val">划线转小记 / 待办 · 长文送读</strong>
              </div>
            </div>
          </div>

          <div class="wf-footer-bar" data-testid="workflow-footer-bar">
            <span class="wf-footer-left">
              <span class="wf-footer-dot" aria-hidden="true" />
              <span>{{ currentWorkflow.footerHint }}</span>
            </span>
            <span class="wf-footer-kbd wao-mono">{{ currentWorkflow.footerShortcut }}</span>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.intro-section {
  padding: 72px 0;
  border-top: 1px solid var(--wao-intro-border);
}

.sec-head {
  max-width: 660px;
  margin-bottom: 30px;
}

.sec-kicker {
  font-size: var(--wao-intro-text-xs);
  font-family: var(--wao-font-mono);
  color: var(--wao-intro-brand-text);
  text-transform: uppercase;
  letter-spacing: 0.08em;
  margin-bottom: 8px;
  font-weight: 600;
}

.sec-title {
  margin: 0 0 10px;
  font-size: var(--wao-intro-text-h2);
  line-height: 1.18;
  letter-spacing: -0.028em;
  color: var(--wao-intro-text);
  font-weight: 700;
}

.sec-desc {
  margin: 0;
  font-size: var(--wao-intro-text-md);
  color: var(--wao-intro-text-2);
  line-height: 1.65;
}

.split-layout {
  display: grid;
  grid-template-columns: 330px minmax(0, 1fr);
  gap: 20px;
  align-items: start;
}

.workflow-layout {
  grid-template-columns: 340px minmax(0, 1fr);
  align-items: stretch;
}

.workflow-stage {
  display: flex;
  flex-direction: column;
}

.workflow-stage .stage-content {
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 16px;
  padding: 18px 20px;
}

.wf-footer-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 13px;
  border-radius: var(--wao-intro-radius-sm);
  border: 1px solid var(--wao-intro-border);
  background: var(--wao-intro-code-bg);
  font-size: var(--wao-intro-text-xs);
  color: var(--wao-intro-text-2);
}

.wf-footer-left {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.wf-footer-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--wao-intro-success);
  flex-shrink: 0;
}

.wf-footer-kbd {
  padding: 2px 7px;
  border-radius: var(--wao-intro-radius-xs);
  border: 1px solid var(--wao-intro-border-strong);
  background: var(--wao-intro-surface-2);
  color: var(--wao-intro-text);
  font-size: var(--wao-intro-text-2xs);
}

.scene-list,
.workflow-list {
  display: grid;
  gap: 8px;
}

.selector-card {
  border: 1px solid var(--wao-intro-border);
  background: var(--wao-intro-surface);
  color: var(--wao-intro-text-2);
  border-radius: var(--wao-intro-radius-md);
  padding: 13px 15px;
  text-align: left;
  cursor: pointer;
  display: grid;
  gap: 5px;
  font-size: var(--wao-intro-text-sm);
  transition:
    border-color 0.16s ease,
    background-color 0.16s ease,
    box-shadow 0.16s ease,
    transform 0.16s ease;
}

.workflow-btn {
  border: 1px solid var(--wao-intro-border);
  background: var(--wao-intro-surface);
  color: var(--wao-intro-text-2);
  border-radius: var(--wao-intro-radius-md);
  padding: 10px 14px;
  text-align: left;
  cursor: pointer;
  display: grid;
  gap: 4px;
  font-size: var(--wao-intro-text-sm);
  transition:
    border-color 0.16s ease,
    background-color 0.16s ease,
    box-shadow 0.16s ease,
    transform 0.16s ease;
}

.selector-card:hover,
.workflow-btn:hover {
  border-color: var(--wao-intro-border-strong);
  background: var(--wao-intro-surface-2);
}

.selector-card.active,
.workflow-btn.active {
  border-color: var(--wao-intro-selected-border);
  background: var(--wao-intro-surface-2);
  box-shadow: var(--wao-intro-selected-shadow);
}

.selector-top,
.workflow-btn-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.selector-index {
  font-size: var(--wao-intro-text-2xs);
  color: var(--wao-intro-text-3);
}

.selector-title {
  font-size: var(--wao-intro-text-base);
  color: var(--wao-intro-text);
  font-weight: 600;
}

.selector-sub {
  font-size: var(--wao-intro-text-xs);
  color: var(--wao-intro-text-3);
  line-height: 1.5;
}

.wf-tag {
  font-size: var(--wao-intro-text-2xs);
  color: var(--wao-intro-text-3);
  flex-shrink: 0;
}

.stage-window {
  background: var(--wao-intro-surface);
  border: 1px solid var(--wao-intro-border-strong);
  border-radius: var(--wao-intro-radius-lg);
  box-shadow: var(--wao-intro-shadow-card);
  overflow: hidden;
  min-width: 0;
}

.stage-chrome {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 15px;
  background: var(--wao-intro-surface-2);
  border-bottom: 1px solid var(--wao-intro-border);
}

.chrome-lights {
  display: inline-flex;
  gap: 6px;
}

.dot-red,
.dot-yellow,
.dot-green {
  width: 9px;
  height: 9px;
  border-radius: 50%;
}
.dot-red {
  background: var(--wao-intro-dot-close);
}
.dot-yellow {
  background: var(--wao-intro-dot-minimize);
}
.dot-green {
  background: var(--wao-intro-dot-zoom);
}

.chrome-title {
  font-size: var(--wao-intro-text-xs);
  color: var(--wao-intro-text-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}

.stage-content {
  padding: 20px;
  min-height: 312px;
  display: grid;
  align-content: start;
}

.scene-pane,
.wf-pane {
  display: grid;
  gap: 12px;
}

.mini-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: var(--wao-intro-radius-pill);
  font-size: var(--wao-intro-text-2xs);
  font-weight: 600;
  border: 1px solid var(--wao-intro-border);
  background: var(--wao-intro-surface-3);
  color: var(--wao-intro-text-2);
  white-space: nowrap;
}

.mini-pill-brand {
  background: var(--wao-intro-brand-soft);
  color: var(--wao-intro-brand-text);
  border-color: var(--wao-intro-brand-line);
}

.mini-pill-green {
  background: var(--wao-intro-success-soft);
  color: var(--wao-intro-success);
  border-color: var(--wao-intro-success-line);
}

.mini-pill-amber {
  background: var(--wao-intro-amber-soft);
  color: var(--wao-intro-amber);
  border-color: var(--wao-intro-amber-line);
}

.mini-pill-teal {
  background: var(--wao-intro-accent-soft);
  color: var(--wao-intro-accent);
  border-color: var(--wao-intro-accent-line);
}

.chat-bubble {
  padding: 14px 16px;
  border-radius: var(--wao-intro-radius-md);
  border: 1px solid var(--wao-intro-border);
  background: var(--wao-intro-surface-2);
  display: grid;
  gap: 7px;
}

.bubble-ai {
  border-color: var(--wao-intro-brand-line);
  background: var(--wao-intro-brand-soft);
}

.bubble-done {
  border-color: var(--wao-intro-success-line);
  background: var(--wao-intro-success-soft);
}

.bubble-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: var(--wao-intro-text-xs);
  color: var(--wao-intro-text);
}

.meta-hint {
  font-size: var(--wao-intro-text-xs);
  color: var(--wao-intro-text-3);
}

.meta-time {
  margin-left: auto;
  font-size: var(--wao-intro-text-2xs);
  color: var(--wao-intro-text-3);
}

.bubble-text {
  margin: 0;
  font-size: var(--wao-intro-text-sm);
  color: var(--wao-intro-text-2);
  line-height: 1.62;
}

.mention-tag {
  color: var(--wao-intro-brand-text);
  font-weight: 600;
}

.bubble-list {
  margin: 0;
  padding-left: 0;
  list-style: none;
  display: grid;
  gap: 5px;
  font-size: var(--wao-intro-text-sm);
  color: var(--wao-intro-text);
}

.quote-reply {
  padding: 11px 14px;
  border-radius: var(--wao-intro-radius-sm);
  border: 1px solid var(--wao-intro-border);
  background: var(--wao-intro-code-bg);
  display: grid;
  gap: 6px;
}

.quote-bar {
  padding-left: 10px;
  border-left: 2px solid var(--wao-intro-brand);
  font-size: var(--wao-intro-text-xs);
  color: var(--wao-intro-text-3);
}

.quote-body {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: var(--wao-intro-text-sm);
  color: var(--wao-intro-text-2);
}

.quote-body strong {
  color: var(--wao-intro-text);
}

/* Receipt Flow */
.receipt-flow {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 14px 16px;
  border-radius: var(--wao-intro-radius-md);
  border: 1px solid var(--wao-intro-border);
  background: var(--wao-intro-code-bg);
}

.receipt-step {
  display: grid;
  gap: 4px;
  justify-items: start;
}

.step-label {
  font-size: var(--wao-intro-text-2xs);
  color: var(--wao-intro-text-3);
}

.receipt-arrow {
  color: var(--wao-intro-text-3);
  font-size: var(--wao-intro-text-sm);
}

/* Needs You Decision Card */
.decision-card {
  padding: 16px 18px;
  border-radius: var(--wao-intro-radius-md);
  border: 1px solid var(--wao-intro-amber-line);
  background: var(--wao-intro-surface-2);
  display: grid;
  gap: 12px;
}

.decision-head,
.decision-foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.decision-title {
  font-size: var(--wao-intro-text-md);
  color: var(--wao-intro-text);
}

.decision-options {
  display: grid;
  gap: 8px;
}

.decision-opt {
  border: 1px solid var(--wao-intro-border-strong);
  background: var(--wao-intro-surface);
  color: var(--wao-intro-text-2);
  border-radius: var(--wao-intro-radius-sm);
  padding: 10px 12px;
  text-align: left;
  cursor: pointer;
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: var(--wao-intro-text-sm);
  transition:
    border-color 0.15s ease,
    background-color 0.15s ease;
}

.decision-opt.selected {
  border-color: var(--wao-intro-brand-line);
  background: var(--wao-intro-brand-soft);
  color: var(--wao-intro-text);
}

.opt-radio {
  width: 14px;
  height: 14px;
  border-radius: 50%;
  border: 2px solid var(--wao-intro-border-strong);
  flex-shrink: 0;
}

.decision-opt.selected .opt-radio {
  border-color: var(--wao-intro-brand);
  background: var(--wao-intro-brand);
}

.opt-text {
  flex: 1;
}

/* Workflow stage specifics */
.media-strip,
.doc-feature-row {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.media-tile,
.mini-card {
  padding: 12px 14px;
  border-radius: var(--wao-intro-radius-md);
  border: 1px solid var(--wao-intro-border);
  background: var(--wao-intro-code-bg);
  display: flex;
  align-items: flex-start;
  gap: 10px;
}

.mini-card {
  flex-direction: column;
  gap: 7px;
}

.mini-card-text {
  margin: 0;
  font-size: var(--wao-intro-text-xs);
  color: var(--wao-intro-text-2);
  line-height: 1.55;
}

.live-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  margin-top: 5px;
  flex-shrink: 0;
}

.live-green {
  background: var(--wao-intro-success);
}

.live-amber {
  background: var(--wao-intro-amber);
}

.draw-demo-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 14px 16px;
  border-radius: var(--wao-intro-radius-md);
  border: 1px solid var(--wao-intro-border);
  background: var(--wao-intro-code-bg);
}

.draw-node {
  padding: 6px 12px;
  border-radius: var(--wao-intro-radius-sm);
  border: 1px solid var(--wao-intro-border-strong);
  background: var(--wao-intro-surface-2);
  color: var(--wao-intro-text);
  font-size: var(--wao-intro-text-xs);
  font-weight: 600;
}

.draw-node-root {
  border-color: var(--wao-intro-brand-line);
  background: var(--wao-intro-brand-soft);
  color: var(--wao-intro-brand-text);
}

.draw-node-green {
  border-color: var(--wao-intro-success-line);
  background: var(--wao-intro-success-soft);
  color: var(--wao-intro-success);
}

.draw-plus {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: var(--wao-intro-brand);
  color: var(--wao-on-primary);
  display: inline-grid;
  place-items: center;
  font-size: var(--wao-intro-text-xs);
  font-weight: 700;
}

.voice-header-card {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  padding: 14px 16px;
  border-radius: var(--wao-intro-radius-md);
  border: 1px solid var(--wao-intro-border-strong);
  background: var(--wao-intro-code-bg);
}

.voice-wave {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 24px;
}

.wave-bar {
  width: 3px;
  border-radius: var(--wao-intro-radius-pill);
  background: var(--wao-intro-brand);
}
.wave-1 {
  height: 10px;
}
.wave-2 {
  height: 20px;
}
.wave-3 {
  height: 14px;
}
.wave-4 {
  height: 24px;
}
.wave-5 {
  height: 12px;
}

.voice-info {
  flex: 1;
  min-width: 160px;
  display: grid;
  gap: 2px;
  font-size: var(--wao-intro-text-sm);
  color: var(--wao-intro-text);
}

.rhythm-scale {
  padding: 14px 16px;
  border-radius: var(--wao-intro-radius-md);
  border: 1px solid var(--wao-intro-amber-line);
  background: var(--wao-intro-twilight-bg);
  display: grid;
  gap: 10px;
}

.scale-row {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: var(--wao-intro-text-xs);
}

.scale-time {
  font-family: var(--wao-font-mono);
  color: var(--wao-intro-text-3);
  width: 44px;
  flex-shrink: 0;
}

.scale-block {
  flex: 1;
  padding: 6px 10px;
  border-radius: var(--wao-intro-radius-xs);
  border: 1px solid var(--wao-intro-border);
  background: var(--wao-intro-surface-2);
  color: var(--wao-intro-text-2);
}

.scale-brand {
  border-color: var(--wao-intro-brand-line);
  background: var(--wao-intro-brand-soft);
  color: var(--wao-intro-text);
}

.scale-divider {
  flex: 1;
  height: 1px;
  background: var(--wao-intro-amber-line);
}

.weread-hero-card {
  padding: 15px 16px;
  border-radius: var(--wao-intro-radius-md);
  border: 1px solid var(--wao-intro-accent-line);
  background: var(--wao-intro-code-bg);
  display: grid;
  gap: 10px;
}

.weread-stat,
.weread-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.weread-actions {
  justify-content: flex-start;
}

.weread-quote {
  margin: 0;
  padding: 8px 12px;
  border-left: 2px solid var(--wao-intro-accent);
  font-size: var(--wao-intro-text-sm);
  color: var(--wao-intro-text);
  background: var(--wao-intro-accent-soft);
  border-radius: var(--wao-intro-radius-xs);
}

.wf-telemetry {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.wf-metric-box {
  padding: 12px 14px;
  border-radius: var(--wao-intro-radius-md);
  border: 1px solid var(--wao-intro-border);
  background: var(--wao-intro-code-bg);
  display: grid;
  gap: 4px;
}

.wf-metric-label {
  font-size: var(--wao-intro-text-2xs);
  color: var(--wao-intro-text-3);
}

.wf-metric-val {
  font-size: var(--wao-intro-text-xs);
  color: var(--wao-intro-text);
  font-weight: 600;
}

@media (max-width: 920px) {
  .split-layout,
  .workflow-layout {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 640px) {
  .intro-section {
    padding: 52px 0;
  }

  .media-strip,
  .doc-feature-row,
  .wf-telemetry {
    grid-template-columns: 1fr;
  }

  .stage-content {
    padding: 14px;
    min-height: 0;
  }
}
</style>
