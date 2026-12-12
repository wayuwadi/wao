<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { basicSetup } from 'codemirror'
import { EditorView, keymap } from '@codemirror/view'
import { Compartment, EditorState } from '@codemirror/state'
import { indentWithTab } from '@codemirror/commands'
import { openSearchPanel, gotoLine } from '@codemirror/search'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { unifiedMergeView } from '@codemirror/merge'
import { tags } from '@lezer/highlight'
import { languageFor } from './languages'
import type { Anchor, Selection } from './fileText'

const props = defineProps<{
  name: string
  text: string
  editable?: boolean
  wrap: boolean
  original?: string
  anchor?: Anchor
}>()
const emit = defineEmits<{ edit: [text: string]; select: [range?: Selection]; ready: [] }>()
const host = ref<HTMLElement>()
const wrapping = new Compartment(),
  language = new Compartment(),
  editing = new Compartment()
const wrap = () => (props.wrap ? EditorView.lineWrapping : [])
const editable = () => [
  EditorState.readOnly.of(!props.editable),
  EditorView.editable.of(!!props.editable),
  EditorView.contentAttributes.of({ tabindex: '0', 'aria-label': props.name, spellcheck: 'false' }),
  props.editable ? keymap.of([indentWithTab]) : [],
]
let view: EditorView | undefined
const colors = HighlightStyle.define([
  { tag: [tags.keyword, tags.tagName, tags.heading, tags.bool], color: 'var(--wao-code-keyword)' },
  { tag: [tags.string, tags.regexp, tags.link], color: 'var(--wao-code-string)' },
  {
    tag: [tags.number, tags.typeName, tags.attributeName, tags.propertyName],
    color: 'var(--wao-code-number)',
  },
  { tag: [tags.comment, tags.meta], color: 'var(--wao-code-comment)', fontStyle: 'italic' },
  { tag: [tags.invalid, tags.deleted], color: 'var(--wao-danger-strong)' },
])
function mark() {
  if (!view || !props.anchor) return
  const doc = view.state.doc
  const line = (n: number) => doc.line(Math.min(doc.lines, Math.max(1, n)))
  const from = line(props.anchor.start).from
  view.dispatch({
    selection: { anchor: from, head: line(props.anchor.end).to },
    effects: EditorView.scrollIntoView(from, { y: 'center' }),
  })
}
onMounted(() => {
  view = new EditorView({
    parent: host.value,
    doc: props.text,
    extensions: [
      basicSetup,
      syntaxHighlighting(colors),
      language.of([]),
      wrapping.of(wrap()),
      editing.of(editable()),
      EditorState.phrases.of({
        Find: '查找',
        Replace: '替换',
        next: '下一个',
        previous: '上一个',
        all: '全部',
        'match case': '区分大小写',
        regexp: '正则',
        'by word': '整词',
        replace: '替换',
        'replace all': '全部替换',
        'Go to line': '跳转到行',
        go: '前往',
        close: '关闭',
      }),
      props.original === undefined
        ? []
        : unifiedMergeView({
            original: props.original,
            mergeControls: false,
            highlightChanges: true,
          }),
      EditorView.updateListener.of((update) => {
        if (update.docChanged && props.editable) emit('edit', update.state.doc.toString())
        if (update.docChanged || update.selectionSet) {
          const { from, to } = update.state.selection.main
          const doc = update.state.doc
          emit(
            'select',
            from === to
              ? undefined
              : {
                  start: doc.lineAt(from).number,
                  end: doc.lineAt(to - 1).number,
                  text: doc.sliceString(from, to),
                },
          )
        }
      }),
    ],
  })
  void languageFor(props.name)
    .then((ext) => view?.dispatch({ effects: language.reconfigure(ext) }))
    .catch(() => {})
  mark()
  emit('ready')
})
watch(
  () => props.wrap,
  () => view?.dispatch({ effects: wrapping.reconfigure(wrap()) }),
)
watch(
  () => props.editable,
  () => view?.dispatch({ effects: editing.reconfigure(editable()) }),
)
watch(
  () => props.text,
  (value) => {
    if (view && view.state.doc.toString() !== value.replace(/\r\n?/g, '\n'))
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } })
  },
)
onBeforeUnmount(() => {
  view?.destroy()
  view = undefined
})
defineExpose({
  find: () => view && openSearchPanel(view),
  line: () => view && gotoLine(view),
  focus: () => view?.focus(),
})
</script>
<template><div ref="host" class="code-surface" /></template>
<style scoped>
.code-surface {
  min-height: 0;
  flex: 1;
  overflow: hidden;
}
.code-surface :deep(.cm-editor) {
  height: 100%;
  color: var(--wao-text);
  background: var(--wao-bg-card);
  font-size: var(--wao-font-body);
}
.code-surface :deep(.cm-scroller) {
  font-family: var(--wao-font-mono);
  line-height: var(--wao-line-body);
}
.code-surface :deep(.cm-gutters),
.code-surface :deep(.cm-panels) {
  background: var(--wao-bg-sub);
  color: var(--wao-text-3);
  border-color: var(--wao-line);
}
.code-surface :deep(.cm-content) {
  user-select: text;
  caret-color: var(--wao-text);
}
.code-surface :deep(.cm-cursor) {
  border-color: var(--wao-text);
}
.code-surface :deep(.cm-activeLine),
.code-surface :deep(.cm-activeLineGutter) {
  background: var(--wao-primary-tint);
}
.code-surface :deep(.cm-selectionBackground) {
  background: var(--wao-primary-line) !important;
}
.code-surface :deep(.cm-panel input),
.code-surface :deep(.cm-panel button) {
  color: var(--wao-text);
  background: var(--wao-bg-card);
  border-color: var(--wao-line-control);
}
.code-surface :deep(.cm-panel) {
  max-height: 40vh;
  overflow: auto;
}
.code-surface :deep(.cm-focused) {
  outline: none;
}
</style>
