<script setup lang="ts">
import { computed, ref } from 'vue'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { materialMarkdown, type Material } from '@/utils/materials'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoField from '@/components/ui/WaoField.vue'
import { toast } from '@/composables/toast'

const props = defineProps<{ items: Material[] }>()
const emit = defineEmits<{ close: [] }>()
const data = useDataStore(),
  session = useSessionStore()
const target = ref('task'),
  title = ref(props.items[0]?.name || ''),
  filter = ref('')
const selected = ref(''),
  original = ref(''),
  busy = ref(false),
  error = ref(''),
  pendingTask = ref('')
const id = crypto.randomUUID().replace(/-/g, '').slice(0, 24)
const tasks = computed(() =>
  data.tasks
    .filter(
      (t) =>
        t.owner === session.userId &&
        t.status !== '已完成' &&
        t.title.toLowerCase().includes(filter.value.toLowerCase()),
    )
    .slice(0, 80),
)
function select(id: string) {
  selected.value = id
  original.value = data.taskById(id)?.desc || ''
  error.value = ''
}
async function submit() {
  if (busy.value || !props.items.length) return
  const owner = session.readOwner
  if (!owner) return
  const body = materialMarkdown(props.items)
  error.value = ''
  busy.value = true
  try {
    if (pendingTask.value) {
      await data.flushTask(pendingTask.value)
    } else if (target.value === 'note') {
      const created = await data.addNote(body, title.value.trim(), 'd' + id, undefined, [], {
        autoTitle: false,
        autoImage: false,
        autoPolish: false,
        autoPolishDisabled: true,
      })
      if (!created) throw new Error('创建小记失败，请重试')
    } else if (target.value === 'task') {
      pendingTask.value = 't' + id
      await data.addTask(
        {
          title: title.value.trim(),
          desc: body,
          project: '',
          owner: session.userId,
          pr: 'P2',
          due: '',
        },
        pendingTask.value,
      )
    } else {
      const t = data.taskById(selected.value)
      if (!t || t.owner !== session.userId || t.desc !== original.value)
        throw new Error('待办已变化，请重新选择后再确认')
      if (t.desc.includes(body)) throw new Error('待办已包含这份引用')
      pendingTask.value = t.id
      data.patchTask(t.id, { desc: [t.desc, body].filter(Boolean).join('\n\n') })
      await data.flushTask(t.id)
    }
    if (session.readOwner !== owner) return
    if (pendingTask.value && data.taskSaveState(pendingTask.value) !== 'saved')
      throw new Error('待办已保留草稿，尚未确认保存，请重试或到待办中处理冲突')
    toast(target.value === 'note' ? '已创建含资料引用的小记' : '已将引用加入待办')
    emit('close')
  } catch (e) {
    error.value = e instanceof Error ? e.message : '保存失败，请重试'
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <SettingsDialogShell
    title="引用到 WAO"
    width="520px"
    height="auto"
    appearance="compact"
    :close-disabled="busy"
    @close="emit('close')"
  >
    <div class="fields">
      <p>
        将写入
        {{ items.length }}
        项资料的名称和链接。打开原件需要原访问权限，请确认目标成员可以看到这些名称。
      </p>
      <p v-if="items.some(r=>r.kind==='private')">个人资料的站内引用仅你能打开。对外交付请单独创建资料包。</p>
      <WaoField label="引用到" v-slot="{ id: field }"
        ><select :id="field" v-model="target" :disabled="!!pendingTask || busy">
          <option value="task">新待办 · 个人收集箱</option>
          <option value="existing">我负责的待办</option>
          <option value="note">新小记</option>
        </select></WaoField
      >
      <template v-if="target === 'existing'">
        <WaoField label="搜索待办" v-slot="{ id: field }"
          ><input
            :id="field"
            v-model="filter"
            :disabled="busy || !!pendingTask"
            @input="select('')"
        /></WaoField>
        <WaoField label="在描述末尾追加" v-slot="{ id: field }"
          ><select
            :id="field"
            :value="selected"
            :disabled="busy || !!pendingTask"
            @change="select(($event.target as HTMLSelectElement).value)"
          >
            <option value="">请选择待办</option>
            <option v-for="t in tasks" :key="t.id" :value="t.id">{{ t.title }}</option>
          </select></WaoField
        >
      </template>
      <WaoField v-else label="标题" v-slot="{ id: field }"
        ><input :id="field" v-model="title" maxlength="180" :disabled="busy || !!pendingTask"
      /></WaoField>
      <p v-if="error" role="alert">{{ error }}</p>
    </div>
    <template #footer
      ><WaoButton :disabled="busy" @click="emit('close')">取消</WaoButton
      ><WaoButton
        variant="primary"
        :loading="busy"
        :disabled="!items.length || !(target === 'existing' ? selected : title.trim())"
        @click="submit"
        >{{ pendingTask ? '重试保存' : '确认引用' }}</WaoButton
      ></template
    >
  </SettingsDialogShell>
</template>
<style scoped>
.fields {
  padding: var(--wao-space-2);
  display: grid;
  gap: var(--wao-space-2);
  grid-template-columns: minmax(0, 1fr);
}
p {
  margin: 0;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
}
p[role='alert'] {
  color: var(--wao-danger-strong);
}
input,
select {
  width: 100%;
  min-width: 0;
  height: 40px;
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  color: var(--wao-text);
  font: inherit;
  padding: 0 var(--wao-space-1);
}
</style>
