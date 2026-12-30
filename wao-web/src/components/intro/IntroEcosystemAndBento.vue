<script setup lang="ts">
import {
  BENTO_DETAILS,
  ECOSYSTEM_INTEGRATIONS,
  type BentoDetailItem,
} from '@/data/introLanding'

const emit = defineEmits<{
  inspect: [item: BentoDetailItem]
}>()
</script>

<template>
  <!-- Section 4: Open Ecosystem & Dual-Device Relay -->
  <section id="ecosystem" class="intro-section">
    <div class="sec-head">
      <div class="sec-kicker">Open Ecosystem &amp; Relay</div>
      <h2 class="sec-title">接入你的 AI 队友，手机与电脑无缝接力</h2>
      <p class="sec-desc">
        开放对接你本机的 Orca 中继、Codex / AGY 额度、微信输入法录音笔与微信读书官方
        API；离开桌面后，iOS 原生端继续推进待办、记小记与接收结单回执。
      </p>
    </div>

    <!-- Upper strip: 4 open integrations -->
    <div class="eco-strip">
      <article v-for="item in ECOSYSTEM_INTEGRATIONS" :key="item.id" class="eco-pill-card">
        <div class="eco-pill-head">
          <span class="eco-tag" :class="`eco-tag-${item.tone}`">{{ item.tag }}</span>
          <span class="eco-metric wao-mono">{{ item.metric }}</span>
        </div>
        <h3 class="eco-name">{{ item.name }}</h3>
        <p class="eco-summary">{{ item.summary }}</p>
      </article>
    </div>

    <!-- Lower showcase: macOS Desktop + iOS Native Phone dual-device frame -->
    <div class="dual-device-grid">
      <!-- macOS Floating Window Composition -->
      <div class="device-card mac-device">
        <div class="device-head">
          <div>
            <span class="device-kicker wao-mono">macOS Desktop</span>
            <h3 class="device-title">独立浮动聊天窗 + 桌面中继</h3>
          </div>
          <span class="eco-tag eco-tag-brand">多窗协作</span>
        </div>

        <div class="mac-window-frame">
          <div class="mac-bar">
            <div class="mac-dots" aria-hidden="true">
              <span class="m-red" />
              <span class="m-yellow" />
              <span class="m-green" />
            </div>
            <span class="mac-url wao-mono">独立浮动窗口 · 置顶不抢焦</span>
            <span class="eco-tag eco-tag-green">⌘⇧Y 就绪</span>
          </div>

          <div class="mac-content">
            <div class="mac-panel">
              <div class="mac-panel-title">
                <strong>双人浮动对话</strong>
                <span class="eco-metric wao-mono">SSE · 12ms</span>
              </div>
              <p class="mac-panel-body">
                边审设计稿边在置顶独立聊天窗确认改动，无需来回切换主窗口标签页。
              </p>
              <div class="mac-chips">
                <span class="mini-chip chip-green">✓ Orca Done</span>
                <span class="mini-chip">独立画板窗</span>
                <span class="mini-chip">全局查词窗</span>
              </div>
            </div>

            <div class="mac-panel mac-panel-sub">
              <div class="mac-panel-title">
                <strong>本机额度与中继健康度</strong>
                <span class="mini-chip chip-teal wao-tabular">Codex · AGY 正常</span>
              </div>
              <div class="quota-bars wao-tabular">
                <div class="quota-row">
                  <span>Orca Relay</span>
                  <div class="bar-track"><div class="bar-fill bar-brand" /></div>
                  <span>在线</span>
                </div>
                <div class="quota-row">
                  <span>WeType Sync</span>
                  <div class="bar-track"><div class="bar-fill bar-teal" /></div>
                  <span>静默</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- iOS Native Phone Frame -->
      <div class="device-card ios-device">
        <div class="device-head">
          <div>
            <span class="device-kicker wao-mono">iOS Native</span>
            <h3 class="device-title">掌上轻快接力</h3>
          </div>
          <span class="eco-tag eco-tag-teal">离线优先</span>
        </div>

        <div class="iphone-shell">
          <div class="iphone-notch" aria-hidden="true" />
          <div class="iphone-status wao-tabular">
            <span>09:41</span>
            <span>WAO iOS</span>
          </div>

          <div class="iphone-card">
            <div class="iphone-card-top">
              <strong>Orca 结单回执</strong>
              <span class="mini-chip chip-green">✓ Done</span>
            </div>
            <p class="iphone-card-text">首页深色对比度已自检闭环，可随时复核发布。</p>
          </div>

          <div class="iphone-card iphone-card-teal">
            <div class="iphone-card-top">
              <strong>微信读书书房</strong>
              <span class="wao-mono iphone-metric wao-tabular">6.4h</span>
            </div>
            <p class="iphone-card-text">《设计心理学》已读 68% · 刚刚沉淀 1 条划线小记</p>
          </div>

          <div class="iphone-card">
            <div class="iphone-card-top">
              <strong>今日待办</strong>
              <span class="mini-chip chip-amber wao-tabular">2 / 3</span>
            </div>
            <p class="iphone-card-text">离线草稿已本地落盘，联网自动幂等同步。</p>
          </div>

          <div class="iphone-tabbar">
            <span class="tab-active">消息</span>
            <span>待办</span>
            <span>小记</span>
            <span>阅读</span>
            <span>设置</span>
          </div>
        </div>
      </div>
    </div>
  </section>

  <!-- Section 5: 12-tile Bento Details -->
  <section id="details" class="intro-section">
    <div class="sec-head">
      <div class="sec-kicker">Crafted, End to End</div>
      <h2 class="sec-title">每一处细节，都为顺手而生。</h2>
      <p class="sec-desc">
        12 项真实打磨的高频微体验，点击任意卡片即可弹出检视细节。
      </p>
    </div>

    <div class="bento-grid" data-testid="intro-bento-grid">
      <button
        v-for="item in BENTO_DETAILS"
        :key="item.id"
        type="button"
        class="bento-tile"
        :data-testid="`bento-tile-${item.id}`"
        @click="emit('inspect', item)"
      >
        <div class="tile-head">
          <span class="tile-cat">{{ item.category }}</span>
          <span class="tile-inspect wao-mono">Click to inspect</span>
        </div>

        <h3 class="tile-title">{{ item.title }}</h3>

        <!-- Tailored miniature UI slice -->
        <div class="tile-slice">
          <div v-if="item.id === 'three-themes'" class="swatch-slice">
            <span class="swatch-dot swatch-dark" title="暗黑" />
            <span class="swatch-dot swatch-light" title="浅色" />
            <span class="swatch-dot swatch-cyber" title="赛博" />
            <span class="slice-label">{{ item.sliceLabel }}</span>
          </div>
          <div v-else-if="item.id === 'table-code'" class="table-slice" data-testid="bento-table-dots">
            <span class="cell-tone cell-neutral" />
            <span class="cell-tone cell-brand" />
            <span class="cell-tone cell-green" />
            <span class="cell-tone cell-amber" />
            <span class="cell-tone cell-teal" />
            <span class="cell-tone cell-rose" />
            <span class="slice-label">{{ item.sliceLabel }}</span>
          </div>
          <div v-else class="slice-main">
            <span class="slice-label">{{ item.sliceLabel }}</span>
          </div>
          <span class="slice-arrow" aria-hidden="true">↗</span>
        </div>

        <div class="tile-foot wao-mono">
          <span>{{ item.sliceMeta }}</span>
          <span class="tile-status">{{ item.tileBadge }}</span>
        </div>
      </button>
    </div>
  </section>
</template>

<style scoped>
.intro-section {
  padding: 72px 0;
  border-top: 1px solid var(--wao-intro-border);
}

.sec-head {
  max-width: 680px;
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

/* Ecosystem Strip */
.eco-strip {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
  margin-bottom: 20px;
}

.eco-pill-card {
  background: var(--wao-intro-surface);
  border: 1px solid var(--wao-intro-border);
  border-radius: var(--wao-intro-radius-md);
  padding: 16px;
  display: grid;
  gap: 8px;
  align-content: start;
}

.eco-pill-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.eco-tag {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: var(--wao-intro-radius-pill);
  font-size: var(--wao-intro-text-2xs);
  font-weight: 600;
  white-space: nowrap;
}

.eco-tag-brand {
  background: var(--wao-intro-brand-soft);
  color: var(--wao-intro-brand-text);
}
.eco-tag-teal {
  background: var(--wao-intro-accent-soft);
  color: var(--wao-intro-accent);
}
.eco-tag-amber {
  background: var(--wao-intro-amber-soft);
  color: var(--wao-intro-amber);
}
.eco-tag-green {
  background: var(--wao-intro-success-soft);
  color: var(--wao-intro-success);
}

.eco-metric {
  font-size: var(--wao-intro-text-2xs);
  color: var(--wao-intro-text-3);
}

.eco-name {
  margin: 0;
  font-size: var(--wao-intro-text-base);
  color: var(--wao-intro-text);
  font-weight: 600;
}

.eco-summary {
  margin: 0;
  font-size: var(--wao-intro-text-xs);
  color: var(--wao-intro-text-2);
  line-height: 1.58;
}

/* Dual Device Showcase */
.dual-device-grid {
  display: grid;
  grid-template-columns: 1.32fr 0.68fr;
  gap: 16px;
  align-items: stretch;
}

.device-card {
  background: var(--wao-intro-surface);
  border: 1px solid var(--wao-intro-border);
  border-radius: var(--wao-intro-radius-lg);
  padding: 20px;
  display: grid;
  gap: 16px;
  align-content: start;
}

.device-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.device-kicker {
  font-size: var(--wao-intro-text-2xs);
  color: var(--wao-intro-text-3);
  display: block;
  margin-bottom: 3px;
}

.device-title {
  margin: 0;
  font-size: var(--wao-intro-text-md);
  color: var(--wao-intro-text);
  font-weight: 600;
}

.mac-window-frame {
  border-radius: var(--wao-intro-radius-md);
  border: 1px solid var(--wao-intro-border-strong);
  background: var(--wao-intro-code-bg);
  overflow: hidden;
  box-shadow: var(--wao-intro-shadow-card);
}

.mac-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 9px 12px;
  background: var(--wao-intro-surface-2);
  border-bottom: 1px solid var(--wao-intro-border);
}

.mac-dots {
  display: inline-flex;
  gap: 5px;
}

.m-red,
.m-yellow,
.m-green {
  width: 8px;
  height: 8px;
  border-radius: 50%;
}
.m-red {
  background: var(--wao-intro-dot-close);
}
.m-yellow {
  background: var(--wao-intro-dot-minimize);
}
.m-green {
  background: var(--wao-intro-dot-zoom);
}

.mac-url {
  font-size: var(--wao-intro-text-2xs);
  color: var(--wao-intro-text-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.mac-content {
  padding: 14px;
  display: grid;
  gap: 10px;
}

.mac-panel {
  padding: 12px 14px;
  border-radius: var(--wao-intro-radius-sm);
  border: 1px solid var(--wao-intro-border);
  background: var(--wao-intro-surface-2);
  display: grid;
  gap: 8px;
}

.mac-panel-sub {
  background: var(--wao-intro-surface);
}

.mac-panel-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: var(--wao-intro-text-sm);
  color: var(--wao-intro-text);
}

.mac-panel-body {
  margin: 0;
  font-size: var(--wao-intro-text-xs);
  color: var(--wao-intro-text-2);
  line-height: 1.55;
}

.mac-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.mini-chip {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: var(--wao-intro-radius-pill);
  font-size: var(--wao-intro-text-2xs);
  font-weight: 600;
  background: var(--wao-intro-surface-3);
  color: var(--wao-intro-text-2);
}

.chip-green {
  background: var(--wao-intro-success-soft);
  color: var(--wao-intro-success);
}

.chip-teal {
  background: var(--wao-intro-accent-soft);
  color: var(--wao-intro-accent);
}

.chip-amber {
  background: var(--wao-intro-amber-soft);
  color: var(--wao-intro-amber);
}

.quota-bars {
  display: grid;
  gap: 7px;
  font-size: var(--wao-intro-text-2xs);
  color: var(--wao-intro-text-2);
}

.quota-row {
  display: grid;
  grid-template-columns: 84px 1fr auto;
  align-items: center;
  gap: 8px;
}

.bar-track {
  height: 6px;
  border-radius: var(--wao-intro-radius-pill);
  background: var(--wao-intro-surface-3);
  overflow: hidden;
}

.bar-fill {
  height: 100%;
  border-radius: var(--wao-intro-radius-pill);
}

.bar-brand {
  width: 86%;
  background: var(--wao-intro-brand);
}

.bar-teal {
  width: 72%;
  background: var(--wao-intro-accent);
}

/* iPhone Frame */
.iphone-shell {
  background: var(--wao-intro-code-bg);
  border: 1px solid var(--wao-intro-border-strong);
  border-radius: var(--wao-intro-radius-xl);
  padding: 12px 13px 10px;
  box-shadow: var(--wao-intro-shadow-phone);
  display: grid;
  gap: 8px;
  max-width: 310px;
  width: 100%;
  margin: 0 auto;
}

.iphone-notch {
  width: 68px;
  height: 5px;
  border-radius: var(--wao-intro-radius-pill);
  background: var(--wao-intro-surface-3);
  margin: 0 auto 2px;
}

.iphone-status {
  display: flex;
  justify-content: space-between;
  font-size: var(--wao-intro-text-2xs);
  color: var(--wao-intro-text-3);
  font-family: var(--wao-font-mono);
}

.iphone-card {
  padding: 9px 11px;
  border-radius: var(--wao-intro-radius-sm);
  border: 1px solid var(--wao-intro-border);
  background: var(--wao-intro-surface-2);
  display: grid;
  gap: 4px;
}

.iphone-card-teal {
  border-color: var(--wao-intro-accent-line);
  background: var(--wao-intro-accent-soft);
}

.iphone-card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: var(--wao-intro-text-xs);
  color: var(--wao-intro-text);
}

.iphone-metric {
  color: var(--wao-intro-accent);
  font-weight: 700;
}

.iphone-card-text {
  margin: 0;
  font-size: var(--wao-intro-text-2xs);
  color: var(--wao-intro-text-2);
  line-height: 1.5;
}

.iphone-tabbar {
  display: flex;
  justify-content: space-around;
  padding-top: 8px;
  border-top: 1px solid var(--wao-intro-border);
  font-size: var(--wao-intro-text-2xs);
  color: var(--wao-intro-text-3);
}

.tab-active {
  color: var(--wao-intro-brand-text);
  font-weight: 700;
}

/* 12-tile Bento Grid */
.bento-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
}

.bento-tile {
  border: 1px solid var(--wao-intro-border);
  background: var(--wao-intro-surface);
  border-radius: var(--wao-intro-radius-md);
  padding: 15px;
  text-align: left;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 10px;
  font-size: var(--wao-intro-text-sm);
  transition:
    transform 0.16s ease,
    border-color 0.16s ease,
    background-color 0.16s ease,
    box-shadow 0.16s ease;
}

.bento-tile:hover {
  transform: translateY(-2px);
  border-color: var(--wao-intro-border-hover);
  background: var(--wao-intro-surface-2);
  box-shadow: var(--wao-intro-shadow-card);
}

.tile-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.tile-cat {
  font-size: var(--wao-intro-text-2xs);
  color: var(--wao-intro-brand-text);
  font-weight: 600;
}

.tile-inspect {
  font-size: var(--wao-intro-text-2xs);
  color: var(--wao-intro-text-3);
  white-space: nowrap;
}

.tile-title {
  margin: 0;
  font-size: var(--wao-intro-text-base);
  color: var(--wao-intro-text);
  font-weight: 600;
  line-height: 1.35;
}

.tile-slice {
  margin-top: auto;
  padding: 9px 10px;
  border-radius: var(--wao-intro-radius-sm);
  background: var(--wao-intro-code-bg);
  border: 1px solid var(--wao-intro-border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 44px;
}

.slice-main,
.swatch-slice {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.table-slice {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.slice-label {
  font-size: var(--wao-intro-text-xs);
  color: var(--wao-intro-text-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.slice-arrow {
  color: var(--wao-intro-brand-text);
  font-size: var(--wao-intro-text-xs);
  flex-shrink: 0;
}

.swatch-dot {
  width: 11px;
  height: 11px;
  border-radius: 50%;
  border: 1px solid var(--wao-intro-border-strong);
  flex-shrink: 0;
}

.swatch-dark {
  background: var(--wao-intro-swatch-dark);
}
.swatch-light {
  background: var(--wao-intro-swatch-light);
}
.swatch-cyber {
  background: var(--wao-intro-swatch-cyber);
  border-color: var(--wao-intro-swatch-cyber-accent);
}

.cell-tone {
  width: 8px;
  height: 8px;
  border-radius: var(--wao-intro-radius-xs);
  flex-shrink: 0;
}
.cell-neutral {
  background: var(--wao-intro-surface-3);
  border: 1px solid var(--wao-intro-border-strong);
}
.cell-brand {
  background: var(--wao-intro-brand-soft);
  border: 1px solid var(--wao-intro-brand-line);
}
.cell-green {
  background: var(--wao-intro-success-soft);
  border: 1px solid var(--wao-intro-success-line);
}
.cell-amber {
  background: var(--wao-intro-amber-soft);
  border: 1px solid var(--wao-intro-amber-line);
}
.cell-teal {
  background: var(--wao-intro-accent-soft);
  border: 1px solid var(--wao-intro-accent-line);
}
.cell-rose {
  background: var(--wao-intro-rose-soft);
  border: 1px solid var(--wao-intro-rose-line);
}

.tile-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: var(--wao-intro-text-2xs);
  color: var(--wao-intro-text-3);
}

.tile-status {
  color: var(--wao-intro-success);
}

@media (max-width: 1060px) {
  .eco-strip {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .bento-grid {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}

@media (max-width: 820px) {
  .dual-device-grid {
    grid-template-columns: 1fr;
  }

  .bento-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 560px) {
  .intro-section {
    padding: 52px 0;
  }

  .eco-strip,
  .bento-grid {
    grid-template-columns: 1fr;
  }
}
</style>
