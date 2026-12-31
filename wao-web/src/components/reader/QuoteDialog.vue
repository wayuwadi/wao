<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { toast } from '@/composables/toast'
import { quoteText, type Selection, type Source } from './fileText'

const props = defineProps<{ name: string; range: Selection; source?: Source }>()
const emit = defineEmits<{ close: [] }>()
const data = useDataStore()
const session = useSessionStore()
const owner = session.readOwner
const targets = ['小记', '待办', '知识库']
const target = ref('小记')
const title = ref((props.name + ' · L' + props.range.start).slice(0, 100))
const comment = ref('')
const folders = computed(() =>
  data.kbs
    .filter((k) => !k.notes)
    .flatMap((k) =>
      k.folders.map((f) => ({
        kbId: k.id,
        id: f.id,
        label: k.name + ' / ' + f.name,
      })),
    ),
)
const folder = ref(folders.value[0])
const busy = ref(false),
  error = ref('')
const canSubmit = computed(
  () => !!owner && !!title.value.trim() && (target.value !== '知识库' || !!folder.value),
)
const noteId =
  'd' +
  Array.from(crypto.getRandomValues(new Uint8Array(14)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('')
const taskId = ref('')
watch(
  () => session.readOwner,
  () => emit('close'),
)
function onKeydown(event: KeyboardEvent) {
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
    if (busy.value || !canSubmit.value) return
    event.preventDefault()
    void submit()
  }
}
onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
async function submit() {
  if (busy.value || !owner || owner !== session.readOwner) return
  busy.value = true
  error.value = ''
  try {
    const source = props.source
    const token = source?.local
      ? await window.waoLocalFile!<string>({ op: 'bookmark', id: source.local })
      : ''
    if (session.readOwner !== owner) return
    const url =
      token || source?.asset
        ? '#wao-file=' +
          (token ? 'local.' + token : 'asset.' + source?.asset) +
          '.' +
          props.range.start +
          '.' +
          props.range.end +
          '.' +
          (source?.version ?? '')
        : ''
    const text =
      (comment.value.trim() ? comment.value.trim() + '\n\n' : '') +
      quoteText(props.name, props.range, url)
    const name = title.value.trim()
    if (target.value === '小记') {
      if (
        !(await data.addNote(text, name, noteId, undefined, undefined, {
          autoPolishDisabled: true,
        }))
      )
        throw Error('小记保存失败')
    } else if (target.value === '待办') {
      if (taskId.value) await data.flushTask(taskId.value)
      else {
        const result = await data.addTask({
          title: name,
          project: '',
          owner: session.userId,
          pr: 'P2',
          due: '',
          desc: text,
        })
        taskId.value = result.task.id
      }
      if (data.taskSaveState(taskId.value) !== 'saved')
        throw Error('待办已保留在本机，暂未确认保存，请重试')
    } else {
      const f = folder.value
      if (!f || !(await data.addDoc(f.kbId, f.id, undefined, 'document', { title: name, text })))
        throw Error('文档创建失败，请检查目录写入权限后重试')
    }
    if (owner === session.readOwner) {
      toast('已保存到' + target.value, 'ri-check-line')
      emit('close')
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <SettingsDialogShell
    title="引用选区"
    icon="ri-double-quotes-l"
    width="560px"
    height="min(600px,90dvh)"
    appearance="compact"
    :close-disabled="busy"
    @close="emit('close')"
  >
    <fieldset class="quote-fields" :disabled="busy || !!taskId">
      <div class="quote-meta">{{ name }} · L{{ range.start }}–{{ range.end }}</div>
      <pre class="quote-excerpt">{{ range.text }}</pre>
      <label
        >保存到<select v-model="target">
          <option v-for="item in targets" :key="item">{{ item }}</option>
        </select></label
      >
      <label v-if="target === '知识库'"
        >文档目录<select v-model="folder">
          <option v-for="f in folders" :key="f.kbId + f.id" :value="f">{{ f.label }}</option>
        </select></label
      >
      <span v-if="target === '知识库' && !folders.length" class="quote-hint">请先在知识库创建目录。</span>
      <label>标题<input v-model="title" maxlength="100" /></label>
      <label>补充说明<textarea v-model="comment" rows="2" placeholder="写下想法或下一步…" /></label>
      <span v-if="!owner" class="quote-hint">请先登录工作区。</span>
      <span v-if="error" role="alert">{{ error }}</span>
    </fieldset>
    <template #footer>
      <div class="quote-actions">
        <WaoButton :disabled="busy" @click="emit('close')">取消</WaoButton>
        <WaoButton
          variant="primary"
          :loading="busy"
          :disabled="!canSubmit"
          @click="submit"
          >{{ taskId ? '重试' : '保存到' + target }}</WaoButton
        >
      </div>
    </template>
  </SettingsDialogShell>
</template>
<style scoped>
.quote-fields {
  margin: 0;
  border: 0;
  padding: var(--wao-space-2) var(--wao-space-3) var(--wao-space-3);
  overflow: auto;
  display: grid;
  gap: var(--wao-space-2);
  min-width: 0;
  grid-template-columns: minmax(0, 1fr);
  overflow-wrap: anywhere;
}
.quote-meta {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-2);
  font-family: var(--wao-font-mono);
}
.quote-fields label {
  display: grid;
  gap: var(--wao-space-1);
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
  font-weight: var(--wao-weight-heading);
}
.quote-fields :is(input, textarea, select, pre) {
  color: var(--wao-text);
  background: var(--wao-bg-sub);
  min-width: 0;
  width: 100%;
  box-sizing: border-box;
  border: 1px solid var(--wao-line-control);
  padding: var(--wao-space-1) var(--wao-space-2);
  border-radius: var(--wao-radius-control);
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-body);
}
.quote-fields :is(input, textarea, select):focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 1px;
}
.quote-excerpt {
  max-height: 8em;
  margin: 0;
  overflow: auto;
  user-select: text;
  border-left: 3px solid var(--wao-primary);
  font-family: var(--wao-font-mono);
  font-size: var(--wao-font-help);
  line-height: var(--wao-line-body);
}
.quote-hint {
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
}
.quote-fields [role='alert'] {
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-help);
}
.quote-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--wao-space-1);
}
</style>
