<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { placeToolbar } from '@/utils/screenshot/geometry'
import {
  ScrollCapture,
  computeAdaptiveScrollStep,
  type ScrollAxis,
} from '@/utils/screenshot/scrollCapture'
import type {
  DesktopOverlayBridge,
  Rect,
  RegionRequest,
  ScreenshotFinishAction,
  ScreenshotSessionInfo,
} from '@/utils/screenshot/types'

const SETTLE_TIMEOUT_MS = 650
const BOTTOM_CONFIRM_BUFFER_MS = 900
const INITIAL_SETTLE_MS = 250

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
const duration = computed(() => (movie.value ? 120 : 20))
const format = computed(() => (movie.value ? 'MP4' : 'GIF'))
const insert = computed(() => props.session.targetMode === 'return' && (!movie.value || !!props.session.chatDraft))
const primaryAction = computed(() => (insert.value ? 'return' : movie.value ? 'save' : 'copy'))

const ignoreRight = ref(0)
const trimTop = ref(0)
const trimBottom = ref(0)
const paused = ref(false)
const axis = ref<ScrollAxis>('vertical')
const horizontal = computed(() => axis.value === 'horizontal')
const direction = computed(() => (horizontal.value ? '向右' : '向下'))
const automatic = ref(!gif)
const needsPermission = ref(false)
const size = ref('')
const screenCount = ref('1.0')
const seamState = ref<'ok' | 'warn' | 'done'>('ok')
const moreMenuOpen = ref(false)
const thumbnail = ref<HTMLCanvasElement>()
const unavailable = ref(false)

let waitingForJoin = false
let awaitingMove = false
let unchanged = 0
let pendingSamples = 0
let uncertain = false
let alternateScroll = false
let bottomRetried = false
let bottomRetrySentAt = 0
let currentScrollStep = 0
let adaptiveInterval = 260
let activeScroll: ScrollCapture | null = null
let restartRequested = false
let loopSleepTimer: number | undefined
let loopSleepResolve: (() => void) | undefined

function wakeLoop() {
  if (loopSleepTimer !== undefined) {
    window.clearTimeout(loopSleepTimer)
    loopSleepTimer = undefined
  }
  const res = loopSleepResolve
  loopSleepResolve = undefined
  res?.()
}

function sleepLoop(ms: number) {
  return new Promise<void>(resolve => {
    loopSleepResolve = resolve
    loopSleepTimer = window.setTimeout(() => {
      loopSleepTimer = undefined
      loopSleepResolve = undefined
      resolve()
    }, ms)
  })
}

function baseSpan() {
  return Math.max(64, horizontal.value ? props.rect.width : props.rect.height)
}

function resetScrollStep() {
  currentScrollStep = Math.max(24, Math.min(120, Math.round(baseSpan() * 0.18)))
  adaptiveInterval = 260
}

function switchMode(auto: boolean, customStatus?: string) {
  waitingForJoin = false
  automatic.value = auto
  paused.value = false
  needsPermission.value = false
  awaitingMove = false
  unchanged = 0
  pendingSamples = 0
  uncertain = false
  alternateScroll = false
  bottomRetried = false
  bottomRetrySentAt = 0
  if (auto) {
    seamState.value = 'ok'
    if (customStatus) status.value = customStatus
  } else {
    status.value = customStatus || '手动微调中 · 在选区内' + direction.value + '滚动'
  }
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

function setIgnore(i: number, n: number) {
  ;[trimTop, trimBottom, ignoreRight][i]!.value = n
  activeScroll?.setIgnore({ right: ignoreRight.value, top: trimTop.value, bottom: trimBottom.value })
}

async function switchAxis(nextAxis: ScrollAxis) {
  if (axis.value === nextAxis) {
    moreMenuOpen.value = false
    return
  }
  axis.value = nextAxis
  moreMenuOpen.value = false
  if (stage.value === 'live' || stage.value === 'opening') {
    restartRequested = true
    cancelled = true
    wakeLoop()
    await recording
    if (!disposed) {
      restartRequested = false
      start(true)
    }
  }
}

watch(movie, v => {
  if (!v) maxEdge.value = Math.min(maxEdge.value, 1280)
})

const stage = ref<'setup' | 'opening' | 'live' | 'finishing' | 'preview'>(gif ? 'setup' : 'opening')
const fps = ref(10)
const cursor = ref(true)
const status = ref(gif ? '' : '正在准备首屏…')
const error = ref('')
const preview = ref('')
const busy = ref(false)
const occupied = ref(false)
let noticeTimer: number | undefined

function showBusy() {
  occupied.value = true
  window.clearTimeout(noticeTimer)
  noticeTimer = window.setTimeout(() => {
    occupied.value = false
  }, 1800)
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

const liveTitle = computed(() => {
  if (occupied.value) return '请先完成当前采集'
  if (seamState.value === 'warn') return '滚得稍快，请慢慢往回拉一点对齐'
  if (seamState.value === 'done') return '已到底部 · 共拼 ' + screenCount.value + ' 屏'
  if (paused.value) return '已暂停 · 已拼 ' + screenCount.value + ' 屏'
  if (automatic.value) return '正在自动长截 · 已拼 ' + screenCount.value + ' 屏'
  return '手动微调中 · 已拼 ' + screenCount.value + ' 屏'
})

const liveSubline = computed(() => {
  if (seamState.value === 'warn') {
    return (size.value ? size.value + ' · ' : '') + '已保留最近 2 帧锚点，拉回重叠区自动亮绿续拼'
  }
  if (seamState.value === 'done') {
    return (size.value ? size.value + ' · ' : '') + '按 Enter 完成，或继续手动补滚'
  }
  if (size.value) return size.value + ' · ' + status.value
  return status.value
})

let result: Blob | undefined
let disposed = false
let stopped = false
let cancelled = false
let outputHeight = 0
let outputWidth = 0

function request(action: RegionRequest['action']) {
  const { sessionId, displayIndex } = props.session
  return props.bridge.region!({
    action,
    sessionId,
    displayIndex,
    mode: movie.value ? 'mp4' : props.mode,
    alternateScroll: action === 'scroll' && alternateScroll,
    scrollStep: !gif && action === 'scroll' ? currentScrollStep : undefined,
    axis: gif ? undefined : axis.value,
    maxEdge: maxEdge.value,
    speed: speed.value,
    rect: props.rect,
    cursor: gif && cursor.value,
  })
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
function start(auto = !gif) {
  if (stage.value !== 'setup' && !(!gif && stage.value === 'opening')) return
  unavailable.value = false
  moreMenuOpen.value = false
  seamState.value = 'ok'
  screenCount.value = '1.0'
  resetScrollStep()
  switchMode(auto, auto ? '稳帧校准中（随时滚轮可手动接管）' : undefined)
  size.value = ''
  recording = capture()
}

function updateMetrics(scroll: ScrollCapture) {
  size.value = scroll.width + ' × ' + scroll.height + ' px'
  const ratio = horizontal.value
    ? scroll.width / Math.max(1, props.rect.width * (props.session.scale || 1))
    : scroll.height / Math.max(1, props.rect.height * (props.session.scale || 1))
  screenCount.value = Math.max(1, ratio).toFixed(1)
}

async function waitForSettledFrame(scroll: ScrollCapture, initialBytes: ArrayBuffer): Promise<ArrayBuffer> {
  // 空缓冲（例如单测 stub）直接透传，不触发额外解码等待
  if (!initialBytes.byteLength) return initialBytes
  scroll.resetSettleProbe()
  let latest = initialBytes
  let consecutiveSettled = 0
  const deadline = performance.now() + SETTLE_TIMEOUT_MS
  await scroll.checkSettled(latest).catch(() => ({ settled: true, changedRatio: 0 }))
  while (!stopped && !cancelled && !disposed && performance.now() < deadline) {
    await new Promise(resolve => window.setTimeout(resolve, 110))
    if (stopped || cancelled || disposed) break
    const nextBytes = await request('frame')
    if (stopped || cancelled || disposed) break
    latest = nextBytes
    const delta = await scroll.checkSettled(nextBytes).catch(() => ({ settled: true, changedRatio: 0 }))
    if (delta.settled) {
      if (++consecutiveSettled >= 2) break
    } else {
      consecutiveSettled = 0
    }
  }
  return latest
}

async function sendScrollStep(first: boolean, retryNote = false) {
  status.value = retryNote
    ? '触底二次确认中…'
    : first
      ? alternateScroll
        ? '正在尝试备用滚动方式…'
        : '正在启动自动长截…'
      : '稳帧校准中（随时滚轮可手动接管）'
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

async function advance(state: 'added' | 'still' | 'lost', misses: number, first: boolean, recovered: boolean) {
  if (state === 'added') {
    waitingForJoin = false
    awaitingMove = false
    unchanged = 0
    pendingSamples = 0
    uncertain = false
    bottomRetried = false
    bottomRetrySentAt = 0
    needsPermission.value = false
    seamState.value = 'ok'
    if (recovered) {
      status.value = '已重新对齐，继续拼接'
    } else if (!automatic.value) {
      status.value = '在选区内' + direction.value + '滚动'
    }
  }
  if (paused.value || stopped || cancelled || disposed || waitingForJoin) return

  if (automatic.value && state !== 'added' && ++pendingSamples > (first ? 12 : 10)) {
    if (first) {
      waitingForJoin = true
      status.value = '请手动小幅滚动，接上后自动继续'
    } else {
      seamState.value = 'done'
      switchMode(false, '已到底部 · 按 Enter 完成')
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
    seamState.value = 'warn'
    if (automatic.value && misses >= 2) {
      switchMode(false, '滚得稍快，请慢慢往回拉一点对齐')
    } else {
      status.value = '滚得稍快，请慢慢往回拉一点对齐'
    }
    return
  }

  if (state === 'still' && recovered && !first) {
    seamState.value = 'ok'
    status.value = '已重新对齐，请继续' + direction.value + '滚动'
  }

  if (!automatic.value) {
    if (state === 'added') status.value = '在选区内' + direction.value + '滚动'
    return
  }

  if (awaitingMove) {
    if (uncertain) return
    if (first) {
      if (++unchanged < 5) return
      if (alternateScroll) {
        waitingForJoin = true
        status.value = '页面未移动，轻滚一下后自动继续'
        return
      }
      alternateScroll = true
      unchanged = 0
    } else {
      // 触底前温和二次补滚 + ~900ms 异步加载缓冲确认停稳
      if (!bottomRetried) {
        if (++unchanged < 3) return
        bottomRetried = true
        bottomRetrySentAt = performance.now()
        unchanged = 0
        if (!alternateScroll) alternateScroll = true
        await sendScrollStep(false, true)
        return
      }
      ++unchanged
      if (performance.now() - bottomRetrySentAt < BOTTOM_CONFIRM_BUFFER_MS && unchanged < 4) return
      seamState.value = 'done'
      switchMode(false, '已到底部 · 按 Enter 完成')
      return
    }
  }

  await sendScrollStep(first)
}

async function capture() {
  stage.value = 'opening'
  error.value = ''
  status.value = gif ? '正在准备…' : '正在准备首屏…'
  cancelled = stopped = false
  paused.value = false
  const scroll = new ScrollCapture({ right: ignoreRight.value, top: trimTop.value, bottom: trimBottom.value }, axis.value)
  activeScroll = scroll
  let opened = false
  try {
    await request('begin')
    opened = true
    const startTime = performance.now()
    stage.value = 'live'
    // 0.25s 稳帧后再开始温和滚动，避免选区收起动画残留
    if (!gif) {
      status.value = '正在准备首屏…'
      await sleepLoop(INITIAL_SETTLE_MS)
    }
    let count = 0
    let limit = false
    let misses = 0
    let needSettle = false
    do {
      if (disposed || cancelled) break
      if (paused.value && scroll.count) {
        if (stopped) break
        await sleepLoop(80)
        continue
      }
      const now = performance.now()
      let bytes = await request('frame')
      if (disposed || cancelled) break
      if (gif) {
        if (bytes.byteLength === 1) {
          limit = true
          break
        }
        count++
        const elapsed = (performance.now() - startTime) / 1000
        status.value = format.value + '  ·  ' + elapsed.toFixed(1) + ' / ' + duration.value + ' 秒  ·  ' + count + ' 帧'
        if (elapsed >= duration.value) break
      } else {
        if (needSettle && automatic.value) {
          bytes = await waitForSettledFrame(scroll, bytes)
          needSettle = false
          if (disposed || cancelled) break
        }
        const state = await scroll.add(bytes)
        if (state === 'full') {
          limit = true
          break
        }
        if (disposed || cancelled) break

        // 自动滚动期间若非本轮指令触发了有效移动，说明用户直接手动滚动，平滑交出控制权
        if (state === 'added' && automatic.value && !awaitingMove && scroll.count > 1) {
          switchMode(false, '检测到手动滚动，已平滑切换手动微调')
        }

        if (state === 'still' && misses && scroll.count > 1) {
          seamState.value = 'ok'
          status.value = '已重新对齐，请继续' + direction.value + '滚动'
        }
        misses = state === 'lost' ? misses + 1 : 0
        if (state === 'added') {
          updateMetrics(scroll)
          if (thumbnail.value) scroll.drawPreview(thumbnail.value)
          if (scroll.lastShift > 0 && automatic.value) {
            const spanPx = baseSpan() * (props.session.scale || 1)
            currentScrollStep = computeAdaptiveScrollStep(currentScrollStep, spanPx, scroll.lastShift)
            // 若原生尚未支持 scrollStep 且位移偏大，前端自适应放缓节拍
            adaptiveInterval = scroll.lastShift > spanPx * 0.55 ? 340 : 260
          }
        }
        const wasAwaiting = awaitingMove
        await advance(state, misses, scroll.count === 1, scroll.recovered)
        if (!wasAwaiting && awaitingMove) needSettle = true
      }
      if (stopped || cancelled || disposed) break
      const interval = gif ? 1000 / fps.value : automatic.value ? adaptiveInterval : 100
      await sleepLoop(Math.max(!gif && automatic.value ? 160 : 0, interval - (performance.now() - now)))
    } while ((!stopped || !gif) && !cancelled && !disposed)
    if (cancelled || disposed) return
    stage.value = 'finishing'
    moreMenuOpen.value = false
    status.value = gif ? '正在生成 ' + format.value + '…' : '正在生成长图…'
    const bytes = await request('finish')
    opened = false
    if (disposed) return
    const blob = gif ? new Blob([bytes], { type: movie.value ? 'video/mp4' : 'image/gif' }) : await scroll.finish()
    if (disposed) return
    if (blob.size > 40 * 1024 * 1024) throw new Error('文件超过 40 MB，请缩小范围后重试')
    if (!blob.size) throw new Error('画面为空，请重新采集')
    outputWidth = gif || !horizontal.value ? props.rect.width : (props.rect.height * scroll.width) / scroll.height
    outputHeight = gif || horizontal.value ? props.rect.height : (props.rect.width * scroll.height) / scroll.width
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
    if (opened && restartRequested && !disposed) await request('discard').catch(() => {})
    if (!opened && !preview.value && !disposed && !cancelled) await request('back').catch(() => {})
    scroll.dispose()
    if (activeScroll === scroll) activeScroll = null
    if (!disposed && !preview.value) {
      stage.value = 'setup'
      if (cancelled && !restartRequested) emit('cancel')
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
    await props.bridge.finish({
      action,
      download,
      checkpoint,
      sessionId,
      displayIndex,
      pngBase64,
      screenX: x,
      screenY: y,
      width: outputWidth,
      height: outputHeight,
    })
    return true
  } catch (e) {
    error.value = String(e)
    return false
  } finally {
    busy.value = false
  }
}

function stop() {
  moreMenuOpen.value = false
  stopped = true
  wakeLoop()
}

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
  moreMenuOpen.value = false
  if (stage.value === 'live' || stage.value === 'opening') {
    cancelled = true
    wakeLoop()
  } else if (stage.value === 'setup') void request('back').then(() => emit('back')).catch(e => { error.value = String(e) })
  else emit('cancel')
}

function retry() {
  clearPreview()
  error.value = ''
  stage.value = 'setup'
  if (!gif) start(true)
}

function onLiveWheel() {
  if (!gif && stage.value === 'live' && automatic.value && !paused.value) {
    switchMode(false, '检测到滚轮，已切换手动微调')
  }
}

function keyboard(event: KeyboardEvent) {
  if (event.key !== 'Escape' && event.key !== 'Enter') return
  if (
    event.key === 'Enter' &&
    event.target instanceof Element &&
    event.target.closest('button, input, textarea, select, video, [contenteditable]')
  )
    return
  event.preventDefault()
  if (event.repeat || busy.value) return
  if (event.key === 'Escape') {
    if (moreMenuOpen.value) {
      moreMenuOpen.value = false
      return
    }
    cancel()
  } else if (stage.value === 'setup') void start()
  else if (stage.value === 'live') stop()
  else if (stage.value === 'preview') void deliver(primaryAction.value)
}

onMounted(() => {
  window.addEventListener('keydown', keyboard, true)
  window.addEventListener('wao-capture-busy', showBusy)
  window.addEventListener('wheel', onLiveWheel, { passive: true })
  // 长屏截图跳过前置二选一 setup，一键直入竖向自动温和长截
  if (!gif) start(true)
})

onBeforeUnmount(() => {
  disposed = true
  wakeLoop()
  window.clearTimeout(noticeTimer)
  window.removeEventListener('wao-capture-busy', showBusy)
  window.removeEventListener('wheel', onLiveWheel)
  clearPreview()
  activeScroll?.dispose()
  activeScroll = null
  window.removeEventListener('keydown', keyboard, true)
})
</script>

<template>
  <div class="region" @contextmenu.prevent>
    <section v-if="stage === 'setup' && gif" class="panel setup" :style="pos">
      <button class="primary start" type="button" @click="start()">开始录制</button>
      <div class="options">
        <div class="row">
          <label><input v-model="movie" type="radio" :value="false">GIF</label>
          <label><input v-model="movie" type="radio" :value="true">MP4</label>
          <select v-model="fps" aria-label="录制帧率">
            <option v-for="rate in [5, 10, 15]" :key="rate" :value="rate">{{ rate }} 帧/秒</option>
          </select>
        </div>
        <div class="row">
          <label>长边<select v-model="maxEdge" aria-label="最长边">
            <option v-for="n in [640, 960, 1280, 1920]" :key="n" :value="n" :disabled="!movie && n > 1280">{{ n }} px</option>
          </select></label>
          <label v-if="!movie">速度<select v-model="speed" aria-label="播放速度">
            <option v-for="n in [0.5, 1, 1.5, 2]" :key="n" :value="n">{{ n }}×</option>
          </select></label>
          <span v-else>H.264</span>
        </div>
        <div class="row"><label><input v-model="cursor" type="checkbox">显示鼠标</label><span>无声 · 最长 {{ duration }} 秒</span></div>
        <p v-if="error" role="alert">{{ error }}</p>
        <button class="back" type="button" @click="cancel">返回选区 · Esc</button>
      </div>
    </section>

    <section v-else-if="stage === 'setup'" class="panel setup" :style="pos">
      <div class="options">
        <p v-if="error" role="alert">{{ error }}</p>
        <div class="starts">
          <button class="primary" type="button" @click="start(true)">重新开始长屏</button>
          <button class="back" type="button" @click="cancel">返回选区 · Esc</button>
        </div>
      </div>
    </section>

    <section v-else-if="stage === 'preview'" class="panel preview">
      <div class="media" :class="{ animation: gif, wide: !gif && horizontal }">
        <video
          v-if="movie"
          :src="preview"
          controls
          muted
          playsinline
          preload="metadata"
          aria-label="MP4 预览"
          @loadedmetadata="showMovieSize"
          @error="error = '无法播放预览，可先另存为再用系统播放器打开'"
        />
        <img v-else :src="preview" :alt="gif ? 'GIF 录屏预览' : '长屏截图预览'">
      </div>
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

    <section v-else class="panel live" :class="{ 'is-scroll': !gif }">
      <template v-if="!gif && stage === 'live'">
        <div class="thumb" :class="'seam-' + seamState">
          <canvas ref="thumbnail" aria-label="已拼接长图预览"></canvas>
          <span class="seam-bar" :class="'is-' + seamState" aria-hidden="true"></span>
        </div>
        <div class="live-meta" aria-live="polite">
          <div class="live-top">
            <span class="seam-dot" :class="'is-' + seamState" aria-hidden="true"></span>
            <strong>{{ liveTitle }}</strong>
          </div>
          <span class="live-sub">{{ liveSubline }}</span>
        </div>
        <div class="live-actions">
          <button v-if="needsPermission" class="toggle" type="button" @click="openSettings">打开设置</button>
          <button
            v-else-if="!unavailable"
            class="toggle"
            type="button"
            @click="automatic ? (paused = !paused) : switchMode(true, '稳帧校准中（随时滚轮可手动接管）')"
          >
            <i aria-hidden="true" :class="automatic && !paused ? 'ri-pause-fill' : 'ri-play-fill'"></i>
            {{ automatic ? (paused ? '继续自动' : '暂停') : '继续自动' }}
          </button>
          <div class="more-wrap">
            <button
              type="button"
              class="more-btn"
              aria-label="更多长屏选项"
              :aria-expanded="moreMenuOpen"
              @click="moreMenuOpen = !moreMenuOpen"
            >⋯</button>
            <div v-if="moreMenuOpen" class="more-menu" role="menu" aria-label="长屏滚动方向与忽略边缘">
              <div class="more-section">
                <span class="more-label">滚动方向</span>
                <div class="axes" role="group" aria-label="滚动方向">
                  <button type="button" :aria-pressed="!horizontal" @click="switchAxis('vertical')">竖向长截</button>
                  <button type="button" :aria-pressed="horizontal" @click="switchAxis('horizontal')">横向长截</button>
                </div>
              </div>
              <div class="more-section">
                <span class="more-label">忽略固定边缘（原图仍保留）</span>
                <div class="row trims">
                  <label v-for="(name, i) in (horizontal ? ['左侧', '右侧', '底部'] : ['顶部', '底部', '右侧'])" :key="name">
                    {{ name }}
                    <select
                      :aria-label="'忽略' + name"
                      :value="[trimTop, trimBottom, ignoreRight][i]"
                      @change="setIgnore(i, +($event.target as HTMLSelectElement).value)"
                    >
                      <option v-for="n in [0, 5, 10, 15, 20, 25]" :key="n" :value="n">{{ n }}%</option>
                    </select>
                  </label>
                </div>
              </div>
            </div>
          </div>
          <button type="button" @click="cancel">取消</button>
          <button class="primary" type="button" @click="stop">完成 · ↵</button>
        </div>
      </template>
      <template v-else>
        <i :class="{ recording: gif }"></i>
        <span>{{ occupied ? '请先完成当前采集' : status }}</span>
        <button type="button" :disabled="stage === 'finishing'" @click="cancel">取消</button>
        <button class="primary" type="button" :disabled="stage !== 'live'" @click="stop">{{ gif ? '结束录制' : '完成' }}</button>
      </template>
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
.panel.live.is-scroll {
  overflow: visible;
}
.setup {
  position: absolute;
  width: min(292px, 96vw);
  overflow: auto;
}
button {
  color: inherit;
  background: transparent;
  padding: 7px 10px;
  border: 0;
  border-radius: var(--wao-radius-control);
  cursor: pointer;
  font: inherit;
}
button:hover {
  background: var(--wao-shot-hud-hover);
}
button:disabled {
  opacity: 0.5;
  cursor: default;
}
.primary {
  background: var(--wao-shot-selection-ring);
  color: var(--wao-on-primary);
}
.primary:hover {
  background: var(--wao-primary);
}
.start {
  margin: 12px 16px 10px;
  width: calc(100% - 32px);
  height: 36px;
  font-weight: 600;
}
.axes,
.starts {
  display: flex;
  gap: 4px;
  margin: 8px 0;
}
.axes {
  background: var(--wao-shot-hud-bg-2);
  padding: 3px;
  border-radius: var(--wao-radius-control);
}
.axes button,
.starts button {
  flex: 1;
}
.axes [aria-pressed='true'] {
  color: var(--wao-primary);
  background: var(--wao-bg-card);
  box-shadow: var(--wao-shadow-sm);
}
button i {
  margin-right: 4px;
  vertical-align: middle;
}
.options {
  background: var(--wao-shot-hud-bg-2);
  padding: 10px 20px 6px;
  color: var(--wao-shot-hud-muted);
}
.row,
label,
footer,
.live {
  display: flex;
  align-items: center;
  gap: 6px;
}
.row {
  justify-content: space-between;
  height: 32px;
}
.trims,
.trims label {
  gap: 4px;
  font-size: var(--wao-font-caption);
  white-space: nowrap;
}
.trims label select {
  padding-inline: 2px;
}
label,
strong {
  color: var(--wao-shot-hud-text);
}
input {
  margin: 0;
  width: 16px;
  height: 16px;
  accent-color: var(--wao-shot-selection-ring);
}
.back {
  display: block;
  margin: 2px auto 0;
  font-size: var(--wao-font-caption);
}
p {
  margin: 4px 0;
  line-height: 1.6;
}
[role='alert'] {
  text-align: center;
  color: var(--wao-danger-strong);
}
.live {
  width: 100%;
  height: 100%;
  padding: 8px 14px;
  gap: 10px;
  font-variant-numeric: tabular-nums;
}
.live > i {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--wao-shot-selection-ring);
  flex-shrink: 0;
}
.live button {
  white-space: nowrap;
  padding: 6px 9px;
  font-size: var(--wao-font-caption);
  font-weight: 600;
}
.live .toggle {
  color: var(--wao-primary);
  background: var(--wao-shot-hud-bg-2);
}
.thumb {
  position: relative;
  display: grid;
  place-items: center;
  width: 72px;
  height: 56px;
  flex-shrink: 0;
  overflow: hidden;
  border-radius: var(--wao-radius-control);
  border: 1px solid var(--wao-shot-hud-border);
  background: var(--wao-shot-hud-bg-2);
}
.thumb canvas {
  display: block;
  width: 72px;
  height: 56px;
}
.seam-bar {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 3px;
  background: var(--wao-success);
}
.seam-bar.is-warn {
  background: var(--wao-warning);
}
.seam-bar.is-done {
  background: var(--wao-shot-hud-muted);
}
.live-meta {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.live-top {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--wao-font-help);
  line-height: 1.3;
}
.live-top strong {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.seam-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex-shrink: 0;
  background: var(--wao-success);
}
.seam-dot.is-warn {
  background: var(--wao-warning);
}
.seam-dot.is-done {
  background: var(--wao-shot-hud-muted);
}
.live-sub {
  font-size: var(--wao-font-caption);
  color: var(--wao-shot-hud-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.live-actions {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}
.more-wrap {
  position: relative;
}
.more-btn {
  min-width: 30px;
  padding: 6px 8px;
  background: var(--wao-shot-hud-bg-2);
}
.more-menu {
  position: absolute;
  right: 0;
  bottom: calc(100% + 8px);
  z-index: 9555;
  width: 256px;
  padding: 10px 12px;
  border: 1px solid var(--wao-shot-hud-border);
  border-radius: var(--wao-radius-nav);
  background: var(--wao-bg-card);
  box-shadow: var(--wao-shadow-modal);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.more-section {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.more-label {
  font-size: var(--wao-font-caption);
  color: var(--wao-shot-hud-muted);
}
.live .recording {
  background: var(--wao-danger);
}
.live > span,
footer span {
  flex: 1;
  font-size: var(--wao-font-caption);
}
.preview {
  max-width: 92vw;
  padding: 12px;
}
.media {
  max-height: 70vh;
  overflow: auto;
  background: var(--wao-shot-hud-bg-2);
}
.media video {
  display: block;
  max-height: 66vh;
  max-width: 80vw;
  margin: auto;
}
.row select {
  border: 1px solid var(--wao-line);
  background: var(--wao-bg-card);
  color: inherit;
  border-radius: var(--wao-radius-control);
  padding: 3px;
}
.media img {
  display: block;
  max-width: 100%;
  margin: auto;
}
.wide img {
  max-width: none;
  max-height: 66vh;
}
.animation img {
  max-height: 70vh;
}
footer {
  margin-top: 12px;
  flex-wrap: wrap;
}
</style>
