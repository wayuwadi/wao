<script setup lang="ts">
import { defineAsyncComponent, nextTick, onBeforeUnmount, onMounted } from 'vue'
const ScreenshotOverlay = defineAsyncComponent(() => import('./ScreenshotOverlay.vue'))
const PinResizeHandles = defineAsyncComponent(() => import('./PinResizeHandles.vue'))
import type { WebPinItem } from '@/composables/screenshotCapture'
import { useScreenshotCapture } from '@/composables/screenshotCapture'
import { uploadReferenceImage } from '@/api/referenceImages'
import { toast } from '@/composables/toast'
import { useUiStore } from '@/stores/ui'
import type { Point, Rect, ScreenshotFinishAction } from '@/utils/screenshot/types'

const ui = useUiStore()
const {
  activeWebSession,
  webPins,
  addWebPin,
  removeWebPin,
  resolveWebFinish,
  cancelWebCapture,
} = useScreenshotCapture()

type FileTarget = 'reference' | 'note' | 'task' | 'devtask' | 'ai'
async function dispatchFileTarget(action: FileTarget, file: File, brief?: string) {
  if (action === 'ai') {
    const request = new CustomEvent('wao-assistant-screenshot', { detail: file, cancelable: true })
    if (window.dispatchEvent(request)) toast('AI 助手暂时无法接收，请完成当前操作后从贴图或截图历史重试。', 'ri-information-line')
    return
  }
  if (action === 'reference') {
    try {
      await uploadReferenceImage(file)
      toast('已存入参考图库', 'ri-image-add-line')
    } catch (err) {
      toast(err instanceof Error ? err.message : '存入参考图库失败', 'ri-error-warning-line')
    }
    return
  }
  if (action === 'task' || action === 'devtask') {
    if (ui.taskComposerLocked || (ui.modal && ui.modal !== 'task')) {
      toast('请先完成当前编辑，再从贴图或截图历史添加。', 'ri-information-line')
      return
    }
    ui.openNewTask()
    await nextTick()
    const detail = action === 'devtask' ? { file, brief } : file
    const request = new CustomEvent('wao-task-screenshot', { detail, cancelable: true })
    if (window.dispatchEvent(request)) toast('草稿暂时无法接收，请从截图历史重试。', 'ri-information-line')
    return
  }
  if (action === 'note') {
    ui.openModal('note')
    window.dispatchEvent(new CustomEvent('wao-quick-note-image', { detail: file }))
  }
}

async function onWebFinish(payload: {
  action: ScreenshotFinishAction
  brief?: string
  blob: Blob
  base64: string
  pixelWidth: number
  pixelHeight: number
  rect: Rect
}) {
  const file = resolveWebFinish(payload)
  if (payload.action === 'return') return

  if (payload.action === 'copy') {
    try {
      if (navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': payload.blob })])
        toast('截图已复制到剪贴板', 'ri-checkbox-circle-line')
      } else {
        throw new Error('当前浏览器不支持复制图片')
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : '复制失败，请使用保存或插入', 'ri-error-warning-line')
    }
    return
  }

  if (payload.action === 'save') {
    const url = URL.createObjectURL(payload.blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `WAO截图-${Date.now()}.png`
    a.click()
    URL.revokeObjectURL(url)
    return
  }

  if (payload.action === 'pin') {
    addWebPin(payload.blob, payload.rect)
    return
  }

  if (payload.action === 'reference' || payload.action === 'note' || payload.action === 'task' || payload.action === 'devtask' || payload.action === 'ai') {
    await dispatchFileTarget(payload.action, file, payload.brief)
  }
}

function onDesktopDispatch(event: Event) {
  const detail = (event as CustomEvent<{ action: FileTarget; file: File; brief?: string }>).detail
  if (!detail?.file) return
  void dispatchFileTarget(detail.action, detail.file, detail.brief)
}

function startPinDrag(pinId: string, event: MouseEvent) {
  if (event.button !== 0 || (event.target as HTMLElement | null)?.closest('button')) return
  const target = webPins.value.find((p) => p.id === pinId)
  if (!target) return
  const startX = event.clientX
  const startY = event.clientY
  const origX = target.x
  const origY = target.y
  const move = (e: MouseEvent) => {
    target.x = origX + (e.clientX - startX)
    target.y = origY + (e.clientY - startY)
  }
  const up = () => {
    window.removeEventListener('mousemove', move)
    window.removeEventListener('mouseup', up)
    window.removeEventListener('blur', up)
  }
  window.addEventListener('mousemove', move)
  window.addEventListener('mouseup', up)
  window.addEventListener('blur', up)
}

function resizePin(pin: WebPinItem, width: number, height: number, anchor: Point) {
  const w = Math.max(120, Math.min(900, Math.round(width)))
  const h = Math.max(80, Math.min(700, Math.round(height)))
  pin.x += (pin.width - w) * anchor.x
  pin.y += (pin.height - h) * anchor.y
  pin.width = w
  pin.height = h
}

function onPinWheel(pinId: string, event: WheelEvent) {
  event.preventDefault()
  const target = webPins.value.find((p) => p.id === pinId)
  if (!target) return
  const step = event.deltaY < 0 ? 1.08 : 0.92
  if (event.metaKey || event.ctrlKey) {
    target.opacity = Math.max(0.25, Math.min(1, target.opacity + (event.deltaY < 0 ? 0.08 : -0.08)))
    return
  }
  target.width = Math.max(120, Math.min(900, Math.round(target.width * step)))
  target.height = Math.max(80, Math.min(700, Math.round(target.height * step)))
}

async function copyPin(url: string) {
  try {
    const res = await fetch(url)
    const blob = await res.blob()
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
    toast('已复制贴图', 'ri-checkbox-circle-line')
  } catch {
    toast('当前浏览器不支持复制图片', 'ri-error-warning-line')
  }
}

onMounted(() => window.addEventListener('wao-screenshot-dispatch', onDesktopDispatch))
onBeforeUnmount(() => window.removeEventListener('wao-screenshot-dispatch', onDesktopDispatch))
</script>

<template>
  <Teleport to="body">
    <ScreenshotOverlay
      v-if="activeWebSession"
      mode="web"
      :web-session="activeWebSession"
      @finish="onWebFinish"
      @cancel="cancelWebCapture"
    />

    <div
      v-for="pin in webPins"
      :key="pin.id"
      class="wao-web-pin"
      :style="{
        left: `${pin.x}px`,
        top: `${pin.y}px`,
        width: `${pin.width}px`,
        height: `${pin.height}px`,
        opacity: pin.opacity,
      }"
      @mousedown="startPinDrag(pin.id, $event)"
      @wheel="onPinWheel(pin.id, $event)"
      @dblclick="removeWebPin(pin.id)"
    >
      <img :src="pin.url" alt="页面贴图" draggable="false" />
      <PinResizeHandles :width="pin.width" :height="pin.height" @resize="(w, h, anchor) => resizePin(pin, w, h, anchor)" />
      <div class="wao-web-pin-bar">
        <button type="button" title="复制" aria-label="复制贴图" @click="copyPin(pin.url)">
          <i class="ri-file-copy-line" aria-hidden="true"></i>
        </button>
        <button type="button" title="关闭" aria-label="关闭贴图" @click="removeWebPin(pin.id)">
          <i class="ri-close-line" aria-hidden="true"></i>
        </button>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.wao-web-pin {
  position: fixed;
  z-index: 9400;
  border: 1px solid var(--wao-shot-hud-border);
  border-radius: var(--wao-radius-control);
  background: var(--wao-shot-pin-bg);
  box-shadow: var(--wao-shadow-modal);
  overflow: hidden;
  cursor: grab;
  user-select: none;
}
.wao-web-pin:active { cursor: grabbing; }
.wao-web-pin img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.wao-web-pin-bar {
  position: absolute;
  top: 6px;
  right: 6px;
  display: inline-flex;
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--wao-shot-hud-border);
  border-radius: var(--wao-radius-control);
  background: var(--wao-shot-hud-bg);
  opacity: 0;
}
.wao-web-pin:hover .wao-web-pin-bar,
.wao-web-pin:focus-within .wao-web-pin-bar {
  opacity: 1;
}
.wao-web-pin-bar button {
  width: 24px;
  height: 24px;
  border: 0;
  border-radius: var(--wao-radius-checkbox);
  background: transparent;
  color: var(--wao-shot-hud-text);
  cursor: pointer;
}
.wao-web-pin-bar button:hover {
  background: var(--wao-shot-hud-hover);
}
</style>
