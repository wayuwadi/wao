<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'

const props = defineProps<{ scope: string; seq: number; visible: boolean }>()
const anchor = ref<HTMLElement>()
const playing = ref(false)
const key = 'wao.im.water.seen.' + props.scope
let observer: IntersectionObserver | undefined
let inView = false
let done = false
let timer: ReturnType<typeof setTimeout>

function eligible() {
  return !done && inView && props.visible && !document.hidden && document.hasFocus()
}
function check() {
  clearTimeout(timer)
  if (!eligible()) return
  // Wait for the initial scroll to settle. A hidden chat or a fast pass through
  // history must not consume the effect.
  timer = setTimeout(() => {
    if (!eligible()) return
    done = true
    stop()
    try {
      const seen: number[] = JSON.parse(localStorage.getItem(key) || '[]')
      if (seen.includes(props.seq)) return
      localStorage.setItem(key, JSON.stringify([...seen, props.seq]))
    } catch { /* Storage may be unavailable in a private window. */ }
    playing.value = !window.matchMedia('(prefers-reduced-motion: reduce)').matches
  }, 240)
}
function stop() {
  clearTimeout(timer)
  observer?.disconnect()
  window.removeEventListener('focus', check)
  window.removeEventListener('blur', check)
  document.removeEventListener('visibilitychange', check)
}
watch(() => props.visible, check)
onMounted(() => {
  if (typeof IntersectionObserver === 'undefined') return
  observer = new IntersectionObserver(entries => {
    const entry = entries[entries.length - 1]
    inView = !!entry && entry.intersectionRatio >= 0.6
    check()
  }, { threshold: 0.6 })
  observer.observe(anchor.value!)
  window.addEventListener('focus', check)
  window.addEventListener('blur', check)
  document.addEventListener('visibilitychange', check)
})
onBeforeUnmount(stop)
</script>

<template>
  <span ref="anchor" aria-hidden="true" class="water-effect">
    <span v-if="playing" class="water-ripple" @animationend.self="playing = false">
      <i v-for="n in 7" :key="n" class="ri-drop-fill" :style="{ '--n': n - 4 }" />
    </span>
  </span>
</template>

<style scoped>
.water-effect, .water-ripple {
  position: absolute;
  inset: 0;
  pointer-events: none;
  border-radius: var(--wao-radius-control);
}
.water-ripple {
  z-index: 1;
  color: var(--wao-im-ice);
  outline: 2px solid transparent;
  animation: water-pulse 1.65s ease-out both;
}
.water-ripple i {
  position: absolute;
  left: 44%;
  top: 15%;
  font-size: var(--wao-font-section);
  animation: water-rise 1.15s ease-out both;
  animation-delay: calc((var(--n) + 3) * 55ms);
}
@keyframes water-pulse {
  0% { outline-color: currentColor; outline-offset: 0; }
  65%, 100% { outline-color: transparent; outline-offset: 14px; }
}
@keyframes water-rise {
  0% { opacity: 0; transform: scale(.5); }
  30% { opacity: 1; }
  100% { opacity: 0; transform: translate(calc(var(--n) * 19px), calc(-76px + var(--n) * var(--n) * 4px)) scale(1.15); }
}
@media (prefers-reduced-motion: reduce) {
  .water-ripple { display: none; }
}
</style>
