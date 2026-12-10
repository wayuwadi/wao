<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import type { DesktopPinBridge, OcrResult, PinInfo } from '@/utils/screenshot/types'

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

async function applyZoom(nextZoom: number) {
  const clamped = Math.max(0.25, Math.min(4, Number(nextZoom.toFixed(2))))
  zoom.value = clamped
  try {
    await props.desktopBridge?.setWindowSize(
      Math.round(baseW * clamped),
      Math.round(baseH * clamped),
    )
  } catch {
    /* 缩放窗口尺寸失败时保留当前视图比例 */
  }
}

function onWheel(event: WheelEvent) {
  event.preventDefault()
  const delta = event.deltaY < 0 ? 0.1 : -0.1
  if (event.metaKey || event.ctrlKey) {
    opacity.value = Math.max(0.2, Math.min(1, Number((opacity.value + delta).toFixed(2))))
    flash(`透明度 ${Math.round(opacity.value * 100)}%`)
    return
  }
  void applyZoom(zoom.value + delta)
}

function startDrag(event: MouseEvent) {
  if (event.button !== 0) return
  if ((event.target as HTMLElement | null)?.closest('button, textarea, .pin-menu, .pin-ocr')) {
    return
  }
  menu.value.open = false
  void props.desktopBridge?.startDragging()
}

function openMenu(event: MouseEvent) {
  event.preventDefault()
  menu.value = {
    open: true,
    x: Math.min(event.clientX, Math.max(8, window.innerWidth - 170)),
    y: Math.min(event.clientY, Math.max(8, window.innerHeight - 220)),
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
    })) as { alwaysOnTop?: boolean; allSpaces?: boolean }
    if (action === 'copy') flash('已复制到剪贴板')
    else if (action === 'save') flash('已保存')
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
  if (event.key === 'Escape') {
    if (ocr.value.open) {
      ocr.value.open = false
      return
    }
    if (menu.value.open) {
      menu.value.open = false
      return
    }
    void runAction('close')
  }
}

onMounted(async () => {
  window.addEventListener('keydown', onKeydown)
  const pinId = new URLSearchParams(location.search).get('pinId') || ''
  try {
    if (!props.desktopBridge) throw new Error('贴图桥接未就绪')
    const info = await props.desktopBridge.getPin(pinId)
    pin.value = info
    baseW = info.width
    baseH = info.height
  } catch (err) {
    flash(err instanceof Error ? err.message : String(err))
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  if (statusTimer) window.clearTimeout(statusTimer)
})
</script>

<template>
  <div
    class="wao-pin-window"
    :style="{ opacity: displayOpacity }"
    @mouseenter="showTools = true"
    @mouseleave="showTools = false"
    @mousedown="startDrag"
    @wheel="onWheel"
    @dblclick="runAction('close')"
    @contextmenu="openMenu"
  >
    <img v-if="pin?.kind === 'image' && pin.imageUrl" :src="pin.imageUrl" alt="屏幕贴图" draggable="false" />
    <pre v-else-if="pin?.kind === 'text'" class="pin-text">{{ pin.text }}</pre>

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
      <button type="button" title="关闭 (Esc / 双击)" aria-label="关闭贴图" @click.stop="runAction('close')">
        <i class="ri-close-line" aria-hidden="true"></i>
      </button>
    </div>

    <div v-if="menu.open" class="pin-menu" :style="{ left: `${menu.x}px`, top: `${menu.y}px` }" @click.stop>
      <button type="button" @click="runAction('copy')">复制</button>
      <button v-if="pin?.kind === 'image'" type="button" @click="runAction('ocr')">OCR 识别文字</button>
      <button v-if="pin?.kind === 'image'" type="button" @click="runAction('save')">保存为 PNG…</button>
      <button v-if="pin?.kind === 'image'" type="button" @click="runAction('send-reference')">存入 WAO 参考图</button>
      <button v-if="pin?.kind === 'image'" type="button" @click="runAction('send-note')">插入快速小记</button>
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

    <div v-if="status" class="pin-status">{{ status }}</div>
  </div>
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
.pin-menu {
  position: fixed;
  z-index: 30;
  display: flex;
  flex-direction: column;
  min-width: 150px;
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
