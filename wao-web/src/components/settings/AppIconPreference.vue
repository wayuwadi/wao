<script setup lang="ts">
import { ref } from 'vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import { toast } from '@/composables/toast'
import { useAppIcon, type WaoAppIconPresetId } from '@/utils/appIcon'

const {
  activePreset,
  activePresetIndex,
  isCustom,
  customFileName,
  previewUrl,
  presets,
  errorMessage,
  busy,
  selectPreset,
  cyclePreset,
  uploadCustomFile,
  removeCustomIcon,
} = useAppIcon()

const fileInput = ref<HTMLInputElement | null>(null)
const dragOver = ref(false)
const popping = ref(false)
let popTimer: ReturnType<typeof setTimeout> | null = null

function triggerPop() {
  popping.value = true
  if (popTimer) clearTimeout(popTimer)
  popTimer = setTimeout(() => {
    popping.value = false
  }, 140)
}

async function handleCycle(delta: number) {
  triggerPop()
  await cyclePreset(delta)
}

async function handleSelectPreset(id: WaoAppIconPresetId) {
  triggerPop()
  await selectPreset(id)
}

function handleKeydown(event: KeyboardEvent) {
  if (event.key === 'ArrowLeft') {
    event.preventDefault()
    void handleCycle(-1)
  } else if (event.key === 'ArrowRight') {
    event.preventDefault()
    void handleCycle(1)
  }
}

function openFilePicker() {
  fileInput.value?.click()
}

async function processFile(file: File | null | undefined) {
  if (!file) return
  const ok = await uploadCustomFile(file)
  if (ok) {
    triggerPop()
    toast('自定义应用图标已生效', 'ri-image-line')
  }
}

async function onFileChange(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  await processFile(file)
}

function onDragOver(event: DragEvent) {
  event.preventDefault()
  dragOver.value = true
}

function onDragLeave() {
  dragOver.value = false
}

async function onDrop(event: DragEvent) {
  event.preventDefault()
  dragOver.value = false
  const file = event.dataTransfer?.files?.[0]
  await processFile(file)
}

async function handleRemoveCustom() {
  triggerPop()
  await removeCustomIcon()
  toast('已移除自定义图标，恢复内置预设', 'ri-restart-line')
}
</script>

<template>
  <section class="app-icon-pref" aria-labelledby="app-icon-title">
    <div class="icon-head">
      <h3 id="app-icon-title" class="icon-title">
        <i class="ri-apps-2-line" aria-hidden="true"></i>
        <span>应用图标</span>
      </h3>
      <p class="icon-desc">选择内置预设或上传自定义图片，支持键盘左右键切换或直接拖入预览区。</p>
    </div>

    <div
      class="icon-stage"
      :class="{ 'is-dragover': dragOver }"
      tabindex="0"
      role="region"
      aria-label="应用图标预览与切换，使用左右方向键切换预设"
      @keydown="handleKeydown"
      @dragover="onDragOver"
      @dragleave="onDragLeave"
      @drop="onDrop"
    >
      <div class="stage-row">
        <button
          type="button"
          class="nav-arrow"
          :disabled="busy"
          aria-label="上一个预设"
          @click="handleCycle(-1)"
        >
          <i class="ri-arrow-left-s-line" aria-hidden="true"></i>
        </button>

        <div class="icon-preview-box" :class="{ 'is-popping': popping }">
          <img
            :src="previewUrl"
            :alt="isCustom ? '当前自定义应用图标预览' : `${activePreset.name} 应用图标预览`"
          />
        </div>

        <button
          type="button"
          class="nav-arrow"
          :disabled="busy"
          aria-label="下一个预设"
          @click="handleCycle(1)"
        >
          <i class="ri-arrow-right-s-line" aria-hidden="true"></i>
        </button>
      </div>

      <div class="preset-meta">
        <div class="preset-name-row">
          <span class="preset-name">{{ isCustom ? '自定义图标' : activePreset.name }}</span>
          <span class="preset-badge">{{ isCustom ? '已上传' : activePreset.badge }}</span>
        </div>
        <p class="preset-desc">
          {{
            isCustom
              ? `${customFileName ? `来源：${customFileName} · ` : ''}已自动居中 1:1 裁切并按 macOS 规范圆角渲染`
              : activePreset.desc
          }}
        </p>
      </div>

      <div class="preset-dots" role="tablist" aria-label="内置图标预设">
        <button
          v-for="(preset, index) in presets"
          :key="preset.id"
          type="button"
          role="tab"
          class="preset-dot"
          :class="{ active: !isCustom && index === activePresetIndex }"
          :aria-selected="!isCustom && index === activePresetIndex"
          :aria-label="preset.name"
          @click="handleSelectPreset(preset.id)"
        ></button>
      </div>

      <div class="actions-row">
        <input
          ref="fileInput"
          type="file"
          class="sr-only"
          accept="image/png,image/jpeg,image/webp"
          aria-label="上传自定义应用图标"
          @change="onFileChange"
        />
        <WaoButton
          variant="secondary"
          size="sm"
          :loading="busy"
          @click="openFilePicker"
        >
          <i class="ri-upload-2-line" aria-hidden="true"></i>
          <span>替换自定义图标…</span>
        </WaoButton>
        <WaoButton
          v-if="isCustom"
          variant="danger"
          size="sm"
          :disabled="busy"
          @click="handleRemoveCustom"
        >
          <i class="ri-delete-bin-line" aria-hidden="true"></i>
          <span>移除自定义图标</span>
        </WaoButton>
      </div>

      <p v-if="errorMessage" class="icon-error" role="alert">
        <i class="ri-error-warning-line" aria-hidden="true"></i>
        <span>{{ errorMessage }}</span>
      </p>

      <p class="platform-hint">
        实时作用于当前浏览器标签页与 Mac 运行时 Dock / ⌘Tab，不影响应用签名
      </p>
    </div>
  </section>
</template>

<style scoped>
.app-icon-pref {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-2);
  margin: var(--wao-space-3) 0;
  padding-top: var(--wao-space-3);
  border-top: 1px solid var(--wao-divider);
}

.icon-head {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.icon-title {
  display: inline-flex;
  align-items: center;
  gap: var(--wao-space-1);
  margin: 0;
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
  line-height: var(--wao-line-heading);
  color: var(--wao-text);
}

.icon-title > i {
  font-size: var(--wao-font-section);
  color: var(--wao-text-2);
}

.icon-desc {
  margin: 0;
  font-size: var(--wao-font-help);
  line-height: 1.6;
  color: var(--wao-text-3);
}

.icon-stage {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--wao-space-2);
  padding: var(--wao-space-3) var(--wao-space-2);
  background: var(--wao-bg-sub);
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  transition: border-color 0.2s ease, box-shadow 0.2s ease;
}

.icon-stage:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}

.icon-stage.is-dragover {
  border-color: var(--wao-primary);
  box-shadow: var(--wao-focus-ring);
}

.stage-row {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--wao-space-3);
  width: 100%;
}

.nav-arrow {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  padding: 0;
  border: 1px solid var(--wao-line-control);
  border-radius: 50%;
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font-size: var(--wao-font-section);
  cursor: pointer;
  transition: border-color 0.18s ease, color 0.18s ease, background-color 0.18s ease, transform 0.18s ease;
}

.nav-arrow:hover:not(:disabled) {
  border-color: var(--wao-primary);
  color: var(--wao-primary-text);
  background: var(--wao-bg-hover);
}

.nav-arrow:active:not(:disabled) {
  transform: scale(0.95);
}

.nav-arrow:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}

.nav-arrow:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.icon-preview-box {
  width: 96px;
  height: 96px;
  border-radius: var(--wao-app-icon-radius);
  overflow: hidden;
  background: var(--wao-bg-card);
  box-shadow: var(--wao-app-icon-shadow);
  transition: transform 0.22s cubic-bezier(0.34, 1.56, 0.64, 1);
}

.icon-preview-box.is-popping {
  transform: scale(0.93);
}

.icon-preview-box img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.preset-meta {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  text-align: center;
}

.preset-name-row {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--wao-space-1);
  flex-wrap: wrap;
}

.preset-name {
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
}

.preset-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  line-height: 1.4;
}

.preset-desc {
  margin: 0;
  max-width: 540px;
  font-size: var(--wao-font-caption);
  line-height: 1.5;
  color: var(--wao-text-3);
}

.preset-dots {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.preset-dot {
  width: 7px;
  height: 7px;
  padding: 0;
  border: 0;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-line-strong);
  cursor: pointer;
  transition: width 0.2s ease, background-color 0.2s ease;
}

.preset-dot.active {
  width: 20px;
  background: var(--wao-primary);
}

.preset-dot:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}

.actions-row {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--wao-space-1);
  flex-wrap: wrap;
}

.icon-error {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  padding: 6px 12px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-danger-bg);
  border: 1px solid var(--wao-danger-line);
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-caption);
  line-height: 1.5;
}

.platform-hint {
  margin: 0;
  text-align: center;
  font-size: var(--wao-font-caption);
  line-height: 1.5;
  color: var(--wao-text-3);
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

@media (prefers-reduced-motion: reduce) {
  .icon-preview-box,
  .nav-arrow,
  .preset-dot,
  .icon-stage {
    transition: none;
  }
}
</style>
