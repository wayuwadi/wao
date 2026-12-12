<script setup lang="ts">
import { ref, onMounted, watch, onBeforeUnmount } from 'vue'
import { differenceMap } from '@/utils/screenshot/studio'

const props = defineProps<{ images: Blob[] }>()
const mode = ref('滑动')
const percent = ref(50)
const threshold = ref(25)
const dx = ref(0)
const dy = ref(0)
const changed = ref('')
const canvas = ref<HTMLCanvasElement>()
const error = ref('')
const bitmaps: ImageBitmap[] = []
let closed = false
const layers = [document.createElement('canvas'), document.createElement('canvas')]
function draw() {
  const output = canvas.value
  const [a,b] = bitmaps
  if (!a || !b || !output) return
  const scale = Math.min(1, 1600 / Math.max(a.width,a.height,b.width,b.height))
  const w = Math.ceil(Math.max(a.width,b.width)*scale)
  const h = Math.ceil(Math.max(a.height,b.height)*scale)
  output.width = mode.value === '并排' ? 2*w : w
  output.height = h
  const ctx = output.getContext('2d')!
  const [first,second] = layers.map((layer,i) => {
    layer.width = w
    layer.height = h
    const target = layer.getContext('2d', {willReadFrequently:true})!
    target.scale(scale,scale)
    target.drawImage(bitmaps[i]!,i ? dx.value : 0,i ? dy.value : 0)
    return target
  })
  ctx.drawImage(layers[0]!,0,0)
  if (mode.value === '并排') ctx.drawImage(layers[1]!,w,0)
  else if (mode.value === '差异') {
    const pixels = first!.getImageData(0,0,w,h)
    const count = differenceMap(pixels.data,second!.getImageData(0,0,w,h).data,threshold.value)
    changed.value = (100*count/(w*h)).toFixed(2) + '%'
    ctx.putImageData(pixels,0,0)
  } else {
    if (mode.value === '叠加') ctx.globalAlpha = percent.value/100
    else {
      ctx.beginPath()
      ctx.rect(0,0,w*percent.value/100,h)
      ctx.clip()
      ctx.clearRect(0,0,w,h)
    }
    ctx.drawImage(layers[1]!,0,0)
  }
}
watch([mode,percent,threshold,dx,dy], draw)
onMounted(async()=>{
  try {
    for (const image of props.images) {
      const bmp=await createImageBitmap(image)
      if (closed) {bmp.close();return}
      bitmaps.push(bmp)
    }
    draw()
  } catch { error.value = '图片对比加载失败' }
})
onBeforeUnmount(()=>{closed=true; bitmaps.forEach(b=>b.close())})
</script>
<template>
  <section>
    <button v-for="m in ['滑动','叠加','并排','差异']" :key="m" :aria-pressed="mode===m" @click="mode=m">{{m}}</button>
    <p v-if="error">{{error}}</p>
    <canvas ref="canvas" aria-label="对比预览" />
    <input v-if="mode==='滑动'||mode==='叠加'" v-model.number="percent" aria-label="对比比例" type="range" />
    <label v-if="mode==='差异'">差异 {{changed}} · 阈值<input v-model.number="threshold" type="range" min="0" max="255" /></label>
    <footer>对齐偏移 X <input v-model.number="dx" type="number" aria-label="水平偏移" /> Y <input v-model.number="dy" type="number" aria-label="垂直偏移" />
      <button @click="dx=dy=0">重置</button> · 预览长边最多 1600 像素</footer>
  </section>
</template>
<style scoped>
canvas { display:block; width:100%; max-height:52vh; object-fit:contain; background:var(--wao-bg-sub); margin:10px 0; }
button,input { color:inherit; background:var(--wao-bg-sub); border:1px solid var(--wao-line); padding:5px 8px; border-radius:var(--wao-radius-control); }
button[aria-pressed=true] { color:var(--wao-primary-text); background:var(--wao-primary-soft); }
input[type=range] { width:90%; display:block; }
input[type=number] { width:55px; }
footer { font-size:var(--wao-font-caption); margin-top:10px; }
</style>
