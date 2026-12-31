<script setup lang="ts">
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { apiUploadImage } from '@/api/board'
import * as im from '@/api/conversations'
import WaoPopover from '@/components/ui/WaoPopover.vue'
import { toast } from '@/composables/toast'
import { useDataStore } from '@/stores/data'

const props = defineProps<{
  anchor: HTMLElement
  roomId: string
  peerName: string
  previewUrl: string
  blob: Blob
  fileName: string
  capturedAt: number
}>()

const emit = defineEmits<{
  close: []
  sent: [target: 'chat' | 'note']
}>()

const router = useRouter()
const data = useDataStore()
const noteInput = ref('')
const busyTarget = ref<'' | 'chat' | 'note'>('')
const errorText = ref('')

function createNonce(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID()
    }
  } catch {
    /* fallback */
  }
  return `cap-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

function formatNoteTitle(ts: number): string {
  const date = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `看屏截帧 · ${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function buildCaptureFile(): File {
  return new File([props.blob], props.fileName, { type: 'image/png' })
}

async function sendToChat() {
  if (busyTarget.value) return
  busyTarget.value = 'chat'
  errorText.value = ''
  try {
    const file = buildCaptureFile()
    await im.send(
      props.roomId,
      {
        nonce: createNonce(),
        body: noteInput.value.trim(),
      },
      file,
    )
    toast(`已发送截帧到与${props.peerName}的私聊`, 'ri-image-line')
    emit('sent', 'chat')
    emit('close')
  } catch (err) {
    errorText.value = err instanceof Error && err.message ? err.message : '发送失败，请重试'
    toast('发送截帧到私聊失败，请重试', 'ri-error-warning-line')
  } finally {
    busyTarget.value = ''
  }
}

async function saveAsNote() {
  if (busyTarget.value) return
  busyTarget.value = 'note'
  errorText.value = ''
  try {
    const file = buildCaptureFile()
    const uploaded = await apiUploadImage(file, '看屏截帧')
    const title = formatNoteTitle(props.capturedAt)
    const caption = noteInput.value.trim()
    const lines = [caption, `![${title}](${uploaded.url})`].filter(Boolean)
    const noteId = await data.addNote(lines.join('\n\n'), title, undefined, undefined, ['看屏截帧'])
    if (!noteId) {
      throw new Error('保存小记失败，请重试')
    }
    toast(`已存为小记「${title}」`, 'ri-sticky-note-line', {
      duration: 5000,
      action: {
        label: '去查看',
        run: () => {
          void router.push({ path: '/notes', query: { note: noteId } })
        },
      },
    })
    emit('sent', 'note')
    emit('close')
  } catch (err) {
    errorText.value = err instanceof Error && err.message ? err.message : '保存小记失败，请重试'
    toast('存为小记附图失败，请重试', 'ri-error-warning-line')
  } finally {
    busyTarget.value = ''
  }
}
</script>

<template>
  <Teleport to="body">
    <div
      class="dm-capture-backdrop"
      aria-hidden="true"
      data-testid="dm-capture-backdrop"
      @click="emit('close')"
    />
  </Teleport>
  <WaoPopover :anchor="anchor" width="332px" class="dm-capture-popover" @close="emit('close')">
    <div
      class="dm-capture dm-ui"
      role="dialog"
      aria-label="截帧确认"
      data-testid="dm-capture-popover"
    >
      <div class="dm-capture-head">
        <div class="dm-capture-title-wrap">
          <strong class="dm-capture-title">截帧已就绪</strong>
          <span class="dm-capture-file" :title="fileName">{{ fileName }}</span>
        </div>
        <button
          type="button"
          class="dm-ctl is-icon"
          aria-label="关闭截帧浮卡"
          title="关闭"
          data-testid="dm-capture-close"
          @click="emit('close')"
        >
          <i class="ri-close-line" aria-hidden="true" />
        </button>
      </div>

      <div class="dm-capture-preview">
        <img
          :src="previewUrl"
          alt="共享屏幕截帧预览"
          class="dm-capture-img"
          data-testid="dm-capture-preview-img"
        />
      </div>

      <label class="dm-capture-field">
        <span class="dm-sr-only">可选备注</span>
        <input
          v-model="noteInput"
          type="text"
          maxlength="140"
          class="dm-capture-input"
          placeholder="添加 1 行可选备注（如：这里接口超时）…"
          :disabled="!!busyTarget"
          data-testid="dm-capture-note-input"
        />
      </label>

      <p v-if="errorText" class="dm-capture-error" role="alert" data-testid="dm-capture-error">
        <i class="ri-error-warning-line" aria-hidden="true" />
        <span>{{ errorText }}</span>
      </p>

      <div class="dm-capture-actions">
        <button
          type="button"
          class="dm-ctl dm-capture-btn-primary"
          :disabled="!!busyTarget"
          data-testid="dm-capture-send-chat"
          @click="sendToChat"
        >
          <i
            :class="busyTarget === 'chat' ? 'ri-loader-4-line' : 'ri-send-plane-2-line'"
            aria-hidden="true"
          />
          <span>{{ busyTarget === 'chat' ? '发送中…' : '发到当前私聊' }}</span>
        </button>
        <button
          type="button"
          class="dm-ctl dm-capture-btn-secondary"
          :disabled="!!busyTarget"
          data-testid="dm-capture-save-note"
          @click="saveAsNote"
        >
          <i
            :class="busyTarget === 'note' ? 'ri-loader-4-line' : 'ri-sticky-note-add-line'"
            aria-hidden="true"
          />
          <span>{{ busyTarget === 'note' ? '保存中…' : '存为小记附图' }}</span>
        </button>
      </div>
    </div>
  </WaoPopover>
</template>

<style scoped>
.dm-capture-backdrop {
  position: fixed;
  inset: 0;
  z-index: 3290;
  background: color-mix(in srgb, var(--wao-dm-immersive-bg) 22%, transparent);
}

.dm-capture {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 6px 8px;
  color: var(--wao-text);
}

.dm-capture-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}

.dm-capture-title-wrap {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.dm-capture-title {
  color: var(--wao-text);
  font-size: var(--wao-font-body);
  font-weight: 600;
  line-height: 1.3;
}

.dm-capture-file {
  overflow: hidden;
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dm-capture-preview {
  overflow: hidden;
  aspect-ratio: 16 / 9;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
}

.dm-capture-img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
}

.dm-capture-field {
  display: block;
  width: 100%;
}

.dm-capture-input {
  box-sizing: border-box;
  width: 100%;
  min-height: 32px;
  padding: 5px 10px;
  border: 1px solid var(--wao-line-strong);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text);
  font-family: inherit;
  font-size: var(--wao-font-help);
  line-height: 1.4;
}

.dm-capture-input::placeholder {
  color: var(--wao-text-3);
}

.dm-capture-input:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 1px;
  border-color: var(--wao-primary);
}

.dm-capture-error {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  padding: 6px 8px;
  border: 1px solid var(--wao-danger-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-caption);
}

.dm-capture-actions {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.dm-capture.dm-ui .dm-capture-actions > button.dm-ctl.dm-capture-btn-primary[type='button'] {
  min-height: 32px;
  border-color: var(--wao-primary);
  background: var(--wao-primary);
  color: var(--wao-on-primary);
  font-weight: 600;
}

.dm-capture.dm-ui .dm-capture-actions > button.dm-ctl.dm-capture-btn-primary[type='button']:not(:disabled):hover {
  border-color: var(--wao-primary-hover);
  background: var(--wao-primary-hover);
  color: var(--wao-on-primary);
}

.dm-capture.dm-ui .dm-capture-actions > button.dm-ctl.dm-capture-btn-secondary[type='button'] {
  min-height: 32px;
  border-color: var(--wao-line-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font-weight: 500;
}

.dm-capture.dm-ui .dm-capture-actions > button.dm-ctl.dm-capture-btn-secondary[type='button']:not(:disabled):hover {
  border-color: var(--wao-line-strong);
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
</style>
