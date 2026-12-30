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
      <div class="win-platform wao-mono">macOS · Web · iOS</div>
    </div>

    <div class="win-body">
      <aside class="win-rail" role="tablist" aria-label="WAO 驾驶舱视图切换">
        <div class="rail-workspace">
          <img
            :src="BRAND_LOGO_URL"
            alt=""
            class="rail-logo"
            width="18"
            height="18"
            aria-hidden="true"
          />
          <span class="rail-space-name">WAO Cockpit</span>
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
              v-else-if="tab.id === 'voice'"
              class="rail-icon"
              viewBox="0 0 16 16"
              aria-hidden="true"
            >
              <rect
                x="6"
                y="2"
                width="4"
                height="7"
                rx="2"
                fill="none"
                stroke="currentColor"
                stroke-width="1.35"
              />
              <path
                d="M3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v2.2M5.8 14.2h4.4"
                fill="none"
                stroke="currentColor"
                stroke-width="1.35"
                stroke-linecap="round"
              />
            </svg>
            <svg v-else class="rail-icon" viewBox="0 0 16 16" aria-hidden="true">
              <path
                d="M2.5 3.5h4.2c1 0 1.3.4 1.3 1.2v8.1c-.5-.4-1.2-.6-2-.6H2.5V3.5Zm11 0H9.3c-1 0-1.3.4-1.3 1.2v8.1c.5-.4 1.2-.6 2-.6h3.5V3.5Z"
                fill="none"
                stroke="currentColor"
                stroke-width="1.35"
                stroke-linejoin="round"
              />
            </svg>
            <span>{{ tab.label }}</span>
          </span>
          <span class="rail-badge wao-mono" :class="`rail-badge-${tab.badgeTone}`">
            {{ tab.shortBadge }}
          </span>
        </button>

        <div class="rail-footer-meta">
          <span class="rail-status-dot" aria-hidden="true" />
          <span class="rail-status-text">{{ currentTab.statusText }}</span>
        </div>
      </aside>

      <div class="win-stage" role="tabpanel" :data-active-hero="activeTab">
        <div class="stage-card">
          <div class="stage-top-row">
            <span class="stage-tag wao-mono">{{ currentTab.stageTag }}</span>
            <span class="stage-live-pill" :class="`rail-badge-${currentTab.badgeTone}`">
              {{ currentTab.statusText }}
            </span>
          </div>
          <h3 class="stage-title">{{ currentTab.stageTitle }}</h3>
          <p class="stage-desc">{{ currentTab.stageDesc }}</p>

          <!-- Compact Bespoke Micro-Slice per Tab -->
          <div v-if="activeTab === 'chat'" class="micro-slice">
            <div class="slice-row">
              <span class="slice-chip slice-chip-brand">@数字分身</span>
              <span class="slice-text">已完成三主题自检并沉淀复盘待办</span>
              <span class="slice-chip slice-chip-green">✓ Orca Done</span>
            </div>
            <div class="slice-row slice-row-subtle">
              <span class="slice-kbd wao-mono">/todo</span>
              <span class="slice-text">待办自带原消息溯源胶囊 · 双模式复制</span>
            </div>
          </div>

          <div v-else-if="activeTab === 'kb'" class="micro-slice">
            <div class="slice-row">
              <span class="slice-chip slice-chip-brand">⋮⋮ 块文档</span>
              <span class="slice-text">智能粘贴排版 · 6 色高亮 · 三主题 Mermaid</span>
            </div>
            <div class="slice-row slice-row-subtle">
              <span class="slice-chip slice-chip-teal">无框导图</span>
              <span class="slice-text">Tab / Enter 生长 · ⌘⇧C 复制 @2x PNG</span>
            </div>
          </div>

          <div v-else-if="activeTab === 'voice'" class="micro-slice">
            <div class="slice-row">
              <span class="slice-chip slice-chip-amber">⌘⇧Y</span>
              <span class="slice-text">微信输入法录音笔静默同步 · 左栏去噪</span>
            </div>
            <div class="slice-row slice-row-subtle">
              <span class="slice-chip slice-chip-green">满屏通读</span>
              <span class="slice-text">原版总结 / 可编辑 / 转写原文三视图</span>
            </div>
          </div>

          <div v-else class="micro-slice">
            <div class="slice-row">
              <span class="slice-chip slice-chip-teal">本周 6.4h</span>
              <span class="slice-text">《设计心理学》3 条划线已同步进书房</span>
            </div>
            <div class="slice-row slice-row-subtle">
              <span class="slice-chip slice-chip-brand">双向飞轮</span>
              <span class="slice-text">划线转小记待办 · 长文送读微信读书</span>
            </div>
          </div>
        </div>

        <div class="stage-meta">
          <div class="stage-chips">
            <span v-for="chip in currentTab.highlights" :key="chip" class="meta-chip">
              {{ chip }}
            </span>
          </div>
          <span class="meta-right wao-mono">{{ currentTab.footerRight }}</span>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.hero-window {
  width: 100%;
  max-width: 920px;
  background: var(--wao-intro-bg-elev);
  border: 1px solid var(--wao-intro-border-strong);
  border-radius: var(--wao-intro-radius-lg);
  box-shadow: var(--wao-intro-shadow-window);
  backdrop-filter: blur(20px);
  overflow: hidden;
  text-align: left;
}

.win-chrome {
  height: 42px;
  display: grid;
  grid-template-columns: auto 1fr auto;
  align-items: center;
  gap: 12px;
  padding: 0 16px;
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

.win-platform {
  font-size: var(--wao-intro-text-2xs);
  color: var(--wao-intro-text-3);
  white-space: nowrap;
}

.win-body {
  display: grid;
  grid-template-columns: 196px minmax(0, 1fr);
  height: 300px;
}

.win-rail {
  background: var(--wao-intro-surface-2);
  border-right: 1px solid var(--wao-intro-border);
  padding: 12px 10px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-height: 0;
}

.rail-workspace {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 10px 10px;
  margin-bottom: 2px;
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
  padding: 9px 10px 2px;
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
  height: 100%;
  min-width: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 12px;
}

.stage-card {
  background: var(--wao-intro-surface);
  border: 1px solid var(--wao-intro-border);
  border-radius: var(--wao-intro-radius-md);
  padding: 16px 18px;
  display: flex;
  flex-direction: column;
  gap: 9px;
  flex: 1;
  min-height: 0;
}

.stage-top-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.stage-tag {
  font-size: var(--wao-intro-text-2xs);
  color: var(--wao-intro-accent);
  background: var(--wao-intro-accent-soft);
  border: 1px solid var(--wao-intro-accent-line);
  padding: 2px 9px;
  border-radius: var(--wao-intro-radius-pill);
  font-weight: 600;
}

.stage-live-pill {
  font-size: var(--wao-intro-text-2xs);
  padding: 2px 9px;
  border-radius: var(--wao-intro-radius-pill);
  font-weight: 600;
}

.stage-title {
  margin: 0;
  font-size: var(--wao-intro-text-lg);
  font-weight: 700;
  color: var(--wao-intro-text);
  line-height: 1.35;
}

.stage-desc {
  margin: 0;
  font-size: var(--wao-intro-text-sm);
  color: var(--wao-intro-text-2);
  line-height: 1.6;
}

.micro-slice {
  margin-top: auto;
  display: grid;
  gap: 7px;
}

.slice-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 11px;
  border-radius: var(--wao-intro-radius-sm);
  border: 1px solid var(--wao-intro-border);
  background: var(--wao-intro-surface-2);
  font-size: var(--wao-intro-text-xs);
  color: var(--wao-intro-text);
  min-width: 0;
}

.slice-row-subtle {
  background: var(--wao-intro-code-bg);
  color: var(--wao-intro-text-2);
}

.slice-text {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.slice-chip {
  padding: 2px 8px;
  border-radius: var(--wao-intro-radius-pill);
  font-size: var(--wao-intro-text-2xs);
  font-weight: 600;
  flex-shrink: 0;
}

.slice-chip-brand {
  background: var(--wao-intro-brand-soft);
  color: var(--wao-intro-brand-text);
}

.slice-chip-green {
  background: var(--wao-intro-success-soft);
  color: var(--wao-intro-success);
}

.slice-chip-teal {
  background: var(--wao-intro-accent-soft);
  color: var(--wao-intro-accent);
}

.slice-chip-amber {
  background: var(--wao-intro-amber-soft);
  color: var(--wao-intro-amber);
}

.slice-kbd {
  padding: 1px 7px;
  border-radius: var(--wao-intro-radius-xs);
  border: 1px solid var(--wao-intro-border-strong);
  background: var(--wao-intro-surface-2);
  color: var(--wao-intro-brand-text);
  font-size: var(--wao-intro-text-2xs);
  font-weight: 600;
  flex-shrink: 0;
}

.stage-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-top: 8px;
  border-top: 1px solid var(--wao-intro-border);
}

.stage-chips {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  min-width: 0;
}

.meta-chip {
  font-size: var(--wao-intro-text-2xs);
  color: var(--wao-intro-text-2);
  background: var(--wao-intro-surface-2);
  border: 1px solid var(--wao-intro-border);
  padding: 3px 9px;
  border-radius: var(--wao-intro-radius-pill);
  white-space: nowrap;
}

.meta-right {
  font-size: var(--wao-intro-text-2xs);
  color: var(--wao-intro-text-3);
  white-space: nowrap;
  flex-shrink: 0;
}

@media (max-width: 760px) {
  .win-chrome {
    grid-template-columns: auto 1fr;
    padding: 0 12px;
  }

  .win-platform {
    display: none;
  }

  .win-title {
    text-align: right;
  }

  .win-body {
    grid-template-columns: 1fr;
    height: auto;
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

  .slice-row {
    flex-wrap: wrap;
    row-gap: 6px;
  }

  .slice-text {
    white-space: normal;
    flex-basis: 100%;
    order: 2;
  }

  .meta-right {
    display: none;
  }
}
</style>
