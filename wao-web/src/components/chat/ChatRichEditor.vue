<script setup lang="ts">
import { onBeforeUnmount, watch } from 'vue'
import { EditorContent, useEditor } from '@tiptap/vue-3'
import StarterKit from '@tiptap/starter-kit'
import { safeChatHtml } from '@/utils/chatFormatting'
import { Node } from '@tiptap/core'
import { chatMentionAt, type ChatMention } from '@/utils/chatMentions'
import { nativeEmoji, type ChatEmoji } from '@/utils/chatEmoji'
import WaoActionIcon from '@/components/ui/WaoActionIcon.vue'

const props = defineProps<{
  text: string
  html: string
  toolbar: boolean
  placeholder: string
  readonly?: boolean
  savedImageUrl?: (index: number) => string
  resolveImage?: (key: string) => File | undefined
  imageVersion?: number
}>()
const emit = defineEmits<{ change: [text: string, html: string]; focus: []; caret: [] }>()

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
        getAttrs: el => props.savedImageUrl && /^\d+$/.test(el.getAttribute('data-chat-attachment') || '')
          ? { index: Number(el.getAttribute('data-chat-attachment')), name: el.getAttribute('aria-label') || '图片' } : false,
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
        [node.attrs.index == null ? 'data-chat-attachment-key' : 'data-chat-attachment']: node.attrs.index ?? node.attrs.attachmentKey,
        'aria-label': node.attrs.name,
      },
    ]
  },
  renderText() {
    return ''
  },
  addNodeView() {
    return ({ node, editor: tipEditor, getPos }) => {
      const dom = document.createElement('span')
      dom.className = 'im-inline-image'
      dom.contentEditable = 'false'
      dom.setAttribute('data-chat-attachment-key', node.attrs.attachmentKey)
      dom.setAttribute('aria-label', node.attrs.name)

      const img = document.createElement('img')
      img.alt = node.attrs.name || '图片'
      const remove = document.createElement('button')
      remove.type = 'button'
      remove.className = 'im-remove-image'
      remove.setAttribute('aria-label', '移除 ' + (node.attrs.name || '图片'))
      remove.title = '移除图片'
      remove.innerHTML = '<i class="ri-close-line"></i>'

      let currentUrl = ''
      let boundFile: File | undefined
      const syncSource = () => {
        if (node.attrs.index != null && props.savedImageUrl) {
          img.src = props.savedImageUrl(node.attrs.index)
          return
        }
        const file = props.resolveImage?.(node.attrs.attachmentKey)
        if (file === boundFile && currentUrl) return
        if (currentUrl) {
          URL.revokeObjectURL(currentUrl)
          currentUrl = ''
        }
        boundFile = file
        if (file) {
          currentUrl = URL.createObjectURL(file)
          img.src = currentUrl
        } else {
          img.removeAttribute('src')
        }
      }
      syncSource()
      imageRefreshers.add(syncSource)

      remove.addEventListener('mousedown', (event) => {
        event.preventDefault()
      })
      remove.addEventListener('click', (event) => {
        event.preventDefault()
        event.stopPropagation()
        const pos = typeof getPos === 'function' ? getPos() : undefined
        if (typeof pos === 'number') {
          tipEditor
            .chain()
            .focus()
            .deleteRange({ from: pos, to: pos + node.nodeSize })
            .run()
        }
      })

      dom.append(img)
      if (node.attrs.index == null) dom.append(remove)
      return {
        dom,
        stopEvent(event) {
          return event.target === remove || remove.contains(event.target as globalThis.Node | null)
        },
        destroy() {
          imageRefreshers.delete(syncSource)
          if (currentUrl) {
            URL.revokeObjectURL(currentUrl)
            currentUrl = ''
          }
        },
      }
    }
  },
})

const editor = useEditor({
  editable: !props.readonly,
  extensions: [
    inlineEmoji,
    inlineImage,
    StarterKit.configure({ heading: false, link: { openOnClick: false } }),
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
  () => props.imageVersion,
  () => {
    imageRefreshers.forEach((refresh) => refresh())
  },
)
watch(() => props.readonly, value => editor.value?.setEditable(!value, false))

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
  ['加粗', 'ri-bold', 'toggleBold'],
  ['删除线', 'ri-strikethrough', 'toggleStrike'],
  ['斜体', 'ri-italic', 'toggleItalic'],
  ['下划线', 'ri-underline', 'toggleUnderline'],
  ['编号列表', 'ri-list-ordered', 'toggleOrderedList'],
  ['项目列表', 'ri-list-unordered', 'toggleBulletList'],
  ['引用', 'ri-double-quotes-l', 'toggleBlockquote'],
  ['代码', 'ri-code-s-slash-line', 'toggleCode'],
] as const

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
defineExpose({
  mentionAtCaret() {
    const selection = editor.value?.state.selection
    return selection?.empty ? chatMentionAt(textBeforeCaret(), selection.from) : undefined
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
  restoreImages(indices: number[]) {
    editor.value?.chain().focus('end').insertContent(indices.map(index => ({
      type: 'chatImage', attrs: { index },
    }))).run()
  },
  insertImage(attachmentKey: string, name: string) {
    const ed = editor.value
    if (ed?.chain().focus().insertContent({ type: 'chatImage', attrs: { attachmentKey, name } }).run()) {
      ed.commands.splitBlock()
    }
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
    for (let i = ranges.length - 1; i >= 0; i--) {
      const range = ranges[i]!
      ed.commands.deleteRange(range)
    }
  },
  insert(text: string) {
    editor.value?.chain().focus().insertContent({ type: 'text', text }).run()
  },
  appendText(text: string) {
    const paragraphs = text.split('\n').map(line => ({
      type: 'paragraph',
      content: line ? [{ type: 'text', text: line }] : [],
    }))
    const instance = editor.value
    if (!instance) return
    const end = instance.state.doc.content.size
    instance.chain().focus('end').insertContentAt(instance.isEmpty ? { from: 0, to: end } : end, paragraphs).run()
  },
  focus(position?: 'end') {
    editor.value?.commands.focus(position)
  },
})
</script>
<template>
  <div v-if="toolbar" role="toolbar" aria-label="文本格式" class="im-row im-format">
    <button
      v-for="[label, icon, command] in controls"
      :key="label"
      type="button"
      class="im-icon"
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
      aria-label="插入链接"
      title="插入链接"
      @mousedown.prevent
      @click="link"
    >
      <WaoActionIcon icon="ri-link" />
    </button>
  </div>
  <slot />
  <EditorContent :editor="editor" class="im-rich" />
</template>
