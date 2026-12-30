<script setup lang="ts">
import { computed, ref } from 'vue'
import WaoPopover from '@/components/ui/WaoPopover.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import HomeWaoTimeSettings from '@/components/home/HomeWaoTimeSettings.vue'
import { useWaoTimeGlobal } from '@/composables/waoTimeGlobal'
import { formatWaoTimeMinute } from '@/components/home/waoTime'

const props = withDefaults(
  defineProps<{
    placement: 'sidebar' | 'chat-header'
    compact?: boolean
  }>(),
  { compact: false },
)

const waoTime = useWaoTimeGlobal()
const anchor = ref<HTMLButtonElement>()
const popoverOpen = ref(false)
const settingsOpen = ref(false)

const isCyberOn = computed(() => waoTime.globalCyberActive.value)
const isOverride = computed(() => waoTime.manualOverride.value !== null)

const shortStatus = computed(() => {
  switch (waoTime.statusKind.value) {
    case 'preview':
      return '预览中'
    case 'cyber':
      return '夜幕赛博'
    case 'paused':
      return '已暂停'
    case 'home-only':
      return '仅首页'
    case 'off':
      return '已关闭'
    default:
      return formatWaoTimeMinute(waoTime.settings.value.startMinute)
  }
})

const triggerTitle = computed(() => `娃与娃Time：${waoTime.statusSummary.value}`)

const primaryActionLabel = computed(() => {
  if (waoTime.manualOverride.value?.mode === 'force-on') return '退出赛博预览'
  if (waoTime.statusKind.value === 'cyber') return '临时切回日间模式'
  if (waoTime.statusKind.value === 'paused') return '恢复夜幕赛博'
  return '预览夜幕赛博'
})

function runPrimaryAction() {
  if (waoTime.manualOverride.value?.mode === 'force-on') {
    waoTime.clearOverride()
  } else if (waoTime.statusKind.value === 'cyber') {
    waoTime.pauseCurrentWindow()
  } else if (waoTime.statusKind.value === 'paused') {
    waoTime.clearOverride()
  } else {
    waoTime.previewCyber()
  }
  popoverOpen.value = false
}

function openSettings() {
  popoverOpen.value = false
  settingsOpen.value = true
}
</script>

<template>
  <div
    class="wao-time-pill-wrap"
    :class="[
      `is-${props.placement}`,
      { 'is-compact': props.compact, 'is-active': isCyberOn, 'is-override': isOverride },
    ]"
  >
    <button
      ref="anchor"
      type="button"
      class="wao-time-pill"
      :class="{
        active: isCyberOn,
        paused: waoTime.statusKind.value === 'paused',
        compact: props.compact,
      }"
      :title="triggerTitle"
      :aria-label="triggerTitle"
      aria-haspopup="dialog"
      :aria-expanded="popoverOpen"
      @click.stop="popoverOpen = !popoverOpen"
    >
      <span class="wao-time-pill-dot" aria-hidden="true" />
      <template v-if="props.placement === 'sidebar' && !props.compact">
        <span class="wao-time-pill-name">娃与娃Time</span>
        <span class="wao-time-pill-state wao-tabular">{{ shortStatus }}</span>
      </template>
      <template v-else-if="props.placement === 'chat-header'">
        <i
          class="ri-moon-clear-line wao-time-pill-icon"
          :class="{ 'is-compact-only': isCyberOn || isOverride }"
          aria-hidden="true"
        />
        <span v-if="isCyberOn || isOverride" class="wao-time-pill-name">娃与娃Time</span>
      </template>
      <template v-else>
        <i class="ri-moon-clear-line wao-time-pill-icon" aria-hidden="true" />
      </template>
    </button>

    <WaoPopover
      v-if="popoverOpen && anchor"
      :anchor="anchor"
      :above="props.placement === 'sidebar'"
      :align-start="props.placement === 'sidebar'"
      width="min(272px, calc(100vw - 24px))"
      class="wao-time-popover"
      aria-label="娃与娃Time 模式控制"
      @close="popoverOpen = false"
    >
      <div class="wao-time-pop-head">
        <div class="wao-time-pop-title">
          <span class="wao-time-pill-dot" :class="{ on: isCyberOn }" aria-hidden="true" />
          <strong>娃与娃Time</strong>
          <span class="wao-time-pop-badge">{{ shortStatus }}</span>
        </div>
        <p class="wao-time-pop-desc">{{ waoTime.statusSummary.value }}</p>
      </div>
      <div class="wao-time-pop-actions">
        <WaoButton
          :variant="isCyberOn ? 'secondary' : 'primary'"
          class="wao-time-pop-btn"
          @click="runPrimaryAction"
        >
          {{ primaryActionLabel }}
        </WaoButton>
        <WaoButton
          variant="ghost"
          class="wao-time-pop-btn"
          @click="openSettings"
        >
          调整时段与设置…
        </WaoButton>
      </div>
    </WaoPopover>

    <HomeWaoTimeSettings
      :open="settingsOpen"
      :previewing="waoTime.manualOverride.value?.mode === 'force-on'"
      @close="settingsOpen = false"
      @toggle-preview="
        () => {
          waoTime.togglePreview()
          settingsOpen = false
        }
      "
    />
  </div>
</template>

<style scoped>
.wao-time-pill-wrap {
  display: inline-flex;
  align-items: center;
  min-width: 0;
}
.wao-time-pill-wrap.is-sidebar {
  display: flex;
  padding: 0 8px 8px;
}
.wao-time-pill-wrap.is-sidebar.is-compact {
  justify-content: center;
  padding: 0 0 6px;
}
.wao-time-pill-wrap > button.wao-time-pill[type='button'] {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 28px;
  padding: 3px 10px;
  border: 1px solid var(--wao-cyber-pill-border);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-cyber-pill-bg);
  color: var(--wao-text-2);
  font-family: inherit;
  font-size: var(--wao-font-caption);
  font-weight: 500;
  line-height: 1.3;
  white-space: nowrap;
  cursor: pointer;
  transition:
    background-color 0.2s ease,
    border-color 0.2s ease,
    color 0.2s ease,
    box-shadow 0.2s ease;
}
.wao-time-pill-wrap.is-sidebar > button.wao-time-pill[type='button'] {
  width: 100%;
  min-height: 32px;
  padding: 5px 10px;
  border-radius: var(--wao-radius-nav);
  background: var(--wao-nav-search-pill-bg);
  border-color: var(--wao-nav-search-pill-border);
}
.wao-time-pill-wrap.is-sidebar.is-compact > button.wao-time-pill[type='button'] {
  width: 36px;
  height: 36px;
  min-height: 36px;
  padding: 0;
  justify-content: center;
  border-radius: var(--wao-radius-nav);
}
.wao-time-pill-wrap.is-chat-header:not(.is-active):not(.is-override)
  > button.wao-time-pill[type='button'] {
  width: 28px;
  height: 28px;
  min-height: 28px;
  padding: 0;
  justify-content: center;
  border-color: transparent;
  background: transparent;
  color: var(--wao-text-3);
}
.wao-time-pill-wrap > button.wao-time-pill[type='button']:hover {
  background: var(--wao-cyber-pill-hover);
  border-color: var(--wao-line-strong);
  color: var(--wao-text);
}
.wao-time-pill-wrap > button.wao-time-pill[type='button'].active {
  border-color: var(--wao-cyber-pill-border);
  background: var(--wao-cyber-pill-bg);
  color: var(--wao-primary-text);
  box-shadow: var(--wao-cyber-pill-glow);
}
.wao-time-pill-wrap > button.wao-time-pill[type='button'].paused {
  border-style: dashed;
  color: var(--wao-text-3);
}
.wao-time-pill-wrap > button.wao-time-pill[type='button']:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}
.wao-time-pill-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: none;
  background: var(--wao-text-weak);
  transition: background-color 0.2s ease, box-shadow 0.2s ease;
}
.wao-time-pill.active .wao-time-pill-dot,
.wao-time-pill-dot.on {
  background: var(--wao-cyber-dot);
  box-shadow: var(--wao-cyber-dot-glow);
}
.wao-time-pill-wrap.is-sidebar.is-compact > button.wao-time-pill > .wao-time-pill-dot,
.wao-time-pill-wrap.is-chat-header:not(.is-active):not(.is-override) > button.wao-time-pill > .wao-time-pill-dot {
  position: absolute;
  top: 4px;
  right: 4px;
  width: 6px;
  height: 6px;
}
.wao-time-pill-icon {
  font-size: var(--wao-font-section);
  line-height: 1;
}
.wao-time-pill-icon.is-compact-only {
  display: none;
}
.wao-time-pill-name {
  overflow: hidden;
  text-overflow: ellipsis;
}
.wao-time-pill-state {
  margin-inline-start: auto;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.wao-time-pill.active .wao-time-pill-state {
  color: var(--wao-primary-text);
}
.wao-time-pop-head {
  padding: 6px 8px 10px;
  border-bottom: 1px solid var(--wao-divider);
}
.wao-time-pop-title {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--wao-text);
  font-size: var(--wao-font-body);
}
.wao-time-pop-badge {
  margin-inline-start: auto;
  padding: 1px 8px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
}
.wao-time-pop-desc {
  margin: 6px 0 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
  line-height: 1.5;
}
.wao-time-pop-actions {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 4px 4px;
}
.wao-time-pop-btn {
  width: 100%;
  min-height: 36px;
  justify-content: center;
}
@container water-heading (max-width: 540px) {
  .wao-time-pill-wrap.is-chat-header .wao-time-pill-name {
    display: none;
  }
  .wao-time-pill-wrap.is-chat-header .wao-time-pill-icon.is-compact-only {
    display: inline-flex;
  }
  .wao-time-pill-wrap.is-chat-header > button.wao-time-pill[type='button'] {
    width: 28px;
    height: 28px;
    min-width: 28px;
    min-height: 28px;
    padding: 0;
    justify-content: center;
  }
  .wao-time-pill-wrap.is-chat-header > button.wao-time-pill > .wao-time-pill-dot {
    position: absolute;
    top: 4px;
    right: 4px;
    width: 6px;
    height: 6px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .wao-time-pill-wrap > button.wao-time-pill[type='button'],
  .wao-time-pill-dot {
    transition: none;
  }
}
</style>
