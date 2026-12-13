<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, triggerRef, watch } from 'vue'
import { joinCall, callState, endCall, type Peer, type Participant } from '@/api/conversations'
import { useConversations } from '@/stores/conversations'
import WaoButton from '@/components/ui/WaoButton.vue'
const props = defineProps<{ id: string; title: string; video: boolean; people: Participant[] }>()
const mini = defineModel<boolean>('mini', { default: false })
const emit = defineEmits<{ close: [] }>()
const store = useConversations()
const mine = shallowRef<MediaStream>()
const media = shallowRef(new Map<string, MediaStream>())
const peers = ref<Peer[]>([]),
  muted = ref(false),
  cameraOff = ref(false),
  error = ref(''),
  seconds = ref(0),
  connected = ref(0)
const connections = new Map<string, RTCPeerConnection>()
const name = (id: string) => props.people.find((p) => p.memberId === id)?.name
const heading = computed(() =>
  !mine.value
    ? '等待设备授权'
    : connected.value
      ? '通话中'
      : peers.value.length
        ? '正在连接…'
        : '等待对方加入…',
)
let endpoint = '',
  servers: RTCIceServer[] = [],
  stopped = false,
  hadPeer = false,
  failures = 0
let timer: ReturnType<typeof setTimeout>, clock: ReturnType<typeof setInterval>
function release() {
  if (stopped) return
  stopped = true
  leavePicture()
  clearTimeout(timer)
  clearInterval(clock)
  mine.value?.getTracks().forEach((track) => track.stop())
  for (const pc of connections.values()) pc.close()
  connections.clear()
  media.value.clear()
  mine.value = undefined
  if (endpoint)
    void endCall(props.id, endpoint)
      .then(() => store.refresh())
      .catch(() => {})
  endpoint = ''
}
function close() {
  release()
  emit('close')
}
function fail(reason: unknown) {
  if (stopped) return
  error.value = reason instanceof Error ? reason.message : '无法连接通话，请检查设备权限和网络'
  release()
}
function toggle(video: boolean) {
  if (video) cameraOff.value = !cameraOff.value
  else muted.value = !muted.value
  const tracks = video ? mine.value?.getVideoTracks() : mine.value?.getAudioTracks()
  tracks?.forEach((track) => (track.enabled = !(video ? cameraOff.value : muted.value)))
}
async function publish(pc: RTCPeerConnection, to: string) {
  await pc.setLocalDescription()
  if (pc.iceGatheringState !== 'complete')
    await new Promise<void>((resolve) => {
      const timeout = setTimeout(done, 6500)
      function done() {
        clearTimeout(timeout)
        pc.removeEventListener('icegatheringstatechange', change)
        resolve()
      }
      function change() {
        if (pc.iceGatheringState === 'complete') done()
      }
      pc.addEventListener('icegatheringstatechange', change)
      change()
    })
  if (!stopped && pc.localDescription && connections.get(to) === pc)
    await callState(props.id, endpoint, { recipient: to, description: pc.localDescription.sdp })
}
async function sync(peer: Peer) {
  const key = peer.endpoint,
    offerer = endpoint < key
  let pc = connections.get(key)
  if (!pc) {
    pc = new RTCPeerConnection({ iceServers: servers })
    connections.set(key, pc)
    pc.ontrack = (e) => {
      if (!stopped && connections.get(key) === pc && e.streams[0]) {
        media.value.set(key, e.streams[0])
        triggerRef(media)
      }
    }
    pc.onconnectionstatechange = () => {
      if (stopped || !connections.has(key)) return
      connected.value = [...connections.values()].filter(
        (p) => p.connectionState === 'connected',
      ).length
      if (pc?.connectionState === 'failed')
        fail(new Error('通话连接失败，请检查网络或联系管理员配置中继'))
    }
    for (const track of mine.value!.getTracks()) pc.addTrack(track, mine.value!)
    if (!props.video && peer.video) pc.addTransceiver('video', { direction: 'recvonly' })
    if (offerer) await publish(pc, key)
  }
  if (peer.description && !pc.remoteDescription) {
    await pc.setRemoteDescription({ type: offerer ? 'answer' : 'offer', sdp: peer.description })
    if (!offerer) await publish(pc, key)
  }
}
async function poll() {
  if (stopped) return
  try {
    const list = await callState(props.id, endpoint)
    if (stopped) return
    failures = 0
    peers.value = list.filter((p) => p.endpoint !== endpoint)
    if (peers.value.length) hadPeer = true
    else if (hadPeer) return close()
    for (const [key, pc] of connections)
      if (!peers.value.some((p) => p.endpoint === key)) {
        connections.delete(key)
        pc.close()
        media.value.delete(key)
        triggerRef(media)
      }
    await Promise.all(peers.value.map(sync))
  } catch (e) {
    if (
      !navigator.onLine ||
      ++failures > 2 ||
      e instanceof DOMException ||
      [404, 409].includes((e as { status?: number }).status || 0)
    )
      return fail(e)
  }
  if (!stopped) timer = setTimeout(poll, connected.value ? 2400 : 1000)
}
onMounted(async () => {
  showDialog()
  window.addEventListener('resize', fit)
  resize = new ResizeObserver(fit)
  resize.observe(panel.value!)
  window.addEventListener('pagehide', close)
  try {
    if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection)
      throw new Error('当前环境无法通话，请使用支持摄像头和麦克风的安全连接')
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: true,
      video: props.video ? { width: { ideal: 640 }, height: { ideal: 360 } } : false,
    })
    if (stopped) {
      stream.getTracks().forEach((t) => t.stop())
      return
    }
    mine.value = stream
    const result = await joinCall(props.id, props.video)
    if (stopped) {
      await endCall(props.id, result.endpoint)
      return
    }
    endpoint = result.endpoint
    servers = result.servers
    clock = setInterval(() => {
      seconds.value++
      if (!connected.value && seconds.value >= 90) fail(new Error('未接通，通话已结束'))
    }, 1000)
    void poll()
  } catch (e) {
    fail(e)
  }
})
onBeforeUnmount(() => {
  resize?.disconnect()
  panel.value?.close()
  window.removeEventListener('resize', fit)
  window.removeEventListener('pagehide', close)
  release()
})

const panel = ref<HTMLDialogElement>()
const position = ref<{ left: string; top: string }>()
let resize: ResizeObserver | undefined
let drag: { id: number; dx: number; dy: number } | undefined
const duration = computed(() => [Math.floor(seconds.value / 60), seconds.value % 60]
  .map(value => String(value).padStart(2, '0')).join(':'))
const mainPeer = computed(() => peers.value.find(p => p.video && media.value.has(p.endpoint))?.endpoint)
const micLabel = computed(() => muted.value ? '取消静音' : '静音')
const cameraLabel = computed(() => cameraOff.value ? '打开摄像头' : '关闭摄像头')
const playbackBlocked = ref(false)
async function playRemote(el: HTMLVideoElement) {
  try {
    await el.play()
  } catch {
    if (el.isConnected && el.paused && !stopped) playbackBlocked.value = true
  }
}
function resumePlayback() {
  playbackBlocked.value = false
  panel.value?.querySelectorAll<HTMLVideoElement>('video:not([muted])').forEach(playRemote)
}

function showDialog() {
  const el = panel.value
  if (!el) return
  if (el.open) el.close()
  if (mini.value) {
    el.show()
    fit()
  } else {
    leavePicture()
    el.showModal()
  }
}
watch(mini, showDialog, { flush: 'post' })

function move(x: number, y: number) {
  const el = panel.value
  if (!el || !mini.value) return
  position.value = {
    left: Math.max(8, Math.min(x, innerWidth - el.offsetWidth - 8)) + 'px',
    top: Math.max(8, Math.min(y, innerHeight - el.offsetHeight - 8)) + 'px',
  }
}
function fit() {
  if (!mini.value || !panel.value) return
  const box = panel.value.getBoundingClientRect()
  move(box.left, box.top)
}
function startDrag(event: PointerEvent) {
  if (!mini.value || !event.isPrimary || event.button !== 0 || !panel.value) return
  const handle = event.currentTarget as HTMLElement
  handle.setPointerCapture(event.pointerId)
  const rect = panel.value.getBoundingClientRect()
  drag = { id: event.pointerId, dx: event.clientX - rect.left, dy: event.clientY - rect.top }
}
function onDrag(event: PointerEvent) {
  if (drag?.id === event.pointerId) move(event.clientX - drag.dx, event.clientY - drag.dy)
}
function nudge(event: KeyboardEvent) {
  if (!mini.value || !panel.value) return
  const steps: Record<string, number[]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }
  const step = steps[event.key]
  if (!step) return
  event.preventDefault()
  const rect = panel.value.getBoundingClientRect()
  move(rect.left + step[0]! * 24, rect.top + step[1]! * 24)
}

// The in-app window keeps the original video elements. Native picture-in-picture
// is an explicit additional option for clients that support floating over other apps.
type PictureVideo = HTMLVideoElement & {
  webkitSetPresentationMode?: (mode: string) => void
  webkitPresentationMode?: string
}
const pipSupported = !!document.pictureInPictureEnabled || 'webkitSetPresentationMode' in HTMLVideoElement.prototype
const pipError = ref('')
const outside = ref(false)
let picture: PictureVideo | undefined
function leavePicture() {
  if (picture && document.pictureInPictureElement === picture)
    void document.exitPictureInPicture().catch(() => {})
  if (picture?.webkitPresentationMode === 'picture-in-picture') picture.webkitSetPresentationMode?.('inline')
  picture = undefined
  outside.value = false
}
function pictureChanged(event: Event) {
  const el = event.target as PictureVideo
  if (el === picture) outside.value = document.pictureInPictureElement === el || el.webkitPresentationMode === 'picture-in-picture'
}
async function popOut() {
  pipError.value = ''
  if (outside.value) return leavePicture()
  const target = panel.value?.querySelector<PictureVideo>('figure.featured video')
  if (!target || target.readyState < 1) {
    pipError.value = '等待视频就绪后再试'
    return
  }
  try {
    picture = target
    if (document.pictureInPictureEnabled && target.requestPictureInPicture) await target.requestPictureInPicture()
    else target.webkitSetPresentationMode?.('picture-in-picture')
    if (stopped) return leavePicture()
    outside.value = true
    mini.value = true
  } catch {
    pipError.value = '系统画中画不可用，可使用通话小窗'
  }
}
</script>

<template>
  <dialog ref="panel" class="im-call" :class="{ mini }" :style="mini ? position : undefined"
    :aria-label="title + (video ? ' 视频通话' : ' 语音通话')" @cancel.prevent="mini = true"
    @keydown.esc.stop.prevent="mini = true">
    <header>
      <div class="call-handle" :tabindex="mini ? 0 : undefined" :title="mini ? '拖动或用方向键移动，双击恢复大窗' : undefined"
        @pointerdown="startDrag" @pointermove="onDrag" @lostpointercapture="drag = undefined"
        @keydown="nudge" @dblclick="mini = false">
        <i v-if="mini" class="ri-draggable" aria-hidden="true" />
        <i v-else :class="video ? 'ri-video-on-line' : 'ri-phone-line'" aria-hidden="true" />
        <strong>{{ title }}</strong>
        <time>{{ duration }}</time>
      </div>
      <WaoButton v-if="pipSupported && (outside || mainPeer || (video && mine && !cameraOff))" variant="ghost"
        :aria-label="outside ? '退出系统画中画' : '系统画中画'" :title="outside ? '退出系统画中画' : '系统画中画，可悬浮在其他应用上'" @click="popOut">
        <i :class="outside ? 'ri-picture-in-picture-exit-line' : 'ri-picture-in-picture-2-line'" aria-hidden="true" />
      </WaoButton>
      <WaoButton variant="ghost" :aria-label="mini ? '恢复大窗' : '缩小通话'" :title="mini ? '恢复大窗' : '缩小通话（Esc）'" @click="mini = !mini">
        <i :class="mini ? 'ri-fullscreen-line' : 'ri-fullscreen-exit-line'" aria-hidden="true" />
        <span v-if="!mini">缩小</span>
      </WaoButton>
    </header>
    <div class="call-status" role="status" :class="{ problem: error }">
      <i v-if="connected && !error" class="ri-signal-tower-line" aria-hidden="true" />
      {{ error || heading }}<span v-if="!error && peers.length > 1"> · {{ peers.length + 1 }} 人</span>
    </div>
    <div v-if="!error && mine && (video || peers.length)" class="im-parties" @dblclick="mini = !mini">
      <figure v-if="video" :class="{ featured: !mainPeer }">
        <video v-show="!cameraOff" :srcObject="mine" autoplay muted playsinline
          @leavepictureinpicture="pictureChanged" @webkitpresentationmodechanged="pictureChanged" />
        <i v-if="cameraOff" class="ri-video-off-line placeholder" aria-label="摄像头已关闭" />
        <figcaption><i v-if="muted" class="ri-mic-off-line" /> 我</figcaption>
      </figure>
      <figure v-for="p in peers" :key="p.endpoint" :class="{ featured: p.endpoint === mainPeer || (!video && !mainPeer && p === peers[0]) }">
        <video v-if="media.has(p.endpoint)" :srcObject="media.get(p.endpoint)" autoplay playsinline
          @loadedmetadata="playRemote($event.target as HTMLVideoElement)"
          :class="{ 'audio-only': !p.video }" @leavepictureinpicture="pictureChanged" @webkitpresentationmodechanged="pictureChanged" />
        <i v-if="!p.video || !media.has(p.endpoint)" class="ri-user-line placeholder" />
        <figcaption>{{ name(p.memberId) }}</figcaption>
      </figure>
    </div>
    <small v-if="pipError" role="alert">{{ pipError }}</small>
    <WaoButton v-if="playbackBlocked && !error" variant="ghost" @click="resumePlayback">点击播放通话声音</WaoButton>
    <footer>
      <WaoButton v-if="mine" :aria-label="micLabel" :title="micLabel" :aria-pressed="muted" @click="toggle(false)">
        <i :class="muted ? 'ri-mic-off-line' : 'ri-mic-line'" aria-hidden="true" /><span>{{ micLabel }}</span>
      </WaoButton>
      <WaoButton v-if="mine && video" :aria-label="cameraLabel" :title="cameraLabel" :aria-pressed="cameraOff" @click="toggle(true)">
        <i :class="cameraOff ? 'ri-video-off-line' : 'ri-video-on-line'" aria-hidden="true" /><span>{{ cameraLabel }}</span>
      </WaoButton>
      <WaoButton class="hangup" variant="danger" :aria-label="error ? '关闭' : '挂断'" :title="error ? '关闭' : '挂断'" @click="close">
        <i :class="error ? 'ri-close-line' : 'ri-phone-fill'" aria-hidden="true" /><span>{{ error ? '关闭' : '挂断' }}</span>
      </WaoButton>
    </footer>
  </dialog>
</template>

<style scoped>
.im-call {
  position: fixed;
  inset: 0;
  width: 100%;
  height: 100dvh;
  max-width: none;
  max-height: none;
  margin: 0;
  padding: var(--wao-space-2);
  border: none;
  color: var(--wao-text);
  background: var(--wao-bg-page);
  overflow: auto;
}
.im-call[open] { display: flex; flex-direction: column; gap: var(--wao-space-2); }
header, footer, .call-handle, .call-status {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
}
header, footer { flex: none; }
.call-handle { min-width: 0; flex: 1; }
strong, figcaption { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
time { font-variant-numeric: tabular-nums; color: var(--wao-text-3); }
.call-status { justify-content: center; color: var(--wao-text-2); margin-top: auto; }
.call-status i { color: var(--wao-success); }
.problem, .im-call button[aria-pressed="true"] { color: var(--wao-danger-strong); }
.im-call button { min-width: 40px; padding: var(--wao-space-1) var(--wao-space-2); }
.im-call header button { padding: var(--wao-space-1); color: var(--wao-text-2); }
.im-call button i { font-size: var(--wao-font-section); }
.im-call button.hangup { background: var(--wao-danger-strong); color: var(--wao-bg-card); border: none; }
.ri-phone-fill { transform: rotate(135deg); }
.im-parties {
  display: grid;
  gap: var(--wao-space-1);
  grid-template-columns: repeat(auto-fit, minmax(min(320px, 100%), 1fr));
  grid-auto-rows: minmax(160px, 1fr);
  flex: 1;
  min-height: 160px;
  overflow: auto;
}
figure {
  margin: 0;
  display: grid;
  place-items: center;
  min-width: 0;
  min-height: 0;
  position: relative;
  overflow: hidden;
  background: var(--wao-bg-sub-2);
  border-radius: var(--wao-radius-control);
}
video { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; }
figcaption {
  position: absolute;
  bottom: var(--wao-space-1);
  left: var(--wao-space-1);
  max-width: 90%;
  background: var(--wao-bg-card);
  padding: 2px var(--wao-space-1);
  border-radius: var(--wao-radius-control);
  font-size: var(--wao-font-caption);
}
.placeholder { color: var(--wao-text-weak); font-size: var(--wao-font-title); }
footer { margin-top: auto; justify-content: center; }
.im-call.mini {
  z-index: 1800;
  inset: 64px var(--wao-space-2) auto auto;
  width: min(320px, 100vw - 16px);
  height: auto;
  max-height: calc(100dvh - 16px);
  gap: var(--wao-space-1);
  padding: var(--wao-space-1);
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-modal);
  box-shadow: var(--wao-shadow-dialog);
}
.mini .call-handle { cursor: grab; user-select: none; touch-action: none; min-height: 40px; }
.mini .call-handle:focus-visible { border-radius: var(--wao-radius-control); outline: 1px solid var(--wao-line-control); }
.mini .call-handle:active { cursor: grabbing; }
.mini .call-status { font-size: var(--wao-font-help); }
.mini .im-parties { display: block; flex: none; aspect-ratio: 16 / 9; min-height: 0; }
.mini figure.featured { width: 100%; height: 100%; }
.mini figure:not(.featured), .audio-only { position: absolute; width: 1px; height: 1px; opacity: 0; pointer-events: none; }
.mini footer button { flex: 1; }
.mini footer span { display: none; }
@media (max-width: 460px) {
  .im-call { padding: var(--wao-space-1); }
  footer span, header button span { display: none; }
}
</style>
