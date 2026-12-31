<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import { emptyRow, maxCols, maxRows, pasteCells, tableThemes, type TableData } from '@/utils/drawingTable'

const props = defineProps<{ editing: boolean; error: string; start: [number, number] }>()
const emit = defineEmits<{ close: []; apply: [data: TableData] }>()
const draft = defineModel<TableData>({ required: true })
const grid = ref<HTMLTableElement>()
const row = ref(props.start[0])
const col = ref(props.start[1])
const rows = computed(() => draft.value.cells.length)
const cols = computed(() => draft.value.cells[0]!.length)
const message = ref('')
const palette = computed(() => tableThemes[draft.value.theme]!)
const removed = ref<{ data: TableData; row: number; col: number }>()

function focus(r: number, c: number) {
  void nextTick(() => grid.value?.rows[r]?.cells[c]?.querySelector('textarea')?.focus())
}

function onKeydown(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing) return
  if (event.key === 'Escape') {
    event.preventDefault()
    emit('close')
    return
  }
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault()
    emit('apply', draft.value)
  }
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
  focus(row.value, col.value)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
})

function resize(axis: 'row' | 'col', remove: boolean) {
  const cells = draft.value.cells
  const byRow = axis === 'row'
  const index = byRow ? row.value : col.value
  const length = byRow ? rows.value : cols.value
  if (remove ? length <= 1 : length >= (byRow ? maxRows : maxCols)) return
  removed.value = remove
    ? { data: JSON.parse(JSON.stringify(draft.value)), row: row.value, col: col.value }
    : undefined
  if (byRow) {
    if (remove) cells.splice(index, 1)
    else cells.splice(index + 1, 0, emptyRow(cols.value))
  } else {
    for (const line of cells) {
      if (remove) line.splice(index, 1)
      else line.splice(index + 1, 0, { text: '' })
    }
  }
  const target = remove ? Math.min(index, length - 2) : index + 1
  message.value = ''
  focus(byRow ? target : row.value, byRow ? col.value : target)
}

function undoRemoval() {
  const last = removed.value
  if (!last) return
  draft.value = last.data
  removed.value = undefined
  focus(last.row, last.col)
}

function paste(event: ClipboardEvent, r: number, c: number) {
  const text = event.clipboardData?.getData('text/plain')
  if (!text) return
  if (text.length > 500 && !/[\t\n\r]/.test(text)) {
    event.preventDefault()
    message.value = '单元格最多 500 字，请缩短后重试'
    return
  }
  if (!/[\t\n\r]/.test(text)) return
  event.preventDefault()
  try {
    draft.value.cells = pasteCells(draft.value.cells, r, c, text)
    removed.value = undefined
    message.value = ''
  } catch (e) {
    message.value = (e as Error).message
  }
}

function enter(event: KeyboardEvent, r: number, c: number) {
  if (event.isComposing || event.shiftKey) return
  event.preventDefault()
  if (event.ctrlKey || event.metaKey) emit('apply', draft.value)
  else if (r + 1 < rows.value) focus(r + 1, c)
  else resize('row', false)
}
</script>

<template>
  <SettingsDialogShell
    :title="editing ? '编辑表格' : '插入表格'"
    icon="ri-table-2"
    width="760px"
    height="auto"
    appearance="compact"
    @close="emit('close')"
  >
    <div class="table-editor">
      <div class="table-controls">
        <div class="swatches" role="group" aria-label="表格配色">
          <button
            v-for="(t, i) in tableThemes"
            :key="t.name"
            type="button"
            :aria-label="t.name"
            :title="t.name"
            :aria-pressed="draft.theme === i"
            :style="{ background: t.header, color: t.ink }"
            @click="draft.theme = i"
          >
            <i v-if="draft.theme === i" class="ri-check-line" aria-hidden="true" />
          </button>
        </div>
        <label><input v-model="draft.header" type="checkbox" />首行表头</label>
        <label><input v-model="draft.stripes" type="checkbox" />隔行底色</label>
        <span class="size">{{ rows }} 行 × {{ cols }} 列</span>
      </div>

      <div class="table-scroll">
        <table
          ref="grid"
          :style="{
            minWidth: `${cols * 124}px`,
            '--grid-line': palette.line,
            '--grid-head': palette.header,
            '--grid-stripe': palette.stripe,
            '--grid-ink': palette.ink,
          }"
        >
          <tbody>
            <tr
              v-for="(line, r) in draft.cells"
              :key="r"
              :class="{
                heading: draft.header && r === 0,
                stripe: draft.stripes && (r + Number(draft.header)) % 2,
              }"
            >
              <td v-for="(cell, c) in line" :key="c" :class="{ current: row === r && col === c }">
                <textarea
                  v-model="cell.text"
                  rows="1"
                  maxlength="500"
                  :aria-label="`第${r + 1}行第${c + 1}列`"
                  :placeholder="draft.header && !r ? `表头 ${c + 1}` : ''"
                  @input="removed = undefined; message = ''"
                  @focus="row = r; col = c"
                  @paste.stop="paste($event, r, c)"
                  @keydown.enter.stop="enter($event, r, c)"
                />
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div class="table-controls">
        <WaoButton variant="secondary" :disabled="rows >= maxRows" @click="resize('row', false)">下方加行</WaoButton>
        <WaoButton variant="secondary" :disabled="cols >= maxCols" @click="resize('col', false)">右侧加列</WaoButton>
        <WaoButton variant="ghost" :disabled="rows === 1" @click="resize('row', true)">删除当前行</WaoButton>
        <WaoButton variant="ghost" :disabled="cols === 1" @click="resize('col', true)">删除当前列</WaoButton>
        <WaoButton v-if="removed" variant="ghost" @click="undoRemoval">撤销删除</WaoButton>
      </div>

      <p v-if="message || error" role="alert">{{ message || error }}</p>
    </div>

    <template #footer>
      <div class="table-controls actions">
        <WaoButton variant="secondary" @click="emit('close')">取消</WaoButton>
        <WaoButton variant="primary" @click="emit('apply', draft)">
          {{ editing ? '应用修改' : '插入画板' }}
        </WaoButton>
      </div>
    </template>
  </SettingsDialogShell>
</template>

<style scoped>
.table-editor {
  padding: var(--wao-space-2) var(--wao-space-3);
  display: grid;
  gap: var(--wao-space-2);
  grid-template-columns: minmax(0, 1fr);
}
.table-controls,
.swatches,
label {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  flex-wrap: wrap;
}
.table-controls {
  font-size: var(--wao-font-body);
  color: var(--wao-text-2);
}
.swatches button {
  width: 26px;
  height: 26px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  cursor: pointer;
}
.swatches button[aria-pressed='true'] {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}
.size {
  margin-inline-start: auto;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-2);
}
.table-scroll {
  overflow: auto;
  max-height: 45dvh;
  padding: 2px;
}
table {
  width: 100%;
  border-collapse: collapse;
  table-layout: fixed;
  color: var(--wao-text);
  background: var(--wao-bg-card);
}
td {
  padding: 0;
  border: 1px solid var(--grid-line);
}
.stripe {
  color: var(--grid-ink);
  background: var(--grid-stripe);
}
.heading {
  color: var(--grid-ink);
  background: var(--grid-head);
}
.current {
  outline: 2px solid var(--wao-primary);
  outline-offset: -1px;
}
textarea {
  display: block;
  width: 100%;
  min-height: 44px;
  field-sizing: content;
  max-height: 150px;
  padding: var(--wao-space-1);
  border: none;
  box-sizing: border-box;
  resize: none;
  color: inherit;
  background: transparent;
  text-align: center;
  font: inherit;
  outline: none;
}
textarea::placeholder {
  color: inherit;
  opacity: 0.6;
}
.actions {
  justify-content: flex-end;
}
[role='alert'] {
  margin: 0;
  font-size: var(--wao-font-caption);
  color: var(--wao-danger-strong);
}
</style>
