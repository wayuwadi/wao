<script setup lang="ts">
import { computed, useId } from 'vue'
import type { FIXED_NAV_IDS } from '@/config/nav'
import type { NavigationIconArtwork } from '@/config/navigationIcons'
import WaoActionIcon from '@/components/ui/WaoActionIcon.vue'

export type NavIconName = (typeof FIXED_NAV_IDS)[number] | 'home' | 'search' | 'notes' | 'drawings'

const props = withDefaults(
  defineProps<{
    name: NavIconName
    active?: boolean
    artwork?: NavigationIconArtwork
  }>(),
  { active: false },
)

const uid = useId()
const gradId = computed(() => `wao-nav-grad-${uid}`)
</script>

<template>
  <WaoActionIcon v-if="artwork" class="nav-icon nav-icon-personal" :class="{ 'is-active': active }"
    :data-icon="name" v-bind="artwork" :selected="active" />
  <svg
    v-else
    class="nav-icon"
    :class="{ 'is-active': props.active }"
    :data-icon="props.name"
    viewBox="0 0 24 24"
    aria-hidden="true"
  >
    <defs>
      <linearGradient :id="gradId" x1="18%" y1="0%" x2="82%" y2="100%">
        <stop offset="0%" class="nav-stop-start" />
        <stop offset="100%" class="nav-stop-end" />
      </linearGradient>
    </defs>

    <template v-if="props.name === 'search'">
      <circle cx="10.6" cy="10.6" r="6.3" class="nav-layer-soft" />
      <circle cx="10.6" cy="10.6" r="6.3" fill="none" :stroke="`url(#${gradId})`" stroke-width="2.2" />
      <path d="m15.5 15.5 4.8 4.8" fill="none" :stroke="`url(#${gradId})`" stroke-width="2.5" stroke-linecap="round" />
    </template>

    <template v-else-if="props.name === 'home'">
      <rect x="15.2" y="4.4" width="3.1" height="5" rx="1" class="nav-layer-soft" />
      <path
        :fill="`url(#${gradId})`"
        d="M10.8 3.6a1.9 1.9 0 0 1 2.4 0l7.1 5.9a1.8 1.8 0 0 1 .65 1.38V19a2.4 2.4 0 0 1-2.4 2.4H5.45A2.4 2.4 0 0 1 3.05 19v-8.12a1.8 1.8 0 0 1 .65-1.38l7.1-5.9Z"
      />
      <path d="M5.4 9.9 11.4 4.9a1 1 0 0 1 1.2 0l6 5" fill="none" class="nav-gleam-stroke" stroke-width="1.1" stroke-linecap="round" />
      <path d="M9.6 21.4v-4.7a2.4 2.4 0 0 1 4.8 0v4.7h-4.8Z" class="nav-layer-cutout" />
    </template>

    <template v-else-if="props.name === 'communication'">
      <path
        class="nav-layer-soft"
        d="M10.4 4.6c0-1.3 1.1-2.3 2.5-2.3h6.6c1.5 0 2.7 1.1 2.7 2.5v4.8c0 1.4-1.2 2.5-2.7 2.5h-.9l.5 2a.45.45 0 0 1-.73.45l-2.45-2.15a.9.9 0 0 0-.6-.3h-2.42c-1.4 0-2.5-1.1-2.5-2.4V4.6Z"
      />
      <path
        :fill="`url(#${gradId})`"
        d="M2.2 10.2c0-2.15 1.8-3.9 4.05-3.9h7.85c2.25 0 4.05 1.75 4.05 3.9v5.2c0 2.15-1.8 3.9-4.05 3.9H9.3a1 1 0 0 0-.65.24l-3.05 2.55a.55.55 0 0 1-.9-.53l.45-2.38a4 4 0 0 1-2.95-3.78v-5.2Z"
      />
      <circle cx="6.9" cy="12.8" r="1.1" class="nav-layer-cutout" />
      <circle cx="10.2" cy="12.8" r="1.1" class="nav-layer-cutout" />
      <circle cx="13.5" cy="12.8" r="1.1" class="nav-layer-cutout" />
    </template>

    <template v-else-if="props.name === 'notes'">
      <path
        :fill="`url(#${gradId})`"
        d="M5.5 3h13A2.5 2.5 0 0 1 21 5.5v10.1a2 2 0 0 1-.59 1.41l-3.4 3.4a2 2 0 0 1-1.41.59H5.5A2.5 2.5 0 0 1 3 18.5v-13A2.5 2.5 0 0 1 5.5 3Z"
      />
      <path
        class="nav-layer-soft"
        d="M15.4 21v-3.6a2 2 0 0 1 2-2H21a1.9 1.9 0 0 1-.59 1.61l-3.4 3.4a1.9 1.9 0 0 1-1.61.59Z"
      />
      <rect x="7" y="8" width="10" height="1.8" rx="0.9" class="nav-layer-cutout" />
      <rect x="7" y="12" width="6.8" height="1.8" rx="0.9" class="nav-layer-cutout" />
    </template>

    <template v-else-if="props.name === 'todo'">
      <rect x="6.5" y="2.6" width="14.5" height="14.5" rx="4" class="nav-layer-soft" />
      <rect x="3" y="5.8" width="15.4" height="15.4" rx="4.2" :fill="`url(#${gradId})`" />
      <path
        d="m7.2 13.7 2.5 2.5 5-5.2"
        fill="none"
        class="nav-cutout-stroke"
        stroke-width="2.1"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </template>

    <template v-else-if="props.name === 'knowledge'">
      <rect x="5.2" y="15.8" width="14.8" height="5.2" rx="2.2" class="nav-layer-soft" />
      <path
        :fill="`url(#${gradId})`"
        d="M6.4 3h11.6A2.2 2.2 0 0 1 20.2 5.2v12.1a1.5 1.5 0 0 1-1.5 1.5H6.9a2.7 2.7 0 0 1-2.7-2.7V5.2A2.2 2.2 0 0 1 6.4 3Z"
      />
      <path d="M7.3 4.8v11.6" fill="none" class="nav-gleam-stroke" stroke-width="1.2" stroke-linecap="round" />
      <rect x="9.6" y="7.2" width="7.2" height="1.7" rx="0.85" class="nav-layer-cutout" />
      <rect x="9.6" y="10.7" width="4.8" height="1.7" rx="0.85" class="nav-layer-cutout" />
      <rect x="6.6" y="17.3" width="11.6" height="1.8" rx="0.9" class="nav-layer-cutout" />
    </template>

    <template v-else-if="props.name === 'files'">
      <path
        class="nav-layer-soft"
        d="M3 6.2A2.4 2.4 0 0 1 5.4 3.8h3.7a2.1 2.1 0 0 1 1.65.8l1 1.25a.9.9 0 0 0 .7.35h6.15A2.4 2.4 0 0 1 21 8.6v2.2H3V6.2Z"
      />
      <rect x="2.6" y="7.8" width="18.8" height="12.6" rx="3" :fill="`url(#${gradId})`" />
      <path d="M5.2 9.1h13.6" fill="none" class="nav-gleam-stroke" stroke-width="1.1" stroke-linecap="round" />
      <rect x="8.8" y="13.2" width="6.4" height="1.8" rx="0.9" class="nav-layer-cutout" />
    </template>

    <template v-else-if="props.name === 'drawings'">
      <rect x="2.8" y="4.4" width="16.4" height="16.4" rx="4" class="nav-layer-soft" />
      <path
        d="M6.4 16.3c1.8-3.8 4.4-4.2 6.8-2.2"
        fill="none"
        class="nav-cutout-stroke"
        stroke-width="1.8"
        stroke-linecap="round"
      />
      <path
        :fill="`url(#${gradId})`"
        d="M17.85 3.1a2.1 2.1 0 0 1 2.97 2.97l-7.55 7.55a2 2 0 0 1-.82.49l-3.05.92a.65.65 0 0 1-.81-.81l.92-3.05a2 2 0 0 1 .49-.82l7.85-7.25Z"
      />
      <path d="m16.1 5.1 2.7 2.7" fill="none" class="nav-gleam-stroke" stroke-width="1.4" stroke-linecap="round" />
    </template>

    <template v-else-if="props.name === 'vault'">
      <path
        d="M8.3 10.5V7.7a3.7 3.7 0 0 1 7.4 0v2.8"
        fill="none"
        class="nav-soft-stroke"
        stroke-width="2.4"
        stroke-linecap="round"
      />
      <rect x="4.3" y="9.6" width="15.4" height="11.6" rx="3.4" :fill="`url(#${gradId})`" />
      <path d="M7.2 11h9.6" fill="none" class="nav-gleam-stroke" stroke-width="1.1" stroke-linecap="round" />
      <circle cx="12" cy="14.5" r="1.5" class="nav-layer-cutout" />
      <rect x="11.1" y="15.2" width="1.8" height="2.7" rx="0.9" class="nav-layer-cutout" />
    </template>

    <template v-else-if="props.name === 'lookup'">
      <rect x="2" y="3" width="14" height="14" rx="3" class="nav-layer-soft" />
      <path d="M5 7h8M9 5v2m2 0c0 3-2 5-6 7m2-5 4 4M11 21l5-12 5 12m-8-4h6"
        fill="none" :stroke="`url(#${gradId})`" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
    </template>
    <template v-else-if="props.name === 'calendar'">
      <rect x="3" y="4.6" width="18" height="16.4" rx="3.4" class="nav-layer-soft" />
      <path
        :fill="`url(#${gradId})`"
        d="M3 8a3.4 3.4 0 0 1 3.4-3.4h11.2A3.4 3.4 0 0 1 21 8v2.4H3V8Z"
      />
      <rect x="7.2" y="2.4" width="2.2" height="4.2" rx="1.1" :fill="`url(#${gradId})`" />
      <rect x="14.6" y="2.4" width="2.2" height="4.2" rx="1.1" :fill="`url(#${gradId})`" />
      <circle cx="7.4" cy="13.5" r="1.15" class="nav-layer-cutout" />
      <circle cx="12" cy="13.5" r="1.15" class="nav-layer-cutout" />
      <circle cx="16.6" cy="13.5" r="1.15" class="nav-layer-cutout" />
      <circle cx="7.4" cy="17.2" r="1.15" class="nav-layer-cutout" />
      <circle cx="12" cy="17.2" r="1.15" class="nav-layer-cutout" />
      <circle cx="16.6" cy="17.2" r="1.25" :fill="`url(#${gradId})`" />
    </template>

    <template v-else>
      <rect x="3.5" y="3.5" width="7.4" height="7.4" rx="2.2" :fill="`url(#${gradId})`" />
      <rect
        x="13.1"
        y="3.5"
        width="7.4"
        height="7.4"
        rx="2.2"
        transform="rotate(12 16.8 7.2)"
        class="nav-layer-soft"
      />
      <rect x="3.5" y="13.1" width="7.4" height="7.4" rx="2.2" :fill="`url(#${gradId})`" />
      <rect x="13.1" y="13.1" width="7.4" height="7.4" rx="2.2" :fill="`url(#${gradId})`" />
    </template>
  </svg>
</template>

<style scoped>
.nav-icon {
  --nav-fill-1: var(--wao-nav-icon-base);
  --nav-fill-2: var(--wao-nav-icon-base-end);
  --nav-soft: var(--wao-nav-icon-soft);
  --nav-accent-1: var(--wao-nav-icon-home-1);
  --nav-accent-2: var(--wao-nav-icon-home-2);
  --nav-accent-soft: var(--wao-nav-icon-home-soft);
  display: block;
  width: 100%;
  height: 100%;
  flex-shrink: 0;
  filter: grayscale(1) var(--wao-nav-icon-shadow);
  transition: transform 0.18s cubic-bezier(0.22, 1, 0.36, 1), filter 0.18s ease;
}
.nav-icon[data-icon='search'] {
  --nav-accent-1: var(--wao-nav-icon-search-1);
  --nav-accent-2: var(--wao-nav-icon-search-2);
  --nav-accent-soft: var(--wao-nav-icon-search-soft);
}
.nav-icon[data-icon='home'] {
  --nav-accent-1: var(--wao-nav-icon-home-1);
  --nav-accent-2: var(--wao-nav-icon-home-2);
  --nav-accent-soft: var(--wao-nav-icon-home-soft);
}
.nav-icon[data-icon='communication'] {
  --nav-accent-1: var(--wao-nav-icon-communication-1);
  --nav-accent-2: var(--wao-nav-icon-communication-2);
  --nav-accent-soft: var(--wao-nav-icon-communication-soft);
}
.nav-icon[data-icon='notes'] {
  --nav-accent-1: var(--wao-nav-icon-notes-1);
  --nav-accent-2: var(--wao-nav-icon-notes-2);
  --nav-accent-soft: var(--wao-nav-icon-notes-soft);
}
.nav-icon[data-icon='todo'] {
  --nav-accent-1: var(--wao-nav-icon-todo-1);
  --nav-accent-2: var(--wao-nav-icon-todo-2);
  --nav-accent-soft: var(--wao-nav-icon-todo-soft);
}
.nav-icon[data-icon='knowledge'] {
  --nav-accent-1: var(--wao-nav-icon-knowledge-1);
  --nav-accent-2: var(--wao-nav-icon-knowledge-2);
  --nav-accent-soft: var(--wao-nav-icon-knowledge-soft);
}
.nav-icon[data-icon='files'] {
  --nav-accent-1: var(--wao-nav-icon-files-1);
  --nav-accent-2: var(--wao-nav-icon-files-2);
  --nav-accent-soft: var(--wao-nav-icon-files-soft);
}
.nav-icon[data-icon='drawings'] {
  --nav-accent-1: var(--wao-nav-icon-drawings-1);
  --nav-accent-2: var(--wao-nav-icon-drawings-2);
  --nav-accent-soft: var(--wao-nav-icon-drawings-soft);
}
.nav-icon[data-icon='vault'] {
  --nav-accent-1: var(--wao-nav-icon-vault-1);
  --nav-accent-2: var(--wao-nav-icon-vault-2);
  --nav-accent-soft: var(--wao-nav-icon-vault-soft);
}
.nav-icon[data-icon='calendar'] {
  --nav-accent-1: var(--wao-nav-icon-calendar-1);
  --nav-accent-2: var(--wao-nav-icon-calendar-2);
  --nav-accent-soft: var(--wao-nav-icon-calendar-soft);
}
.nav-icon[data-icon='lookup'],
.nav-icon[data-icon='navigation'] {
  --nav-accent-1: var(--wao-nav-icon-navigation-1);
  --nav-accent-2: var(--wao-nav-icon-navigation-2);
  --nav-accent-soft: var(--wao-nav-icon-navigation-soft);
}
.nav-icon.is-active {
  --nav-fill-1: var(--nav-accent-1);
  --nav-fill-2: var(--nav-accent-2);
  --nav-soft: var(--nav-accent-soft);
  filter: var(--wao-nav-icon-active-shadow);
}
.nav-icon.nav-icon-personal {
  display: inline-grid;
  filter: none;
}
.nav-icon.nav-icon-personal.is-active { --icon-color: var(--nav-accent-2); }
.nav-stop-start {
  stop-color: var(--nav-fill-1);
}
.nav-stop-end {
  stop-color: var(--nav-fill-2);
}
.nav-layer-soft {
  fill: var(--nav-soft);
}
.nav-soft-stroke {
  stroke: var(--nav-soft);
}
.nav-layer-cutout {
  fill: var(--wao-nav-icon-cutout);
}
.nav-cutout-stroke {
  stroke: var(--wao-nav-icon-cutout);
}
.nav-gleam-stroke {
  stroke: var(--wao-nav-icon-gleam);
}
@media (prefers-reduced-motion: reduce) {
  .nav-icon {
    transition: none;
  }
}
</style>
