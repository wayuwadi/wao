<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref, watch } from 'vue'

const props = defineProps<{ dynamic: boolean; dark: boolean }>()
const canvas = ref<HTMLCanvasElement>()
const reduced = matchMedia('(prefers-reduced-motion: reduce)')
const stars = Array.from({ length: 180 }, (_, i) => ({
  x: (i * 0.618034) % 1,
  y: (i * i * 0.319123) % 1,
  z: 0.3 + ((i * 23) % 41) / 50,
}))
let frame = 0,
  last = 0,
  burst = -5000,
  target = 0.5,
  x = 0.5,
  observer: ResizeObserver
function draw(now: number) {
  const el = canvas.value,
    ctx = el?.getContext('2d')
  if (!el || !ctx || !el.clientWidth || document.hidden) return
  const live = props.dynamic && !reduced.matches
  if (live) frame = requestAnimationFrame(draw)
  if (now - last < 33 && live) return
  last = now
  const w = el.clientWidth,
    h = el.clientHeight,
    t = live ? now * 0.00032 : 1
  x += (target - x) * 0.06
  const power = live ? Math.sin(Math.PI * Math.min(1, (now - burst) / 2600)) : 0
  ctx.clearRect(0, 0, w, h)
  ctx.globalCompositeOperation = props.dark ? 'lighter' : 'source-over'
  for (const s of stars) {
    const a = (s.x - 0.5) * w,
      b = (s.y - 0.5) * h
    const d = power * s.z * 0.55
    ctx.globalAlpha = (0.25 + 0.21 * Math.cos(t * 3 + s.x * 99)) * (props.dark ? 1 : 0.5)
    ctx.strokeStyle = props.dark ? '#bce9ff' : '#5178ac'
    ctx.beginPath()
    ctx.moveTo(w / 2 + a * (1 + d), h / 2 + b * (1 + d))
    ctx.lineTo(w / 2 + a * (1 + d + power * 0.07) + s.z, h / 2 + b * (1 + d + power * 0.07) + s.z)
    ctx.stroke()
  }
  for (let j = 0; j < 4; j++) {
    const gradient = ctx.createLinearGradient(0, 0, w, 0)
    gradient.addColorStop(0, '#527eff')
    gradient.addColorStop(0.4, '#60ecde')
    gradient.addColorStop(0.72, '#8b76ff')
    gradient.addColorStop(1, '#4290ff')
    ctx.strokeStyle = gradient
    for (let k = 0; k < 26; k++) {
      ctx.globalAlpha = (0.12 + 0.14 * power) * Math.exp(-k * 0.11)
      ctx.lineWidth = k === 0 ? 1.4 : 0.78
      ctx.beginPath()
      for (let n = 0; n <= 70; n++) {
        const u = n / 70,
          phase = t + j * 1.7
        const y =
          (j < 2 ? 0.14 : 0.83) +
          0.09 * Math.cos(u * 5 + phase) +
          0.022 * Math.sin(u * 12 - phase) +
          k * 0.0038 * Math.cos(8 * u + phase) +
          0.1 * (x - 0.5) * Math.sin(u * 6) +
          0.055 * power * Math.sin(u * 9 + phase)
        ctx.lineTo(u * w, y * h)
      }
      ctx.stroke()
    }
  }
}
function reset() {
  cancelAnimationFrame(frame)
  const el = canvas.value
  if (!el) return
  const scale = Math.min(1.5, devicePixelRatio)
  el.width = el.clientWidth * scale
  el.height = el.clientHeight * scale
  el.getContext('2d')?.scale(scale, scale)
  last = 0
  draw(performance.now())
}
function move(event: PointerEvent) {
  if (canvas.value) target = event.clientX / innerWidth
}
function play() {
  burst = performance.now()
}
defineExpose({ play })
watch(() => [props.dynamic, props.dark], reset)
onMounted(() => {
  observer = new ResizeObserver(reset)
  observer.observe(canvas.value!)
  document.addEventListener('visibilitychange', reset)
  reduced.addEventListener('change', reset)
  canvas.value?.parentElement?.addEventListener('pointermove', move)
})
onBeforeUnmount(() => {
  observer?.disconnect()
  cancelAnimationFrame(frame)
  document.removeEventListener('visibilitychange', reset)
  reduced.removeEventListener('change', reset)
  canvas.value?.parentElement?.removeEventListener('pointermove', move)
})
</script>
<template><canvas ref="canvas" class="im-sky" aria-hidden="true" /></template>
