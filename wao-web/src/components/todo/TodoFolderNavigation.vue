<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { TODO_VIEWS } from '@/utils/todoViewSettings'
import type { Project } from '@/types'
import type { ContextAction } from '@/types/contextAction'
import { useTaskOrganizationPreference } from '@/composables/taskOrganizationPreference'
import { useInputComposition } from '@/composables/inputComposition'
import { useSessionStore } from '@/stores/session'
import { decodeTaskFolders, moveDirectoryRow, taskDirectory, type DirectoryRow, type DropSide, type TaskFolderSettings } from '@/utils/taskOrganization'
import ContextActionMenu from '@/components/ui/ContextActionMenu.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import WaoField from '@/components/ui/WaoField.vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'

const props = defineProps<{ projects: Project[]; selection: string; dropTarget?: string; layoutActions?: (id: string) => ContextAction[]; views?: Record<string, typeof TODO_VIEWS[number]> }>()
const emit = defineEmits<{ select: [value: string]; menu: [project: Project, event: MouseEvent]; create: [] }>()
const preferences = useTaskOrganizationPreference('todo-list-folders-v1', decodeTaskFolders)
const { value: settings, state, error, conflict, remoteReady, loaded } = preferences
const session = useSessionStore()
const search = ref(''), collapsed = ref<string[]>([])
const name = ref(''), editing = ref(''), formError = ref(''), dialog = ref(false)
const menu = ref<InstanceType<typeof ContextActionMenu>>()
const composition = useInputComposition()
const ready = computed(() => loaded.value && state.value === 'saved' && !error.value)
const rows = computed(() => taskDirectory(props.projects, settings.value))
const visible = computed(() => {
  const query = search.value.trim().toLowerCase()
  if (!query) return rows.value.filter(row => !collapsed.value.includes(row.parent))
  const matches = rows.value.filter(row => row.item.name.toLowerCase().includes(query))
  const parents = new Set(matches.map(row => row.parent))
  const keys = new Set(matches.map(row => row.key))
  return rows.value.filter(row => keys.has(row.key) || keys.has('folder:' + row.parent) || (row.kind === 'folder' && parents.has(row.item.id)))
})
const draftKey = computed(() => 'wao-folder-name-draft:' + session.account?.accountId + ':' + session.userId)
const dragging = ref('')
const over = ref<{ key: string; side: DropSide }>()
function clearDrag() { dragging.value = ''; over.value = undefined }
watch(draftKey, () => {
  clearDrag()
  menu.value?.close()
  search.value = ''
  collapsed.value = []
  dialog.value = false
  formError.value = ''
  composition.end()
}, { flush: 'sync' })

function begin(id = '') {
  editing.value = id
  name.value = settings.value.folders.find(folder => folder.id === id)?.name ?? ''
  formError.value = ''
  try {
    const draft = JSON.parse(localStorage.getItem(draftKey.value) || 'null')
    if (draft?.editing === id) name.value = draft.name
  } catch { formError.value = '文件夹名称草稿无法读取。' }
  dialog.value = true
}
function protect(clear = false) {
  try {
    if (clear) localStorage.removeItem(draftKey.value)
    else localStorage.setItem(draftKey.value, JSON.stringify({ name:name.value, editing:editing.value }))
  } catch { formError.value = '名称草稿未能写入本机，请保持窗口打开。' }
}
function save(next: TaskFolderSettings) {
  if (!ready.value) return false
  formError.value = ''
  if (JSON.stringify(next).length > 60000) { formError.value = '清单组织内容过多，请减少文件夹后重试。'; return false }
  void preferences.set(next)
  return true
}
function saveFolder() {
  if (composition.active() || !ready.value) return
  const label = name.value.trim()
  const { folders } = settings.value
  if (!label) { formError.value = '请输入文件夹名称。'; return }
  if (folders.some(folder => folder.name === label && folder.id !== editing.value)) { formError.value = '已有同名文件夹。'; return }
  if (!editing.value && folders.length >= 30) { formError.value = '最多创建 30 个文件夹。'; return }
  const id = editing.value || crypto.randomUUID()
  const next = editing.value ? folders.map(folder => folder.id === id ? { id, name:label } : folder) : [...folders, { id, name:label }]
  const order = rows.value.map(row => row.key)
  if (!editing.value) order.unshift('folder:' + id)
  if (save({ ...settings.value, folders:next, order })) {
    protect(true)
    dialog.value = false
    search.value = ''
  }
}
function dissolve(id: string) {
  const folders = settings.value.folders.filter(folder => folder.id !== id)
  const assignments = Object.fromEntries(Object.entries(settings.value.assignments).filter(([,parent]) => parent !== id))
  const order = rows.value.map(row => row.key).filter(key => key !== 'folder:' + id)
  if (!save({ folders, assignments, order })) return
  collapsed.value = collapsed.value.filter(key => key !== id)
}
function toggle(id: string) {
  if (search.value) search.value = ''
  collapsed.value = collapsed.value.includes(id) ? collapsed.value.filter(key => key !== id) : [...collapsed.value, id]
}
function move(key: string, target: string, side: DropSide) {
  const next = moveDirectoryRow(settings.value, rows.value, key, target, side)
  if (!next || !save(next)) return
  const parent = key.startsWith('project:') && next.assignments[key.slice(8)]
  if (parent) collapsed.value = collapsed.value.filter(id => id !== parent)
}
function moveMenu(project: Project, event: MouseEvent | KeyboardEvent, anchor: HTMLElement) {
  const key = 'project:' + project.id
  const parent = settings.value.assignments[project.id]
  const actions: ContextAction[] = [{ id:'root', label:'根目录', icon:'ri-list-check', checked:!parent, run:() => move(key, '', 'inside') }]
  for (const folder of settings.value.folders) {
    actions.push({ id:'folder:' + folder.id, label:folder.name, icon:'ri-folder-line', checked:parent === folder.id,
      run:() => move(key, 'folder:' + folder.id, 'inside') })
  }
  void menu.value?.openAt(event, '移动清单到', actions, anchor)
}
function folderMenu(row: DirectoryRow, event: MouseEvent | KeyboardEvent) {
  if (row.kind !== 'folder') return
  if (event instanceof KeyboardEvent && event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
  event.preventDefault()
  event.stopPropagation()
  const anchor = event.type === 'contextmenu' ? undefined : event.currentTarget as HTMLElement
  void menu.value?.openAt(event, row.item.name, [
    ...(props.layoutActions?.(row.key) ?? []),
    { id:'rename', label:'重命名文件夹', icon:'ri-pencil-line', separatorBefore:true, disabled:!ready.value, run:() => begin(row.item.id) },
    { id:'dissolve', label:'解散文件夹并保留清单', icon:'ri-folder-reduce-line', disabled:!ready.value, run:() => dissolve(row.item.id) },
  ], anchor)
}
const dragType = 'application/x-wao-directory-row'
function start(row: DirectoryRow, event: DragEvent) {
  if (!event.dataTransfer || !ready.value) return
  event.dataTransfer.setData(dragType, row.key)
  event.dataTransfer.effectAllowed = 'move'
  dragging.value = row.key
}
function drag(event: DragEvent, row?: DirectoryRow) {
  const key = dragging.value
  if (!key || !ready.value || !event.dataTransfer?.types.includes(dragType)) return
  event.preventDefault()
  event.stopPropagation()
  const folder = key.startsWith('folder:')
  const target = folder && row?.parent ? 'folder:' + row.parent : row?.key ?? ''
  if (target === key) {
    over.value = undefined
    if (event.type === 'drop') clearDrag()
    return
  }
  const box = (event.currentTarget as HTMLElement).getBoundingClientRect()
  const y = box.height ? (event.clientY - box.top) / box.height : 0.5
  const side = !row || (row.kind === 'folder' && !folder && y >= .22 && y <= .78) ? 'inside'
    : y < .5 ? 'before' : 'after'
  if (event.type === 'drop') {
    if (event.dataTransfer.getData(dragType) === key) move(key, target, side)
    clearDrag()
  } else {
    over.value = { key:target, side }
    event.dataTransfer.dropEffect = 'move'
  }
}
function nudge(row: DirectoryRow, event: KeyboardEvent) {
  if (!event.altKey || !['ArrowUp','ArrowDown'].includes(event.key)) return
  event.preventDefault()
  const siblings = rows.value.filter(item => item.parent === row.parent)
  const up = event.key === 'ArrowUp'
  const dest = siblings[siblings.indexOf(row) + (up ? -1 : 1)]
  if (dest) move(row.key, dest.key, up ? 'before' : 'after')
}
defineExpose({ newFolder: () => begin(), settings, loaded, moveMenu, canMove: computed(() => ready.value && !!settings.value.folders.length) })
</script>

<template>
  <section class="folder-navigation" aria-label="清单与文件夹" @dragend="clearDrag" @dragleave.self="over=undefined">
    <div class="list-heading" @dragover="drag($event)" @drop="drag($event)">
      <span>清单</span>
      <button type="button" aria-label="新建文件夹" title="新建文件夹" :disabled="!ready" @click="begin()"><i class="ri-folder-add-line" /></button>
      <button type="button" aria-label="新建清单" title="新建清单" @click="emit('create')"><i class="ri-add-line" /></button>
    </div>
    <input v-if="projects.length>7 || search" v-model="search" class="list-search" type="search" aria-label="搜索清单" placeholder="搜索清单" />
    <div v-for="row in visible" :key="row.key" class="directory-row"
      :class="[row.kind === 'folder' ? 'folder-entry' : 'list-entry', { nested:row.parent, 'task-drop-target':dropTarget===row.key }]"
      :data-scope="row.key" :data-name="row.item.name" :data-todo-drop="row.kind==='project' ? row.key : undefined"
      :draggable="ready" :data-drop="over?.key===row.key ? over.side : undefined"
      @dragstart="start(row,$event)" @dragover="drag($event,row)" @drop="drag($event,row)"
      @contextmenu="folderMenu(row,$event)" @keydown="folderMenu(row,$event); nudge(row,$event)">
      <template v-if="row.kind==='folder'">
        <button class="fold" :aria-label="(collapsed.includes(row.item.id) ? '展开 ' : '收起 ') + row.item.name"
          :aria-expanded="!!search || !collapsed.includes(row.item.id)" @click="toggle(row.item.id)">
          <i :class="!search && collapsed.includes(row.item.id) ? 'ri-arrow-right-s-line' : 'ri-arrow-down-s-line'" />
        </button>
        <button class="entry-name folder-heading" :class="{active:selection===row.key}" :aria-current="selection===row.key ? 'page' : undefined"
          :title="row.item.name" @click="emit('select',row.key)">
          <i class="ri-folder-line" /><span>{{ row.item.name }}</span><small>{{ row.count }}</small>
        </button>
        <button class="more" aria-haspopup="menu" :aria-label="'文件夹操作 ' + row.item.name" @click="folderMenu(row,$event)"><i class="ri-more-line" /></button>
      </template>
      <template v-else>
        <button class="entry-name" :title="row.item.name" :class="{active:selection===row.key}" :aria-current="selection===row.key ? 'page' : undefined" @click="emit('select',row.key)">
          <i :class="views?.[row.key]?.icon ?? 'ri-list-check'" :title="views?.[row.key]?.label" aria-hidden="true" /><span>{{ row.item.name }}</span>
        </button>
        <button class="more" aria-haspopup="menu" :aria-label="'清单操作 ' + row.item.name" @click="emit('menu',row.item,$event)"><i class="ri-more-line" /></button>
      </template>
    </div>
    <div v-if="dragging.startsWith('project:')" class="root-drop" :class="{active:over?.key===''}" @dragover="drag($event)" @drop="drag($event)">移到根目录</div>
    <small v-if="search && !visible.length" class="feedback">没有匹配的清单</small>
    <p v-if="!dialog && formError" role="alert">{{ formError }}</p>
    <div v-if="error" class="feedback" role="status">{{ error }}
      <button v-if="!conflict || !remoteReady" @click="preferences.retry()">重试</button>
      <template v-else>
        <details><summary>查看账号版本</summary>
          <div v-for="row in taskDirectory(projects,preferences.remote.value)" :key="row.key" :class="{nested:row.parent}">{{ row.item.name }}</div>
        </details>
        <button @click="preferences.useRemote()">使用账号版本</button><button @click="preferences.keepLocal()">保留本机版本并保存</button>
      </template>
    </div>
    <ContextActionMenu ref="menu" />
    <SettingsDialogShell v-if="dialog" :title="editing ? '重命名文件夹' : '新建文件夹'" appearance="compact" width="360px" height="auto" @close="dialog=false">
      <form id="folder-form" @submit.prevent="saveFolder">
        <WaoField v-slot="field" label="文件夹名称" :error="formError">
          <input :id="field.id" v-model="name" maxlength="40" autofocus required @input="protect()"
            @compositionstart="composition.start" @compositionend="composition.end" @keydown="composition.guard" />
        </WaoField>
      </form>
      <template #footer>
        <WaoButton @click="protect(true);dialog=false">取消</WaoButton>
        <WaoButton type="submit" form="folder-form" variant="primary" :disabled="!ready || !name.trim()">{{ editing?'保存':'创建文件夹' }}</WaoButton>
      </template>
    </SettingsDialogShell>
  </section>
</template>

<style scoped>
.folder-navigation { margin-top:var(--wao-space-2); min-width:0; color:var(--wao-text); font:400 var(--wao-font-body)/var(--wao-line-body) var(--wao-font); }
.list-heading,.directory-row,.entry-name { display:flex; align-items:center; min-width:0; }
.list-heading>span { margin-right:auto; padding-left:var(--wao-space-1); color:var(--wao-text-3); font-size:var(--wao-font-caption); }
button { font:inherit; color:inherit; border:0; border-radius:var(--wao-radius-control); background:transparent; cursor:pointer; padding:0 var(--wao-space-1); min-height:36px; }
.list-heading button:hover,.feedback button:hover { background:var(--wao-bg-hover); }
button:disabled { opacity:.5; cursor:default; }
.entry-name { gap:var(--wao-space-1); flex:1; text-align:left; }
.entry-name span { flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.directory-row { position:relative; border-radius:var(--wao-radius-control); }
.directory-row:hover { background:var(--wao-bg-hover); }
.directory-row:has(.active) { background:var(--wao-bg-hover-2); }
.nested { padding-left:var(--wao-space-3); }
.folder-heading { padding-left:2px; }
.fold { padding:0; width:18px; color:var(--wao-text-3); font-size:var(--wao-font-help); }
.folder-heading small { color:var(--wao-text-3); font-size:var(--wao-font-caption); }
.more { opacity:0; }
.directory-row:hover .more,.directory-row:focus-within .more { opacity:1; }
.directory-row:is([data-drop=inside]),.root-drop.active { outline:1px solid var(--wao-primary); background:var(--wao-primary-soft); }
.directory-row:is([data-drop=before],[data-drop=after])::before { content:""; position:absolute; inset-inline:0; height:2px; background:var(--wao-primary); pointer-events:none; }
.directory-row[data-drop=before]::before { top:0; }
.directory-row[data-drop=after]::before { bottom:0; }
.root-drop { padding:var(--wao-space-1); text-align:center; font-size:var(--wao-font-help); color:var(--wao-text-3); border:1px dashed var(--wao-line-control); border-radius:var(--wao-radius-control); }
.feedback { display:block; font-size:var(--wao-font-caption); color:var(--wao-text-3); margin:var(--wao-space-1); overflow-wrap:anywhere; }
.list-search { box-sizing:border-box; width:100%; min-width:0; color:var(--wao-text); background:var(--wao-bg-card); border:1px solid var(--wao-line-control); border-radius:var(--wao-radius-control); padding:var(--wao-space-1); font:inherit; }
#folder-form { padding:var(--wao-space-1); }
button:focus-visible,input:focus-visible { outline:2px solid var(--wao-primary); outline-offset:2px; }
@media(hover:none),(pointer:coarse) { .more { opacity:1; } button,input { min-height:44px; } .fold { width:32px; } }
</style>
