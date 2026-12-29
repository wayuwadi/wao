<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoField from '@/components/ui/WaoField.vue'
import type { KnowledgeBase } from '@/types'

const props = defineProps<{
  archiveOpen: boolean
  editableKbs: KnowledgeBase[]
  defaultArchiveTitle: string
  submittingArchive: boolean
  archiveError: string
}>()

const emit = defineEmits<{
  closeArchive: []
  submitArchive: [payload: { kbId: string; folderId: string; mode: 'editable'; title: string }]
}>()

const archiveKbId = ref('')
const archiveFolderId = ref('')
const archiveTitle = ref('')

const selectedKb = computed(() => props.editableKbs.find((kb) => kb.id === archiveKbId.value) ?? null)
const selectedKbFolders = computed(() => selectedKb.value?.folders ?? [])

watch(
  () => props.archiveOpen,
  (open) => {
    if (!open) return
    archiveTitle.value = props.defaultArchiveTitle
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
    mode: 'editable',
    title: archiveTitle.value.trim() || props.defaultArchiveTitle,
  })
}
</script>

<template>
  <SettingsDialogShell
    v-if="archiveOpen"
    title="归档到知识库"
    description="将本条私密录音纪要保存为正式知识库文档，并保留指向原录音的来源链接。"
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
</template>

<style scoped>
.dialog-body {
  padding: var(--wao-space-3);
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-2);
}

.field-input {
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

.field-input:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 1px;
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
</style>
