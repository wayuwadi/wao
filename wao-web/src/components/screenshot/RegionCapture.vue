<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { placeToolbar } from '@/utils/screenshot/geometry'
import { ScrollCapture, type ScrollAxis } from '@/utils/screenshot/scrollCapture'
import type { DesktopOverlayBridge, Rect, RegionRequest, ScreenshotFinishAction, ScreenshotSessionInfo } from '@/utils/screenshot/types'

const props = defineProps<{
  mode: 'gif' | 'scroll'
  rect: Rect
  session: ScreenshotSessionInfo
  bridge: DesktopOverlayBridge
}>()
const emit = defineEmits<{ back: []; cancel: [] }>()
const gif = props.mode === 'gif'
const movie = ref(false)
const maxEdge = ref(960)
const speed = ref(1)
const duration = computed(() => movie.value ? 120 : 20)
const format = computed(() => movie.value ? 'MP4' : 'GIF')
const insert = computed(() => props.session.targetMode === 'return' && (!movie.value || !!props.session.chatDraft))
const primaryAction = computed(() => insert.value ? 'return' : movie.value ? 'save' : 'copy')
const ignoreRight = ref(0)
const trimTop = ref(0)
const trimBottom = ref(0)
const paused = ref(false)
const axis = ref<ScrollAxis>('vertical')
const horizontal = computed(() => axis.value === 'horizontal')
const direction = computed(() => horizontal.value ? '向右' : '向下')
const automatic = ref(false)
const needsPermission = ref(false)
const size = ref('')
const thumbnail = ref<HTMLCanvasElement>()
const unavailable = ref(false)
let waitingForJoin = false
let awaitingMove = false
let unchanged = 0
let pendingSamples = 0
let uncertain = false
let alternateScroll = false
function switchMode(auto: boolean) {
  waitingForJoin = false
  automatic.value = auto
  paused.value = false
  needsPermission.value = false
  awaitingMove = false
  unchanged = 0
  pendingSamples = 0
  uncertain = false
  alternateScroll = false
  if (!auto) status.value = '在选区内' + direction.value + '滚动'
}
async function openSettings() {
  paused.value = true
  needsPermission.value = false
  try {
    await props.bridge.openPermissionSettings('accessibility')
  } catch {
    paused.value = false
    status.value = '请在系统设置中开启辅助功能'
  }
}
function setIgnore(i:number,n:number) { [trimTop, trimBottom, ignoreRight][i]!.value = n }
watch(movie, v => { if (!v) maxEdge.value = Math.min(maxEdge.value,1280) })
const stage = ref<'setup' | 'opening' | 'live' | 'finishing' | 'preview'>('setup')
const fps = ref(10)
const cursor = ref(true)
const status = ref('')
const error = ref('')
const preview = ref('')
const busy = ref(false)
const occupied = ref(false)
let noticeTimer: number | undefined
function showBusy() {
  occupied.value = true
  window.clearTimeout(noticeTimer)
  noticeTimer = window.setTimeout(() => { occupied.value = false }, 1800)
}
const tooLarge = ref(false)
const pos = computed(() => {
  const { rect, session } = props
  const height = error.value ? 286 : 238
  const center = rect.x + rect.width / 2
  const point = placeToolbar({ ...rect, x: center - 146, width: 292 }, session, { width: 292, height }, 12)
  if (rect.y >= height + 22) point.y = rect.y - height - 12
  return { left: point.x + 'px', top: point.y + 'px' }
})
let result: Blob | undefined
let disposed = false
let stopped = false
let cancelled = false
let outputHeight = 0
let outputWidth = 0

function request(action: RegionRequest['action']) {
  const { sessionId, displayIndex } = props.session
  return props.bridge.region!({ action, sessionId, displayIndex, mode: movie.value ? 'mp4' : props.mode,
    alternateScroll: action === 'scroll' && alternateScroll,
    axis: gif ? undefined : axis.value, maxEdge: maxEdge.value, speed: speed.value, rect: props.rect, cursor: gif && cursor.value })
}

function showMovieSize(event: Event) {
  const player = event.currentTarget as HTMLVideoElement
  if (player.videoWidth && player.videoHeight) {
    status.value += ' · ' + player.videoWidth + ' × ' + player.videoHeight
  }
}

function clearPreview() {
  if (preview.value) URL.revokeObjectURL(preview.value)
  result = undefined
  preview.value = ''
}

let recording: Promise<void> | undefined
function start(auto = false) {
  if (stage.value !== 'setup') return
  unavailable.value = false
  switchMode(auto)
  size.value = ''
  recording = capture()
}

// A missed join never authorizes another step. Only the first step can be
// retried, after five stationary samples, using the original window's scrollbar.
async function advance(state: 'added' | 'still' | 'lost', misses: number, first: boolean) {
  if (state === 'added') {
    waitingForJoin = false
    awaitingMove = false
    unchanged = 0
    pendingSamples = 0
    uncertain = false
    needsPermission.value = false
  }
  if (paused.value || stopped || cancelled || disposed || waitingForJoin) return
  // Alternating motion and stillness can reset both consecutive counters.
  // Bound the entire wait, including the one optional retry.
  if (automatic.value && state !== 'added' && ++pendingSamples > (first ? 12 : 8)) {
    if (first) {
      waitingForJoin = true
      status.value = '请手动小幅滚动，接上后自动继续'
    } else {
      switchMode(false)
      status.value = '未识别到滚动，请手动小幅滚动'
    }
    return
  }
  if (state === 'lost') {
    unchanged = 0
    if (first) {
      uncertain = true
      if (automatic.value) status.value = '正在等待首段画面稳定…'
      return
    }
    if (misses >= 3) {
      switchMode(false)
      status.value = '请回滚少许，重新对齐'
    } else status.value = '正在对齐…'
    return
  }
  if (!automatic.value) {
    if (state === 'added') status.value = '在选区内' + direction.value + '滚动'
    return
  }
  if (awaitingMove) {
    if (uncertain || ++unchanged < (first ? 5 : 4)) return
    if (!first) {
      switchMode(false)
      status.value = '已到边缘或页面未移动'
      return
    }
    if (alternateScroll) {
      // Both methods have been tried. Keep sampling without sending another
      // wheel until a delayed response or a manual nudge actually joins.
      waitingForJoin = true
      status.value = '页面未移动，轻滚一下后自动继续'
      return
    }
    alternateScroll = true
    unchanged = 0
  }
  status.value = first ? alternateScroll ? '正在尝试备用滚动方式…' : '正在启动自动滚动…' : '正在' + direction.value + '滚动'
  awaitingMove = true
  try {
    await request('scroll')
  } catch (e) {
    if (!automatic.value || stopped || cancelled || disposed) return
    switchMode(false)
    needsPermission.value = String(e).includes('辅助功能')
    unavailable.value = !needsPermission.value
    status.value = needsPermission.value ? '自动滚动需辅助功能权限' : String(e)
  }
}
async function capture() {
  if (stage.value !== 'setup') return
  stage.value = 'opening'
  error.value = ''
  status.value = '正在准备…'
  cancelled = stopped = false
  paused.value = false
  const scroll = new ScrollCapture({ right: ignoreRight.value, top: trimTop.value, bottom: trimBottom.value }, axis.value)
  let opened = false
  try {
    await request('begin')
    opened = true
    const startTime = performance.now()
    stage.value = 'live'
    // The full-screen selector just shrank into a toolbar. Let the surface
    // underneath repaint before taking the reference used for every join.
    if (!gif && automatic.value) {
      status.value = '正在准备首屏…'
      await new Promise(resolve => window.setTimeout(resolve, 220))
    }
    let count = 0
    let limit = false
    let misses = 0
    // One outstanding request at a time, including the last frame before stop.
    do {
      if (disposed || cancelled) break
      if (paused.value && scroll.count) {
        if (stopped) break
        await new Promise(resolve => window.setTimeout(resolve, 80))
        continue
      }
      const now = performance.now()
      const bytes = await request('frame')
      if (disposed || cancelled) break
      if (gif) {
        if (bytes.byteLength === 1) { limit = true; break }
        count++
        const elapsed = (performance.now() - startTime) / 1000
        status.value = format.value + '  ·  ' + elapsed.toFixed(1) + ' / ' + duration.value + ' 秒  ·  ' + count + ' 帧'
        if (elapsed >= duration.value) break
      } else {
        const state = await scroll.add(bytes)
        if (state === 'full') { limit = true; break }
        if (disposed || cancelled) break
        if (state === 'still' && misses && scroll.count > 1) status.value = '已对齐，请继续' + direction.value + '滚动'
        misses = state === 'lost' ? misses + 1 : 0
        if (state === 'added') {
          size.value = scroll.width + ' × ' + scroll.height + ' px'
          if (thumbnail.value) scroll.drawPreview(thumbnail.value)
        }
        await advance(state, misses, scroll.count === 1)
      }
      if (stopped || cancelled || disposed) break
      const interval = gif ? 1000 / fps.value : automatic.value ? 300 : 100
      await new Promise(resolve => window.setTimeout(resolve, Math.max(!gif && automatic.value ? 180 : 0, interval - (performance.now() - now))))
    } while ((!stopped || !gif) && !cancelled && !disposed)
    if (cancelled || disposed) return
    stage.value = 'finishing'
    status.value = gif ? '正在生成 ' + format.value + '…' : '正在生成长图…'
    const bytes = await request('finish')
    opened = false
    if (disposed) return
    const blob = gif ? new Blob([bytes], { type: movie.value ? 'video/mp4' : 'image/gif' }) : await scroll.finish()
    if (disposed) return
    if (blob.size > 40 * 1024 * 1024) throw new Error('文件超过 40 MB，请缩小范围后重试')
    if (!blob.size) throw new Error('画面为空，请重新采集')
    outputWidth = gif || !horizontal.value ? props.rect.width : props.rect.height * scroll.width / scroll.height
    outputHeight = gif || horizontal.value ? props.rect.height : props.rect.width * scroll.height / scroll.width
    const info = gif ? format.value + ' · ' + count + ' 帧' : scroll.width + ' × ' + scroll.height + ' px'
    status.value = info + ' · ' + (blob.size / 1048576).toFixed(2) + ' MB'
    tooLarge.value = insert.value && blob.size > 20 * 1024 * 1024
    if (tooLarge.value) error.value = '附件超过 20 MB，请保存到本地或缩小范围重试'
    else if (limit) error.value = '达到大小或时长上限，已保留采集到的部分'
    else if (!gif && scroll.count === 1) error.value = '没有检测到' + direction.value + '滚动，仅保留首屏'
    else if (misses) error.value = '最后一段未接上，仅保留已拼接部分'
    result = blob
    preview.value = URL.createObjectURL(blob)
    stage.value = 'preview'
  } catch (e) {
    error.value = String(e)
  } finally {
    if (opened && !cancelled && !disposed) await request('discard').catch(() => {})
    if (!opened && !preview.value && !disposed && !cancelled) await request('back').catch(() => {})
    scroll.dispose()
    if (!disposed && !preview.value) {
      stage.value = 'setup'
      if (cancelled) emit('cancel')
    }
  }
}

async function deliver(action: ScreenshotFinishAction, download = false, checkpoint = false) {
  if (!result || busy.value) return
  if (action === 'return' && tooLarge.value) {
    error.value = '附件超过 20 MB，请保存到本地或缩小范围重试'
    return
  }
  busy.value = true
  try {
    const pngBase64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result).split(',')[1]!)
      reader.onerror = () => reject(new Error('无法读取预览'))
      reader.readAsDataURL(result!)
    })
    const { sessionId, displayIndex } = props.session
    const { x, y } = props.rect
    await props.bridge.finish({ action, download, checkpoint, sessionId, displayIndex, pngBase64, screenX: x, screenY: y, width: outputWidth, height: outputHeight })
    return true
  } catch (e) {
    error.value = String(e)
    return false
  } finally {
    busy.value = false
  }
}

function stop() { stopped = true }
defineExpose({
  async saveForUpgrade() {
    if (stage.value === 'setup') return undefined
    stop()
    await recording
    return (await deliver('save', true, true)) === true
  },
})
function cancel() {
  if (busy.value || stage.value === 'finishing') return
  if (stage.value === 'live' || stage.value === 'opening') cancelled = true
  else if (stage.value === 'setup') void request('back').then(() => emit('back')).catch(e => { error.value = String(e) })
  else emit('cancel')
}
function retry() {
  clearPreview()
  error.value = ''
  stage.value = 'setup'
}
function keyboard(event: KeyboardEvent) {
  if (event.key !== 'Escape' && event.key !== 'Enter') return
  if (event.key === 'Enter' && event.target instanceof Element && event.target.closest('button, input, textarea, select, video, [contenteditable]')) return
  event.preventDefault()
  if (event.repeat || busy.value) return
  if (event.key === 'Escape') cancel()
  else if (stage.value === 'setup') void start()
  else if (stage.value === 'live') stopped = true
  else if (stage.value === 'preview') void deliver(primaryAction.value)
}
onMounted(() => {
  window.addEventListener('keydown', keyboard, true)
  window.addEventListener('wao-capture-busy', showBusy)
})
onBeforeUnmount(() => {
  disposed = true
  window.clearTimeout(noticeTimer)
  window.removeEventListener('wao-capture-busy', showBusy)
  clearPreview()
  window.removeEventListener('keydown', keyboard, true)
})
</script>

<template>
  <div class="region" @contextmenu.prevent>
    <section v-if="stage === 'setup'" class="panel setup" :style="pos">
      <button v-if="gif" class="primary start" type="button" @click="start()">开始录制</button>
      <template v-else>
        <div class="axes" role="group" aria-label="滚动方向">
          <button :aria-pressed="!horizontal" @click="axis='vertical'"><i aria-hidden="true" class="ri-arrow-down-line"></i>竖向滚动</button>
          <button :aria-pressed="horizontal" @click="axis='horizontal'"><i aria-hidden="true" class="ri-arrow-right-line"></i>横向滚动</button>
        </div>
        <div class="starts">
          <button class="manual" @click="start()">手动滚动</button>
          <button class="primary" @click="start(true)"><i aria-hidden="true" class="ri-play-fill"></i>自动滚动</button>
        </div>
      </template>
      <div class="options">
        <template v-if="gif">
          <div class="row">
            <label><input v-model="movie" type="radio" :value="false">GIF</label>
            <label><input v-model="movie" type="radio" :value="true">MP4</label>
            <select v-model="fps" aria-label="录制帧率"><option v-for="rate in [5,10,15]" :key="rate" :value="rate">{{rate}} 帧/秒</option></select>
          </div>
          <div class="row">
            <label>长边<select v-model="maxEdge" aria-label="最长边"><option v-for="n in [640,960,1280,1920]" :key="n" :value="n" :disabled="!movie && n>1280">{{n}} px</option></select></label>
            <label v-if="!movie">速度<select v-model="speed" aria-label="播放速度"><option v-for="n in [0.5,1,1.5,2]" :key="n" :value="n">{{n}}×</option></select></label>
            <span v-else>H.264</span>
          </div>
          <div class="row"><label><input v-model="cursor" type="checkbox">显示鼠标</label><span>无声 · 最长 {{ duration }} 秒</span></div>
        </template>
        <template v-else>
          <p>从选区中心{{ direction }}滚动。可忽略以下区域的变化，原图仍会保留。</p>
          <div class="row trims">
            <label v-for="(name,i) in (horizontal ? ['左侧','右侧','底部'] : ['顶部','底部','右侧'])" :key="name">{{name}}
              <select :aria-label="'忽略'+name" :value="[trimTop,trimBottom,ignoreRight][i]"
                @change="setIgnore(i, +($event.target as HTMLSelectElement).value)">
                <option v-for="n in [0,5,10,15,20,25]" :key="n" :value="n">{{n}}%</option>
              </select>
            </label>
          </div>
        </template>
        <p v-if="error" role="alert">{{ error }}</p>
        <button class="back" type="button" @click="cancel">返回选区 · Esc</button>
      </div>
    </section>
    <section v-else-if="stage === 'preview'" class="panel preview">
      <div class="media" :class="{ animation: gif, wide: !gif && horizontal }"><video v-if="movie" :src="preview" controls muted playsinline preload="metadata" aria-label="MP4 预览"
        @loadedmetadata="showMovieSize" @error="error = '无法播放预览，可先另存为再用系统播放器打开'" /><img v-else :src="preview" :alt="gif ? 'GIF 录屏预览' : '滚动截图预览'"></div>
      <p v-if="error" role="alert">{{ error }}</p>
      <footer>
        <span>{{ occupied ? '请先完成当前采集' : status }}</span>
        <button :disabled="busy" @click="retry">{{ gif ? '重新录制' : '重新截图' }}</button>
        <button v-if="!movie" :disabled="busy" @click="deliver('pin')">贴图</button>
        <button :disabled="busy" @click="deliver('save', true)">存到下载</button>
        <button v-if="!movie || insert" :disabled="busy" @click="deliver('save')">另存为…</button>
        <button v-if="insert && !movie" :disabled="busy" @click="deliver('copy')">复制</button>
        <button :disabled="busy" @click="cancel">取消</button>
        <button class="primary" :disabled="busy || tooLarge" @click="deliver(primaryAction)">{{ insert ? '完成插入' : movie ? '另存为…' : '复制' }}</button>
      </footer>
    </section>
    <section v-else class="panel live">
      <template v-if="!gif && stage==='live'">
        <div class="thumb"><canvas ref="thumbnail" aria-label="已拼接长图"></canvas></div>
        <span aria-live="polite"><strong>{{ size }}</strong>{{ occupied ? '请先完成当前采集' : paused ? '已暂停' : status }}</span>
        <button v-if="needsPermission" class="toggle" @click="openSettings">打开设置</button>
        <button v-else-if="!unavailable" class="toggle" @click="automatic ? paused = !paused : switchMode(true)">
          <i aria-hidden="true" :class="automatic && !paused ? 'ri-pause-fill' : 'ri-play-fill'"></i>{{ automatic ? paused ? '继续自动滚动' : '暂停自动滚动' : '自动滚动' }}
        </button>
        <button v-if="automatic" @click="switchMode(false)">手动滚动</button>
        <button v-else @click="paused=!paused">{{ paused ? '继续' : '暂停' }}</button>
      </template>
      <template v-else>
        <i :class="{ recording: gif }"></i><span>{{ occupied ? '请先完成当前采集' : status }}</span>
      </template>
      <button :disabled="stage === 'finishing'" @click="cancel">取消</button>
      <button class="primary" :disabled="stage !== 'live'" @click="stop">{{ gif ? '结束录制' : '完成' }}</button>
    </section>
  </div>
</template>

<style scoped>
.region {
  position: fixed;
  inset: 0;
  z-index: 9540;
  display: grid;
  place-items: center;
  font: var(--wao-font-body) var(--wao-font);
  color: var(--wao-shot-hud-text);
  user-select: none;
}
.panel {
  box-sizing: border-box;
  background: var(--wao-bg-card);
  box-shadow: var(--wao-shadow-modal);
  border-radius: var(--wao-radius-nav);
  overflow: hidden;
  max-height: 100vh;
}
.setup { position: absolute; width: min(292px, 96vw); overflow: auto; }
button { color: inherit; background: transparent; padding: 7px 10px; border: 0; border-radius: var(--wao-radius-control); cursor: pointer; font: inherit; }
button:hover { background: var(--wao-shot-hud-hover); }
button:disabled { opacity: .5; cursor: default; }
.primary { background: var(--wao-shot-selection-ring); color: var(--wao-on-primary); }
.primary:hover { background: var(--wao-primary); }
.start { margin: 12px 16px 10px; width: calc(100% - 32px); height: 36px; font-weight: 600; }
.axes, .starts { display: flex; gap: 4px; margin: 12px 16px; }
.axes { background: var(--wao-shot-hud-bg-2); padding: 3px; border-radius: var(--wao-radius-control); }
.axes button, .starts button { flex: 1; }
.axes [aria-pressed="true"], .manual { color: var(--wao-primary); background: var(--wao-bg-card); box-shadow: var(--wao-shadow-sm); }
.manual { border: 1px solid var(--wao-line); }
button i { margin-right: 4px; vertical-align: middle; }
.options { background: var(--wao-shot-hud-bg-2); padding: 10px 20px 6px; color: var(--wao-shot-hud-muted); }
.row, label, footer, .live { display: flex; align-items: center; gap: 6px; }
.row { justify-content: space-between; height: 32px; }
.trims, .trims label { gap: 3px; font-size: var(--wao-font-caption); white-space: nowrap; }
.trims label select { padding-inline: 0; }
label, strong { color: var(--wao-shot-hud-text); }
input { margin: 0; width: 16px; height: 16px; accent-color: var(--wao-shot-selection-ring); }
.back { display: block; margin: 2px auto 0; font-size: var(--wao-font-caption); }
p { margin: 4px 0; line-height: 1.6; }
[role="alert"] { text-align: center; color: var(--wao-danger-strong); }
.live { width: 100%; height: 100%; padding: 0 14px; gap: 8px; font-variant-numeric: tabular-nums; }
.live > i { width: 9px; height: 9px; border-radius: 50%; background: var(--wao-shot-selection-ring); }
.live button { white-space: nowrap; padding-inline: 7px; }
.live .toggle { color: var(--wao-primary); background: var(--wao-shot-hud-bg-2); }
.live strong { display: block; }
.thumb { display: grid; place-items: center; width: 52px; height: 40px; background: var(--wao-shot-hud-bg-2); }
.thumb canvas { max-width: 52px; max-height: 40px; }
.live .recording { background: var(--wao-danger); }
.live span, footer span { flex: 1; font-size: var(--wao-font-caption); }
.preview { max-width: 92vw; padding: 12px; }
.media { max-height: 70vh; overflow: auto; background: var(--wao-shot-hud-bg-2); }
.media video { display: block; max-height: 66vh; max-width: 80vw; margin: auto; }
.row select { border: 1px solid var(--wao-line); background: var(--wao-bg-card); color: inherit; border-radius: var(--wao-radius-control); padding: 3px; }
.media img { display: block; max-width: 100%; margin: auto; }
.wide img { max-width: none; max-height: 66vh; }
.animation img { max-height: 70vh; }
footer { margin-top: 12px; flex-wrap: wrap; }
</style>
