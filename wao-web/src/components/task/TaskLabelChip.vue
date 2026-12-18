<script setup lang="ts">
import { computed } from 'vue'
import { resolvedTagTone, tagColorToken, type TagColorId } from '@/composables/tagColors'

const props = defineProps<{ tag: string; count?: number; tone?: TagColorId | null; removable?: boolean; disabled?: boolean }>()
defineEmits<{ remove: [] }>()
const chipTone = computed(() => props.tone ? tagColorToken(props.tone) : resolvedTagTone(props.tag))
</script>

<template>
  <span class="label-chip" :style="{ '--chip-color': chipTone }" :title="tag">
    <span>{{ tag }}</span>
    <small v-if="count !== undefined" class="label-chip-count">{{ count }}</small>
    <button v-if="removable" type="button" :disabled="disabled" :aria-label="'移除标签 ' + tag"
      @click.stop="$emit('remove')"><i class="ri-close-line" aria-hidden="true" /></button>
  </span>
</template>

<style scoped>
.label-chip {
  display:inline-flex; align-items:center; position:relative; min-width:0; max-width:100%;
  padding:1px 7px; box-sizing:border-box; border-radius:var(--wao-radius-pill);
  background:color-mix(in srgb,var(--chip-color) 26%,var(--wao-bg-card));
  color:var(--wao-text); font:400 var(--wao-font-caption)/1.5 var(--wao-font);
}
.label-chip > span { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
.label-chip-count { flex:none; margin-left:4px; font-size:var(--wao-font-caption); font-variant-numeric:tabular-nums; color:var(--wao-text-3); opacity:.85; }
button {
  display:inline-grid; place-items:center; position:absolute; right:-5px; top:-6px;
  width:16px; height:16px; padding:0; border:0; background:var(--wao-text-2); color:var(--wao-bg-card);
  border-radius:var(--wao-radius-pill); font:inherit; cursor:pointer; opacity:0; pointer-events:none;
}
.label-chip:hover button,button:focus-visible { opacity:1; pointer-events:auto; }
@media(hover:none),(pointer:coarse) {
  button { opacity:1; pointer-events:auto; position:static; width:26px; height:32px; color:inherit; background:transparent; }
  button::after { content:''; position:absolute; inset-block:-6px; right:0; width:36px; }
}
</style>
