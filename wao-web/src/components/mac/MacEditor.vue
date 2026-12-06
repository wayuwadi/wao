<script setup lang="ts">
import { EditorContent, useEditor } from '@tiptap/vue-3'
import StarterKit from '@tiptap/starter-kit'
import { Markdown } from '@tiptap/markdown'
import { ref } from 'vue'
const props = defineProps<{ document?: object | null; body: string }>()
const emit = defineEmits<{ edit: [document: object, markdown: string] }>()
const unsupported = ref(false)
const editor = useEditor({
  extensions: [StarterKit.configure({ link: { openOnClick: false } }), Markdown],
  content: props.document || {
    type: 'doc',
    content: props.body
      .split('\n')
      .map((t) => ({ type: 'paragraph', content: t ? [{ type: 'text', text: t }] : [] })),
  },
  enableContentCheck: true,
  onContentError: () => {
    unsupported.value = true
  },
  onUpdate: ({ editor }) => {
    if (!unsupported.value) emit('edit', editor.getJSON(), editor.getMarkdown())
  },
})
</script>
<template>
  <template v-if="unsupported"
    ><p>包含扩展内容，已保护原文。请在网页版编辑。</p>
    <pre>{{ body }}</pre>
  </template>
  <template v-else-if="editor">
    <div class="format">
      <button @mousedown.prevent="editor.chain().focus().toggleHeading({ level: 2 }).run()">
        标题
      </button>
      <button @mousedown.prevent="editor.chain().focus().toggleBold().run()"><b>粗体</b></button>
      <button @mousedown.prevent="editor.chain().focus().toggleItalic().run()"><i>斜体</i></button>
      <button @mousedown.prevent="editor.chain().focus().toggleBulletList().run()">列表</button>
      <button @mousedown.prevent="editor.chain().focus().toggleBlockquote().run()">引用</button>
      <button @mousedown.prevent="editor.chain().focus().toggleCodeBlock().run()">代码</button>
    </div>
    <EditorContent :editor="editor" />
  </template>
</template>
