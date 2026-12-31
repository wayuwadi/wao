<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useSessionStore } from '@/stores/session'
import {
  initialWorldState,
  jump,
  LANDMARKS,
  serializeWorld,
  stepWorld,
} from '@/features/pet-world/world'

const session = useSessionStore()
const host = ref<HTMLElement>()
const loadState = ref<'loading' | 'ready' | 'error'>('loading')
const saveState = ref<'saved' | 'saving' | 'error' | 'session'>('session')
const focused = ref(false)
const state = reactive(initialWorldState())
const yaw = ref(0.25),
  distance = ref(17)
const keys = new Set<string>()
const touchKeys = new Map<number, string>()
let controller: AbortController | undefined
let scene:
  Awaited<ReturnType<typeof import('@/features/pet-world/scene').createWorldScene>> | undefined
let frame = 0,
  lastTime = 0,
  waveUntil = 0,
  drag: { id: number; x: number } | undefined
let disposed = false
let owner = session.userId
let storageReady = false
const readFailed = ref(false)
const landmark = computed(() =>
  LANDMARKS.find((l) => Math.hypot(state.x - l.x, state.z - l.z) < 2.5),
)
const status = computed(() => (state.y > 0 ? '轻身一跃' : state.moving ? '自在行走' : '驻足观景'))
const saveLabel = computed(
  () =>
    ({ saved: '位置已保存', saving: '正在保存', error: '位置未保存', session: '本次游玩' })[
      saveState.value
    ],
)
function save() {
  if (!owner) {
    saveState.value = 'session'
    return
  }
  if (!storageReady) return
  saveState.value = 'saving'
  try {
    localStorage.setItem(`wao-pet-world-v1:${owner}`, serializeWorld(state))
    saveState.value = 'saved'
  } catch {
    saveState.value = 'error'
  }
}
function stop() {
  keys.clear()
  touchKeys.clear()
  drag = undefined
  state.moving = false
  save()
}
function wave() {
  waveUntil = performance.now() + 700
}
function sceneBlur() {
  focused.value = false
  stop()
}
function jumpAction() {
  jump(state)
  host.value?.focus()
}
function waveAction() {
  wave()
  host.value?.focus()
}
function reset() {
  stop()
  Object.assign(state, initialWorldState())
  yaw.value = 0.25
  distance.value = 17
  save()
  host.value?.focus()
}
const controlCodes = [
  'KeyW',
  'KeyA',
  'KeyS',
  'KeyD',
  'ArrowUp',
  'ArrowLeft',
  'ArrowDown',
  'ArrowRight',
  'Space',
  'ShiftLeft',
  'ShiftRight',
  'KeyE',
]
function keyDown(event: KeyboardEvent) {
  if (event.target !== host.value) return
  if (event.key === 'Escape') {
    event.preventDefault()
    host.value?.blur()
    sceneBlur()
    return
  }
  if (!controlCodes.includes(event.code)) return
  event.preventDefault()
  if (loadState.value !== 'ready') return
  keys.add(event.code)
  if (!event.repeat && event.code === 'Space') jump(state)
  if (!event.repeat && event.code === 'KeyE') wave()
}
function onWindowKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || event.isComposing) return
  if (focused.value || document.activeElement === host.value) {
    event.preventDefault()
    host.value?.blur()
    sceneBlur()
  }
}
function keyUp(event: KeyboardEvent) {
  keys.delete(event.code)
}
function pointerDown(event: PointerEvent) {
  if (event.button !== 0 || loadState.value !== 'ready') return
  host.value?.focus()
  host.value?.setPointerCapture(event.pointerId)
  drag = { id: event.pointerId, x: event.clientX }
}
function pointerMove(event: PointerEvent) {
  if (!drag || drag.id !== event.pointerId) return
  yaw.value += (event.clientX - drag.x) * 0.006
  drag.x = event.clientX
}
function pointerEnd(event: PointerEvent) {
  if (drag?.id === event.pointerId) drag = undefined
  if (host.value?.hasPointerCapture(event.pointerId))
    host.value.releasePointerCapture(event.pointerId)
  touchKeys.delete(event.pointerId)
}
function touchStart(event: PointerEvent, code: string) {
  if (loadState.value !== 'ready') return
  event.preventDefault()
  host.value?.focus()
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
  touchKeys.set(event.pointerId, code)
}
function zoom(event: WheelEvent) {
  if (focused.value) {
    event.preventDefault()
    distance.value = Math.max(8, Math.min(23, distance.value + event.deltaY * 0.012))
  }
}
function loop(time: number) {
  if (disposed || loadState.value !== 'ready' || document.hidden) return
  const active = new Set([...keys, ...touchKeys.values()])
  const before = state.moving
  stepWorld(
    state,
    {
      right:
        Number(active.has('KeyD') || active.has('ArrowRight')) -
        Number(active.has('KeyA') || active.has('ArrowLeft')),
      forward:
        Number(active.has('KeyW') || active.has('ArrowUp')) -
        Number(active.has('KeyS') || active.has('ArrowDown')),
      sprint: active.has('ShiftLeft') || active.has('ShiftRight'),
    },
    yaw.value,
    lastTime ? (time - lastTime) / 1000 : 0,
  )
  lastTime = time
  if (state.moving && saveState.value !== 'error') saveState.value = 'session'
  if (before && !state.moving) save()
  scene?.render(state, yaw.value, distance.value, waveUntil > time, time)
  frame = requestAnimationFrame(loop)
}
function visibility() {
  stop()
  cancelAnimationFrame(frame)
  lastTime = 0
  if (!document.hidden && loadState.value === 'ready') frame = requestAnimationFrame(loop)
}
async function enter() {
  loadState.value = 'loading'
  cancelAnimationFrame(frame)
  stop()
  controller?.abort()
  controller = new AbortController()
  const current = controller
  try {
    const { createWorldScene } = await import('@/features/pet-world/scene')
    if (current.signal.aborted || !host.value) return
    const created = await createWorldScene(host.value, current.signal, () => {
      loadState.value = 'error'
      stop()
      cancelAnimationFrame(frame)
    })
    if (current.signal.aborted) {
      created.dispose()
      return
    }
    scene = created
    loadState.value = 'ready'
    lastTime = 0
    frame = requestAnimationFrame(loop)
  } catch {
    if (!current.signal.aborted) loadState.value = 'error'
  }
}
function restorePosition() {
  storageReady = false
  readFailed.value = false
  saveState.value = 'session'
  try {
    const saved = owner ? localStorage.getItem(`wao-pet-world-v1:${owner}`) : null
    Object.assign(state, initialWorldState(saved))
    storageReady = !!owner
    if (saved) saveState.value = 'saved'
  } catch {
    readFailed.value = true
    saveState.value = 'error'
  }
}
function retryStorage() {
  if (readFailed.value) {
    stop()
    restorePosition()
  } else save()
}
watch(() => session.userId, (member) => {
  // 先按原成员保存，再恢复新成员；不把上一位的坐标写入新账号。
  stop()
  owner = member
  Object.assign(state, initialWorldState())
  restorePosition()
}, { flush: 'sync' })
onMounted(() => {
  restorePosition()
  void enter()
  window.addEventListener('keydown', onWindowKeydown)
  window.addEventListener('keyup', keyUp)
  window.addEventListener('blur', stop)
  document.addEventListener('visibilitychange', visibility)
})
onBeforeUnmount(() => {
  disposed = true
  stop()
  cancelAnimationFrame(frame)
  controller?.abort()
  scene?.dispose()
  window.removeEventListener('keydown', onWindowKeydown)
  window.removeEventListener('keyup', keyUp)
  window.removeEventListener('blur', stop)
  document.removeEventListener('visibilitychange', visibility)
})
</script>

<template>
  <main class="pet-world-page">
    <header class="world-heading">
      <h1>松风庭院</h1>
      <button class="return-button" type="button" @click="reset">
        <i class="ri-compass-3-line" /> 回到太极台
      </button>
    </header>
    <section class="world-shell" :aria-busy="loadState === 'loading'">
      <div
        ref="host"
        class="world-canvas"
        tabindex="0"
        role="application"
        aria-label="松风庭院，点击后用方向键行走，空格跳跃，拖动旋转镜头"
        :data-world-state="loadState"
        :data-player-x="state.x.toFixed(3)"
        :data-player-z="state.z.toFixed(3)"
        :data-player-height="state.y.toFixed(3)"
        :data-moving="state.moving"
        @keydown="keyDown"
        @focus="focused = true"
        @blur="sceneBlur"
        @pointerdown="pointerDown"
        @pointermove="pointerMove"
        @pointerup="pointerEnd"
        @pointercancel="pointerEnd"
        @lostpointercapture="pointerEnd"
        @wheel="zoom"
      />
      <div v-if="loadState !== 'ready'" class="world-overlay" role="status">
        <i
          :class="loadState === 'loading' ? 'ri-loader-4-line loading-icon' : 'ri-landscape-line'"
        />
        <h2>{{ loadState === 'loading' ? '正在推开山门…' : '暂时没能进入庭院' }}</h2>
        <p>
          {{
            loadState === 'loading'
              ? '松风、石径，还有一位老朋友。'
              : '请检查网络，或使用支持 3D 加速的浏览器后重试。'
          }}
        </p>
        <button v-if="loadState === 'error'" class="return-button" @click="enter">重新进入</button>
      </div>
      <template v-else>
        <div class="world-location">
          <span class="live-dot" /> {{ landmark?.name ?? '庭院漫步' }} <small>{{ status }}</small>
        </div>
        <div class="mini-map" aria-label="庭院小地图">
          <span class="map-title">松风庭院 <span>北 ↑</span></span>
          <div class="map-ground">
            <span class="map-path" /><span class="map-temple">山门</span
            ><span class="map-pavilion">亭</span><span class="map-pond">荷池</span
            ><span class="map-platform">☯</span>
            <span
              class="map-player"
              :style="{
                left: `${((state.x + 12) / 24) * 100}%`,
                top: `${((state.z + 12) / 24) * 100}%`,
              }"
              aria-label="张三丰当前位置"
            />
          </div>
        </div>
        <div v-if="!focused" class="focus-hint">
          点击庭院，开始走走 <span>或使用下方方向按钮</span>
        </div>
        <div class="world-bottom">
          <div class="direction-pad" aria-label="移动方向">
            <button
              v-for="control in [
                { key: 'KeyW', name: '向前', icon: '↑' },
                { key: 'KeyA', name: '向左', icon: '←' },
                { key: 'KeyS', name: '向后', icon: '↓' },
                { key: 'KeyD', name: '向右', icon: '→' },
              ]"
              :key="control.key"
              :class="control.key"
              :aria-label="control.name"
              @pointerdown="touchStart($event, control.key)"
              @pointerup="pointerEnd"
              @pointercancel="pointerEnd"
              @lostpointercapture="pointerEnd"
            >
              {{ control.icon }}
            </button>
          </div>
          <p class="landmark-copy">{{ landmark?.description ?? '不赶路，随心走。' }}</p>
          <div class="action-pad">
            <button
              @click="jumpAction"
            >
              <i class="ri-arrow-up-double-line" /> 跳跃</button
            ><button
              @click="waveAction"
            >
              <i class="ri-hand-heart-line" /> 招手
            </button>
          </div>
        </div>
      </template>
    </section>
    <footer class="world-footer">
      <p>
        <kbd>W A S D</kbd> / 方向键行走 <span>·</span> <kbd>Shift</kbd> 加速 <span>·</span>
        <kbd>空格</kbd> 跳跃 <span>·</span> <kbd>E</kbd> 招手 <span>·</span> <kbd>Esc</kbd> 退出聚焦
        <span>·</span> 拖动旋转 · 滚轮缩放
      </p>
      <span :class="{ 'save-error': saveState === 'error' }" role="status"
        >{{ readFailed ? '原存档读取失败，本次位置暂不保存' : saveLabel }}<button v-if="saveState === 'error'" @click="retryStorage">{{ readFailed ? '重试读取存档' : '重试保存' }}</button></span
      >
    </footer>
  </main>
</template>

<style scoped>
.pet-world-page {
  padding: 20px 28px 18px;
  max-width: none;
  margin: 0 auto;
  color: var(--wao-text);
}
.world-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 14px;
}
h1 {
  font-size: var(--wao-font-title);
  letter-spacing: 2px;
  margin: 0;
  font-family: serif;
  color: var(--wao-text);
}
button {
  cursor: pointer;
  font: inherit;
}
.return-button {
  border: 1px solid transparent;
  background: var(--wao-primary);
  color: var(--wao-on-primary);
  border-radius: var(--wao-radius-control);
  padding: 8px 14px;
  font-size: var(--wao-font-help);
  font-weight: 500;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
}
.return-button:hover {
  background: var(--wao-primary-hover);
}
.world-shell {
  position: relative;
  height: clamp(440px, 70vh, 850px);
  overflow: hidden;
  border-radius: var(--wao-radius-modal);
  background: var(--wao-bg-sub);
  border: 1px solid var(--wao-line);
  box-shadow: var(--wao-shadow-card-hover);
}
.world-canvas {
  width: 100%;
  height: 100%;
  outline: none;
  touch-action: none;
  cursor: grab;
}
.world-canvas:active {
  cursor: grabbing;
}
.world-canvas:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: -2px;
}
.world-canvas :deep(canvas) {
  display: block;
  width: 100%;
  height: 100%;
}
.world-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  text-align: center;
  padding: 24px;
}
.world-overlay > i {
  font-size: 34px;
}
.world-overlay h2 {
  font-size: var(--wao-font-title);
  font-family: serif;
  letter-spacing: 2px;
  color: var(--wao-text);
}
.world-overlay p {
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
}
.loading-icon {
  animation: spin 1.2s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
.world-location {
  position: absolute;
  top: 20px;
  left: 20px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  padding: 8px 12px;
  font-size: var(--wao-font-help);
  pointer-events: none;
  box-shadow: var(--wao-shadow-card-hover);
}
.world-location small {
  margin-left: 10px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.live-dot {
  display: inline-block;
  width: 6px;
  height: 6px;
  background: var(--wao-success);
  border-radius: 50%;
  margin-right: 6px;
}
.mini-map {
  position: absolute;
  top: 20px;
  right: 20px;
  width: 142px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
  padding: 9px;
  pointer-events: none;
  box-shadow: var(--wao-shadow-card-hover);
}
.map-title {
  display: flex;
  justify-content: space-between;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-2);
  margin-bottom: 6px;
}
.map-title > span {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.map-ground {
  position: relative;
  height: 120px;
  border: 1px solid #a9b39b;
  background: #aebc98;
  border-radius: 4px;
  overflow: hidden;
}
.map-path {
  position: absolute;
  left: 38%;
  width: 24%;
  height: 100%;
  background: #d9d4b9;
}
.map-temple,
.map-pavilion,
.map-pond,
.map-platform {
  position: absolute;
  display: grid;
  place-items: center;
  font-size: 9px;
  color: #fcf7dd;
}
.map-temple {
  top: 10%;
  left: 35%;
  width: 30%;
  height: 15%;
  background: #527268;
}
.map-pavilion {
  top: 30%;
  left: 10%;
  width: 17%;
  height: 17%;
  background: #627967;
}
.map-pond {
  top: 44%;
  left: 71%;
  width: 18%;
  height: 27%;
  background: #659c94;
  border-radius: 3px;
}
.map-platform {
  top: 45%;
  left: 40%;
  width: 20%;
  height: 20%;
  color: #526452;
  font-size: 22px;
}
.map-player {
  position: absolute;
  width: 8px;
  height: 8px;
  transform: translate(-50%, -50%);
  border: 2px solid #fff7d7;
  background: #b17935;
  border-radius: 50%;
  box-shadow: 0 1px 4px #263b3155;
}
.focus-hint {
  position: absolute;
  left: 50%;
  bottom: 120px;
  transform: translateX(-50%);
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  padding: 10px 18px;
  color: var(--wao-text);
  font-size: var(--wao-font-help);
  text-align: center;
  pointer-events: none;
  white-space: nowrap;
  box-shadow: var(--wao-shadow-card-hover);
}
.focus-hint span {
  display: block;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  margin-top: 3px;
}
.world-bottom {
  position: absolute;
  left: 20px;
  right: 20px;
  bottom: 18px;
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 12px;
  pointer-events: none;
}
.direction-pad {
  display: grid;
  grid-template-columns: repeat(3, 36px);
  grid-template-rows: repeat(2, 32px);
  gap: 4px;
  pointer-events: auto;
}
.direction-pad .KeyW {
  grid-column: 2;
}
.direction-pad .KeyA {
  grid-column: 1;
  grid-row: 2;
}
.direction-pad .KeyS {
  grid-column: 2;
  grid-row: 2;
}
.direction-pad .KeyD {
  grid-column: 3;
  grid-row: 2;
}
.direction-pad button,
.action-pad button {
  border: 1px solid var(--wao-line-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  border-radius: var(--wao-radius-control);
  touch-action: none;
  user-select: none;
}
.direction-pad button:hover,
.action-pad button:hover {
  background: var(--wao-bg-hover-2);
  color: var(--wao-text);
}
.direction-pad button:active,
.action-pad button:active {
  background: var(--wao-bg-hover);
}
.action-pad {
  display: flex;
  gap: 7px;
  pointer-events: auto;
}
.action-pad button {
  padding: 9px 12px;
  font-size: var(--wao-font-caption);
}
.landmark-copy {
  color: var(--wao-text);
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line);
  padding: 6px 13px;
  border-radius: var(--wao-radius-pill);
  font-family: serif;
  font-size: var(--wao-font-help);
  letter-spacing: 1px;
  margin: 0 0 5px;
  text-align: center;
}
.world-footer {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  align-items: center;
  margin-top: 10px;
}
.world-footer p {
  line-height: 1.9;
  margin: 0;
}
.world-footer p span {
  margin: 0 6px;
}
.world-footer > span {
  white-space: nowrap;
}
.world-footer kbd {
  font-family: inherit;
  font-size: var(--wao-font-caption);
}
.world-footer button {
  background: none;
  border: 0;
  color: var(--wao-primary-text);
  text-decoration: underline;
  margin-left: 5px;
}
.save-error {
  color: var(--wao-danger);
}
@media (max-width: 800px) {
  .pet-world-page {
    padding: 14px 10px;
  }
  .world-heading {
    gap: 8px;
    margin-bottom: 12px;
  }
  h1 {
    font-size: var(--wao-font-title);
  }
  .return-button {
    font-size: var(--wao-font-caption);
    padding: 8px 10px;
  }
  .world-shell {
    height: 65dvh;
    min-height: 410px;
    border-radius: var(--wao-radius-card);
  }
  .mini-map {
    top: 12px;
    right: 12px;
    width: 98px;
    padding: 6px;
  }
  .map-ground {
    height: 83px;
  }
  .map-title {
    font-size: var(--wao-font-caption);
  }
  .world-location {
    top: 12px;
    left: 12px;
    font-size: var(--wao-font-caption);
    padding: 7px 9px;
  }
  .world-location small {
    display: none;
  }
  .world-bottom {
    left: 12px;
    right: 12px;
    bottom: 15px;
  }
  .landmark-copy {
    display: none;
  }
  .world-footer {
    align-items: flex-start;
  }
  .world-footer p {
    max-width: 75%;
    font-size: var(--wao-font-caption);
  }
  .world-footer p span {
    margin: 0 2px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .loading-icon {
    animation: none;
  }
}
</style>
