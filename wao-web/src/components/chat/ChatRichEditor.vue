<script setup lang="ts">
import { computed, onBeforeUnmount, watch } from 'vue'
import { EditorContent, useEditor } from '@tiptap/vue-3'
import StarterKit from '@tiptap/starter-kit'
import { Plugin, type EditorState } from '@tiptap/pm/state'
import { closeHistory } from '@tiptap/pm/history'
import { canSplit } from '@tiptap/pm/transform'
import { Mark, Node } from '@tiptap/core'
import {
  normalizeChatColor,
  normalizeChatSize,
  safeChatHtml,
  type ChatTextColor,
  type ChatTextSize,
} from '@/utils/chatFormatting'
import { chatMentionAt, type ChatMention } from '@/utils/chatMentions'
import { chatSlashTriggerAt, type ChatSlashTrigger } from '@/utils/chatSlashCommands'
import { nativeEmoji, type ChatEmoji } from '@/utils/chatEmoji'
import { matchOrderedListPrefix } from '@/utils/orderedListContinue'
import WaoActionIcon from '@/components/ui/WaoActionIcon.vue'

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    chatTextStyle: {
      setChatSize: (size: ChatTextSize) => ReturnType
      setChatColor: (color: ChatTextColor | null) => ReturnType
      clearChatFormatting: () => ReturnType
    }
  }
}

const props = defineProps<{
  text: string
  html: string
  toolbar: boolean
  placeholder: string
  readonly?: boolean
  savedImageUrl?: (index: number) => string
  resolveImage?: (key: string) => File | undefined
  getImageNumber?: (ref: { key?: string; index?: number | null }) => number | undefined
  canDuplicateImage?: (originalKey: string, newKey: string) => boolean
  highlightedImageId?: string | null
  imageVersion?: number
}>()
const emit = defineEmits<{
  change: [text: string, html: string]
  focus: []
  caret: []
  previewImage: [id: string]
  hoverImage: [id: string | null]
}>()

const chatTextStyle = Mark.create({
  name: 'chatTextStyle',
  addAttributes() {
    return {
      size: {
        default: null,
        parseHTML: (el) => {
          const valid = normalizeChatSize(el.getAttribute('data-chat-size'))
          return valid && valid !== 'md' ? valid : null
        },
        renderHTML: (attrs) => {
          const valid = normalizeChatSize(attrs.size as string | null)
          return valid && valid !== 'md' ? { 'data-chat-size': valid } : {}
        },
      },
      color: {
        default: null,
        parseHTML: (el) => normalizeChatColor(el.getAttribute('data-chat-color')),
        renderHTML: (attrs) => {
          const valid = normalizeChatColor(attrs.color as string | null)
          return valid ? { 'data-chat-color': valid } : {}
        },
      },
    }
  },
  parseHTML() {
    return [
      {
        tag: 'span',
        consuming: false,
        getAttrs: (el) => {
          if (typeof el === 'string') return false
          const size = normalizeChatSize(el.getAttribute('data-chat-size'))
          const color = normalizeChatColor(el.getAttribute('data-chat-color'))
          if ((size && size !== 'md') || color) return {}
          return false
        },
      },
    ]
  },
  renderHTML({ HTMLAttributes }) {
    return ['span', HTMLAttributes, 0]
  },
  addCommands() {
    return {
      setChatSize:
        (size) =>
        ({ editor, chain }) => {
          const valid = normalizeChatSize(size)
          const nextSize = valid && valid !== 'md' ? valid : null
          const current = editor.getAttributes('chatTextStyle') as {
            size?: ChatTextSize | null
            color?: ChatTextColor | null
          }
          const nextColor = normalizeChatColor(current.color)
          if (!nextSize && !nextColor) {
            return chain().unsetMark('chatTextStyle').run()
          }
          return chain().setMark('chatTextStyle', { size: nextSize, color: nextColor }).run()
        },
      setChatColor:
        (color) =>
        ({ editor, chain }) => {
          const nextColor = normalizeChatColor(color)
          const current = editor.getAttributes('chatTextStyle') as {
            size?: ChatTextSize | null
            color?: ChatTextColor | null
          }
          const rawSize = normalizeChatSize(current.size)
          const nextSize = rawSize && rawSize !== 'md' ? rawSize : null
          if (!nextSize && !nextColor) {
            return chain().unsetMark('chatTextStyle').run()
          }
          return chain().setMark('chatTextStyle', { size: nextSize, color: nextColor }).run()
        },
      clearChatFormatting:
        () =>
        ({ chain }) =>
          chain().unsetAllMarks().clearNodes().run(),
    }
  },
  addKeyboardShortcuts() {
    return {
      'Mod-\\': () => {
        if (this.editor.view.composing) return false
        return this.editor.commands.clearChatFormatting()
      },
    }
  },
})

const inlineEmoji = Node.create({
  name: 'chatEmoji',
  group: 'inline',
  inline: true,
  atom: true,
  addAttributes() {
    return { key: { default: '' }, label: { default: '' } }
  },
  parseHTML() {
    return [
      {
        tag: 'span[data-chat-emoji]',
        getAttrs: (el) => ({
          key: el.getAttribute('data-chat-emoji'),
          label: el.getAttribute('aria-label') || el.textContent?.replace(/^\[|\]$/g, '') || '',
        }),
      },
    ]
  },
  renderHTML({ node }) {
    return [
      'span',
      { 'data-chat-emoji': node.attrs.key, 'aria-label': node.attrs.label },
      nativeEmoji[node.attrs.key] || '[' + node.attrs.label + ']',
    ]
  },
  renderText({ node }) {
    return '[' + node.attrs.label + ']'
  },
})

const imageRefreshers = new Set<() => void>()

function chipIdForAttrs(attrs: Record<string, unknown>): string {
  if (attrs.index != null) return `saved:${attrs.index}`
  return String(attrs.attachmentKey || '')
}

const inlineImage = Node.create({
  name: 'chatImage',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      attachmentKey: { default: '' },
      index: { default: null },
      name: { default: '图片' },
    }
  },
  parseHTML() {
    return [
      {
        tag: 'span[data-chat-attachment]',
        getAttrs: (el) =>
          props.savedImageUrl && /^\d+$/.test(el.getAttribute('data-chat-attachment') || '')
            ? {
                index: Number(el.getAttribute('data-chat-attachment')),
                name: el.getAttribute('aria-label') || '图片',
              }
            : false,
      },
      {
        tag: 'span[data-chat-attachment-key]',
        getAttrs: (el) => ({
          attachmentKey: el.getAttribute('data-chat-attachment-key') || '',
          name: el.getAttribute('aria-label') || '图片',
        }),
      },
    ]
  },
  renderHTML({ node }) {
    return [
      'span',
      {
        [node.attrs.index == null ? 'data-chat-attachment-key' : 'data-chat-attachment']:
          node.attrs.index ?? node.attrs.attachmentKey,
        'aria-label': node.attrs.name,
      },
    ]
  },
  renderText() {
    return ''
  },
  addKeyboardShortcuts() {
    return {
      Backspace: () => {
        if (this.editor.view.composing) return false
        const { selection } = this.editor.state
        if (!selection.empty) return false
        const before = selection.$from.nodeBefore
        if (before?.type.name === 'chatImage') {
          this.editor.view.dispatch(closeHistory(this.editor.state.tr))
          return this.editor.commands.deleteRange({
            from: selection.from - before.nodeSize,
            to: selection.from,
          })
        }
        return false
      },
      Delete: () => {
        if (this.editor.view.composing) return false
        const { selection } = this.editor.state
        if (!selection.empty) return false
        const after = selection.$from.nodeAfter
        if (after?.type.name === 'chatImage') {
          this.editor.view.dispatch(closeHistory(this.editor.state.tr))
          return this.editor.commands.deleteRange({
            from: selection.from,
            to: selection.from + after.nodeSize,
          })
        }
        return false
      },
    }
  },
  addProseMirrorPlugins() {
    return [
      new Plugin({
        appendTransaction(transactions, _oldState, newState) {
          if (!transactions.some((tr) => tr.docChanged)) return null
          const seenKeys = new Set<string>()
          const seenIndices = new Set<number>()
          const patches: Array<
            | { kind: 'remap'; pos: number; attrs: Record<string, unknown> }
            | { kind: 'delete'; from: number; to: number }
          > = []
          newState.doc.descendants((node, pos) => {
            if (node.type.name !== 'chatImage') return
            const idx = node.attrs.index
            const key = String(node.attrs.attachmentKey || '')
            if (idx != null) {
              if (seenIndices.has(Number(idx))) {
                patches.push({ kind: 'delete', from: pos, to: pos + node.nodeSize })
              } else {
                seenIndices.add(Number(idx))
              }
              return
            }
            if (!key) return
            if (seenKeys.has(key)) {
              const newKey = crypto.randomUUID()
              if (props.canDuplicateImage?.(key, newKey)) {
                seenKeys.add(newKey)
                patches.push({
                  kind: 'remap',
                  pos,
                  attrs: { ...node.attrs, attachmentKey: newKey },
                })
              } else {
                patches.push({ kind: 'delete', from: pos, to: pos + node.nodeSize })
              }
            } else {
              seenKeys.add(key)
            }
          })
          if (!patches.length) return null
          const tr = newState.tr
          for (let i = patches.length - 1; i >= 0; i--) {
            const patch = patches[i]!
            if (patch.kind === 'remap') {
              tr.setNodeMarkup(patch.pos, undefined, patch.attrs)
            } else {
              tr.delete(patch.from, patch.to)
            }
          }
          return tr
        },
      }),
    ]
  },
  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement('span')
      dom.className = 'im-image-chip'
      dom.contentEditable = 'false'
      let currentNode = node

      const icon = document.createElement('i')
      icon.className = 'ri-image-line im-image-chip-icon'
      icon.setAttribute('aria-hidden', 'true')

      const label = document.createElement('span')
      label.className = 'im-image-chip-label'

      const syncChip = () => {
        const id = chipIdForAttrs(currentNode.attrs)
        if (currentNode.attrs.index != null) {
          dom.setAttribute('data-chat-attachment', String(currentNode.attrs.index))
          dom.removeAttribute('data-chat-attachment-key')
        } else {
          dom.setAttribute('data-chat-attachment-key', String(currentNode.attrs.attachmentKey || ''))
          dom.removeAttribute('data-chat-attachment')
        }
        dom.setAttribute('data-chip-id', id)
        const num = props.getImageNumber?.({
          key: currentNode.attrs.attachmentKey || undefined,
          index: currentNode.attrs.index,
        })
        const nextText = num != null ? `图片 #${num}` : '图片'
        if (label.textContent !== nextText) {
          label.textContent = nextText
        }
        const name = String(currentNode.attrs.name || '图片')
        const aria = num != null ? `图片 #${num} · ${name}` : name
        dom.setAttribute('aria-label', aria)
        dom.title = `点击预览 ${aria}`
        dom.classList.toggle('is-highlighted', Boolean(id && props.highlightedImageId === id))
      }

      syncChip()
      imageRefreshers.add(syncChip)

      const onEnter = () => {
        const id = chipIdForAttrs(currentNode.attrs)
        if (id) emit('hoverImage', id)
      }
      const onLeave = () => {
        emit('hoverImage', null)
      }
      const onMouseDown = (event: MouseEvent) => {
        // 阻止点击芯片时造成文本选区抖动，同时保留预览点击响应
        if (event.button === 0) event.preventDefault()
      }
      const onClick = (event: MouseEvent) => {
        event.preventDefault()
        event.stopPropagation()
        const id = chipIdForAttrs(currentNode.attrs)
        if (id) emit('previewImage', id)
      }

      dom.addEventListener('pointerenter', onEnter)
      dom.addEventListener('pointerleave', onLeave)
      dom.addEventListener('mousedown', onMouseDown)
      dom.addEventListener('click', onClick)

      dom.append(icon, label)
      return {
        dom,
        update(updatedNode) {
          if (updatedNode.type.name !== 'chatImage') return false
          currentNode = updatedNode
          syncChip()
          return true
        },
        stopEvent(event) {
          return event.type === 'click' || event.type === 'mousedown'
        },
        destroy() {
          imageRefreshers.delete(syncChip)
          dom.removeEventListener('pointerenter', onEnter)
          dom.removeEventListener('pointerleave', onLeave)
          dom.removeEventListener('mousedown', onMouseDown)
          dom.removeEventListener('click', onClick)
        },
      }
    }
  },
})

const editor = useEditor({
  editable: !props.readonly,
  extensions: [
    chatTextStyle,
    inlineEmoji,
    inlineImage,
    StarterKit.configure({ heading: { levels: [1, 2, 3] }, link: { openOnClick: false } }),
  ],
  content: props.html
    ? safeChatHtml(props.html)
    : {
        type: 'doc',
        content: props.text
          .split('\n')
          .map((text) => ({ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] })),
      },
  editorProps: {
    handleDOMEvents: {
      compositionend() {
        queueMicrotask(() => emit('caret'))
        return false
      },
    },
    attributes: {
      role: 'textbox',
      'aria-multiline': 'true',
      'aria-label': '编辑消息正文',
      'data-placeholder': props.placeholder,
    },
  },
  onFocus() {
    emit('focus')
  },
  onUpdate({ editor }) {
    emit('change', editor.getText({ blockSeparator: '\n' }), editor.getHTML())
    if (!editor.view.composing) emit('caret')
  },
  onSelectionUpdate({ editor }) {
    if (!editor.view.composing) emit('caret')
  },
})

watch(
  [() => props.imageVersion, () => props.highlightedImageId],
  () => {
    // 原地更新芯片编号文本与高亮样式，绝不重建 DOM 或调用 setContent，保护中文 IME 组合态
    imageRefreshers.forEach((refresh) => refresh())
  },
)
watch(() => props.readonly, (value) => editor.value?.setEditable(!value, false))

watch(
  () => props.placeholder,
  (value) => {
    editor.value?.setOptions({
      editorProps: {
        ...editor.value.options.editorProps,
        attributes: {
          role: 'textbox',
          'aria-multiline': 'true',
          'aria-label': '编辑消息正文',
          'data-placeholder': value,
        },
      },
    })
  },
)

onBeforeUnmount(() => {
  imageRefreshers.clear()
})

const controls = [
  ['加粗', 'ri-bold', 'toggleBold', 'bold'],
  ['斜体', 'ri-italic', 'toggleItalic', 'italic'],
  ['下划线', 'ri-underline', 'toggleUnderline', 'underline'],
  ['删除线', 'ri-strikethrough', 'toggleStrike', 'strike'],
  ['编号列表', 'ri-list-ordered', 'toggleOrderedList', 'orderedList'],
  ['项目列表', 'ri-list-unordered', 'toggleBulletList', 'bulletList'],
  ['引用', 'ri-double-quotes-l', 'toggleBlockquote', 'blockquote'],
  ['代码', 'ri-code-s-slash-line', 'toggleCode', 'code'],
] as const

const sizeOptions: ReadonlyArray<{ value: ChatTextSize; label: string; title: string }> = [
  { value: 'sm', label: '小', title: '小号字 (12px)' },
  { value: 'md', label: '默认', title: '默认字号 (14px)' },
  { value: 'lg', label: '大', title: '大号字 (17px)' },
]

const colorOptions: ReadonlyArray<{ value: ChatTextColor | null; tone: string; label: string }> = [
  { value: null, tone: 'default', label: '默认字体色' },
  { value: 'gray', tone: 'gray', label: '柔灰' },
  { value: 'red', tone: 'red', label: '警示红' },
  { value: 'orange', tone: 'orange', label: '暖橙' },
  { value: 'green', tone: 'green', label: '成功绿' },
  { value: 'blue', tone: 'blue', label: '重点蓝' },
  { value: 'purple', tone: 'purple', label: '强调紫' },
]

const activeSize = computed<ChatTextSize>(() => {
  const raw = editor.value?.getAttributes('chatTextStyle')?.size as string | null | undefined
  return normalizeChatSize(raw) ?? 'md'
})

const activeColor = computed<ChatTextColor | null>(() => {
  const raw = editor.value?.getAttributes('chatTextStyle')?.color as string | null | undefined
  return normalizeChatColor(raw)
})

function applySize(size: ChatTextSize) {
  const ed = editor.value
  if (!ed || ed.view.composing) return
  ed.chain().focus().setChatSize(size).run()
}

function applyColor(color: ChatTextColor | null) {
  const ed = editor.value
  if (!ed || ed.view.composing) return
  ed.chain().focus().setChatColor(color).run()
}

function clearFormatting() {
  const ed = editor.value
  if (!ed || ed.view.composing) return
  ed.chain().focus().clearChatFormatting().run()
}

function link() {
  const href = window.prompt('输入链接地址', editor.value?.getAttributes('link').href || 'https://')
  if (href === null) return
  const chain = editor.value?.chain().focus().extendMarkRange('link')
  if (!href) chain?.unsetLink().run()
  else if (/^https?:\/\//i.test(href)) chain?.setLink({ href }).run()
}

function textBeforeCaret() {
  const selection = editor.value?.state.selection
  return selection?.empty
    ? selection.$from.parent.textBetween(0, selection.$from.parentOffset, '', '￼')
    : ''
}

function inspectCurrentOrderedLine(state: EditorState) {
  const { selection } = state
  const { $from, $to } = selection
  // 仅在顶层普通段落中处理纯文本序号续行，不干扰列表项或代码块
  if ($from.depth !== 1 || $from.parent.type.name !== 'paragraph') return null
  if (!$from.sameParent($to)) return null

  const parent = $from.parent
  const blockStart = $from.start()
  const caretOffset = $from.parentOffset

  // 按 hardBreak 划分当前逻辑行边界
  let lineStartOffset = 0
  let lineEndOffset = parent.content.size
  parent.forEach((child, offset) => {
    if (child.type.name !== 'hardBreak') return
    const breakEnd = offset + child.nodeSize
    if (breakEnd <= caretOffset) {
      lineStartOffset = breakEnd
    } else if (offset >= caretOffset && lineEndOffset === parent.content.size) {
      lineEndOffset = offset
    }
  })

  // 收集行首连续纯文本用于匹配前缀，同时检测本行是否包含图片/表情等非文本原子节点
  let leadingText = ''
  let hitNonText = false
  let hasNonTextNodes = false
  parent.forEach((child, offset) => {
    const childEnd = offset + child.nodeSize
    if (childEnd <= lineStartOffset || offset >= lineEndOffset) return
    if (child.isText) {
      if (!hitNonText) leadingText += child.text ?? ''
    } else {
      hitNonText = true
      hasNonTextNodes = true
    }
  })

  const match = matchOrderedListPrefix(leadingText)
  if (!match) return null

  const prefixFrom = blockStart + lineStartOffset
  const prefixTo = prefixFrom + match.prefixLength
  const lineSize = lineEndOffset - lineStartOffset
  const isEmptyPrefixOnly =
    !hasNonTextNodes &&
    lineSize === match.prefixLength &&
    selection.empty &&
    selection.from === prefixTo

  return {
    match,
    prefixFrom,
    prefixTo,
    isEmptyPrefixOnly,
  }
}

defineExpose({
  toggleBold() {
    if (editor.value?.view.composing) return
    editor.value?.chain().focus().toggleBold().run()
  },
  toggleItalic() {
    if (editor.value?.view.composing) return
    editor.value?.chain().focus().toggleItalic().run()
  },
  toggleUnderline() {
    if (editor.value?.view.composing) return
    editor.value?.chain().focus().toggleUnderline().run()
  },
  setSize(size: ChatTextSize) {
    applySize(size)
  },
  setColor(color: ChatTextColor | null) {
    applyColor(color)
  },
  clearFormatting,
  handleOrderedListEnter() {
    const ed = editor.value
    if (!ed || ed.view.composing || !ed.isEditable) return false
    const info = inspectCurrentOrderedLine(ed.state)
    if (!info) return false

    const { selection } = ed.state
    if (selection.from < info.prefixTo) return false

    ed.view.dispatch(closeHistory(ed.state.tr))
    const currentState = ed.state
    if (info.isEmptyPrefixOnly) {
      const tr = currentState.tr.delete(info.prefixFrom, info.prefixTo).scrollIntoView()
      ed.view.dispatch(tr)
      return true
    }

    let tr = currentState.tr
    if (!currentState.selection.empty) {
      tr = tr.delete(currentState.selection.from, currentState.selection.to)
    }
    if (!canSplit(tr.doc, tr.selection.from)) return false
    tr = tr.split(tr.selection.from)
    tr = tr.insertText(info.match.nextPrefix, tr.selection.from).scrollIntoView()
    ed.view.dispatch(tr)
    return true
  },
  handleOrderedListBackspace() {
    const ed = editor.value
    if (!ed || ed.view.composing || !ed.isEditable) return false
    const info = inspectCurrentOrderedLine(ed.state)
    if (!info || !info.isEmptyPrefixOnly) return false

    ed.view.dispatch(closeHistory(ed.state.tr))
    const tr = ed.state.tr.delete(info.prefixFrom, info.prefixTo).scrollIntoView()
    ed.view.dispatch(tr)
    return true
  },
  mentionAtCaret() {
    const selection = editor.value?.state.selection
    return selection?.empty ? chatMentionAt(textBeforeCaret(), selection.from) : undefined
  },
  slashAtCaret(): ChatSlashTrigger | undefined {
    const ed = editor.value
    const selection = ed?.state.selection
    if (!ed || !selection?.empty) return undefined
    if (selection.$from.parent.type.name === 'codeBlock' || ed.isActive('code')) return undefined
    const before = textBeforeCaret()
    const match = chatSlashTriggerAt(before, before.length)
    if (!match) return undefined
    const offsetDelta = before.length - match.from
    return {
      from: selection.from - offsetDelta,
      to: selection.from,
      query: match.query,
    }
  },
  replaceSlashRange(range: ChatSlashTrigger, text: string) {
    const chain = editor.value?.chain().focus().deleteRange({ from: range.from, to: range.to })
    if (!chain) return
    if (text) chain.insertContent({ type: 'text', text }).run()
    else chain.run()
  },
  insertSlashCodeBlock(range: ChatSlashTrigger) {
    editor.value
      ?.chain()
      .focus()
      .deleteRange({ from: range.from, to: range.to })
      .setCodeBlock()
      .run()
  },
  replaceMention(range: ChatMention, name: string) {
    editor.value?.chain().focus().insertContentAt(range, { type: 'text', text: '@' + name + ' ' }).run()
  },
  insertMentionTrigger() {
    const prefix = /[\p{L}\p{N}]$/u.test(textBeforeCaret()) ? ' ' : ''
    editor.value?.chain().focus().insertContent({ type: 'text', text: prefix + '@' }).run()
  },
  mentionAccessibility(menuId?: string, optionId?: string) {
    const input = editor.value?.view.dom
    if (!input) return
    if (menuId) {
      input.setAttribute('aria-controls', menuId)
      input.setAttribute('aria-autocomplete', 'list')
      if (optionId) input.setAttribute('aria-activedescendant', optionId)
    } else {
      input.removeAttribute('aria-controls')
      input.removeAttribute('aria-autocomplete')
    }
    if (!optionId) input.removeAttribute('aria-activedescendant')
  },
  selectPlainRange(from: number, to: number) {
    const pos = (offset: number) => offset + props.text.slice(0, offset).split('\n').length
    editor.value?.commands.setTextSelection({ from: pos(from), to: pos(to) })
  },
  insertEmoji(emoji: ChatEmoji) {
    editor.value
      ?.chain()
      .focus()
      .insertContent({ type: 'chatEmoji', attrs: { key: emoji.key, label: emoji.label } })
      .run()
  },
  insertImage(attachmentKey: string, name: string) {
    const ed = editor.value
    if (!ed) return
    ed.view.dispatch(closeHistory(ed.state.tr))
    ed.chain().focus().insertContent({ type: 'chatImage', attrs: { attachmentKey, name } }).run()
  },
  removeImage(attachmentKey: string) {
    const ed = editor.value
    if (!ed) return
    const ranges: { from: number; to: number }[] = []
    ed.state.doc.descendants((node, pos) => {
      if (node.type.name === 'chatImage' && node.attrs.attachmentKey === attachmentKey) {
        ranges.push({ from: pos, to: pos + node.nodeSize })
      }
    })
    if (!ranges.length) return
    ed.view.dispatch(closeHistory(ed.state.tr))
    let chain = ed.chain().focus()
    for (let i = ranges.length - 1; i >= 0; i--) {
      chain = chain.deleteRange(ranges[i]!)
    }
    chain.run()
  },
  removeSavedImage(index: number) {
    const ed = editor.value
    if (!ed) return
    const ranges: { from: number; to: number }[] = []
    ed.state.doc.descendants((node, pos) => {
      if (node.type.name === 'chatImage' && node.attrs.index === index) {
        ranges.push({ from: pos, to: pos + node.nodeSize })
      }
    })
    if (!ranges.length) return
    ed.view.dispatch(closeHistory(ed.state.tr))
    let chain = ed.chain().focus()
    for (let i = ranges.length - 1; i >= 0; i--) {
      chain = chain.deleteRange(ranges[i]!)
    }
    chain.run()
  },
  undo() {
    return editor.value?.commands.undo() ?? false
  },
  redo() {
    return editor.value?.commands.redo() ?? false
  },
  insert(text: string) {
    editor.value?.chain().focus().insertContent({ type: 'text', text }).run()
  },
  appendText(text: string) {
    const paragraphs = text.split('\n').map((line) => ({
      type: 'paragraph',
      content: line ? [{ type: 'text', text: line }] : [],
    }))
    const instance = editor.value
    if (!instance) return
    const end = instance.state.doc.content.size
    instance
      .chain()
      .focus('end')
      .insertContentAt(instance.isEmpty ? { from: 0, to: end } : end, paragraphs)
      .run()
  },
  focus(position?: 'end') {
    editor.value?.commands.focus(position)
  },
})
</script>
<template>
  <div v-if="toolbar" role="toolbar" aria-label="文本格式" class="im-row im-format">
    <button
      v-for="[label, icon, command, mark] in controls"
      :key="label"
      type="button"
      class="im-icon"
      :class="{ 'is-active': editor?.isActive(mark) }"
      :aria-pressed="editor?.isActive(mark) ? 'true' : 'false'"
      :aria-label="label"
      :title="label"
      @mousedown.prevent
      @click="editor?.chain().focus()[command]().run()"
    >
      <WaoActionIcon :icon="icon" />
    </button>
    <button
      type="button"
      class="im-icon"
      :class="{ 'is-active': editor?.isActive('link') }"
      :aria-pressed="editor?.isActive('link') ? 'true' : 'false'"
      aria-label="插入链接"
      title="插入链接"
      @mousedown.prevent
      @click="link"
    >
      <WaoActionIcon icon="ri-link" />
    </button>

    <span class="im-format-sep" aria-hidden="true" />

    <div class="im-format-sizes" role="group" aria-label="字号">
      <button
        v-for="opt in sizeOptions"
        :key="opt.value"
        type="button"
        class="im-format-size-btn"
        :class="{ 'is-active': activeSize === opt.value }"
        :data-chat-size-btn="opt.value"
        :aria-pressed="activeSize === opt.value ? 'true' : 'false'"
        :aria-label="opt.title"
        :title="opt.title"
        @mousedown.prevent
        @click="applySize(opt.value)"
      >
        {{ opt.label }}
      </button>
    </div>

    <span class="im-format-sep" aria-hidden="true" />

    <div class="im-format-colors" role="group" aria-label="字体颜色">
      <button
        v-for="opt in colorOptions"
        :key="opt.tone"
        type="button"
        class="im-color-swatch"
        :class="{ 'is-active': activeColor === opt.value }"
        :data-swatch-tone="opt.tone"
        :data-chat-color-btn="opt.value ?? ''"
        :aria-pressed="activeColor === opt.value ? 'true' : 'false'"
        :aria-label="opt.label"
        :title="opt.label"
        @mousedown.prevent
        @click="applyColor(opt.value)"
      >
        <span class="im-color-swatch-dot" aria-hidden="true" />
      </button>
    </div>

    <span class="im-format-sep" aria-hidden="true" />

    <button
      type="button"
      class="im-icon"
      data-chat-clear-format
      aria-label="清除格式"
      title="清除格式"
      @mousedown.prevent
      @click="clearFormatting"
    >
      <WaoActionIcon icon="ri-format-clear" />
    </button>
  </div>
  <slot />
  <EditorContent :editor="editor" class="im-rich" />
</template>
