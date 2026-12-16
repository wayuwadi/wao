<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { useRouter } from 'vue-router'
import { apiCreateDoc } from '@/api/board'
import { collectDrawing } from '@/api/drawings'
import { useSessionStore } from '@/stores/session'
import { useDataStore } from '@/stores/data'
import { usePageVisibility } from '@/composables/pageVisibility'
import { directoryRows } from '@/utils/knowledgeDirectory'
import { resolvedRichContent } from '@/utils/richDoc'
import type { Doc } from '@/types'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoField from '@/components/ui/WaoField.vue'
import WaoButton from '@/components/ui/WaoButton.vue'

const props = defineProps<{
  source: { kind: 'drawing'; id: string; title: string; flush: () => Promise<number> } | { kind: 'note'; note: Doc }
}>()
const emit = defineEmits<{ close: []; saved: [doc: Doc] }>()
const router = useRouter(), data = useDataStore(), session = useSessionStore()
const visible = usePageVisibility()
const identity = () => JSON.stringify([session.account?.accountId, session.userId])
const owner = identity()
let disposed = false
onBeforeUnmount(() => { disposed = true })
const current = () => !disposed && identity() === owner
const kbId = ref(''), folderId = ref(''), saving = ref(false), error = ref('')
const title = ref(props.source.kind === 'drawing' ? props.source.title :
  props.source.note.title || resolvedRichContent(props.source.note).markdown.trim().split('\n')[0]?.slice(0, 80) || '未命名文档')
const libraries = computed(() => data.kbs.filter(kb => !kb.notes && kb.id !== 'kb-notes'))
const library = computed(() => libraries.value.find(kb => kb.id === kbId.value))
const folders = computed(() => library.value
  ? directoryRows(library.value, id => data.docById(id)?.title ?? '', {}, '').filter(node => node.kind === 'folder')
  : [])
const valid = computed(() => folders.value.some(folder => folder.id === folderId.value) && !!title.value.trim())
async function save() {
  if (saving.value || !current() || !valid.value) return
  saving.value = true
  error.value = ''
  const target = { kbId: kbId.value, folderId: folderId.value }
  try {
    const source = props.source
    let doc: Doc
    if (source.kind === 'drawing') {
      const revision = await source.flush()
      if (!current()) return
      doc = await collectDrawing(source.id, { ...target, revision })
      if (doc.drawingId !== source.id) throw new Error('草图关联未确认，请刷新后检查')
    } else {
      const note = data.docById(source.note.id)
      if (!note || note.rev !== source.note.rev || note.author !== session.userId || data.docPending(note.id)
        || data.isDocArchived(note.id) || note.bodyLoaded === false)
        throw new Error('小记已变更，请重新打开后再存入')
      doc = await apiCreateDoc({ ...target, title: title.value.trim(), blocks: note.blocks, content: resolvedRichContent(note) })
    }
    if (!current()) return
    if (!doc?.id || doc.kbId !== target.kbId || doc.folderId !== target.folderId) throw new Error('存入结果未确认，请检查知识库目录')
    const folder = data.kbById(target.kbId)?.folders.find(f => f.id === target.folderId)
    if (folder && data.applyRemoteDoc(doc)) {
      if (!folder.docs.includes(doc.id)) folder.docs.push(doc.id)
    } else {
      await data.refreshKnowledge()
      if (!current()) return
    }
    emit('saved', doc)
    emit('close')
    if (visible.value) await router.push({ path: '/knowledge', query: { kb: target.kbId, doc: doc.id, locate: '1' } })
  } catch (cause) {
    if (current()) error.value = cause instanceof Error ? cause.message : '存入失败，请检查网络后重试'
  } finally { saving.value = false }
}
</script>

<template>
  <SettingsDialogShell title="存入知识库" icon="ri-book-marked-line" width="480px" height="auto" :close-disabled="saving" @close="!saving && emit('close')">
    <div class="collect-form">
      <strong v-if="source.kind === 'drawing'">{{ title }}</strong>
      <WaoField v-else v-slot="field" label="文档名称"><input :id="field.id" v-model="title" maxlength="128" :disabled="saving" /></WaoField>
      <WaoField v-slot="field" label="知识库">
        <select :id="field.id" v-model="kbId" :disabled="saving" @change="folderId = ''">
          <option value="" disabled>请选择知识库</option>
          <option v-for="kb in libraries" :key="kb.id" :value="kb.id">{{ kb.name }}</option>
        </select>
      </WaoField>
      <WaoField v-slot="field" label="目录">
        <select :id="field.id" v-model="folderId" :disabled="saving || !library">
          <option value="" disabled>请选择目录</option>
          <option v-for="folder in folders" :key="folder.id" :value="folder.id">{{ '　'.repeat(folder.depth) }}{{ folder.title }}</option>
        </select>
      </WaoField>
      <p v-if="data.loadStates.knowledge === 'error'" role="alert">知识库加载失败 <WaoButton variant="ghost" @click="data.refreshKnowledge()">重试</WaoButton></p>
      <p v-else-if="!libraries.length && data.loadStates.knowledge === 'loaded'">请先创建知识库。</p>
      <p v-else-if="library && !folders.length">请先在目标知识库创建目录。</p>
      <p>{{ source.kind === 'drawing' ? '草图和知识库会打开同一张画板，修改和历史版本两边共享。' : '将已保存的正文复制为独立文档，原小记保留。' }}存入后，访问权限跟随目标知识库。</p>
      <p v-if="error" role="alert">{{ error }}</p>
    </div>
    <template #footer>
      <WaoButton :disabled="saving" @click="emit('close')">取消</WaoButton>
      <WaoButton variant="primary" :loading="saving" :disabled="!valid" @click="save">存入并查看</WaoButton>
    </template>
  </SettingsDialogShell>
</template>

<style scoped>
.collect-form { display:grid; gap:var(--wao-space-2); padding:var(--wao-space-3); overflow-wrap:anywhere; }
.collect-form p { margin:0; color:var(--wao-text-3); font-size:var(--wao-font-help); }
.collect-form [role=alert] { color:var(--wao-danger-strong); }
.collect-form select, .collect-form input { min-width:0; width:100%; }
</style>
