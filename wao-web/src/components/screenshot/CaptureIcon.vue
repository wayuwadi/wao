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
  brush: 'M4 16l1-4L15 2q1-1 2 0l2 2q1 1 0 2L9 16l-5 1ZM13.5 4l4 4M3 21c4 2 9-5 12-3 2 1-4 5 2 3l4-1',
  text: 'M3.5 8V4h17v4M12 4v16m-4 0h8',
  step: 'M3 12 12 3h8a1 1 0 0 1 1 1v8L12 21a1 1 0 0 1-1 0l-8-8q-.5-.5 0-1ZM17 7a1 1 0 1 1-2 0 1 1 0 1 1 2 0Z',
  mosaic: 'M3 3h18v18H3ZM7 7h2v2H7ZM15 7h2v2h-2ZM11 11h2v2h-2ZM7 15h2v2H7ZM15 15h2v2h-2Z',
  blur: 'M3 3h18v18H3ZM17.5 12a5.5 5.5 0 1 1-11 0 5.5 5.5 0 1 1 11 0ZM7 12l5-5m-4 9 8-8m-4 9 5-5',
  marker: 'M3 14 14 3M4 20 20 4M10 21l11-11M3 7l4-4M17 21l4-4',
  pin: 'M7 3h10M9 3v6l-4 5h14l-4-5V3m-3 11v8',
  ocr: 'M3 7V4h5m8 0h5v3M3 17v3h5m8 0h5v-3M7 8h10M7 12h10M7 16h6',
  scroll: 'M4 10V4h16v6M4 16v4h16v-4M4 13h.1M20 13h.1M8 13a2 2 0 1 0 0 .1M16 13a2 2 0 1 1 0 .1M8 13l8-6M16 13 8 7',
  gif: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM14.5 12a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0Z',
  more: 'M5 12h.1M12 12h.1M19 12h.1',
  undo: 'M8 5 3 10l5 5M4 10h11a5 5 0 0 1 0 10h-3',
  redo: 'M16 5l5 5-5 5m4-5H9a5 5 0 0 0 0 10h3',
  save: 'M4 17v3h16v-3M12 3v12m-5-5 5 5 5-5',
  close: 'M5 5l14 14M5 19 19 5',
  check: 'M3 13l6 6L21 5',
}
</script>

<template>
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true"
    :stroke-width="name === 'grip' || name === 'more' ? 2.5 : 1.8" stroke-linejoin="round" stroke-linecap="round">
    <path :d="icons[name]" />
  </svg>
</template>
