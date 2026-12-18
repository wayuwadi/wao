<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { IWorkbookData } from '@univerjs/core'
import type { FWorkbook } from '@univerjs/sheets/facade'
import type { RichDocContent } from '@/types'
import { readWorkbook, workbookContent } from '@/utils/knowledgeSheet'
import { loadSheetRuntime } from '@/utils/knowledgeSheetRuntime'
import { useTheme } from '@/composables/theme'
import { useSaveBeforeRefresh } from '@/composables/saveBeforeRefresh'
const props = defineProps<{ content?: RichDocContent | null; disabled?: boolean; documentId?: string }>()
const emit = defineEmits<{ change: [content: RichDocContent] }>()
const host = ref<HTMLElement | null>(null)
const loading = ref(true)
const error = ref('')
const { effective } = useTheme()
let instance: Awaited<ReturnType<typeof import('@univerjs/presets')['createUniver']>> | null = null
let workbook: FWorkbook | null = null
let subscription: { dispose(): void } | null = null
let generation = 0
let mounted = false
let acceptedContent = ''
let lastSnapshot = ''
const DEFAULT_SHEET_FONT_FAMILY = "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans SC', sans-serif"
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(item => (item === undefined ? 'null' : canonicalJson(item))).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(',')}}`
}
function teardown() {
  subscription?.dispose(); subscription = null
  workbook = null
  instance?.univer.dispose(); instance = null
}
function publish() {
  if (!workbook || props.disabled) return
  const snapshot = workbook.save()
  const serialized = JSON.stringify(snapshot)
  if (serialized === lastSnapshot) return
  lastSnapshot = serialized
  const content = workbookContent(snapshot)
  acceptedContent = canonicalJson(content)
  emit('change', content)
}
async function load() {
  const token = ++generation
  loading.value = true; error.value = ''
  try {
    const snapshot = readWorkbook(props.content, `kb-${props.documentId ?? 'workbook'}`)
    const [presetsMod, { UniverSheetsCorePreset }, { default: zhCN }, { UniverSheetsFilterPreset }, { default: filterZhCN }, { UniverSheetsSortPreset }, { default: sortZhCN }] = await loadSheetRuntime()
    const { createUniver, LocaleType, CommandType, mergeLocales } = presetsMod
    const defaultTheme = Object.prototype.hasOwnProperty.call(presetsMod, 'defaultTheme') ? presetsMod.defaultTheme : undefined
    const defaultStyles = Object.prototype.hasOwnProperty.call(presetsMod, 'DEFAULT_STYLES') ? presetsMod.DEFAULT_STYLES : undefined
    if (defaultStyles && typeof defaultStyles === 'object') defaultStyles.ff = DEFAULT_SHEET_FONT_FAMILY
    if (!mounted || token !== generation || !host.value) return
    subscription?.dispose(); subscription = null
    if (workbook) instance?.univerAPI.disposeUnit(workbook.getId())
    workbook = null
    const sheetTheme = defaultTheme
      ? {
          ...defaultTheme,
          primary: {
            ...defaultTheme.primary,
            50: '#EEF3FF',
            100: '#E1EAFF',
            500: '#3370FF',
            600: '#245BDB',
          },
          gray: {
            ...defaultTheme.gray,
            50: '#F5F6F7',
            100: '#EDEFF2',
            200: '#E4E6EB',
          },
        }
      : undefined
    // Keep Univer's workbook focus registration: direct typing relies on it to
    // enter cell editing and commit on Enter (not just update the formula bar).
    instance ??= createUniver({
      locale: LocaleType.ZH_CN,
      locales: { [LocaleType.ZH_CN]: mergeLocales(zhCN, filterZhCN, sortZhCN) },
      theme: sheetTheme,
      darkMode: effective.value === 'dark',
      presets: [
        UniverSheetsCorePreset({
          container: host.value,
          header: true,
          ribbonType: 'simple',
          toolbar: true,
          formulaBar: true,
          footer: { sheetBar: true, statisticBar: true, zoomSlider: true, menus: true },
          menu: {
            'sheet.menu.paste': { hidden: true },
            'sheet.command.set-range-font-family': { hidden: true },
            'sheet.command.set-range-font-increase': { hidden: true },
            'sheet.command.set-range-font-decrease': { hidden: true },
            'sheet.command.set-shrink-to-fit': { hidden: true },
            'sheet.command.set-text-rotation': { hidden: true },
            'sheet.command.add-range-protection-from-toolbar': { hidden: true },
          },
        }),
        UniverSheetsFilterPreset(),
        UniverSheetsSortPreset(),
      ],
    })
    workbook = instance.univerAPI.createWorkbook(snapshot as IWorkbookData)
    await workbook.getWorkbookPermission().setMode(props.disabled ? 'viewer' : 'owner')
    if (!mounted || token !== generation || !workbook) return
    acceptedContent = canonicalJson(props.content)
    lastSnapshot = JSON.stringify(workbook.save())
    subscription = workbook.onCommandExecuted(command => { if (command.type === CommandType.MUTATION) publish() })
  } catch (cause) {
    if (token !== generation) return
    teardown(); error.value = cause instanceof Error ? cause.message : '表格加载失败'
  } finally { if (token === generation) loading.value = false }
}
async function flush() {
  if (workbook?.isCellEditing() && !(await workbook.endEditingAsync(true))) throw new Error('当前单元格尚未提交，请完成编辑后重试')
  publish()
}
watch(() => [props.documentId, props.content] as const, ([id, value], [previousId]) => {
  if (mounted && (id !== previousId || canonicalJson(value) !== acceptedContent)) void load()
})
watch(() => props.disabled, () => { if (mounted) void load() })
watch(effective, value => instance?.univerAPI.toggleDarkMode(value === 'dark'))
function beforeUnload(event: BeforeUnloadEvent) {
  if (workbook?.isCellEditing()) { event.preventDefault(); event.returnValue = '' }
}
onMounted(() => { mounted = true; window.addEventListener('beforeunload', beforeUnload); void load() })
onBeforeUnmount(() => { mounted = false; generation++; window.removeEventListener('beforeunload', beforeUnload); teardown() })
useSaveBeforeRefresh(flush)
async function exportExcel(title: string) {
  if (!workbook || loading.value || error.value) throw new Error('表格尚未加载完成，请稍后重试')
  const token = generation
  await flush()
  if (token !== generation) throw new Error('文档已切换，请重新导出')
  if (!workbook) throw new Error('工作簿已关闭，请重新打开后导出')
  const snapshot = workbook.save()
  const { downloadWorkbookExcel } = await import('@/utils/workbookExcel')
  await downloadWorkbookExcel(snapshot, title)
}
defineExpose({ flush, exportExcel })
</script>
<template>
  <section class="knowledge-sheet" aria-label="电子表格工作簿">
    <div v-if="loading" class="sheet-state" role="status">正在打开表格…</div>
    <div v-if="error" class="sheet-state" role="alert">{{ error }}<button @click="load">重试</button></div>
    <div ref="host" class="sheet-engine" :class="{ 'sheet-hidden': loading || error }"></div>
  </section>
</template>
<style scoped>
.knowledge-sheet { position: relative; display: flex; flex: 1; flex-direction: column; min-width: 0; min-height: 0; height: 100%; overflow: hidden; }
.sheet-engine { flex: 1; width: 100%; min-height: 0; overflow: hidden; font-family: var(--wao-font); }
.sheet-engine :deep([data-u-comp="ribbon-header-menu"]:empty) { display: none; }
.sheet-engine :deep(:has(> [data-u-comp="ribbon-toolbar"])) { height: 38px; padding-inline: var(--wao-space-1); background: var(--wao-bg-card); border-bottom-color: var(--wao-line); }
.sheet-engine :deep([data-u-comp="ribbon-toolbar"] > div) { gap: 4px; padding-inline: 6px; }
.sheet-engine :deep(footer) { border-top: 1px solid var(--wao-line); background: var(--wao-bg-card); }
.sheet-hidden { visibility: hidden; }
.sheet-state { padding: var(--wao-space-2); color: var(--wao-text); }
.sheet-state button { margin-left: var(--wao-space-1); border: 1px solid var(--wao-line-control); border-radius: var(--wao-radius-control); background: var(--wao-bg-card); color: var(--wao-text); padding: var(--wao-space-1); }
</style>
