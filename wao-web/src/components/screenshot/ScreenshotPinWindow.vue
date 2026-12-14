<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import ScreenshotOverlay from './ScreenshotOverlay.vue'
import PinResizeHandles from './PinResizeHandles.vue'
import type { Artwork, DesktopPinBridge, OcrResult, PinInfo } from '@/utils/screenshot/types'

const props = defineProps<{
  desktopBridge?: DesktopPinBridge
}>()

const pin = ref<PinInfo | null>(null)
const zoom = ref(1)
const opacity = ref(1)
const showTools = ref(false)
const menu = ref<{ open: boolean; x: number; y: number }>({ open: false, x: 0, y: 0 })
const ocr = ref<{ open: boolean; loading: boolean; error: string; text: string }>({
  open: false,
  loading: false,
  error: '',
  text: '',
})
const status = ref('')
let stopLayout: (() => void) | undefined
let layoutTimer: number | undefined
let disposed = false
function saveLayout() {
  window.clearTimeout(layoutTimer)
  layoutTimer = window.setTimeout(() => {
    if (!pin.value || editing.value || disposed) return
    void props.desktopBridge?.runAction({ pinId: pin.value.pinId, action: 'layout', opacity: opacity.value })
      .catch(error => flash(String(error)))
  }, 250)
}
let baseW = 320
let baseH = 200
let statusTimer: number | undefined

const displayOpacity = computed(() => Math.max(0.2, Math.min(1, opacity.value)))

function flash(msg: string) {
  status.value = msg
  if (statusTimer) window.clearTimeout(statusTimer)
  statusTimer = window.setTimeout(() => {
    status.value = ''
  }, 1800)
}

const editing = ref(false)
const editor = ref<InstanceType<typeof ScreenshotOverlay>>()
defineExpose({
  async saveForUpgrade() {
    if (!pin.value || !props.desktopBridge) return false
    window.clearTimeout(layoutTimer)
    const pinId = pin.value.pinId
    if (editing.value) {
      if (!editor.value) return false
      const { base64, artwork } = await editor.value.exportForUpgrade()
      await props.desktopBridge.runAction({ action: 'replace', pinId, artwork, pngBase64: base64 })
    } else {
      await props.desktopBridge.runAction({ action: 'layout', pinId, opacity: opacity.value })
    }
    return true
  },
})
const groupName = ref('')
const image = ref<HTMLImageElement>()
const swatch = computed(() => {
  const value = pin.value?.text?.trim() ?? ''
  return /^#(?:[a-f0-9]{3}|[a-f0-9]{6}|[a-f0-9]{8})$/i.test(value) ? value : ''
})
type Row = { id: string; kind: string; group: string; order: number; w: number; h: number; hidden: boolean }
const manager = ref(false)
const rows = ref<Row[]>([])
const ids = ref<string[]>([])
const solo = ref(false)
const order = ref(0)
const exact = ref(100)
const bg = ref('normal')
const gray = ref(false)
const invert = ref(false)
const pendingLink = ref('')
const thumbnail = ref<{x:number; y:number; w:number; h:number}>()
const selecting = ref(false)
const origin = ref<{x:number;y:number}>()
const box = ref<{x:number;y:number;width:number;height:number}>()
let stopChange: (()=>void) | undefined
const imageStyle = computed(() => {
  const a = thumbnail.value
  return { filter: (gray.value ? 'grayscale(1)' : '') + (invert.value ? ' invert(1)' : ''),
    ...(a ? { position: 'absolute' as const, left: -100*a.x/a.w+'%', top: -100*a.y/a.h+'%', width:100/a.w+'%', height:100/a.h+'%' } : {}) }
})
function thumbStart(e: PointerEvent) {
  origin.value = { x:e.clientX, y:e.clientY }
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
}
function thumbMove(e: PointerEvent) {
  if (!origin.value) return
  const x = Math.max(0,Math.min(innerWidth,e.clientX)), y = Math.max(0,Math.min(innerHeight,e.clientY))
  box.value = { x:Math.min(x,origin.value.x), y:Math.min(y,origin.value.y), width:Math.abs(x-origin.value.x), height:Math.abs(y-origin.value.y) }
}
function thumbEnd(e: PointerEvent) {
  thumbMove(e)
  const b = box.value
  if (b && b.width >= 50 && b.height >= 40) {
    thumbnail.value = {x:b.x/innerWidth,y:b.y/innerHeight,w:b.width/innerWidth,h:b.height/innerHeight}
    void props.desktopBridge?.setWindowSize(b.width,b.height,{x:b.x/(innerWidth-b.width||1),y:b.y/(innerHeight-b.height||1)})
  }
  selecting.value = false
  box.value = origin.value = undefined
}
async function batch(op: string, extra = {}) {
  if (!props.desktopBridge || !pin.value) return
  try {
    const result = await props.desktopBridge.runAction({pinId:pin.value.pinId, action:'batch', ids:ids.value, op, ...extra})
    rows.value = result.items as Row[]
    solo.value = !!result.solo
    if (['hide','show','solo','restore','pass'].includes(op)) manager.value = false
  } catch (e) { flash(String(e)) }
}
function manage() {
  if (!pin.value) return
  menu.value.open = false
  manager.value = true
  ids.value = [pin.value.pinId]
  exact.value = Math.round(zoom.value*100)
  void batch('list')
}
function selectGroup(row: Row) {
  ids.value = rows.value.filter(p => p.group === row.group).map(p => p.id)
  groupName.value = row.group
  order.value = row.order
}
async function importUrl() {
  if (!props.desktopBridge || !pin.value) return
  const url = pendingLink.value
  pendingLink.value = ''
  try {
    const result = await props.desktopBridge.runAction({pinId:pin.value.pinId,action:'download-image',url})
    const raw = Uint8Array.from(atob(String(result.data)), ch => ch.charCodeAt(0))
    await importFile(new File([raw], 'image', { type:String(result.mime) }))
  } catch (e) { flash(String(e)) }
}
function paste(e: ClipboardEvent) {
  if (editing.value || (e.target as Element)?.closest?.('input,textarea')) return
  const file = e.clipboardData?.files[0]
  if (file) { e.preventDefault(); void importFile(file); return }
  const url = e.clipboardData?.getData('text/plain').trim()
  if (url?.startsWith('https://')) { e.preventDefault(); pendingLink.value = url }
}

let thumbnailZoom: number | undefined
let resizing = Promise.resolve()
let pendingResize = 0
function applyZoom(nextZoom: number, anchor = { x: 0.5, y: 0.5 }) {
  zoom.value = Math.max(0.05, Math.min(8, Number(nextZoom.toFixed(3))))
  const width = Math.max(50, Math.round(baseW * zoom.value * (thumbnail.value?.w || 1)))
  const height = Math.max(40, Math.round(baseH * zoom.value * (thumbnail.value?.h || 1)))
  const request = ++pendingResize
  resizing = resizing.then(() => {
    if (!disposed && request === pendingResize) return props.desktopBridge?.setWindowSize(width, height, anchor)
  })
    .catch(() => flash('无法调整贴图大小'))
  return resizing
}
function resizePin(width: number, _height: number, anchor: { x: number; y: number }) {
  void applyZoom(width / (baseW * (thumbnail.value?.w || 1)), anchor)
}
function onWheel(event: WheelEvent) {
  if ((event.target as HTMLElement)?.closest('.pin-menu, .pin-ocr') || !event.deltaY) return
  event.preventDefault()
  const delta = event.deltaY < 0 ? 0.1 : -0.1
  if (event.metaKey || event.ctrlKey) {
    opacity.value = Math.max(0.2, Math.min(1, Number((opacity.value + delta).toFixed(2))))
    saveLayout()
    flash(`透明度 ${Math.round(opacity.value * 100)}%`)
    return
  }
  void applyZoom(zoom.value * (delta > 0 ? 1.1 : 1 / 1.1), {
    x: event.clientX / window.innerWidth, y: event.clientY / window.innerHeight,
  })
}
function doubleClick(event: MouseEvent) {
  if ((event.target as HTMLElement)?.closest('button, input, .pin-menu, .pin-ocr')) return
  if (!event.shiftKey) return void runAction('hide')
  if (thumbnailZoom === undefined) {
    thumbnailZoom = zoom.value
    void applyZoom(Math.min(zoom.value, 148 / Math.max(baseW, baseH)))
  } else {
    void applyZoom(thumbnailZoom)
    thumbnailZoom = undefined
  }
}
let dragStart: { x: number; y: number } | undefined
function startDrag(event: MouseEvent) {
  if (event.button !== 0 || (event.target as HTMLElement)?.closest('button, input, textarea, .pin-menu, .pin-ocr')) return
  menu.value.open = false
  dragStart = { x: event.clientX, y: event.clientY }
}
function move(event: MouseEvent) {
  if (event.buttons !== 1 || !dragStart) { dragStart = undefined; return }
  if (Math.hypot(dragStart.x - event.clientX, dragStart.y - event.clientY) < 3) return
  dragStart = undefined
  void props.desktopBridge?.startDragging()
}
async function editPin() {
  if (!pin.value?.imageUrl) return
  if (pin.value.animated) return flash('请先另存静态帧再标注')
  thumbnail.value = undefined
  menu.value.open = false
  const scale = Math.min((screen.availWidth || 1440) / baseW, (screen.availHeight || 900) / baseH,
    Math.max(600 / baseW, 360 / baseH, zoom.value))
  await props.desktopBridge?.setWindowSize(Math.round(baseW * scale), Math.round(baseH * scale))
  editing.value = true
}
function stopEdit() {
  editing.value = false
  void applyZoom(zoom.value, { x: 0, y: 0 })
}
async function replaceImage({ base64, pixelWidth, pixelHeight, artwork }: { artwork?: Artwork; base64: string; pixelWidth: number; pixelHeight: number }) {
  if (!pin.value || !props.desktopBridge) return
  try {
    await props.desktopBridge.runAction({ action: 'replace', pinId: pin.value.pinId, artwork, pngBase64: base64 })
    thumbnail.value = undefined
    pin.value.animated = base64.startsWith('R0lGOD')
    pin.value.artwork = artwork
    pin.value.imageUrl = '/_wao/screenshot-pin/' + pin.value.pinId + '.png?v=' + Date.now()
    pin.value.kind = 'image'
    baseH = Math.max(40, baseW * pixelHeight / pixelWidth)
    stopEdit()
  } catch (error) { flash(String(error)) }
}
async function transformImage(key: string) {
  if (pin.value?.animated) return flash('动态图片不支持旋转和翻转')
  const img = image.value
  if (!img?.naturalWidth) return
  const rotate = key === '1' || key === '2'
  const canvas = document.createElement('canvas')
  canvas.width = rotate ? img.naturalHeight : img.naturalWidth
  canvas.height = rotate ? img.naturalWidth : img.naturalHeight
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.translate(canvas.width / 2, canvas.height / 2)
  if (rotate) ctx.rotate(key === '1' ? -Math.PI / 2 : Math.PI / 2)
  else ctx.scale(key === '3' ? -1 : 1, key === '4' ? -1 : 1)
  ctx.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2)
  if (rotate) baseW = baseH
  await replaceImage({ base64: canvas.toDataURL('image/png'), pixelWidth: canvas.width, pixelHeight: canvas.height })
}
async function dropImage(event: DragEvent) {
  const file = event.dataTransfer?.files[0]
  if (file) return importFile(file)
  const url = event.dataTransfer?.getData('text/uri-list').split('\n').find(s => s.startsWith('https://'))
  if (url) pendingLink.value = url.trim()
}
async function importFile(file: File) {
  if (!file || !/^image\/(png|jpeg|webp|gif|bmp)$/i.test(file.type) || file.size > 40 * 1024 * 1024) return
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    if (img.naturalWidth * img.naturalHeight > 64000000) throw Error('图片过大')
    if (file.type === 'image/gif') {
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onerror = () => reject(Error('无法读取 GIF'))
        reader.onload = () => resolve(String(reader.result).split(',')[1]!)
        reader.readAsDataURL(file)
      })
      await replaceImage({base64,pixelWidth:img.naturalWidth,pixelHeight:img.naturalHeight})
      return
    }
    const canvas = document.createElement('canvas')
    canvas.width = img.naturalWidth
    canvas.height = img.naturalHeight
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.drawImage(img, 0, 0)
    await replaceImage({ base64: canvas.toDataURL('image/png'), pixelWidth: canvas.width, pixelHeight: canvas.height })
  } catch (error) { flash(String(error)) } finally { URL.revokeObjectURL(url) }
}

function openMenu(event: MouseEvent) {
  event.preventDefault()
  menu.value = {
    open: true,
    x: Math.min(event.clientX, Math.max(8, window.innerWidth - 170)),
    y: Math.min(event.clientY, Math.max(8, window.innerHeight - 560)),
  }
}

async function runAction(action: string, extra: Record<string, unknown> = {}) {
  if (!pin.value || !props.desktopBridge) return
  menu.value.open = false
  if (action === 'ocr') {
    ocr.value = { open: true, loading: true, error: '', text: '' }
    try {
      const res = (await props.desktopBridge.runAction({
        pinId: pin.value.pinId,
        action: 'ocr',
      })) as unknown as OcrResult
      ocr.value = {
        open: true,
        loading: false,
        error: res.text ? '' : '未识别到文字',
        text: res.text || '',
      }
    } catch (err) {
      ocr.value = {
        open: true,
        loading: false,
        error: err instanceof Error ? err.message : String(err),
        text: '',
      }
    }
    return
  }
  try {
    const res = (await props.desktopBridge.runAction({
      pinId: pin.value.pinId,
      action,
      ...extra,
    })) as { ok?: boolean; alwaysOnTop?: boolean; allSpaces?: boolean }
    if (action === 'color' && res.ok) pin.value.text = String(extra.value)
    if (action === 'copy') flash('已复制到剪贴板')
    else if (action === 'save' && res.ok) flash('已保存')
    else if (action === 'passthrough') flash('已穿透 · 菜单栏可恢复')
    else if (action === 'group') flash('已更新分组')
    else if (action === 'set-always-on-top' && typeof res.alwaysOnTop === 'boolean') {
      pin.value.alwaysOnTop = res.alwaysOnTop
      flash(res.alwaysOnTop ? '已开启置顶' : '已取消置顶')
    } else if (action === 'set-all-spaces' && typeof res.allSpaces === 'boolean') {
      pin.value.allSpaces = res.allSpaces
      flash(res.allSpaces ? '已跨桌面显示' : '仅当前桌面显示')
    }
  } catch (err) {
    flash(err instanceof Error ? err.message : String(err))
  }
}

async function copyOcrText() {
  if (!ocr.value.text || !props.desktopBridge) return
  try {
    await props.desktopBridge.copyText(ocr.value.text)
    flash('已复制识别文字')
  } catch {
    flash('复制失败')
  }
}

function onKeydown(event: KeyboardEvent) {
  if (editing.value || event.isComposing) return
  if (event.key === 'Escape' && (pendingLink.value || selecting.value || manager.value)) {
    pendingLink.value = ''
    selecting.value = manager.value = false
    box.value = origin.value = undefined
    return
  }
  if (event.key !== 'Escape') {
    if (manager.value || pendingLink.value || selecting.value) return
    if (ocr.value.open || event.target instanceof HTMLInputElement) return
    if (event.key === ' ') { event.preventDefault(); void editPin() }
    else if (['1', '2', '3', '4'].includes(event.key)) void transformImage(event.key)
    else if (event.key === '+' || event.key === '=') void applyZoom(zoom.value * 1.1)
    else if (event.key === '-') void applyZoom(zoom.value / 1.1)
    else if (event.key === '0') { thumbnail.value = undefined; void applyZoom(1) }
    else if (event.key === '5') gray.value = !gray.value
    else if (event.key === '6') invert.value = !invert.value
    else if (event.key.toLowerCase() === 's' && !event.metaKey) void toggleSolo()
    else if (event.key.toLowerCase() === 'p') void runAction('passthrough')
    else if (event.metaKey && event.key === 'c' && !window.getSelection()?.toString()) void runAction('copy')
    return
  }
  if (event.key === 'Escape') {
    if (ocr.value.open) {
      ocr.value.open = false
      return
    }
    if (menu.value.open) {
      menu.value.open = false
      return
    }
    void runAction('hide')
  }
}

async function toggleSolo() {
  if (!pin.value) return
  menu.value.open = false
  ids.value = [pin.value.pinId]
  await batch('list')
  await batch(solo.value ? 'restore' : 'solo')
}
onMounted(async () => {
  window.addEventListener('paste', paste)
  window.addEventListener('keydown', onKeydown)
  const pinId = new URLSearchParams(location.search).get('pinId') || ''
  try {
    if (!props.desktopBridge) throw new Error('贴图桥接未就绪')
    const info = await props.desktopBridge.getPin(pinId)
    pin.value = info
    baseW = info.width
    baseH = info.height
    opacity.value = info.opacity ?? 1
    groupName.value = info.group ?? ''
    stopLayout = await props.desktopBridge.onLayout?.(saveLayout)
    stopChange = await props.desktopBridge.onChange?.(({ op, value, name }) => {
      if (op === 'group') groupName.value = name
      if (op === 'zoom' && !editing.value && Number.isFinite(value)) void applyZoom(value / 100)
      if (op === 'opacity') { opacity.value = Math.max(0.2, Math.min(1, value / 100)); saveLayout() }
    })
    if (disposed) { stopLayout?.(); stopChange?.() }
  } catch (err) {
    flash(err instanceof Error ? err.message : String(err))
  }
})

onBeforeUnmount(() => {
  disposed = true
  stopChange?.()
  window.removeEventListener('paste', paste)
  stopLayout?.()
  window.clearTimeout(layoutTimer)
  window.removeEventListener('keydown', onKeydown)
  if (statusTimer) window.clearTimeout(statusTimer)
})
</script>

<template>
  <div
    v-show="!editing"
    class="wao-pin-window" :class="'pin-bg-' + bg"
    @dragover.prevent
    @drop.prevent="dropImage"
    @mousemove="move"
    :style="{ opacity: displayOpacity, borderColor: pin?.border === false ? 'transparent' : undefined }"
    @mouseenter="showTools = true"
    @mouseleave="showTools = false"
    @mousedown="startDrag"
    @wheel="onWheel"
    @dblclick="doubleClick"
    @contextmenu="openMenu"
  >
    <img :style="imageStyle" ref="image" v-if="pin?.kind === 'image' && pin.imageUrl" :src="pin.imageUrl" alt="屏幕贴图" draggable="false" />
    <pre v-else-if="pin?.kind === 'text'" class="pin-text"><span v-if="swatch" class="swatch" :style="{ backgroundColor: swatch }"></span>{{ pin.text }}</pre>

    <PinResizeHandles v-if="pin && !selecting && !menu.open && !manager && !ocr.open && !pendingLink" native-window
      :width="baseW * zoom * (thumbnail?.w || 1)" :height="baseH * zoom * (thumbnail?.h || 1)" @resize="resizePin" />
    <div v-if="showTools" class="pin-toolbar">
      <button type="button" title="复制" aria-label="复制" @click.stop="runAction('copy')">
        <i class="ri-file-copy-line" aria-hidden="true"></i>
      </button>
      <button v-if="pin?.kind === 'image'" type="button" title="OCR 识别" aria-label="OCR 识别" @click.stop="runAction('ocr')">
        <i class="ri-text-spacing" aria-hidden="true"></i>
      </button>
      <button v-if="pin?.kind === 'image'" type="button" title="存入参考图库" aria-label="存入参考图库" @click.stop="runAction('send-reference')">
        <i class="ri-image-add-line" aria-hidden="true"></i>
      </button>
      <button type="button" title="关闭并移除" aria-label="关闭贴图" @click.stop="runAction('close')">
        <i class="ri-close-line" aria-hidden="true"></i>
      </button>
    </div>

    <div v-if="selecting" class="pick-thumb" @pointerdown.stop="thumbStart" @pointermove.stop="thumbMove" @pointerup.stop="thumbEnd" @mousedown.stop>
      <div v-if="box" :style="{left:box.x+'px',top:box.y+'px',width:box.width+'px',height:box.height+'px'}"></div>
    </div>
    <section v-if="pendingLink" class="pin-ocr pin-manage" @mousedown.stop @dblclick.stop>
      <strong>联网读取并替换当前贴图？</strong><small>{{pendingLink}}</small>
      <button @click="importUrl">加载网页图片</button><button @click="pendingLink = ''">取消</button>
    </section>
    <section v-if="manager" class="pin-ocr pin-manage" @mousedown.stop @dblclick.stop>
      <header><strong>贴图管理 · {{ ids.length }}/{{ rows.length }}</strong><button @click="manager = false">关闭</button></header>
      <div><button @click="ids = rows.map(p => p.id)">全选</button><button @click="ids = []">清空选择</button>
        <button @click="batch(solo ? 'restore' : 'solo')">{{solo ? '退出独显' : '独显所选'}}</button>
      </div>
      <div v-for="row in rows" :key="row.id">
        <label><input v-model="ids" type="checkbox" :value="row.id" />
          {{ row.id === pin?.pinId ? '当前' : row.id.slice(0,4) }} · {{row.kind === 'text' ? '文字' : row.w + '×' + row.h}}{{row.hidden ? ' · 隐藏' : ''}}</label>
        <button title="选择整组" @click="selectGroup(row)">{{row.group || '未分组'}}</button>
      </div>
      <div>
        <input v-model="groupName" aria-label="组名" placeholder="组名" maxlength="40" />
        <input v-model.number="order" aria-label="排序" type="number" title="分组顺序" />
        <button @click="batch('group',{name:groupName,order})">分组或改名</button>
        <button @click="batch('group',{name:'',order:0})">移出组</button>
      </div>
      <div><button @click="batch('show')">显示</button><button @click="batch('hide')">隐藏</button>
        <button @click="batch('pass')">穿透</button><button @click="batch('recover')">恢复交互</button></div>
      <div>移动 <button v-for="([x,y],i) in [[-24,0],[24,0],[0,-24],[0,24]]" :key="i" @click="batch('move',{x,y})">{{['←','→','↑','↓'][i]}}</button></div>
      <div>缩放<input v-model.number="exact" type="number" min="5" max="800" aria-label="缩放百分比"/>%
        <button @click="batch('zoom',{value:exact})">应用</button>
      </div>
      <div>透明度<input type="range" aria-label="批量透明度" min="20" max="100" :value="opacity*100" @change="batch('opacity',{value:Number(($event.target as HTMLInputElement).value)})" /></div>
    </section>
    <div v-if="menu.open" class="pin-menu" :style="{ left: `${menu.x}px`, top: `${menu.y}px` }" @click.stop>
      <button type="button" @click="runAction('copy')">复制</button>
      <button @click="manage">多选与分组管理</button>
      <button @click="toggleSolo">切换独显（S）</button>
      <label v-if="swatch">色卡<input type="color" :value="swatch" @change="runAction('color', {value: ($event.target as HTMLInputElement).value})" /></label>
      <template v-if="pin?.kind === 'image'">
        <button v-if="!thumbnail" @click="menu.open = false; selecting = true; flash('拖出要保留的区域，0 恢复')">自由缩略</button>
        <button v-else @click="thumbnail = undefined; menu.open=false; applyZoom(1)">取消缩略</button>
        <button @click="gray = !gray">{{gray ? '✓ ' : ''}}灰度（5）</button>
        <button @click="invert = !invert">{{invert ? '✓ ' : ''}}反色（6）</button>
        <select v-model="bg" aria-label="贴图背景">
          <option value="normal">默认背景</option><option value="alpha">透明背景</option>
          <option value="light">浅色棋盘</option><option value="dark">深色棋盘</option>
        </select>
      </template>
      <button v-if="pin?.text?.startsWith('https://')" @click="pendingLink=pin.text; menu.open=false">载入网页图片</button>
      <button v-if="pin?.kind === 'image'" type="button" @click="runAction('ocr')">OCR 识别文字</button>
      <button v-if="pin?.kind === 'image'" type="button" @click="runAction('save')">{{pin.animated ? '保存为 GIF…' : '保存为 PNG…'}}</button>
      <button v-if="pin?.kind === 'image'" type="button" @click="runAction('send-reference')">存入 WAO 参考图</button>
      <button v-if="pin?.kind === 'image'" type="button" @click="runAction('send-note')">插入快速小记</button>
      <button v-if="pin?.kind === 'image' && !pin.animated" type="button" @click="editPin">裁剪与重新标注（空格）</button>
      <button v-if="pin?.kind === 'image' && !pin.animated" type="button" @click="transformImage('2')">顺时针旋转（2）</button>
      <button v-if="pin?.kind === 'image' && !pin.animated" type="button" @click="transformImage('3')">水平翻转（3）</button>
      <button type="button" @click="runAction('hide')">隐藏（双击）</button>
      <button type="button" @click="runAction('passthrough')">鼠标穿透（P）</button>
      <input v-model="groupName" aria-label="贴图分组" placeholder="分组名，回车应用" maxlength="40" @keydown.enter="runAction('group', { name: groupName })" />
      <button v-if="pin?.kind === 'image' && !pin.animated" type="button" @click="runAction('send-ai')">AI 识图分析</button>
      <button v-if="pin?.kind === 'image'" type="button" @click="runAction('send-task')">添加到任务草稿</button>
      <button type="button" @click="applyZoom(1)">恢复 100% 大小</button>
      <button type="button" @click="runAction('set-always-on-top', { enabled: !pin?.alwaysOnTop })">
        {{ pin?.alwaysOnTop ? '✓ 置顶窗口' : '置顶窗口' }}
      </button>
      <button v-if="pin?.platform === 'macos'" type="button" @click="runAction('set-all-spaces', { enabled: !pin?.allSpaces })">
        {{ pin?.allSpaces ? '✓ 跨桌面显示' : '跨桌面显示' }}
      </button>
      <button type="button" class="danger" @click="runAction('close')">关闭贴图</button>
    </div>

    <section v-if="ocr.open" class="pin-ocr" @mousedown.stop @dblclick.stop>
      <header>
        <strong>OCR 识别</strong>
        <button type="button" aria-label="关闭 OCR" @click="ocr.open = false"><i class="ri-close-line" aria-hidden="true"></i></button>
      </header>
      <p v-if="ocr.loading">识别中…</p>
      <p v-else-if="ocr.error">{{ ocr.error }}</p>
      <template v-else>
        <textarea :value="ocr.text" readonly rows="5" />
        <button type="button" class="copy-btn" @click="copyOcrText">复制文字</button>
      </template>
    </section>

  </div>
  <ScreenshotOverlay ref="editor" v-if="editing && pin?.imageUrl" mode="web" editing-pin :artwork="pin.artwork"
    :web-session="{ imageSrc: pin.imageUrl, width: baseW, height: baseH, targetMode: 'return' }"
    @finish="replaceImage" @cancel="stopEdit" />
  <div v-if="status" class="pin-status" role="status">{{ status }}</div>
</template>

<style scoped>
.wao-pin-window {
  position: fixed;
  inset: 0;
  overflow: hidden;
  border: 1px solid var(--wao-shot-hud-border);
  border-radius: var(--wao-radius-control);
  background: var(--wao-shot-pin-bg);
  cursor: move;
  user-select: none;
  font-family: var(--wao-font);
  font-size: var(--wao-font-caption);
  color: var(--wao-shot-hud-text);
}
img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.pin-text {
  margin: 0;
  padding: 14px;
  height: 100%;
  box-sizing: border-box;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-word;
  font-family: var(--wao-font);
  font-size: var(--wao-font-body);
  line-height: 1.5;
  user-select: text;
}
.pin-toolbar {
  position: fixed;
  top: 6px;
  right: 6px;
  display: inline-flex;
  gap: 2px;
  padding: 3px;
  border: 1px solid var(--wao-shot-hud-border);
  border-radius: var(--wao-radius-control);
  background: var(--wao-shot-hud-bg);
  box-shadow: var(--wao-shadow-pop);
}
.pin-toolbar button {
  width: 24px;
  height: 24px;
  border: 0;
  border-radius: var(--wao-radius-checkbox);
  background: transparent;
  color: var(--wao-shot-hud-text);
  cursor: pointer;
}
.pin-toolbar button:hover {
  background: var(--wao-shot-hud-hover);
}
.swatch { display: inline-block; width: 2em; height: 2em; vertical-align: middle; margin-right: var(--wao-space-2); }
.pin-menu > * { flex-shrink: 0; }
.pin-bg-alpha { background: transparent; }
.pin-bg-dark, .pin-bg-light {
  background: repeating-conic-gradient(var(--check-a) 0 25%, var(--check-b) 0 50%) 0 0 / 18px 18px;
}
.pin-bg-light { --check-a: var(--wao-on-primary); --check-b: color-mix(in srgb, var(--wao-on-primary), var(--wao-shot-mask) 35%); }
.pin-bg-dark { --check-a: var(--wao-shot-mask); --check-b: color-mix(in srgb, var(--wao-shot-mask) 80%, var(--wao-text-weak)); }
.pick-thumb { position: absolute; inset: 0; cursor: crosshair; z-index: 50; }
.pick-thumb div { position: absolute; outline: 1px solid var(--wao-primary); background: var(--wao-primary-soft); opacity: 0.6; }
.pin-manage { overflow: auto; overflow-wrap: anywhere; }
.pin-manage div { display:flex; flex-wrap:wrap; align-items:center; gap: 4px; }
.pin-manage :is(button,input:not([type=checkbox])) { font: inherit; background: var(--wao-shot-hud-bg-2); color: inherit; padding: 4px 6px; border: 1px solid var(--wao-shot-hud-border); border-radius: var(--wao-radius-control); }
.pin-manage input:not([type=checkbox]) { max-width: 80px; }
.pin-menu {
  max-height: calc(100vh - 16px);
  max-width: calc(100vw - 16px);
  box-sizing: border-box;
  overflow: auto;
  position: fixed;
  z-index: 30;
  display: flex;
  flex-direction: column;
  min-width: min(150px, calc(100vw - 16px));
  padding: 4px;
  border: 1px solid var(--wao-shot-hud-border);
  border-radius: var(--wao-radius-control);
  background: var(--wao-shot-hud-bg);
  box-shadow: var(--wao-shadow-modal);
}
.pin-menu button {
  padding: 6px 10px;
  border: 0;
  border-radius: var(--wao-radius-checkbox);
  background: transparent;
  color: var(--wao-shot-hud-text);
  text-align: left;
  font-size: var(--wao-font-caption);
  cursor: pointer;
}
.pin-menu button:hover {
  background: var(--wao-shot-hud-hover);
}
.pin-menu button.danger {
  color: var(--wao-danger-strong);
}
.pin-ocr {
  position: fixed;
  inset: 8px;
  z-index: 40;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px;
  border: 1px solid var(--wao-shot-hud-border);
  border-radius: var(--wao-radius-control);
  background: var(--wao-shot-hud-bg);
  box-shadow: var(--wao-shadow-modal);
}
.pin-ocr header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.pin-ocr header button {
  border: 0;
  background: transparent;
  color: var(--wao-shot-hud-text);
  cursor: pointer;
}
.pin-ocr textarea {
  flex: 1;
  min-height: 0;
  border: 1px solid var(--wao-shot-hud-border);
  border-radius: var(--wao-radius-control);
  background: var(--wao-shot-hud-bg-2);
  color: var(--wao-shot-hud-text);
  padding: 6px;
  font-family: var(--wao-font);
  font-size: var(--wao-font-caption);
}
.copy-btn {
  align-self: flex-end;
  padding: 4px 10px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: var(--wao-primary);
  color: var(--wao-on-primary);
  font-size: var(--wao-font-caption);
  cursor: pointer;
}
.pin-status {
  z-index: 9600;
  pointer-events: none;
  position: fixed;
  left: 50%;
  bottom: 8px;
  transform: translateX(-50%);
  padding: 3px 10px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-shot-hud-bg);
  border: 1px solid var(--wao-shot-hud-border);
}
</style>
