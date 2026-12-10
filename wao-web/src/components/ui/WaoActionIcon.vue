<script setup lang="ts">
import { computed } from 'vue'

const props = withDefaults(defineProps<{
  icon?: string
  asset?: string
  colorAsset?: string
  selected?: boolean
  tone?: 'neutral' | 'accent' | 'success' | 'warning' | 'danger'
  variant?: 'plain' | 'tile'
}>(), { tone: 'neutral', variant: 'plain', selected: undefined })

const artworkStyle = computed(() => ({
  '--icon-mask': props.asset && `url(${JSON.stringify(props.asset)})`,
  '--icon-artwork': props.colorAsset && `url(${JSON.stringify(props.colorAsset)})`,
}))
</script>

<template>
  <span class="wao-action-icon" :class="['tone-' + tone, variant, {
    'is-selected': selected === true, 'is-unselected': selected === false,
  }]" aria-hidden="true">
    <span v-if="asset" class="wao-action-glyph" :class="{ 'has-color-artwork': selected && colorAsset }" :style="artworkStyle" />
    <i v-else :class="icon" />
  </span>
</template>

<style scoped>
.wao-action-icon {
  display: inline-grid;
  place-items: center;
  flex: none;
  color: var(--icon-color, inherit);
  font-size: var(--wao-font-section);
  line-height: 1;
  vertical-align: middle;
}
.wao-action-icon > i { font-style: normal; }
.wao-action-glyph {
  inline-size: 1em;
  block-size: 1em;
  background: currentColor;
  -webkit-mask: var(--icon-mask) center / contain no-repeat;
  mask: var(--icon-mask) center / contain no-repeat;
}
.tone-neutral { --icon-surface: var(--wao-bg-hover-2); }
.tone-accent {
  --icon-color: var(--wao-primary-text);
  --icon-surface: var(--wao-primary-soft);
}
.tone-success {
  --icon-color: var(--wao-success-strong);
  --icon-surface: var(--wao-success-bg);
}
.tone-warning {
  --icon-color: var(--wao-warning-strong);
  --icon-surface: var(--wao-warning-bg);
}
.tone-danger {
  --icon-color: var(--wao-danger-strong);
  --icon-surface: var(--wao-danger-bg);
}
.tile {
  inline-size: 1.5em;
  block-size: 1.5em;
  border-radius: var(--wao-radius-checkbox);
  background: var(--icon-surface);
}
.tone-neutral.is-selected {
  --icon-color: var(--wao-primary-text);
  --icon-surface: var(--wao-primary-soft);
}
.is-unselected {
  --icon-color: var(--wao-text-3);
  --icon-surface: transparent;
}
.is-selected .wao-action-glyph { background: currentColor; }
.is-selected .wao-action-glyph.has-color-artwork {
  -webkit-mask: none;
  mask: none;
  background: var(--icon-artwork) center / contain no-repeat;
}
@media (forced-colors: active) {
  .wao-action-glyph {
    forced-color-adjust: none;
    color: ButtonText;
    background: currentColor;
  }
  .is-selected .wao-action-glyph, .is-selected .wao-action-glyph.has-color-artwork {
    color: Highlight;
    background: currentColor;
    -webkit-mask: var(--icon-mask) center / contain no-repeat;
    mask: var(--icon-mask) center / contain no-repeat;
  }
}
</style>
