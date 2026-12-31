<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import {
  extractDrawioMetadata,
  MAX_DRAWIO_XML_BYTES,
  normalizeDrawioXml,
  type DrawioMetadata,
} from '@/utils/drawioScene'

const props = withDefaults(
  defineProps<{
    initialMode?: 'paste' | 'file'
    hasExistingContent?: boolean
  }>(),
  {
    initialMode: 'paste',
    hasExistingContent: false,
  },
)

const emit = defineEmits<{
  close: []
  import: [payload: { xml: string; metadata: DrawioMetadata }]
}>()

const mode = ref<'paste' | 'file'>(props.initialMode)
const pastedText = ref('')
const selectedFileName = ref('')
const draggingOver = ref(false)
const fileInput = ref<HTMLInputElement | null>(null)
const xmlTextarea = ref<HTMLTextAreaElement | null>(null)
const dropZoneBtn = ref<HTMLButtonElement | null>(null)

const validating = ref(false)
const validXml = ref('')
const parsedMeta = ref<DrawioMetadata | null>(null)
const errorMessage = ref('')

let validationToken = 0

function onKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || validating.value) return
  event.preventDefault()
  emit('close')
}

async function focusPrimaryControl() {
  await nextTick()
  if (mode.value === 'paste') xmlTextarea.value?.focus()
  else dropZoneBtn.value?.focus()
}

async function validateSource(raw: string, emptySilent = false) {
  const token = ++validationToken
  if (!raw.trim()) {
    validating.value = false
    validXml.value = ''
    parsedMeta.value = null
    errorMessage.value = emptySilent ? '' : '请输入或选择 Draw.io XML 内容'
    return
  }
  const normalized = normalizeDrawioXml(raw)
  if (!normalized.ok) {
    validating.value = false
    validXml.value = ''
    parsedMeta.value = null
    errorMessage.value = normalized.error
    return
  }
  validating.value = true
  errorMessage.value = ''
  try {
    const metadata = await extractDrawioMetadata(normalized.xml)
    if (token !== validationToken) return
    validXml.value = normalized.xml
    parsedMeta.value = metadata
    errorMessage.value = ''
  } catch {
    if (token !== validationToken) return
    validXml.value = normalized.xml
    parsedMeta.value = { nodeCount: 0, edgeCount: 0, pageCount: 1, extractedText: [], keywords: [] }
    errorMessage.value = ''
  } finally {
    if (token === validationToken) validating.value = false
  }
}

watch(pastedText, (value) => {
  if (mode.value !== 'paste') return
  void validateSource(value, true)
})

function switchMode(next: 'paste' | 'file') {
  if (mode.value === next) return
  mode.value = next
  validXml.value = ''
  parsedMeta.value = null
  errorMessage.value = ''
  if (next === 'paste' && pastedText.value.trim()) {
    void validateSource(pastedText.value, true)
  } else if (next === 'file') {
    selectedFileName.value = ''
  }
  void focusPrimaryControl()
}

async function handleFile(file: File | null | undefined) {
  if (!file) return
  selectedFileName.value = file.name
  if (file.size > MAX_DRAWIO_XML_BYTES) {
    ++validationToken
    validating.value = false
    validXml.value = ''
    parsedMeta.value = null
    errorMessage.value = '文件体积超过 10 MB 限制，请精简后再导入'
    return
  }
  try {
    const text = await file.text()
    await validateSource(text, false)
  } catch {
    validXml.value = ''
    parsedMeta.value = null
    errorMessage.value = '文件读取失败，请重新选择有效的 .drawio / .xml / .drawio.svg 文件'
  }
}

function onFileChange(event: Event) {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0]
  void handleFile(file)
  target.value = ''
}

function onDrop(event: DragEvent) {
  draggingOver.value = false
  const file = event.dataTransfer?.files?.[0]
  if (file) void handleFile(file)
}

const canImport = computed(() => !validating.value && !!validXml.value && !!parsedMeta.value && !errorMessage.value)

function confirmImport() {
  if (!canImport.value || !parsedMeta.value) return
  emit('import', { xml: validXml.value, metadata: parsedMeta.value })
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
  void focusPrimaryControl()
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  ++validationToken
})
</script>

<template>
  <SettingsDialogShell
    title="导入 Draw.io 图形"
    width="600px"
    height="auto"
    appearance="compact"
    :close-disabled="validating"
    @close="emit('close')"
  >
    <div class="import-body">
      <div class="mode-tabs" role="tablist" aria-label="导入方式">
        <button
          type="button"
          role="tab"
          :aria-selected="mode === 'paste'"
          :class="{ active: mode === 'paste' }"
          @click="switchMode('paste')"
        >
          <i class="ri-code-s-slash-line" aria-hidden="true" />
          <span>粘贴 AI XML</span>
        </button>
        <button
          type="button"
          role="tab"
          :aria-selected="mode === 'file'"
          :class="{ active: mode === 'file' }"
          @click="switchMode('file')"
        >
          <i class="ri-file-upload-line" aria-hidden="true" />
          <span>导入文件</span>
        </button>
      </div>

      <div v-if="mode === 'paste'" class="paste-pane">
        <label class="field-label" for="drawio-xml-textarea">Draw.io XML</label>
        <textarea
          id="drawio-xml-textarea"
          ref="xmlTextarea"
          v-model="pastedText"
          class="xml-textarea"
          rows="9"
          spellcheck="false"
          autofocus
          placeholder="粘贴 <mxfile>、<mxGraphModel> 或带 ```xml 围栏的 AI 生成结果"
        />
      </div>

      <div v-else class="file-pane">
        <input
          ref="fileInput"
          class="visually-hidden-input"
          type="file"
          accept=".drawio,.xml,.svg,.drawio.svg,text/xml,application/xml,image/svg+xml"
          aria-label="选择 Draw.io 文件"
          @change="onFileChange"
        />
        <button
          ref="dropZoneBtn"
          type="button"
          class="drop-zone"
          :class="{ dragging: draggingOver }"
          autofocus
          @click="fileInput?.click()"
          @dragover.prevent="draggingOver = true"
          @dragleave.prevent="draggingOver = false"
          @drop.prevent="onDrop"
        >
          <i class="ri-upload-cloud-2-line" aria-hidden="true" />
          <strong>{{ selectedFileName || '点击选择或拖拽文件到此处' }}</strong>
          <span>.drawio / .xml / .drawio.svg，最大 10 MB</span>
        </button>
      </div>

      <div v-if="validating" class="status-banner neutral" role="status">
        <i class="ri-loader-4-line spin" aria-hidden="true" />
        <span>正在解析并校验 XML…</span>
      </div>
      <div v-else-if="errorMessage" class="status-banner error" role="alert">
        <i class="ri-error-warning-line" aria-hidden="true" />
        <span>{{ errorMessage }}</span>
      </div>
      <div v-else-if="parsedMeta && validXml" class="status-banner success" role="status">
        <i class="ri-checkbox-circle-line" aria-hidden="true" />
        <span>
          校验通过 · {{ parsedMeta.pageCount }} 页 · {{ parsedMeta.nodeCount }} 个节点 · {{ parsedMeta.edgeCount }} 条连线
        </span>
      </div>

      <p v-if="hasExistingContent" class="replace-hint">
        <i class="ri-information-line" aria-hidden="true" />
        导入将替换当前画板内容，导入前的版本仍可通过「历史版本」恢复。
      </p>
    </div>

    <template #footer>
      <div class="dialog-footer">
        <WaoButton variant="secondary" :disabled="validating" @click="emit('close')">取消</WaoButton>
        <WaoButton variant="primary" :loading="validating" :disabled="!canImport" @click="confirmImport">
          导入到画板
        </WaoButton>
      </div>
    </template>
  </SettingsDialogShell>
</template>

<style scoped>
.import-body {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-2);
  padding: var(--wao-space-2) var(--wao-space-3) var(--wao-space-3);
}
.mode-tabs {
  display: inline-flex;
  align-self: flex-start;
  gap: 2px;
  padding: 2px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  border: 1px solid var(--wao-line);
}
.mode-tabs button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 30px;
  padding: 0 12px;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-2);
  font: inherit;
  font-size: var(--wao-font-caption);
  cursor: pointer;
}
.mode-tabs button:hover {
  color: var(--wao-text);
}
.mode-tabs button.active {
  background: var(--wao-bg-card);
  border-color: var(--wao-line-control);
  color: var(--wao-text);
  font-weight: var(--wao-weight-heading);
}
.mode-tabs button:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 1px;
}
.paste-pane,
.file-pane {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-1);
}
.field-label {
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
}
.xml-textarea {
  width: 100%;
  min-height: 196px;
  max-height: 340px;
  box-sizing: border-box;
  padding: 10px 12px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text);
  font-family: var(--wao-font-mono);
  font-size: var(--wao-font-caption);
  line-height: 1.55;
  resize: vertical;
  outline: none;
}
.xml-textarea:focus {
  border-color: var(--wao-primary);
  background: var(--wao-bg-card);
  box-shadow: var(--wao-focus-ring);
}
.visually-hidden-input {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  border: 0;
}
.drop-zone {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--wao-space-1);
  width: 100%;
  min-height: 168px;
  padding: var(--wao-space-3);
  border: 1px dashed var(--wao-line-strong);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text-2);
  font: inherit;
  cursor: pointer;
  transition: border-color 0.15s ease, background-color 0.15s ease;
}
.drop-zone:hover,
.drop-zone.dragging {
  border-color: var(--wao-text-3);
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.drop-zone:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}
.drop-zone i {
  font-size: var(--wao-font-stat);
  color: var(--wao-text-2);
}
.drop-zone strong {
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.drop-zone span {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.status-banner {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  padding: 8px 12px;
  border-radius: var(--wao-radius-control);
  font-size: var(--wao-font-help);
  border: 1px solid transparent;
}
.status-banner.neutral {
  background: var(--wao-bg-sub);
  border-color: var(--wao-line);
  color: var(--wao-text-2);
}
.status-banner.success {
  background: var(--wao-success-bg);
  border-color: var(--wao-success-line);
  color: var(--wao-success-strong);
}
.status-banner.error {
  background: var(--wao-danger-bg);
  border-color: var(--wao-danger-line);
  color: var(--wao-danger-strong);
}
.replace-hint {
  margin: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
}
.dialog-footer {
  display: flex;
  justify-content: flex-end;
  gap: var(--wao-space-1);
}
.spin {
  display: inline-block;
  animation: drawioImportSpin 0.9s linear infinite;
}
@keyframes drawioImportSpin {
  to {
    transform: rotate(360deg);
  }
}
@media (prefers-reduced-motion: reduce) {
  .spin {
    animation: none;
  }
}
</style>
