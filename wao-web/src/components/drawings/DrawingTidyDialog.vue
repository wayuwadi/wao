<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import { renderDrawingImage } from '@/utils/drawingImageExport'
import type { DrawingTidyCanvas, DrawingTidyPreparation } from '@/utils/drawingTidyClient'
import type { DrawingTidyRequest } from '@/utils/drawingTidy'

const props = defineProps<{
  mode: 'route' | 'layout' | 'ai'
  canvas: DrawingTidyCanvas
  disabled: boolean
}>()
const emit = defineEmits<{ close: [] }>()
const hasSelection = props.canvas.hasSelection()
const scope = ref<DrawingTidyRequest['scope']>(hasSelection ? 'selection' : 'all')
const layout = ref<NonNullable<DrawingTidyRequest['layout']>>('smart')
const scopeSelect = ref<HTMLSelectElement>()
const preview = shallowRef<DrawingTidyPreparation>()
const beforeUrl = ref('')
const afterUrl = ref('')
const expandFrames = ref(false)
const view = ref<'after' | 'before' | 'compare'>(props.mode === 'ai' ? 'compare' : 'after')
const zoom = ref(1)
const busy = ref(false)
const error = ref('')
let request: AbortController | undefined

function onKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
  event.preventDefault()
  emit('close')
}

function clearPreview() {
  if (beforeUrl.value) URL.revokeObjectURL(beforeUrl.value)
  if (afterUrl.value) URL.revokeObjectURL(afterUrl.value)
  beforeUrl.value = ''
  afterUrl.value = ''
  preview.value = undefined
}

async function generate() {
  request?.abort()
  clearPreview()
  const controller = new AbortController()
  request = controller
  busy.value = true
  error.value = ''
  try {
    const result = await props.canvas.prepare({
      mode: props.mode, scope: scope.value, layout: layout.value,
      ...(expandFrames.value ? { expandFrames: true } : {}),
    }, controller.signal)
    if (controller.signal.aborted) return
    if (result.changed) {
      const [before, after] = await Promise.all([
        renderDrawingImage(result.before, 'png', 3600),
        renderDrawingImage(result.after, 'png', 3600),
      ])
      if (controller.signal.aborted) return
      beforeUrl.value = URL.createObjectURL(before)
      afterUrl.value = URL.createObjectURL(after)
    }
    preview.value = result
  } catch (cause) {
    if (controller.signal.aborted) return
    error.value = cause instanceof Error ? cause.message : '预览生成失败，请重试。'
  } finally {
    if (!controller.signal.aborted) busy.value = false
  }
}

function apply() {
  if (!preview.value?.changed || props.disabled) return
  try {
    preview.value.apply()
    emit('close')
  } catch (cause) {
    clearPreview()
    error.value = cause instanceof Error ? cause.message : '整理未能应用，请重试。'
  }
}

watch([scope, layout, expandFrames], generate, { immediate: true })

onMounted(async () => {
  window.addEventListener('keydown', onKeydown)
  await nextTick()
  scopeSelect.value?.focus()
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  request?.abort()
  clearPreview()
})
</script>

<template>
  <SettingsDialogShell
    :title="mode === 'route' ? '只整理连线' : mode === 'ai' ? 'AI 整理' : '智能排版'"
    width="min(1440px, calc(100vw - 48px))"
    height="calc(100dvh - 48px)"
    appearance="compact"
    @close="emit('close')"
  >
    <div class="tidy-dialog-body">
      <div class="tidy-toolbar">
        <div class="tidy-settings">
          <label>
            <span>范围</span>
            <select ref="scopeSelect" v-model="scope" autofocus aria-label="整理范围">
              <option v-if="hasSelection" value="selection">当前选区</option>
              <option value="all">整张画板</option>
            </select>
          </label>
          <label v-if="mode === 'layout'">
            <span>布局</span>
            <select v-model="layout" aria-label="布局方式">
              <option value="smart">自动推荐</option>
              <option value="main">突出主流程</option>
              <option value="lanes">按角色或分区排版</option>
              <optgroup label="基础布局">
                <option value="auto">按方向均匀排布</option>
                <option value="right">横向流程</option>
                <option value="down">纵向流程</option>
                <option value="tree">树形</option>
              </optgroup>
            </select>
          </label>
          <WaoButton
            v-if="preview && (preview.canExpandFrames || expandFrames)"
            variant="secondary"
            size="sm"
            :aria-pressed="expandFrames"
            @click="expandFrames = !expandFrames"
          >
            {{ expandFrames ? '按原画框预览' : '尝试扩展画框' }}
          </WaoButton>
        </div>

        <div v-if="preview?.changed" class="tidy-view-controls" aria-label="预览操作">
          <div class="tidy-segmented" role="group" aria-label="预览视图">
            <button
              type="button"
              :aria-pressed="view === 'after'"
              :class="{ active: view === 'after' }"
              @click="view = 'after'"
            >
              整理后
            </button>
            <button
              type="button"
              :aria-pressed="view === 'before'"
              :class="{ active: view === 'before' }"
              @click="view = 'before'"
            >
              整理前
            </button>
            <button
              type="button"
              :aria-pressed="view === 'compare'"
              :class="{ active: view === 'compare' }"
              @click="view = 'compare'"
            >
              并排对照
            </button>
          </div>
          <div class="tidy-zoom-group">
            <WaoButton variant="secondary" size="sm" aria-label="缩小预览" :disabled="zoom <= 1" @click="zoom /= 2">
              −
            </WaoButton>
            <WaoButton variant="secondary" size="sm" aria-label="放大预览" :disabled="zoom >= 4" @click="zoom *= 2">
              ＋
            </WaoButton>
          </div>
        </div>
      </div>

      <p v-if="busy" class="tidy-status" role="status">
        {{ mode === 'ai' ? '正在分析草图并生成对照预览…' : '正在生成整理预览…' }}
      </p>
      <p v-else-if="error" class="tidy-error" role="alert">{{ error }}</p>
      <template v-else-if="preview">
        <p v-if="preview.aiSummary" class="tidy-summary">{{ preview.aiSummary }}</p>
        <p class="tidy-status" role="status">
          <template v-if="preview.sections">重排 {{ preview.sections }} 个分区，调整 {{ preview.images }} 张图片和 {{ preview.captions }} 处文字。</template>
          <template v-else-if="preview.laneCount">
            {{ mode === 'ai' ? `按 ${preview.laneCount} 个分区排版，移动 ${preview.moved} 个对象，重排 ${preview.routed} 条连线。`
              : `按 ${preview.laneCount} 个角色泳道呈现流程交接。` }}
          </template>
          <template v-else-if="preview.changed && preview.mainCount">将 {{ preview.mainCount }} 个主流程节点连成阅读主轴。</template>
          <template v-else-if="preview.changed">移动 {{ preview.moved }} 个图形，重排 {{ preview.routed }} 条连线。</template>
          <template v-else-if="preview.limited === 'lanes'">需要现有截图分区，或至少两个相连的角色（节点首行写「角色：名称」）。</template>
          <template v-else-if="preview.limited === 'wiring'">当前方案可能遮挡节点或增加交叉，可缩小选区或切换布局。</template>
          <template v-else-if="preview.limited === 'space'">画框空间不足或有固定内容占位，可扩大画框或缩小范围。</template>
          <template v-else>当前没有可安全改善的布局。</template>
          <span v-if="preview.crossings && preview.crossings.after < preview.crossings.before">
            连线交叉从 {{ preview.crossings.before }} 处减少到 {{ preview.crossings.after }} 处。
          </span>
          <span v-if="preview.changed && preview.skipped">保留了 {{ preview.skipped }} 项受画框、固定内容或连线约束的对象。</span>
        </p>

        <div v-if="preview.changed" class="tidy-previews">
          <figure v-if="view !== 'after'">
            <figcaption v-if="view === 'compare'">整理前</figcaption>
            <div class="tidy-preview-scroll" tabindex="0" aria-label="整理前预览">
              <img
                :src="beforeUrl"
                alt="整理前的草图"
                :class="{ 'fit-preview': zoom === 1 }"
                :style="zoom > 1 ? { width: `${zoom * 100}%` } : undefined"
              />
            </div>
          </figure>
          <figure v-if="view !== 'before'">
            <figcaption v-if="view === 'compare'">整理后</figcaption>
            <div class="tidy-preview-scroll" tabindex="0" aria-label="整理后预览">
              <img
                :src="afterUrl"
                alt="整理后的草图"
                :class="{ 'fit-preview': zoom === 1 }"
                :style="zoom > 1 ? { width: `${zoom * 100}%` } : undefined"
              />
            </div>
          </figure>
        </div>
      </template>
    </div>
    <template #footer>
      <div class="tidy-footer">
        <WaoButton variant="secondary" @click="emit('close')">取消</WaoButton>
        <WaoButton v-if="error" variant="secondary" @click="generate()">重新预览</WaoButton>
        <WaoButton variant="primary" :loading="busy" :disabled="busy || disabled || !preview?.changed" @click="apply">
          应用整理
        </WaoButton>
      </div>
    </template>
  </SettingsDialogShell>
</template>

<style scoped>
.tidy-dialog-body {
  display: grid;
  gap: var(--wao-space-2);
  padding: var(--wao-space-2) var(--wao-space-3) var(--wao-space-3);
}
.tidy-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-2);
}
.tidy-settings,
.tidy-view-controls,
.tidy-zoom-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--wao-space-1);
}
.tidy-settings label {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  font-size: var(--wao-font-caption);
  color: var(--wao-text-2);
}
.tidy-settings select {
  min-height: var(--wao-control-height);
  padding-inline: var(--wao-space-1);
  font: inherit;
  font-size: var(--wao-font-help);
  color: var(--wao-text);
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
}
.tidy-settings select:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 1px;
}
.tidy-segmented {
  display: inline-flex;
  gap: 2px;
  padding: 2px;
  background: var(--wao-bg-sub);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
}
.tidy-segmented button {
  min-height: 28px;
  padding: 0 10px;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-2);
  font: inherit;
  font-size: var(--wao-font-caption);
  cursor: pointer;
}
.tidy-segmented button:hover {
  color: var(--wao-text);
}
.tidy-segmented button.active {
  background: var(--wao-bg-card);
  border-color: var(--wao-line-control);
  color: var(--wao-text);
  font-weight: var(--wao-weight-heading);
}
.tidy-segmented button:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 1px;
}
.tidy-summary,
.tidy-status,
.tidy-error {
  margin: 0;
  font-size: var(--wao-font-help);
}
.tidy-summary {
  color: var(--wao-text);
}
.tidy-status {
  color: var(--wao-text-2);
}
.tidy-error {
  color: var(--wao-danger-strong);
}
.tidy-previews {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr));
  gap: var(--wao-space-2);
}
.tidy-previews figure {
  display: flex;
  flex-direction: column;
  min-width: 0;
  margin: 0;
  background: var(--wao-bg-sub);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  overflow: hidden;
}
.tidy-previews figcaption {
  padding: var(--wao-space-1) var(--wao-space-2);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text-2);
  border-bottom: 1px solid var(--wao-line);
}
.tidy-preview-scroll {
  overflow: auto;
  max-height: 62dvh;
}
.tidy-preview-scroll img {
  display: block;
  max-width: none;
}
.tidy-preview-scroll .fit-preview {
  max-width: 100%;
  max-height: 44dvh;
  margin-inline: auto;
  object-fit: contain;
}
.tidy-footer {
  display: flex;
  justify-content: flex-end;
  gap: var(--wao-space-1);
}
@media (max-width: 560px) {
  .tidy-dialog-body {
    padding-inline: var(--wao-space-2);
  }
}
@media (pointer: coarse) {
  .tidy-settings select,
  .tidy-segmented button {
    min-height: 44px;
  }
}
</style>
