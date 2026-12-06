<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref } from 'vue'
import { createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Excalidraw, serializeAsJSON } from '@excalidraw/excalidraw'
import '@excalidraw/excalidraw/index.css'
const props = defineProps<{ body: string }>()
const emit = defineEmits<{ edit: [scene: string] }>()
const host = ref<HTMLElement>()
let root: Root | undefined
let last = ''
onMounted(() => {
  root = createRoot(host.value!)
  root.render(
    createElement(Excalidraw, {
      initialData: JSON.parse(props.body),
      langCode: 'zh-CN',
      onChange: (elements, state, files) => {
        const signature = JSON.stringify([
          elements.map((e) => [e.id, e.versionNonce]),
          state.viewBackgroundColor,
          Object.keys(files),
        ])
        if (last && last !== signature)
          emit('edit', serializeAsJSON(elements, state, files, 'local'))
        last = signature
      },
    }),
  )
})
onBeforeUnmount(() => root?.unmount())
</script>
<template><div ref="host" style="height: calc(100vh - 195px); min-height: 280px" /></template>
