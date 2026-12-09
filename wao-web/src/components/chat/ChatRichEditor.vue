<script setup lang="ts">
import { EditorContent, useEditor } from '@tiptap/vue-3'
import StarterKit from '@tiptap/starter-kit'
import { safeChatHtml } from '@/utils/chatFormatting'
const props = defineProps<{ text: string; html: string; toolbar: boolean }>()
const emit = defineEmits<{ change: [text: string, html: string] }>()
const editor = useEditor({
  extensions: [StarterKit.configure({ heading: false, link: { openOnClick: false } })],
  content: props.html
    ? safeChatHtml(props.html)
    : {
        type: 'doc',
        content: props.text
          .split('\n')
          .map((text) => ({ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] })),
      },
  editorProps: {
    attributes: { role: 'textbox', 'aria-multiline': 'true', 'aria-label': '编辑消息正文' },
  },
  onUpdate({ editor }) {
    emit('change', editor.getText({ blockSeparator: '\n' }), editor.getHTML())
  },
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
defineExpose({
  insert(text: string) {
    editor.value?.chain().focus().insertContent({ type: 'text', text }).run()
  },
  focus() {
    editor.value?.commands.focus()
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
      <i :class="icon" />
    </button>
    <button
      type="button"
      class="im-icon"
      aria-label="插入链接"
      title="插入链接"
      @mousedown.prevent
      @click="link"
    >
      <i class="ri-link" />
    </button>
  </div>
  <slot />
  <EditorContent :editor="editor" class="im-rich" />
</template>
