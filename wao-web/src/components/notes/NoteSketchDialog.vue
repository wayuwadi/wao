<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref } from 'vue'
import DrawingCanvas from '@/components/drawings/DrawingCanvas.vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import { apiUploadImage } from '@/api/board'
import { createDrawing, saveDrawing } from '@/api/drawings'
import { sameDrawingContent } from '@/utils/drawingScene'
import { renderDrawingImage } from '@/utils/drawingImageExport'
import { useSessionStore } from '@/stores/session'
import { hasSketchInk, type NoteSketchDraft } from '@/utils/noteSketch'

const props = defineProps<{ draft: NoteSketchDraft; storageError: boolean; insertionError: string }>()
const emit = defineEmits<{ change: [draft: NoteSketchDraft]; close: []; insert: [attrs: { id: string; title: string; url: string; snapshot: string }] }>()
const session = useSessionStore()
const owner = session.currentUser.id
const account = session.account?.accountId
let mounted = true
onBeforeUnmount(() => { mounted = false })
const current = () => mounted && owner === session.currentUser.id && account === session.account?.accountId
const busy = ref(false)
const error = ref('')
const conflict = ref(false)
const hasInk = computed(() => hasSketchInk(props.draft.scene))
function change(scene: string) {
  if (busy.value || !current()) return
  const draft = props.draft
  emit('change', { ...draft, scene, initialScene: draft.initialScene ?? (draft.attempted ? draft.scene : undefined) })
}
function keepSeparateCopy() {
  conflict.value = false
  error.value = ''
  emit('change', { ...props.draft, initialScene: undefined, baseRevision: undefined, attempted: false, requestId: crypto.randomUUID().replace(/-/g, '') })
}
async function finish() {
  if (!hasInk.value || busy.value || !current()) return
  busy.value = true
  error.value = ''
  try {
    const { scene, requestId } = props.draft
    const initialScene = props.draft.initialScene || scene
    emit('change', { ...props.draft, attempted: true })
    await nextTick()
    if (!current()) return
    const drawing = await createDrawing('小记草图', undefined, { requestId, sceneJson: initialScene })
    if (!current()) return
    let revision = drawing.revision
    if (!sameDrawingContent(scene, drawing.sceneJson)) {
      if (props.draft.baseRevision !== revision && !sameDrawingContent(initialScene, drawing.sceneJson)) {
        conflict.value = true
        throw new Error('这张草图已在其他窗口修改。可将本机版本作为另一张草图保留。')
      }
      revision = (await saveDrawing(drawing.id, scene, revision)).revision
    }
    if (!current()) return
    emit('change', { ...props.draft, baseRevision: revision })
    const blob = await renderDrawingImage(scene, 'png', 1440)
    if (!current()) return
    const image = await apiUploadImage(new File([blob], '小记草图.png', { type: 'image/png' }), '小记画板快照')
    if (current()) emit('insert', { id: drawing.id, title: drawing.title, url: '/drawings?drawing=' + encodeURIComponent(drawing.id), snapshot: image.url })
  } catch (cause) {
    if (current()) error.value = cause instanceof Error ? cause.message : '画板保存失败，请重试'
  } finally { busy.value = false }
}
</script>

<template>
  <SettingsDialogShell title="画一下" icon="ri-pencil-line" width="1280px" height="calc(100dvh - 48px)" :close-disabled="busy" @close="emit('close')">
    <div class="note-sketch-canvas" :inert="busy"><DrawingCanvas :scene-json="draft.scene" :scene-key="draft.requestId" name="小记草图" snap-mode="off" start-with-pen @change="change" @save="finish" /></div>
    <template #footer><div class="sketch-actions">
      <span v-if="error || storageError || insertionError" role="alert">{{ error || insertionError || '本机草稿保存失败，请保持窗口打开并放入小记。' }}</span>
      <span v-else-if="hasInk" role="status">{{ busy ? '正在放入小记…' : '笔画已暂存于本机' }}</span>
      <WaoButton v-if="conflict" @click="keepSeparateCopy">保留独立副本</WaoButton>
      <WaoButton variant="primary" :disabled="!hasInk || busy" :loading="busy" @click="finish">放入小记</WaoButton>
    </div></template>
  </SettingsDialogShell>
</template>

<style scoped>
.sketch-actions { display:flex; align-items:center; justify-content:flex-end; flex-wrap:wrap; gap:var(--wao-space-1); }
.sketch-actions span { margin-right:auto; }
.note-sketch-canvas { height:100%; min-height: min(55dvh, 400px); }
</style>
