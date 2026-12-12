<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount } from 'vue'
import type { DesktopOverlayBridge } from '@/utils/screenshot/types'

interface Entry {
  id: string
  width: number
  height: number
  meta: { date?: string; tag?: string; star?: boolean }
}
const props = defineProps<{ bridge: DesktopOverlayBridge; sessionId: string }>()
const emit = defineEmits<{ choose: [index:number]; change: [count:number]; compare: [indices:number[]] }>()
const rows = ref<Entry[]>([])
const chosen = ref<string[]>([])
const thumbs = ref<Record<string,string>>({})
const labels = ref<Record<string,string>>({})
const search = ref('')
const star = ref(false)
const busy = ref(false)
const message = ref('')
const tag = ref('')
const confirm = ref(false)
const indices = computed(() => rows.value.map((_,i)=>i).filter(i => chosen.value.includes(rows.value[i]!.id)))
const filtered = computed(() => rows.value.filter(row =>
  (!star.value || row.meta.star) &&
  [row.meta.tag, row.meta.date, labels.value[row.id], row.height > row.width * 2 ? '长图' : '截图']
    .join(' ').toLowerCase().includes(search.value.trim().toLowerCase())))
let closed = false

async function load(op = 'list', extra = {}) {
  if (!props.bridge.library || !props.bridge.history || busy.value) return
  busy.value = true
  message.value = ''
  confirm.value = false
  try {
    const response = await props.bridge.library({ sessionId: props.sessionId, op, ids: chosen.value, ...extra })
    if (op === 'save') {
      message.value = '已快速保存 ' + (response as {saved:number}).saved + ' 张'
      return
    }
    const entries = response as Entry[]
    rows.value = entries
    emit('change', entries.length)
    if (op === 'remove') chosen.value = []
    for (const [i,row] of entries.entries()) {
      if (closed) return
      if (thumbs.value[row.id] && op !== 'ocr') continue
      const bytes = await props.bridge.history(i)
      const blob = new Blob([bytes],{type:'image/png'})
      if (!thumbs.value[row.id]) {
        const image = await createImageBitmap(blob)
        const canvas = document.createElement('canvas')
        const k = Math.min(1,360 / image.width,400 / image.height)
        canvas.width = Math.max(1,Math.round(image.width * k))
        canvas.height = Math.max(1,Math.round(image.height * k))
        canvas.getContext('2d')?.drawImage(image,0,0,canvas.width,canvas.height)
        image.close()
        thumbs.value[row.id] = canvas.toDataURL()
      }
      if (op === 'ocr' && !closed) {
        message.value = '本机识别 ' + (i+1) + ' / ' + entries.length
        const data = await new Promise<string>((resolve,reject)=>{
          const reader = new FileReader()
          reader.onload = () => resolve(String(reader.result).split(',')[1]!)
          reader.onerror = () => reject(Error('读取失败'))
          reader.readAsDataURL(blob)
        })
        labels.value[row.id] = (await props.bridge.ocr(data)).text
      }
    }
    if (op === 'ocr') message.value = '现在可以搜索图中的文字'
  } catch (error) { message.value = String(error) }
  finally { busy.value = false }
}
onMounted(() => load())
onBeforeUnmount(() => { closed = true })
</script>

<template>
  <div class="library">
    <div class="controls">
      <input v-model="search" type="search" aria-label="搜索历史" placeholder="日期、标签、已识别文字" />
      <button :disabled="busy" @click="load('ocr')">本机识别</button>
      <button :aria-pressed="star" @click="star = !star">{{star ? '全部' : '仅星标'}}</button>
    </div>
    <small>最近 {{ rows.length }} / 10 张，星标也随历史淘汰。单击图片重新编辑。</small>
    <div v-if="chosen.length" class="controls">
      <input v-model="tag" maxlength="40" placeholder="标签" aria-label="历史标签" />
      <button :disabled="busy" @click="load('update',{tag})">设置标签</button>
      <button :disabled="busy" @click="load('save')">快速保存</button>
      <button :disabled="busy" @click="confirm ? load('remove') : confirm = true">{{confirm ? '确认删除所选' : '删除'}}</button>
      <button v-if="chosen.length===2" @click="emit('compare',indices)">对比两张</button>
    </div>
    <p v-if="message" role="status">{{ message }}</p>
    <div class="grid">
      <article v-for="r in filtered" :key="r.id">
        <button class="thumb" :disabled="busy" @click="emit('choose',rows.indexOf(r))">
          <img v-if="thumbs[r.id]" :src="thumbs[r.id]" :alt="r.width + ' × ' + r.height" />
        </button>
        <div class="controls">
          <label><input v-model="chosen" type="checkbox" :value="r.id" @change="confirm=false" />{{r.width}} × {{r.height}}</label>
          <button :aria-pressed="!!r.meta.star" aria-label="星标" :disabled="busy" @click="load('update',{ids:[r.id],star:!r.meta.star})">{{r.meta.star?'★':'☆'}}</button>
        </div>
        <small>{{r.meta.date}} {{r.meta.tag}}</small>
      </article>
    </div>
    <p v-if="!busy && !filtered.length">暂无匹配的截图</p>
  </div>
</template>

<style scoped>
.controls { display:flex; gap:6px; align-items:center; flex-wrap:wrap; margin:6px 0; }
button,input { color:inherit; background: var(--wao-bg-sub); border:1px solid var(--wao-line); border-radius:var(--wao-radius-control); font:inherit; padding:6px 8px; }
button { cursor:pointer; }
button:hover, button[aria-pressed=true] { background:var(--wao-primary-soft); color:var(--wao-primary-text); }
.grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(155px,1fr)); gap:14px; margin-top:12px; width:100%; }
.thumb, img { display:block; width:100%; height:112px; object-fit:contain; }
.thumb { padding:0; }
small { color:var(--wao-text-3); overflow-wrap:anywhere; }
</style>
