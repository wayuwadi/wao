<script setup lang="ts">
import { computed, ref } from 'vue'
import { BRAND_LOGO_URL, HERO_TABS, type HeroTabId } from '@/data/introLanding'

const activeTab = ref<HeroTabId>('chat')
const currentTab = computed(
  () => HERO_TABS.find((tab) => tab.id === activeTab.value) ?? HERO_TABS[0]!,
)
</script>

<template>
  <div class="hero-window" data-testid="intro-hero-window">
    <div class="win-chrome">
      <div class="win-lights" aria-hidden="true">
        <span class="light-dot light-red" />
        <span class="light-dot light-yellow" />
        <span class="light-dot light-green" />
      </div>
      <div class="win-title" data-testid="hero-window-title">{{ currentTab.windowTitle }}</div>
      <div class="win-chrome-right">
        <span class="intro-pill pill-teal win-reading-pill">
          <svg class="pill-svg" viewBox="0 0 16 16" aria-hidden="true">
            <path
              d="M2.5 3.5h4.2c1 0 1.3.4 1.3 1.2v8.1c-.5-.4-1.2-.6-2-.6H2.5V3.5Zm11 0H9.3c-1 0-1.3.4-1.3 1.2v8.1c.5-.4 1.2-.6 2-.6h3.5V3.5Z"
              fill="none"
              stroke="currentColor"
              stroke-width="1.35"
              stroke-linejoin="round"
            />
          </svg>
          <span class="wao-tabular">本周阅读 6.4h</span>
        </span>
      </div>
    </div>

    <div class="win-body">
      <aside class="win-rail" role="tablist" aria-label="WAO 桌面端功能视图切换">
        <div class="rail-workspace">
          <img
            :src="BRAND_LOGO_URL"
            alt=""
            class="rail-logo"
            width="18"
            height="18"
            aria-hidden="true"
          />
          <span class="rail-space-name">Studio Alpha</span>
        </div>

        <button
          v-for="tab in HERO_TABS"
          :key="tab.id"
          type="button"
          role="tab"
          class="rail-btn"
          :class="{ active: activeTab === tab.id }"
          :aria-selected="activeTab === tab.id"
          :data-testid="`hero-tab-${tab.id}`"
          @click="activeTab = tab.id"
        >
          <span class="rail-btn-left">
            <svg v-if="tab.id === 'chat'" class="rail-icon" viewBox="0 0 16 16" aria-hidden="true">
              <path
                d="M3 3.5h10a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H6.5L3 14v-2.5H3a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1Z"
                fill="none"
                stroke="currentColor"
                stroke-width="1.35"
                stroke-linejoin="round"
              />
            </svg>
            <svg
              v-else-if="tab.id === 'kb'"
              class="rail-icon"
              viewBox="0 0 16 16"
              aria-hidden="true"
            >
              <path
                d="M4 2.5h5.5L12.5 5.5v8a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1Zm5 0v3h3"
                fill="none"
                stroke="currentColor"
                stroke-width="1.35"
                stroke-linejoin="round"
              />
            </svg>
            <svg
              v-else-if="tab.id === 'board'"
              class="rail-icon"
              viewBox="0 0 16 16"
              aria-hidden="true"
            >
              <rect
                x="2"
                y="6"
                width="4"
                height="4"
                rx="1"
                fill="none"
                stroke="currentColor"
                stroke-width="1.35"
              />
              <rect
                x="10"
                y="2.5"
                width="4"
                height="3.5"
                rx="1"
                fill="none"
                stroke="currentColor"
                stroke-width="1.35"
              />
              <rect
                x="10"
                y="10"
                width="4"
                height="3.5"
                rx="1"
                fill="none"
                stroke="currentColor"
                stroke-width="1.35"
              />
              <path
                d="M6 8h2V4.2h2M8 8v3.8h2"
                fill="none"
                stroke="currentColor"
                stroke-width="1.35"
                stroke-linecap="round"
              />
            </svg>
            <svg v-else class="rail-icon" viewBox="0 0 16 16" aria-hidden="true">
              <rect
                x="2.5"
                y="2.5"
                width="11"
                height="11"
                rx="2.5"
                fill="none"
                stroke="currentColor"
                stroke-width="1.35"
              />
              <path
                d="m5.5 8.1 1.7 1.7 3.5-3.6"
                fill="none"
                stroke="currentColor"
                stroke-width="1.45"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
            <span>{{ tab.label }}</span>
          </span>
          <span
            v-if="tab.shortBadge"
            class="rail-badge"
            :class="`rail-badge-${tab.badgeTone ?? 'brand'}`"
          >
            {{ tab.shortBadge }}
          </span>
        </button>

        <div class="rail-footer-meta">
          <span class="rail-status-dot" aria-hidden="true" />
          <span class="rail-status-text">{{ currentTab.statusText }}</span>
        </div>
      </aside>

      <div class="win-stage" role="tabpanel" :data-active-hero="activeTab">
        <!-- Tab 1: Chat -->
        <div v-if="activeTab === 'chat'" class="stage-pane">
          <div class="stage-head">
            <div class="stage-head-left">
              <strong class="stage-title">产品设计讨论 · 双人空间</strong>
              <span class="stage-sub wao-tabular">实时加密会话 · 3 条关联沉淀</span>
            </div>
            <div class="stage-badges">
              <span class="intro-pill pill-green">● 电脑在线</span>
              <span class="intro-pill">伴随摄像头 · 静音</span>
            </div>
          </div>

          <div class="mock-chat-stream">
            <div class="mock-card">
              <div class="mock-msg-meta">
                <span class="mock-avatar mock-avatar-a">林</span>
                <strong>林舟</strong>
                <span class="mock-time wao-tabular">10:18</span>
              </div>
              <p class="mock-body">
                <strong>方案评审结论</strong>：优先完成三主题对比度自检与双模式复制，确认无误后打包桌面更新。
              </p>
              <div class="mock-chip-row">
                <span class="intro-pill pill-green">✓ Orca Done</span>
                <span class="intro-pill pill-amber">已转待办 · ↩ 溯源</span>
                <span class="intro-pill">复制：纯文本 / Markdown</span>
              </div>
            </div>

            <div class="mock-card mock-card-brand">
              <div class="mock-msg-meta">
                <span class="mock-avatar mock-avatar-ai">AI</span>
                <strong>数字分身</strong>
                <span class="intro-pill pill-brand">引用免 @ 续聊</span>
                <span class="mock-time wao-tabular">10:19</span>
              </div>
              <p class="mock-body">
                已将讨论沉淀为 <strong>3 条可执行待办</strong> 与
                <strong>1 篇知识库复盘</strong>，并同步生成脱敏结单摘要。
              </p>
              <div class="mock-summary-strip wao-tabular">
                <span>待办 +3</span>
                <span class="strip-sep">·</span>
                <span>知识库 +1</span>
                <span class="strip-sep">·</span>
                <span>耗时 1.4s</span>
              </div>
            </div>

            <div class="mock-composer">
              <span class="mock-slash">/</span>
              <span class="mock-placeholder">输入消息，或键入 /todo /note /twin 快速调用…</span>
              <span class="mock-kbd wao-mono">⌘ Enter</span>
            </div>
          </div>
        </div>

        <!-- Tab 2: Knowledge Base -->
        <div v-else-if="activeTab === 'kb'" class="stage-pane">
          <div class="stage-head">
            <div class="stage-head-left">
              <strong class="stage-title">Q2 产品体验路线图 · 块级文档</strong>
              <span class="stage-sub wao-tabular">6 点手柄转块 · ⌥↑↓ 键盘调序</span>
            </div>
            <div class="stage-badges">
              <span class="intro-pill pill-teal">送到微信读书</span>
              <span class="intro-pill pill-brand">Mermaid 实时预览</span>
            </div>
          </div>

          <div class="mock-doc-shell">
            <div class="mock-doc-block">
              <span class="block-grip" aria-hidden="true">⋮⋮</span>
              <div class="block-content">
                <div class="doc-h2">核心体验原则：克制、顺手、上下文不丢</div>
                <p class="doc-p">
                  从 AI 聊天复制 Markdown 自动排版，并在右下角保留 4 秒「改回纯文本」轻提示。
                </p>
              </div>
            </div>

            <div class="mock-callout">
              <span class="callout-badge">提示块</span>
              <span>点击左上角图标就地换色；表格支持 6 档柔色底纹与三主题自动高对比度。</span>
            </div>

            <div class="mock-mermaid-split">
              <div class="mermaid-code wao-mono">
                <div class="code-head">
                  <span>mermaid</span>
                  <span>左码右图</span>
                </div>
                <div class="code-line">flowchart LR</div>
                <div class="code-line">&nbsp;&nbsp;Chat[消息] --&gt; Todo[待办]</div>
                <div class="code-line">&nbsp;&nbsp;Todo --&gt; Done[Orca Done]</div>
              </div>
              <div class="mermaid-preview">
                <span class="flow-node">消息</span>
                <span class="flow-arrow">→</span>
                <span class="flow-node flow-node-brand">待办</span>
                <span class="flow-arrow">→</span>
                <span class="flow-node flow-node-green">Done</span>
              </div>
            </div>
          </div>
        </div>

        <!-- Tab 3: Mindmap & Flowchart Board -->
        <div v-else-if="activeTab === 'board'" class="stage-pane">
          <div class="stage-head">
            <div class="stage-head-left">
              <strong class="stage-title">系统架构脑图 · 无框原生画板</strong>
              <span class="stage-sub">Tab 生子主题 · Enter 生同级 · 流程图四向「+」生长柄</span>
            </div>
            <div class="stage-badges">
              <span class="intro-pill pill-brand">⌘⇧C 复制 @2x PNG</span>
            </div>
          </div>

          <div class="mock-board-canvas">
            <svg
              class="board-svg"
              viewBox="0 0 560 190"
              role="img"
              aria-label="WAO 无框思维导图交互示意"
            >
              <path
                d="M150 95 C195 95, 200 38, 250 38"
                fill="none"
                class="board-edge board-edge-brand"
                stroke-width="2"
              />
              <path
                d="M150 95 C195 95, 200 95, 250 95"
                fill="none"
                class="board-edge board-edge-teal"
                stroke-width="2"
              />
              <path
                d="M150 95 C195 95, 200 152, 250 152"
                fill="none"
                class="board-edge board-edge-amber"
                stroke-width="2"
              />
              <path
                d="M372 38 C404 38, 408 26, 434 26"
                fill="none"
                class="board-edge board-edge-muted"
                stroke-width="1.5"
              />
              <path
                d="M372 38 C404 38, 408 52, 434 52"
                fill="none"
                class="board-edge board-edge-muted"
                stroke-width="1.5"
              />
              <path
                d="M372 95 C404 95, 408 95, 434 95"
                fill="none"
                class="board-edge board-edge-muted"
                stroke-width="1.5"
              />
              <path
                d="M372 152 C404 152, 408 152, 434 152"
                fill="none"
                class="board-edge board-edge-muted"
                stroke-width="1.5"
              />

              <rect x="20" y="73" width="130" height="44" rx="10" class="board-root-box" />
              <text x="85" y="100" text-anchor="middle" class="board-root-text">WAO Life OS</text>

              <rect x="250" y="21" width="122" height="34" rx="8" class="board-branch-box" />
              <text x="311" y="42" text-anchor="middle" class="board-branch-text">实时协同沟通</text>

              <rect x="250" y="78" width="122" height="34" rx="8" class="board-branch-box" />
              <text x="311" y="99" text-anchor="middle" class="board-branch-text">块文档与小记</text>

              <rect x="250" y="135" width="122" height="34" rx="8" class="board-branch-box" />
              <text x="311" y="156" text-anchor="middle" class="board-branch-text">Orca 数字分身</text>

              <text x="442" y="30" class="board-leaf-text">双模式复制</text>
              <text x="442" y="56" class="board-leaf-text">伴随共享屏幕</text>
              <text x="442" y="99" class="board-leaf-text">Mermaid 预览</text>
              <text x="442" y="156" class="board-leaf-text">✓ 结单回执</text>

              <circle cx="384" cy="95" r="9" class="board-plus-circle" />
              <text x="384" y="99" text-anchor="middle" class="board-plus-text">+</text>
            </svg>
            <div class="board-caption">
              <span class="intro-pill">6 套飞书语义配色</span>
              <span class="intro-pill">中文 IME 零吞字</span>
              <span class="intro-pill pill-teal">磁吸智能连线</span>
            </div>
          </div>
        </div>

        <!-- Tab 4: Daily Todo & Rhythm -->
        <div v-else class="stage-pane">
          <div class="stage-head">
            <div class="stage-head-left">
              <strong class="stage-title">今日重点 · 晨间整理胶囊已就位</strong>
              <span class="stage-sub wao-tabular">纯画布时间锚点 · 0 弹窗打扰</span>
            </div>
            <div class="stage-badges">
              <span class="intro-pill pill-amber wao-tabular">下班底线 19:30</span>
            </div>
          </div>

          <div class="mock-todo-grid">
            <div class="mock-todo-list">
              <div class="todo-row todo-done">
                <span class="todo-check todo-check-done" aria-hidden="true">✓</span>
                <span class="todo-text">核对官网三主题对比度与响应式栅格</span>
                <span class="intro-pill pill-brand">↩ 跳回原消息</span>
              </div>
              <div class="todo-row">
                <span class="todo-check" aria-hidden="true" />
                <span class="todo-text">整理本周微信读书《设计心理学》3 条划线</span>
                <span class="intro-pill pill-teal">阅读飞轮</span>
              </div>
              <div class="todo-row">
                <span class="todo-check" aria-hidden="true" />
                <span class="todo-text">晚间 15 分钟闭眼呼吸与喝水节奏打卡</span>
                <span class="intro-pill">轻陪伴</span>
              </div>
            </div>

            <div class="mock-twilight-card">
              <div class="twilight-row wao-tabular">
                <span class="twilight-hour">18:00</span>
                <span class="twilight-slot">收尾复盘 · 同步小记</span>
              </div>
              <div class="twilight-anchor wao-tabular">
                <span>19:30</span>
                <span class="twilight-line" />
                <span class="twilight-tag">下班底线 · 轻暮区</span>
              </div>
              <div class="twilight-row twilight-evening wao-tabular">
                <span class="twilight-hour">21:00</span>
                <span class="twilight-slot">娃与娃Time · 深空柔和模式</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.hero-window {
  background: var(--wao-intro-surface);
  border: 1px solid var(--wao-intro-border-strong);
  border-radius: var(--wao-intro-radius-lg);
  box-shadow: var(--wao-intro-shadow-window);
  overflow: hidden;
  text-align: left;
}

.win-chrome {
  display: grid;
  grid-template-columns: auto 1fr auto;
  align-items: center;
  gap: 12px;
  padding: 11px 16px;
  background: var(--wao-intro-surface-2);
  border-bottom: 1px solid var(--wao-intro-border);
}

.win-lights {
  display: inline-flex;
  align-items: center;
  gap: 7px;
}

.light-dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  display: inline-block;
}
.light-red {
  background: var(--wao-intro-dot-close);
}
.light-yellow {
  background: var(--wao-intro-dot-minimize);
}
.light-green {
  background: var(--wao-intro-dot-zoom);
}

.win-title {
  font-size: var(--wao-intro-text-xs);
  color: var(--wao-intro-text-3);
  font-family: var(--wao-font-mono);
  text-align: center;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}

.win-chrome-right {
  display: inline-flex;
  align-items: center;
}

.pill-svg {
  width: 13px;
  height: 13px;
  flex-shrink: 0;
}

.win-body {
  display: grid;
  grid-template-columns: 186px minmax(0, 1fr);
  height: 396px;
}

.win-rail {
  background: var(--wao-intro-surface-2);
  border-right: 1px solid var(--wao-intro-border);
  padding: 14px 10px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.rail-workspace {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 10px 12px;
  margin-bottom: 4px;
  border-bottom: 1px solid var(--wao-intro-border);
}

.rail-logo {
  width: 18px;
  height: 18px;
  flex-shrink: 0;
}

.rail-space-name {
  font-size: var(--wao-intro-text-xs);
  font-weight: 600;
  color: var(--wao-intro-text);
  letter-spacing: -0.01em;
}

.rail-btn {
  border: 1px solid transparent;
  background: transparent;
  color: var(--wao-intro-text-2);
  text-align: left;
  padding: 8px 10px;
  border-radius: var(--wao-intro-radius-sm);
  font-size: var(--wao-intro-text-sm);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  transition:
    background-color 0.16s ease,
    border-color 0.16s ease,
    color 0.16s ease;
}

.rail-btn:hover {
  background: var(--wao-intro-surface-3);
  color: var(--wao-intro-text);
}

.rail-btn.active {
  background: var(--wao-intro-brand-soft);
  border-color: var(--wao-intro-brand-line);
  color: var(--wao-intro-text);
  font-weight: 600;
}

.rail-btn-left {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.rail-icon {
  width: 15px;
  height: 15px;
  flex-shrink: 0;
}

.rail-badge {
  font-size: var(--wao-intro-text-2xs);
  font-family: var(--wao-font-mono);
  padding: 1px 6px;
  border-radius: var(--wao-intro-radius-pill);
  font-weight: 600;
  flex-shrink: 0;
}

.rail-badge-green {
  background: var(--wao-intro-success-soft);
  color: var(--wao-intro-success);
}
.rail-badge-brand {
  background: var(--wao-intro-brand-soft);
  color: var(--wao-intro-brand-text);
}
.rail-badge-teal {
  background: var(--wao-intro-accent-soft);
  color: var(--wao-intro-accent);
}
.rail-badge-amber {
  background: var(--wao-intro-amber-soft);
  color: var(--wao-intro-amber);
}

.rail-footer-meta {
  margin-top: auto;
  padding: 10px 10px 2px;
  border-top: 1px solid var(--wao-intro-border);
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: var(--wao-intro-text-2xs);
  color: var(--wao-intro-text-3);
}

.rail-status-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--wao-intro-success);
  flex-shrink: 0;
}

.rail-status-text {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.win-stage {
  padding: 18px 22px;
  min-width: 0;
  height: 100%;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.stage-pane {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 12px;
  flex: 1;
  min-height: 0;
  min-width: 0;
}

.stage-pane > * {
  min-width: 0;
}

.stage-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--wao-intro-border);
}

.stage-head-left {
  display: grid;
  gap: 2px;
  min-width: 0;
}

.stage-title {
  font-size: var(--wao-intro-text-base);
  color: var(--wao-intro-text);
  font-weight: 600;
}

.stage-sub {
  font-size: var(--wao-intro-text-xs);
  color: var(--wao-intro-text-3);
}

.stage-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

.intro-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border-radius: var(--wao-intro-radius-pill);
  font-size: var(--wao-intro-text-2xs);
  font-weight: 600;
  border: 1px solid var(--wao-intro-border);
  background: var(--wao-intro-surface-2);
  color: var(--wao-intro-text-2);
  white-space: nowrap;
}

.pill-green {
  background: var(--wao-intro-success-soft);
  color: var(--wao-intro-success);
  border-color: var(--wao-intro-success-line);
}
.pill-amber {
  background: var(--wao-intro-amber-soft);
  color: var(--wao-intro-amber);
  border-color: var(--wao-intro-amber-line);
}
.pill-teal {
  background: var(--wao-intro-accent-soft);
  color: var(--wao-intro-accent);
  border-color: var(--wao-intro-accent-line);
}
.pill-brand {
  background: var(--wao-intro-brand-soft);
  color: var(--wao-intro-brand-text);
  border-color: var(--wao-intro-brand-line);
}

/* Chat Tab */
.mock-chat-stream {
  display: grid;
  gap: 10px;
  min-width: 0;
}

.mock-card {
  padding: 13px 15px;
  border-radius: var(--wao-intro-radius-md);
  border: 1px solid var(--wao-intro-border);
  background: var(--wao-intro-surface-2);
  display: grid;
  gap: 8px;
  min-width: 0;
}

.mock-card-brand {
  border-color: var(--wao-intro-brand-line);
  background: var(--wao-intro-brand-soft);
}

.mock-msg-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: var(--wao-intro-text-xs);
  color: var(--wao-intro-text);
}

.mock-avatar {
  width: 22px;
  height: 22px;
  border-radius: 50%;
  display: inline-grid;
  place-items: center;
  font-size: var(--wao-intro-text-2xs);
  font-weight: 700;
  flex-shrink: 0;
}

.mock-avatar-a {
  background: var(--wao-intro-surface-3);
  color: var(--wao-intro-text);
  border: 1px solid var(--wao-intro-border-strong);
}

.mock-avatar-ai {
  background: var(--wao-intro-brand);
  color: var(--wao-on-primary);
}

.mock-time {
  margin-left: auto;
  font-size: var(--wao-intro-text-2xs);
  color: var(--wao-intro-text-3);
}

.mock-body {
  margin: 0;
  font-size: var(--wao-intro-text-sm);
  color: var(--wao-intro-text-2);
  line-height: 1.6;
}

.mock-body strong {
  color: var(--wao-intro-text);
}

.mock-chip-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.mock-summary-strip {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: var(--wao-intro-text-2xs);
  font-family: var(--wao-font-mono);
  color: var(--wao-intro-text-2);
}

.strip-sep {
  color: var(--wao-intro-text-3);
}

.mock-composer {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 12px;
  border-radius: var(--wao-intro-radius-sm);
  border: 1px solid var(--wao-intro-border-strong);
  background: var(--wao-intro-code-bg);
  font-size: var(--wao-intro-text-xs);
  color: var(--wao-intro-text-3);
  min-width: 0;
  overflow: hidden;
}

.mock-slash {
  display: inline-grid;
  place-items: center;
  width: 20px;
  height: 20px;
  border-radius: var(--wao-intro-radius-xs);
  background: var(--wao-intro-brand-soft);
  color: var(--wao-intro-brand-text);
  font-family: var(--wao-font-mono);
  font-weight: 700;
}

.mock-placeholder {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.mock-kbd {
  padding: 2px 6px;
  border-radius: var(--wao-intro-radius-xs);
  border: 1px solid var(--wao-intro-border-strong);
  background: var(--wao-intro-surface-2);
  color: var(--wao-intro-text-2);
  font-size: var(--wao-intro-text-2xs);
  flex-shrink: 0;
}

/* KB Tab */
.mock-doc-shell {
  display: grid;
  gap: 12px;
}

.mock-doc-block {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 12px 14px;
  border-radius: var(--wao-intro-radius-md);
  border: 1px solid var(--wao-intro-border);
  background: var(--wao-intro-surface-2);
}

.block-grip {
  color: var(--wao-intro-text-3);
  font-family: var(--wao-font-mono);
  padding-top: 2px;
  user-select: none;
}

.block-content {
  display: grid;
  gap: 4px;
}

.doc-h2 {
  font-size: var(--wao-intro-text-base);
  font-weight: 700;
  color: var(--wao-intro-text);
}

.doc-p {
  margin: 0;
  font-size: var(--wao-intro-text-sm);
  color: var(--wao-intro-text-2);
}

.mock-callout {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  border-radius: var(--wao-intro-radius-sm);
  background: var(--wao-intro-brand-soft);
  border: 1px solid var(--wao-intro-brand-line);
  font-size: var(--wao-intro-text-sm);
  color: var(--wao-intro-text);
}

.callout-badge {
  padding: 2px 7px;
  border-radius: var(--wao-intro-radius-xs);
  background: var(--wao-intro-brand);
  color: var(--wao-on-primary);
  font-size: var(--wao-intro-text-2xs);
  font-weight: 600;
}

.mock-mermaid-split {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}

.mermaid-code {
  padding: 10px 12px;
  border-radius: var(--wao-intro-radius-sm);
  background: var(--wao-intro-code-bg);
  border: 1px solid var(--wao-intro-border);
  font-size: var(--wao-intro-text-xs);
  color: var(--wao-intro-text-2);
  display: grid;
  gap: 3px;
}

.code-head {
  display: flex;
  justify-content: space-between;
  font-size: var(--wao-intro-text-2xs);
  color: var(--wao-intro-text-3);
  margin-bottom: 4px;
}

.mermaid-preview {
  padding: 12px;
  border-radius: var(--wao-intro-radius-sm);
  background: var(--wao-intro-surface-2);
  border: 1px solid var(--wao-intro-border);
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  flex-wrap: wrap;
}

.flow-node {
  padding: 5px 11px;
  border-radius: var(--wao-intro-radius-xs);
  border: 1px solid var(--wao-intro-border-strong);
  background: var(--wao-intro-surface-3);
  color: var(--wao-intro-text);
  font-size: var(--wao-intro-text-xs);
  font-weight: 600;
}

.flow-node-brand {
  border-color: var(--wao-intro-brand-line);
  background: var(--wao-intro-brand-soft);
  color: var(--wao-intro-brand-text);
}

.flow-node-green {
  border-color: var(--wao-intro-success-line);
  background: var(--wao-intro-success-soft);
  color: var(--wao-intro-success);
}

.flow-arrow {
  color: var(--wao-intro-text-3);
  font-size: var(--wao-intro-text-xs);
}

/* Board Tab */
.mock-board-canvas {
  border-radius: var(--wao-intro-radius-md);
  border: 1px solid var(--wao-intro-border);
  background: var(--wao-intro-code-bg);
  background-image: radial-gradient(var(--wao-intro-grid-dot) 1px, transparent 1px);
  background-size: 16px 16px;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 10px;
  flex: 1;
  min-height: 0;
  max-height: 274px;
}

.board-svg {
  width: 100%;
  max-height: 206px;
  height: auto;
  display: block;
  margin: auto 0;
}

.board-edge-brand {
  stroke: var(--wao-intro-brand);
}
.board-edge-teal {
  stroke: var(--wao-intro-accent);
}
.board-edge-amber {
  stroke: var(--wao-intro-amber);
}
.board-edge-muted {
  stroke: var(--wao-intro-border-strong);
}

.board-root-box {
  fill: var(--wao-intro-brand-soft);
  stroke: var(--wao-intro-brand);
  stroke-width: 1.6;
}

.board-root-text {
  fill: var(--wao-intro-text);
  font-size: var(--wao-intro-text-base);
  font-weight: 700;
}

.board-branch-box {
  fill: var(--wao-intro-surface-2);
  stroke: var(--wao-intro-border-strong);
  stroke-width: 1.2;
}

.board-branch-text {
  fill: var(--wao-intro-text);
  font-size: var(--wao-intro-text-xs);
  font-weight: 600;
}

.board-leaf-text {
  fill: var(--wao-intro-text-2);
  font-size: var(--wao-intro-text-xs);
}

.board-plus-circle {
  fill: var(--wao-intro-brand);
}

.board-plus-text {
  fill: var(--wao-on-primary);
  font-size: var(--wao-intro-text-xs);
  font-weight: 700;
}

.board-caption {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

/* Todo Tab */
.mock-todo-grid {
  display: grid;
  gap: 12px;
}

.mock-todo-list {
  display: grid;
  gap: 8px;
}

.todo-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  padding: 10px 13px;
  border-radius: var(--wao-intro-radius-sm);
  border: 1px solid var(--wao-intro-border);
  background: var(--wao-intro-surface-2);
  font-size: var(--wao-intro-text-sm);
  color: var(--wao-intro-text);
}

.todo-done .todo-text {
  color: var(--wao-intro-text-2);
  text-decoration: line-through;
}

.todo-check {
  width: 17px;
  height: 17px;
  border-radius: var(--wao-intro-radius-xs);
  border: 1.5px solid var(--wao-intro-border-strong);
  display: inline-grid;
  place-items: center;
  font-size: var(--wao-intro-text-2xs);
  flex-shrink: 0;
}

.todo-check-done {
  background: var(--wao-intro-success-soft);
  border-color: var(--wao-intro-success);
  color: var(--wao-intro-success);
  font-weight: 700;
}

.todo-text {
  flex: 1;
  min-width: 140px;
}

.mock-twilight-card {
  padding: 12px 14px;
  border-radius: var(--wao-intro-radius-md);
  border: 1px solid var(--wao-intro-amber-line);
  background: var(--wao-intro-twilight-bg);
  display: grid;
  gap: 8px;
}

.twilight-row {
  display: flex;
  align-items: center;
  gap: 12px;
  font-size: var(--wao-intro-text-xs);
  color: var(--wao-intro-text-2);
}

.twilight-hour {
  font-family: var(--wao-font-mono);
  color: var(--wao-intro-text-3);
  width: 42px;
}

.twilight-anchor {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: var(--wao-intro-text-xs);
  font-family: var(--wao-font-mono);
  color: var(--wao-intro-amber);
  font-weight: 600;
}

.twilight-line {
  flex: 1;
  height: 1px;
  background: var(--wao-intro-amber-line);
}

.twilight-tag {
  padding: 2px 8px;
  border-radius: var(--wao-intro-radius-pill);
  background: var(--wao-intro-amber-soft);
  color: var(--wao-intro-amber);
  font-size: var(--wao-intro-text-2xs);
}

@media (max-width: 760px) {
  .win-chrome {
    grid-template-columns: auto 1fr;
    padding: 10px 12px;
  }

  .win-chrome-right {
    display: none;
  }

  .win-title {
    text-align: right;
  }

  .win-body {
    grid-template-columns: 1fr;
    height: auto;
    min-height: 0;
  }

  .win-rail {
    border-right: 0;
    border-bottom: 1px solid var(--wao-intro-border);
    flex-direction: row;
    flex-wrap: wrap;
    padding: 10px;
    gap: 6px;
  }

  .rail-workspace,
  .rail-footer-meta {
    display: none;
  }

  .rail-btn {
    flex: 1 1 calc(50% - 6px);
    padding: 7px 9px;
    font-size: var(--wao-intro-text-xs);
  }

  .win-stage {
    padding: 14px;
    height: auto;
    overflow: visible;
  }

  .mock-board-canvas {
    max-height: none;
  }

  .mock-mermaid-split {
    grid-template-columns: 1fr;
  }
}
</style>
