<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, triggerRef } from 'vue'
import { joinCall, callState, endCall, type Peer, type Participant } from '@/api/conversations'
import { useConversations } from '@/stores/conversations'
import WaoButton from '@/components/ui/WaoButton.vue'
const props = defineProps<{ id: string; video: boolean; people: Participant[] }>()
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
  stopped = true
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
      if (e.streams[0]) {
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
  window.removeEventListener('pagehide', close)
  release()
})
</script>
<template>
  <section role="dialog" aria-label="通话" class="im-call im-scroll">
    <h2>{{ error || heading }}</h2>
    <template v-if="!error">
      <small>{{ video ? '视频通话' : '语音通话' }} · {{ seconds }} 秒</small>
      <div class="im-parties">
        <video v-if="video && mine" :srcObject="mine" autoplay muted playsinline />
        <figure v-for="p in peers" :key="p.endpoint">
          <video
            v-if="media.has(p.endpoint)"
            :srcObject="media.get(p.endpoint)"
            autoplay
            playsinline
            controls
          />
          <figcaption>{{ name(p.memberId) }}</figcaption>
        </figure>
      </div>
    </template>
    <div class="im-row">
      <WaoButton v-if="mine" @click="toggle(false)">{{ muted ? '取消静音' : '静音' }}</WaoButton>
      <WaoButton v-if="mine && video" @click="toggle(true)">{{
        cameraOff ? '打开摄像头' : '关闭摄像头'
      }}</WaoButton>
      <WaoButton variant="danger" @click="close">{{ error ? '关闭' : '挂断' }}</WaoButton>
    </div>
  </section>
</template>
