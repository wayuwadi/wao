<script setup lang="ts">
defineProps<{ name: string }>()
const icons: Record<string, string> = {
  zoom: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6M7 10h6M10 7v6',
  erase: 'M9 20l-6-6L15 2l7 7-11 11ZM7 10l7 7M10 20h11',
  polyline: 'M2 18l7-11 6 10 7-13',
  cover: 'M4 5h16v14H4ZM5 8h14M5 11h14M5 14h14M5 17h14',
  grip: 'M9 6h.1M15 6h.1M9 12h.1M15 12h.1M9 18h.1M15 18h.1',
  select: 'M4 3l16 9-7 1.5L10 21Z',
  rect: 'M4 3.5h16q.5 0 .5.5v16q0 .5-.5.5H4q-.5 0-.5-.5V4q0-.5.5-.5Z',
  ellipse: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0Z',
  line: 'M4 20 20 4',
  arrow: 'M4 20 20 4M9 4h11v11',
  text: 'M3.5 8V4h17v4M12 4v16m-4 0h8',
  pin: 'M7 3h10M9 3v6l-4 5h14l-4-5V3m-3 11v8',
  ocr: 'M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M4 16v3a1 1 0 0 0 1 1h3M16 20h3a1 1 0 0 0 1-1v-3M9.2 16 12 8.2 14.8 16M10.1 13.6h3.8',
  more: 'M5 12h.1M12 12h.1M19 12h.1',
  undo: 'M8 5 3 10l5 5M4 10h11a5 5 0 0 1 0 10h-3',
  redo: 'M16 5l5 5-5 5m4-5H9a5 5 0 0 0 0 10h3',
  save: 'M4 17v3h16v-3M12 3v12m-5-5 5 5 5-5',
  close: 'M5 5l14 14M5 19 19 5',
  check: 'M3 13l6 6L21 5',
}
</script>

<template>
  <svg
    width="20"
    height="20"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    aria-hidden="true"
    :stroke-width="name === 'grip' || name === 'more' ? 2.4 : 1.75"
    stroke-linejoin="round"
    stroke-linecap="round"
  >
    <template v-if="name === 'scroll'">
      <rect x="4" y="3" width="16" height="9" rx="2" />
      <path d="M8 7h8M12 12v9M8.5 17.5 12 21l3.5-3.5" />
      <path d="M8.5 14.5 12 18l3.5-3.5" opacity="0.55" />
    </template>
    <template v-else-if="name === 'step'">
      <circle cx="12" cy="12" r="9" />
      <path d="M10.5 9.5 12.5 8v8M10.2 16h4.4" stroke-width="2" />
    </template>
    <template v-else-if="name === 'marker'">
      <path d="m14.5 4.5 5 5-8.5 8.5-4.5.8.8-4.5 7.2-9.8ZM12.5 6.8 17.2 11.5" />
      <path d="M4 20.5h16" stroke-width="2.5" opacity="0.5" />
    </template>
    <template v-else-if="name === 'blur'">
      <path d="M12 3.2C12 3.2 6 10.2 6 14.5a6 6 0 0 0 12 0C18 10.2 12 3.2 12 3.2Z" />
      <path d="M9.5 15.2a2.8 2.8 0 0 0 2.8 2.5" opacity="0.65" />
    </template>
    <template v-else-if="name === 'mosaic'">
      <rect x="3.5" y="3.5" width="17" height="17" rx="2.2" stroke-width="1.6" />
      <rect x="6" y="6" width="4" height="4" fill="currentColor" stroke="none" />
      <rect x="14" y="6" width="4" height="4" fill="currentColor" stroke="none" />
      <rect x="10" y="10" width="4" height="4" fill="currentColor" stroke="none" />
      <rect x="6" y="14" width="4" height="4" fill="currentColor" stroke="none" />
      <rect x="14" y="14" width="4" height="4" fill="currentColor" stroke="none" />
    </template>
    <template v-else-if="name === 'gif'">
      <circle cx="12" cy="12" r="8.5" />
      <circle cx="12" cy="12" r="4.2" fill="var(--wao-danger)" stroke="none" />
    </template>
    <template v-else-if="name === 'brush'">
      <path d="M17.5 3.5a2.1 2.1 0 0 1 3 3L9 18l-4.5 1.2L5.7 14.7 17.5 3.5ZM15 6l3 3" />
      <path d="M12.5 20.5c2.2 0 4.5-1.1 7-1.1" opacity="0.6" />
    </template>
    <path v-else :d="icons[name]" />
  </svg>
</template>
