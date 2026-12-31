<script setup lang="ts">
/**
 * 新建小记 —— 全局「新建」里最轻的一个入口。
 *
 * 小记就是「先记下来再说」：不用选知识库、不用起标题，打开就是一个空白输入框，
 * 敲完 Ctrl/⌘+Enter 就存进小记知识库。标题留空时由正文首行推导。
 */
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import { toast } from '@/composables/toast'
import type { RichDocContent } from '@/types'
import { readNoteDraft, writeNoteDraft, removeNoteDraft } from '@/utils/noteDraftStorage'
// 异步加载，理由同 TaskDrawer：ProseMirror 不进首屏包。
const MarkdownEditor = defineAsyncComponent(() => import('@/components/ui/MarkdownEditor.vue'))

const data = useDataStore()
const session = useSessionStore()
const ui = useUiStore()
const router = useRouter()

type QuickNoteDraft = { id: string; text: string; content?: RichDocContent }

/** UUID 去掉连字符后正好 32 位，符合 doc.id 列长度，也足以避免跨设备草稿碰撞。 */
function newNoteId(): string {
  return crypto.randomUUID().replace(/-/g, '')
}

const draftKey = `wao-quick-note-draft-v1:${session.currentUser.id || 'anonymous'}`
function loadDraft(): QuickNoteDraft {
  try {
    const saved = JSON.parse(readNoteDraft(draftKey) || '{}') as Partial<QuickNoteDraft>
    if (typeof saved.id === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(saved.id)
        && typeof saved.text === 'string') {
      return { id: saved.id, text: saved.text, content: saved.content }
    }
  } catch {
    /* 损坏的本地草稿直接忽略。 */
  }
  return { id: newNoteId(), text: '' }
}

const draft = loadDraft()
const noteId = ref(draft.id)
const text = ref(draft.text)
const content = ref<RichDocContent | null>(draft.content ?? null)
const draftState = ref<'idle' | 'saving' | 'saved' | 'error'>(draft.text ? 'saved' : 'idle')
const saveState = ref<'idle' | 'submitting' | 'error'>('idle')
const saveError = ref('')
const editorWrap = ref<HTMLElement | null>(null)
const quickNoteEditor = ref<{ flush?: () => void } | null>(null)
let draftTimer: ReturnType<typeof setTimeout> | null = null
let focusObserver: MutationObserver | null = null

const archiveName = computed(() => session.currentUser.id && session.currentUser.name
  ? `小记 / ${session.currentUser.name}`
  : '小记')

watch([text, content], ([value]) => {
  saveState.value = 'idle'
  saveError.value = ''
  if (draftTimer) clearTimeout(draftTimer)
  try {
    if (!value) {
      removeNoteDraft(draftKey)
      draftState.value = 'idle'
      return
    }
    draftState.value = 'saving'
    writeNoteDraft(draftKey, JSON.stringify({ id: noteId.value, text: value, content: content.value ?? undefined } satisfies QuickNoteDraft))
    draftTimer = setTimeout(() => (draftState.value = 'saved'), 180)
  } catch {
    draftState.value = 'error'
  }
}, { flush: 'sync' })

function onContentChange(value: RichDocContent) {
  content.value = value
}

function focusPrimaryInput(): boolean {
  const target = editorWrap.value?.querySelector<HTMLElement>('.tiptap, textarea, [contenteditable="true"]')
  if (!target) return false
  target.focus()
  return true
}

/** 统一键盘闭环：提交中拦截 Esc 防误关；非提交态 Esc 一键关闭，⌘/Ctrl+Enter 快捷保存。 */
function onWindowKeydown(event: KeyboardEvent) {
  if (event.isComposing) return
  if (event.key === 'Escape') {
    if (saveState.value === 'submitting') {
      event.preventDefault()
      event.stopImmediatePropagation()
      return
    }
    if (!event.defaultPrevented) {
      event.preventDefault()
      event.stopImmediatePropagation()
      requestClose()
    }
    return
  }
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && !event.defaultPrevented) {
    event.preventDefault()
    void save()
  }
}

onMounted(() => {
  void nextTick(() => {
    if (!focusPrimaryInput() && editorWrap.value) {
      focusObserver = new MutationObserver(() => {
        if (focusPrimaryInput()) {
          focusObserver?.disconnect()
          focusObserver = null
        }
      })
      focusObserver.observe(editorWrap.value, { childList: true, subtree: true })
    }
  })
  window.addEventListener('keydown', onWindowKeydown, true)
})
onBeforeUnmount(() => {
  if (draftTimer) clearTimeout(draftTimer)
  focusObserver?.disconnect()
  focusObserver = null
  window.removeEventListener('keydown', onWindowKeydown, true)
})

/** 粘贴 / 拖入的图片存进图床，再把地址回插到光标处。 */
async function onUploadImage(file: File, done: (url: string | null, name: string) => void) {
  if (file.size > data.MAX_IMAGE_BYTES) {
    toast('图片超过 10MB，已跳过', 'ri-error-warning-line')
    done(null, '')
    return
  }
  const ref = await data.uploadImage(file, '小记')
  if (!ref) toast('图片上传失败，请重试', 'ri-error-warning-line')
  done(ref?.url ?? null, ref?.name ?? file.name)
}

async function save(open = false) {
  quickNoteEditor.value?.flush?.()
  if (!text.value.trim() || saveState.value === 'submitting') return
  saveState.value = 'submitting'
  saveError.value = ''
  try {
    let submittedDraft: string | null = null
    try { submittedDraft = readNoteDraft(draftKey) } catch { /* 本机存储失败仍可提交内存中的正文。 */ }
    const id = content.value
      ? await data.addNote(text.value, '', noteId.value, content.value)
      : await data.addNote(text.value, '', noteId.value)
    if (!id) throw new Error('小记正文为空')
    const doc = data.docById(id)
    try { removeNoteDraft(draftKey, submittedDraft) } catch { /* 服务端已保存，不误报正文保存失败。 */ }
    saveState.value = 'idle'
    ui.closeModal()
    toast(`已存进「${archiveName.value}」`, 'ri-sticky-note-line')
    if (open) router.push({ path: `/kb/${doc?.kbId ?? data.notesKb().id}`, query: { doc: id } })
  } catch (cause: unknown) {
    saveState.value = 'error'
    saveError.value = cause instanceof Error && cause.message ? cause.message : '服务暂不可用'
    toast('小记没有保存到服务器，请检查网络后重试', 'ri-error-warning-line')
  }
}

/** 请求飞行中不关闭弹窗；失败或普通编辑时可放心关闭，草稿已经同步保存在浏览器。 */
function requestClose() {
  if (saveState.value !== 'submitting') ui.closeModal()
}
</script>

<template>
  <div class="mask" @click="requestClose"></div>
  <div
    class="modal"
    role="dialog"
    aria-modal="true"
    aria-labelledby="quick-note-title"
  >
    <div class="head">
      <i class="ri-sticky-note-line head-icon" aria-hidden="true"></i>
      <h2 id="quick-note-title" class="title">新建小记</h2>
      <span class="archive-tag">{{ archiveName }}</span>
      <div class="spacer"></div>
      <button
        class="close"
        type="button"
        aria-label="关闭"
        title="关闭（Esc）"
        :disabled="saveState === 'submitting'"
        @click="requestClose"
      >
        <i class="ri-close-line" aria-hidden="true"></i>
      </button>
    </div>

    <div ref="editorWrap" class="body" @keydown.ctrl.enter.prevent="save()" @keydown.meta.enter.prevent="save()">
      <MarkdownEditor
        ref="quickNoteEditor"
        v-model="text"
        :document="content?.document"
        advanced slash-commands bare hide-toolbar disable-selection-menu
        compact
        placeholder="写点什么，输入 / 插入内容"
        :min-height="180"
        :readonly="saveState === 'submitting'"
        @content-change="onContentChange"
        @upload-image="onUploadImage"
      />
    </div>

    <div class="foot">
      <span v-if="saveState === 'error'" class="save-error" role="alert" :title="saveError">
        <i class="ri-error-warning-line" aria-hidden="true"></i>未保存到服务器，草稿仍在
      </span>
      <span v-else-if="draftState === 'error'" class="save-error" role="alert">
        浏览器草稿保存失败，请保持弹窗打开并保存到服务器
      </span>
      <span v-else-if="draftState !== 'idle'" class="draft-state">
        <i :class="draftState === 'saving' ? 'ri-time-line' : 'ri-checkbox-circle-line'" aria-hidden="true"></i>
        {{ draftState === 'saving' ? '正在保存草稿' : '草稿已保存' }}
      </span>
      <span v-else class="foot-tip">⌘/Ctrl + Enter 保存</span>
      <div class="spacer"></div>
      <button type="button" class="btn-ghost" :disabled="!text.trim() || saveState === 'submitting'" @click="save(true)">保存并打开</button>
      <button type="button" class="btn-primary" :disabled="!text.trim() || saveState === 'submitting'" @click="save()">
        {{ saveState === 'submitting' ? '正在保存' : saveState === 'error' ? '重试保存' : '保存小记' }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.mask {
  position: fixed;
  inset: 0;
  background: var(--wao-mask-bg);
  z-index: var(--wao-z-modal);
}
.modal {
  position: fixed;
  top: 14vh;
  left: 0;
  right: 0;
  margin-inline: auto;
  width: min(560px, calc(100vw - 40px));
  background: var(--wao-bg-card);
  color: var(--wao-text);
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-modal);
  z-index: var(--wao-z-modal);
  box-shadow: var(--wao-shadow-modal);
  padding: 18px 20px 16px;
}
.spacer {
  flex: 1;
}
.head {
  display: flex;
  align-items: center;
  gap: 8px;
}
.head-icon {
  font-size: var(--wao-font-section);
  color: var(--wao-text-2);
}
.title {
  margin: 0;
  font-size: var(--wao-font-card-title);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
}
.archive-tag {
  min-width: 0;
  overflow: hidden;
  padding: 2px 8px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-sub);
  border: 1px solid var(--wao-line);
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.close {
  width: 28px;
  height: 28px;
  border: none;
  background: transparent;
  border-radius: var(--wao-radius-control);
  cursor: pointer;
  color: var(--wao-text-3);
  display: flex;
  align-items: center;
  justify-content: center;
}
.close:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.close:disabled {
  cursor: wait;
  opacity: 0.45;
}
.close i {
  font-size: var(--wao-font-section);
}
.body {
  margin-top: 12px;
  background: var(--wao-bg-sub);
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-nav);
  padding: 6px 8px;
}
.body:focus-within {
  border-color: var(--wao-primary);
  box-shadow: var(--wao-focus-ring);
}
.foot {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 14px;
}
.foot-tip {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.draft-state,
.save-error {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: var(--wao-font-caption);
}
.draft-state {
  color: var(--wao-text-3);
}
.draft-state i {
  color: var(--wao-success-strong);
}
.save-error {
  color: var(--wao-danger-strong);
}
.btn-ghost {
  height: 34px;
  padding: 0 12px;
  border: 1px solid var(--wao-line-control);
  background: var(--wao-bg-card);
  border-radius: var(--wao-radius-control);
  font-size: var(--wao-font-help);
  color: var(--wao-text-2);
  cursor: pointer;
}
.btn-ghost:hover:not(:disabled) {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.btn-primary {
  height: 34px;
  padding: 0 14px;
  background: var(--wao-primary);
  color: var(--wao-on-primary);
  border: none;
  border-radius: var(--wao-radius-control);
  font-size: var(--wao-font-help);
  font-weight: 500;
  cursor: pointer;
}
.btn-primary:hover:not(:disabled) {
  background: var(--wao-primary-hover);
}
.btn-ghost:disabled,
.btn-primary:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.close:focus-visible,
.btn-ghost:focus-visible,
.btn-primary:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}
</style>
