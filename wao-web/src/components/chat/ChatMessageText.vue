<script setup lang="ts">
import { computed } from 'vue'
import { safeChatHtml } from '@/utils/chatFormatting'
import type { MessageSegment } from '@/utils/chatMessageSegments'

const props = defineProps<{ segment: Extract<MessageSegment, { kind: 'html' | 'text' }> }>()
const rendered = computed(() => {
  const holder = document.createElement('div')
  if (props.segment.kind === 'html') holder.innerHTML = safeChatHtml(props.segment.html)
  else holder.textContent = props.segment.text
  const walker = document.createTreeWalker(holder, NodeFilter.SHOW_TEXT)
  const texts: Text[] = []
  while (walker.nextNode()) texts.push(walker.currentNode as Text)
  for (const node of texts) {
    if (node.parentElement?.closest('a,code,pre')) continue
    const content = node.data
    const matches = content.matchAll(/https?:\/\/[^\s<>"'，。！？；、【】《》]+/gi)
    const parts = document.createDocumentFragment()
    let end = 0
    for (const match of matches) {
      const url = match[0].replace(/[.,!?:;]+$/, '').replace(/\)$/, suffix => match[0].includes('(') ? suffix : '')
      try { new URL(url) } catch { continue }
      parts.append(content.slice(end, match.index))
      const a = document.createElement('a')
      a.href = url
      a.textContent = url
      parts.append(a)
      end = match.index + url.length
    }
    if (end) { parts.append(content.slice(end)); node.replaceWith(parts) }
  }
  for (const a of holder.querySelectorAll<HTMLAnchorElement>('a[href]')) {
    a.target = '_blank'
    a.rel = 'noopener noreferrer'
  }
  return holder.innerHTML
})

</script>

<template>
  <div :class="segment.kind === 'html' ? 'im-formatted' : 'im-body'" v-html="rendered" />
</template>
