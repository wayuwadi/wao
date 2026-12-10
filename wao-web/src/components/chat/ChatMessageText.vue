<script setup lang="ts">
import { computed } from 'vue'
import { safeChatHtml } from '@/utils/chatFormatting'
import { chatLinkUrl } from '@/utils/chatLinks'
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
      if (!chatLinkUrl(url)) continue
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
    if (!chatLinkUrl(a.href)) {
      a.removeAttribute('href')
      continue
    }
    a.target = '_blank'
    a.rel = 'noopener noreferrer'
    const options = document.createElement('button')
    options.type = 'button'
    options.className = 'im-link-options'
    options.title = '链接打开方式'
    options.setAttribute('aria-label', options.title)
    options.setAttribute('aria-haspopup', 'menu')
    const icon = document.createElement('i')
    icon.className = 'ri-arrow-down-s-line'
    icon.setAttribute('aria-hidden', 'true')
    options.append(icon)
    a.after(options)
  }
  return holder.innerHTML
})

</script>

<template>
  <div :class="segment.kind === 'html' ? 'im-formatted' : 'im-body'" v-html="rendered" />
</template>

<style scoped>
:deep(.im-link-options) {
  display: inline-grid;
  place-items: center;
  min-width: 1.5em;
  min-height: 1.5em;
  margin-inline-start: .15em;
  padding: 0;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-primary-text);
  cursor: pointer;
  vertical-align: middle;
}
:deep(.im-link-options:hover), :deep(.im-link-options:focus-visible) { background: var(--wao-primary-soft); }
</style>
