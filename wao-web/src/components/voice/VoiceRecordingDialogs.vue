<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoField from '@/components/ui/WaoField.vue'
import type { KnowledgeBase } from '@/types'
import {
  MAX_VOICE_PREF_CHARS,
  MAX_VOICE_TEMPLATES,
  parseWetypeJsonImport,
  validateTemplatesPayload,
  type VoiceAnalysisTemplate,
} from '@/utils/voiceRecordingContent'
import type { CreateVoiceRecordingPayload, VoiceRecordingFolder } from '@/api/voiceRecordings'

const props = defineProps<{
  importOpen: boolean
  archiveOpen: boolean
  templatesOpen: boolean
  folders: VoiceRecordingFolder[]
  editableKbs: KnowledgeBase[]
  defaultArchiveTitle: string
  hasAnalysis: boolean
  customTemplates: VoiceAnalysisTemplate[]
  submittingImport: boolean
  submittingArchive: boolean
  submittingTemplates: boolean
  importError: string
  archiveError: string
  templatesError: string
}>()

const emit = defineEmits<{
  closeImport: []
  closeArchive: []
  closeTemplates: []
  submitImport: [payload: CreateVoiceRecordingPayload]
  submitArchive: [payload: { kbId: string; folderId: string; mode: 'editable' | 'analysis'; title: string }]
  submitTemplates: [templates: VoiceAnalysisTemplate[]]
}>()

// -------- 1. Manual Paste / Import WeType JSON --------
const importMode = ref<'paste' | 'json'>('paste')
const importTitle = ref('')
const importTranscript = ref('')
const importFolderId = ref('')
const importJsonText = ref('')
const localImportError = ref('')

watch(
  () => props.importOpen,
  (open) => {
    if (!open) return
    importMode.value = 'paste'
    importTitle.value = ''
    importTranscript.value = ''
    importFolderId.value = ''
    importJsonText.value = ''
    localImportError.value = ''
  },
)

function onPickJsonFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  const reader = new FileReader()
  reader.onload = () => {
    importJsonText.value = String(reader.result ?? '')
    localImportError.value = ''
  }
  reader.readAsText(file, 'utf-8')
}

function handleImportSubmit() {
  localImportError.value = ''
  if (importMode.value === 'json') {
    try {
      const parsed = parseWetypeJsonImport(importJsonText.value)
      emit('submitImport', {
        title: parsed.title,
        transcriptText: parsed.transcriptText,
        rawHtml: parsed.rawHtml,
        shareToken: parsed.shareToken,
        externalVoiceId: parsed.externalVoiceId ?? undefined,
        externalVersion: parsed.externalVersion,
        recordedAt: parsed.recordedAt,
        durationMs: parsed.durationMs,
        source: 'wetype_json',
        folderId: importFolderId.value || null,
      })
    } catch (err) {
      localImportError.value = err instanceof Error ? err.message : 'JSON 解析失败'
    }
    return
  }

  const transcript = importTranscript.value.trim()
  if (!transcript) {
    localImportError.value = '请粘贴转写原文'
    return
  }
  const title = importTitle.value.trim() || transcript.slice(0, 28)
  emit('submitImport', {
    title,
    transcriptText: transcript,
    source: 'manual_web',
    folderId: importFolderId.value || null,
    recordedAt: Date.now(),
    durationMs: 0,
  })
}

// -------- 2. Archive to Knowledge Base --------
const archiveKbId = ref('')
const archiveFolderId = ref('')
const archiveMode = ref<'editable' | 'analysis'>('editable')
const archiveTitle = ref('')

const selectedKb = computed(() => props.editableKbs.find((kb) => kb.id === archiveKbId.value) ?? null)
const selectedKbFolders = computed(() => selectedKb.value?.folders ?? [])

watch(
  () => props.archiveOpen,
  (open) => {
    if (!open) return
    archiveTitle.value = props.defaultArchiveTitle
    archiveMode.value = props.hasAnalysis ? 'analysis' : 'editable'
    const firstKb = props.editableKbs[0]
    archiveKbId.value = firstKb?.id ?? ''
    archiveFolderId.value = firstKb?.folders?.[0]?.id ?? ''
  },
)

watch(archiveKbId, (kbId) => {
  const kb = props.editableKbs.find((item) => item.id === kbId)
  archiveFolderId.value = kb?.folders?.[0]?.id ?? ''
})

function handleArchiveSubmit() {
  if (!archiveKbId.value) return
  emit('submitArchive', {
    kbId: archiveKbId.value,
    folderId: archiveFolderId.value,
    mode: archiveMode.value,
    title: archiveTitle.value.trim() || props.defaultArchiveTitle,
  })
}

// -------- 3. Custom Prompt Templates Manager --------
const editingTemplates = ref<VoiceAnalysisTemplate[]>([])
const localTemplateError = ref('')

watch(
  () => props.templatesOpen,
  (open) => {
    if (!open) return
    editingTemplates.value = props.customTemplates.map((t) => ({ ...t }))
    localTemplateError.value = ''
  },
)

const serializedLength = computed(() =>
  JSON.stringify(
    editingTemplates.value.map((t) => ({
      id: t.id.trim(),
      name: t.name.trim(),
      prompt: t.prompt.trim(),
    })),
  ).length,
)

function addTemplateRow() {
  if (editingTemplates.value.length >= MAX_VOICE_TEMPLATES) {
    localTemplateError.value = `最多保存 ${MAX_VOICE_TEMPLATES} 套自定义模板`
    return
  }
  editingTemplates.value.push({
    id: `tpl-${Date.now()}`,
    name: '',
    prompt: '',
  })
  localTemplateError.value = ''
}

function removeTemplateRow(idx: number) {
  editingTemplates.value.splice(idx, 1)
  localTemplateError.value = ''
}

function handleTemplatesSubmit() {
  localTemplateError.value = ''
  const check = validateTemplatesPayload(editingTemplates.value)
  if (!check.ok) {
    localTemplateError.value = check.error
    return
  }
  emit(
    'submitTemplates',
    editingTemplates.value.map((t) => ({
      id: t.id.trim(),
      name: t.name.trim(),
      prompt: t.prompt.trim(),
    })),
  )
}
</script>

<template>
  <!-- 1. Manual Create / Import JSON Dialog -->
  <SettingsDialogShell
    v-if="importOpen"
    title="新建 / 导入录音纪要"
    description="支持粘贴转写原文，或导入本机微信输入法导出的单个 JSON 文件（仅本人私密可见）。"
    width="640px"
    height="auto"
    :close-disabled="submittingImport"
    @close="emit('closeImport')"
  >
    <form class="dialog-body" @submit.prevent="handleImportSubmit">
      <div class="mode-switch" role="tablist" aria-label="导入方式">
        <button
          type="button"
          role="tab"
          class="mode-btn"
          :class="{ active: importMode === 'paste' }"
          :aria-selected="importMode === 'paste'"
          @click="importMode = 'paste'"
        >
          粘贴转写原文
        </button>
        <button
          type="button"
          role="tab"
          class="mode-btn"
          :class="{ active: importMode === 'json' }"
          :aria-selected="importMode === 'json'"
          @click="importMode = 'json'"
        >
          导入微信输入法 JSON
        </button>
      </div>

      <template v-if="importMode === 'paste'">
        <WaoField label="纪要标题" v-slot="field">
          <input
            :id="field.id"
            v-model="importTitle"
            class="field-input"
            type="text"
            placeholder="留空则自动截取原文前 28 字"
            maxlength="255"
            :disabled="submittingImport"
          />
        </WaoField>
        <WaoField label="转写原文" required v-slot="field">
          <textarea
            :id="field.id"
            v-model="importTranscript"
            class="field-textarea"
            rows="7"
            placeholder="粘贴会议或口述转写文本…"
            :disabled="submittingImport"
          />
        </WaoField>
      </template>

      <template v-else>
        <WaoField label="选择本地 JSON 文件（可选）" v-slot="field">
          <input
            :id="field.id"
            type="file"
            accept=".json,application/json"
            class="field-file"
            :disabled="submittingImport"
            @change="onPickJsonFile"
          />
        </WaoField>
        <WaoField label="或粘贴 WeType JSON 内容" required v-slot="field">
          <textarea
            :id="field.id"
            v-model="importJsonText"
            class="field-textarea field-mono"
            rows="7"
            placeholder='{"voiceID":"...","version":1,"asrText":"...","html":"..."}'
            :disabled="submittingImport"
          />
        </WaoField>
      </template>

      <WaoField label="归属文件夹" v-slot="field">
        <select :id="field.id" v-model="importFolderId" class="field-input" :disabled="submittingImport">
          <option value="">未分类</option>
          <option v-for="f in folders" :key="f.id" :value="f.id">{{ f.name }}</option>
        </select>
      </WaoField>

      <p v-if="localImportError || importError" class="dialog-error" role="alert">
        {{ localImportError || importError }}
      </p>

      <div class="dialog-footer">
        <WaoButton variant="secondary" :disabled="submittingImport" @click="emit('closeImport')">
          取消
        </WaoButton>
        <WaoButton type="submit" variant="primary" :loading="submittingImport">
          {{ submittingImport ? '导入中…' : '保存纪要' }}
        </WaoButton>
      </div>
    </form>
  </SettingsDialogShell>

  <!-- 2. Archive to Knowledge Base Dialog -->
  <SettingsDialogShell
    v-if="archiveOpen"
    title="归档到知识库"
    description="将本条私密录音纪要保存为正式知识库文档，并保留指向原录音的双向来源链接。"
    width="560px"
    height="auto"
    :close-disabled="submittingArchive"
    @close="emit('closeArchive')"
  >
    <form class="dialog-body" @submit.prevent="handleArchiveSubmit">
      <WaoField label="目标知识库" required v-slot="field">
        <select :id="field.id" v-model="archiveKbId" class="field-input" :disabled="submittingArchive">
          <option v-if="!editableKbs.length" value="">暂无可写入的知识库</option>
          <option v-for="kb in editableKbs" :key="kb.id" :value="kb.id">{{ kb.name }}</option>
        </select>
      </WaoField>

      <WaoField v-if="selectedKbFolders.length" label="目标目录" v-slot="field">
        <select :id="field.id" v-model="archiveFolderId" class="field-input" :disabled="submittingArchive">
          <option v-for="folder in selectedKbFolders" :key="folder.id" :value="folder.id">
            {{ folder.name }}
          </option>
        </select>
      </WaoField>

      <WaoField label="归档内容来源" v-slot="field">
        <select :id="field.id" v-model="archiveMode" class="field-input" :disabled="submittingArchive">
          <option value="editable">可编辑文档（Markdown 正文）</option>
          <option value="analysis" :disabled="!hasAnalysis">
            WAO 定制分析（结构化卡片转 Markdown）
          </option>
        </select>
      </WaoField>

      <WaoField label="文档标题" required v-slot="field">
        <input
          :id="field.id"
          v-model="archiveTitle"
          class="field-input"
          type="text"
          maxlength="255"
          :disabled="submittingArchive"
        />
      </WaoField>

      <p v-if="archiveError" class="dialog-error" role="alert">{{ archiveError }}</p>

      <div class="dialog-footer">
        <WaoButton variant="secondary" :disabled="submittingArchive" @click="emit('closeArchive')">
          取消
        </WaoButton>
        <WaoButton
          type="submit"
          variant="primary"
          :loading="submittingArchive"
          :disabled="!archiveKbId"
        >
          {{ submittingArchive ? '归档中…' : '确认归档' }}
        </WaoButton>
      </div>
    </form>
  </SettingsDialogShell>

  <!-- 3. Custom Prompt Templates Manager Dialog -->
  <SettingsDialogShell
    v-if="templatesOpen"
    title="管理 WAO 定制分析模板"
    :description="`内置 3 套模板始终可用；最多可额外保存 ${MAX_VOICE_TEMPLATES} 套个人自定义模板（总长度不超过 ${MAX_VOICE_PREF_CHARS} 字符）。`"
    width="680px"
    height="auto"
    :close-disabled="submittingTemplates"
    @close="emit('closeTemplates')"
  >
    <form class="dialog-body" @submit.prevent="handleTemplatesSubmit">
      <div class="tpl-meta-row">
        <span class="tpl-counter">
          已建 {{ editingTemplates.length }} / {{ MAX_VOICE_TEMPLATES }} 套 · 字符 {{ serializedLength }} / {{ MAX_VOICE_PREF_CHARS }}
        </span>
        <WaoButton
          variant="secondary"
          size="small"
          :disabled="submittingTemplates || editingTemplates.length >= MAX_VOICE_TEMPLATES"
          @click="addTemplateRow"
        >
          <i class="ri-add-line" aria-hidden="true" />新增模板
        </WaoButton>
      </div>

      <div v-if="!editingTemplates.length" class="tpl-empty">
        暂无自定义模板。点击右上角「新增模板」创建个人高频分析视角。
      </div>

      <div v-else class="tpl-list">
        <div v-for="(tpl, idx) in editingTemplates" :key="tpl.id" class="tpl-item">
          <div class="tpl-item-head">
            <input
              v-model="tpl.name"
              class="field-input"
              type="text"
              placeholder="模板名称（如：产品周会决策卡）"
              maxlength="40"
              :aria-label="`自定义模板 ${idx + 1} 名称`"
              :disabled="submittingTemplates"
            />
            <WaoButton
              variant="danger"
              size="small"
              :disabled="submittingTemplates"
              @click="removeTemplateRow(idx)"
            >
              删除
            </WaoButton>
          </div>
          <textarea
            v-model="tpl.prompt"
            class="field-textarea"
            rows="3"
            placeholder="描述你希望 AI 重点提炼的角度、模块（要点/步骤/分工/指标/行动项）与语气…"
            :aria-label="`自定义模板 ${idx + 1} 提示词`"
            :disabled="submittingTemplates"
          />
        </div>
      </div>

      <p v-if="localTemplateError || templatesError" class="dialog-error" role="alert">
        {{ localTemplateError || templatesError }}
      </p>

      <div class="dialog-footer">
        <WaoButton variant="secondary" :disabled="submittingTemplates" @click="emit('closeTemplates')">
          取消
        </WaoButton>
        <WaoButton type="submit" variant="primary" :loading="submittingTemplates">
          {{ submittingTemplates ? '保存中…' : '保存模板' }}
        </WaoButton>
      </div>
    </form>
  </SettingsDialogShell>
</template>

<style scoped>
.dialog-body {
  padding: var(--wao-space-3);
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-2);
}

.mode-switch {
  display: inline-flex;
  align-self: flex-start;
  gap: 4px;
  padding: 3px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-segment-track);
}

.mode-btn {
  padding: 6px 12px;
  border: 0;
  border-radius: var(--wao-radius-control-inner);
  background: transparent;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
  cursor: pointer;
}

.mode-btn.active {
  background: var(--wao-segment-active);
  color: var(--wao-primary-text);
}

.field-input,
.field-textarea {
  width: 100%;
  padding: 8px 10px;
  border-radius: var(--wao-radius-control);
  border: 1px solid var(--wao-line-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font-family: inherit;
  font-size: var(--wao-font-body);
  line-height: 1.5;
}

.field-input:focus-visible,
.field-textarea:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 1px;
}

.field-textarea {
  resize: vertical;
}

.field-mono {
  font-family: var(--wao-font-mono);
  font-size: var(--wao-font-help);
}

.field-file {
  font-size: var(--wao-font-help);
  color: var(--wao-text-2);
}

.dialog-error {
  margin: 0;
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-help);
}

.dialog-footer {
  display: flex;
  justify-content: flex-end;
  gap: var(--wao-space-1);
  padding-top: var(--wao-space-1);
}

.tpl-meta-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
}

.tpl-counter {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  font-variant-numeric: tabular-nums;
}

.tpl-empty {
  padding: var(--wao-space-3);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  border: 1px solid var(--wao-line);
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
  text-align: center;
}

.tpl-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-height: 360px;
  overflow-y: auto;
}

.tpl-item {
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-1);
  padding: 12px;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  border: 1px solid var(--wao-line);
}

.tpl-item-head {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
}
</style>
