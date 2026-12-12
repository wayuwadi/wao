<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'

const now = ref(new Date())
let timer: ReturnType<typeof setTimeout>
function refresh() {
  clearTimeout(timer)
  const date = now.value = new Date()
  const tomorrow = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1)
  timer = setTimeout(refresh, tomorrow.getTime() - date.getTime())
}
onMounted(refresh)
onBeforeUnmount(() => clearTimeout(timer))
</script>

<template>
  <button class="today" type="button" aria-label="打开今日首页">
    <span class="intro">
      <b>今日首页</b>
      <span>{{ now.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' }) }}</span>
      <span class="go">进入首页 <i class="ri-arrow-right-line" aria-hidden="true" /></span>
    </span>
    <span class="art" aria-hidden="true">
      <span class="book" />
      <span class="page">{{ now.getDate() }}</span>
      <i class="ri-check-line" />
      <i class="ri-sparkling-fill" />
    </span>
  </button>
</template>

<style scoped>
.today {
  position: relative;
  isolation: isolate;
  overflow: hidden;
  display: flex;
  align-items: center;
  text-align: left;
  min-width: 0;
  grid-column: span 2;
  grid-row: span 2;
  border-radius: var(--wao-radius-card);
  padding: var(--wao-space-3);
  border: 1px solid var(--wao-primary-line);
  background: radial-gradient(ellipse at 90% 8%, color-mix(in srgb, var(--wao-nav-icon-files-soft) 55%, transparent), transparent 74%),
    linear-gradient(115deg, var(--wao-primary-tint), var(--wao-primary-soft));
  cursor: pointer;
  font: inherit;
  color: var(--wao-text);
}
.intro { display: grid; gap: var(--wao-space-1); }
.intro b { font-size: var(--wao-font-title); font-weight: var(--wao-weight-heading); }
.intro > span { font-size: var(--wao-font-help); color: var(--wao-text-3); }
.intro .go { margin-top: var(--wao-space-2); color: var(--wao-primary-text); font-weight: 500; }
.go i { margin-left: 3px; }
.art {
  position: absolute;
  right: 8%;
  width: 31%;
  max-width: 114px;
  aspect-ratio: 1;
  z-index: -1;
  transform: rotate(10deg);
  font-size: clamp(var(--wao-font-stat), 3.4cqi, calc(2 * var(--wao-font-title)));
  color: var(--wao-nav-icon-home-2);
}
.art > * { position: absolute; }
.book, .page { inset: 8% 2% 5% 10%; border-radius: var(--wao-radius-modal); }
.book {
  background: linear-gradient(140deg, var(--wao-nav-icon-files-1), var(--wao-nav-icon-home-2));
  transform: translate(-16%, -4%) rotate(-23deg);
}
.page {
  display: grid;
  place-items: center;
  background: linear-gradient(170deg, var(--wao-on-primary) 25%, var(--wao-bg-card));
  border-top: .5em solid var(--wao-nav-icon-home-1);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  border-bottom: .13em solid var(--wao-nav-icon-home-soft);
}
.page::before, .page::after {
  content: '';
  position: absolute;
  width: 8%;
  height: 30%;
  border-radius: var(--wao-radius-pill);
  top: -40%;
  left: 20%;
  background: var(--wao-nav-icon-home-2);
}
.page::after { left: 72%; }
.ri-check-line {
  bottom: -6%;
  right: -8%;
  display: grid;
  place-items: center;
  width: 36%;
  aspect-ratio: 1;
  border-radius: 50%;
  background: var(--wao-nav-icon-todo-1);
  color: var(--wao-on-primary);
  font-size: .65em;
}
.ri-sparkling-fill { left: -31%; top: 4%; font-size: .54em; color: var(--wao-nav-icon-notes-1); }
.today:hover { border-color: var(--wao-primary); }
@container workbench (max-width: 1059px) {
  .today { grid-row: span 1; padding: var(--wao-space-2); }
  .art { width: 60px; font-size: var(--wao-font-stat); }
  .intro { gap: 2px; }
  .intro b { font-size: var(--wao-font-section); }
  .intro .go { display: none; }
}
</style>
