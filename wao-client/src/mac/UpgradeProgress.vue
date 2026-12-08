<script setup lang="ts">
import { computed } from "vue";
import { upgradeSteps, type UpgradeStep } from "./autoUpdate";

const props = defineProps<{ step: UpgradeStep; version: string }>();
const current = computed(() => upgradeSteps.findIndex(item => item.id === props.step));
</script>

<template>
  <div class="upgrade-progress">
    <div class="summary">
      <svg class="mark" viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true">
        <circle class="track" cx="24" cy="24" r="21" />
        <circle class="arc" cx="24" cy="24" r="21" stroke-dasharray="40 92" />
        <path d="M24 33V15m-7 7 7-7 7 7" stroke-linejoin="round" />
      </svg>
      <div>
        <h2>正在升级 WAO</h2>
        <span class="version">版本 {{ version }}</span>
      </div>
    </div>
    <ol aria-label="升级步骤">
      <li v-for="(item, index) in upgradeSteps" :key="item.id"
        :class="{ done: index < current }" :aria-current="item.id === step ? 'step' : undefined">
        <span class="segment" aria-hidden="true"></span>
        <svg v-if="index < current" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M3 8l3 3 7-7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
        {{ item.label }}
      </li>
    </ol>
    <div role="status" aria-atomic="true">{{ upgradeSteps[current]?.message }}</div>
    <div class="hint">升级完成后会自动重启，请勿退出 WAO。</div>
  </div>
</template>

<style scoped>
.upgrade-progress {
  padding: clamp(16px, 5vw, 28px);
  font: var(--wao-font-body)/1.6 var(--wao-font);
  color: var(--wao-text);
}
.summary { display: flex; align-items: center; gap: 14px; }
.mark { flex: none; width: 46px; height: 46px; color: var(--wao-primary-text); }
.track { stroke: var(--wao-primary-line); }
.arc { transform-origin: 24px 24px; }
h2 { margin: 0; font-size: var(--wao-font-section); font-weight: var(--wao-weight-heading); }
.version, .hint, li { color: var(--wao-text-3); font-size: var(--wao-font-help); }
ol { list-style: none; display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; padding: 0; margin: 22px 0 18px; }
li { display: flex; flex-wrap: wrap; gap: 6px 3px; align-items: center; justify-content: center; }
.segment { flex: 0 0 100%; height: 4px; border-radius: var(--wao-radius-pill); background: var(--wao-line); overflow: hidden; }
.done .segment { background: var(--wao-primary); }
.done, [aria-current] { color: var(--wao-primary-text); }
[aria-current] { font-weight: var(--wao-weight-heading); }
[aria-current] .segment { background: var(--wao-primary-line); }
[aria-current] .segment::before {
  content: ""; display: block; height: 100%; width: 55%; border-radius: inherit;
  background: var(--wao-primary); transform: translateX(40%);
}
.hint { margin-top: 4px; }
@media (prefers-reduced-motion: no-preference) {
  .upgrade-progress { animation: reveal 180ms ease-out; }
  .arc { animation: revolve 1.25s linear infinite; }
  [aria-current] .segment::before { animation: scan 1.15s ease-in-out infinite alternate; }
  @keyframes reveal { from { opacity: 0; transform: translateY(4px); } }
  @keyframes revolve { to { transform: rotate(360deg); } }
  @keyframes scan { from { transform: translateX(0); } to { transform: translateX(82%); } }
}
</style>
