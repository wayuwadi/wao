<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import {
  htmlElementToPlainText,
  looksLikeMarkdown,
  renderChatMarkdown,
  safeChatHtml,
} from '@/utils/chatFormatting'
import { chatLinkUrl } from '@/utils/chatLinks'
import type { MessageSegment } from '@/utils/chatMessageSegments'

const props = defineProps<{
  segment: Extract<MessageSegment, { kind: 'html' | 'text' }>
  highlightedAttachmentIdx?: number | null
}>()
const emit = defineEmits<{
  previewAttachment: [idx: number]
  hoverAttachment: [idx: number | null]
}>()

const rootRef = ref<HTMLElement>()

const isMarkdown = computed(
  () => props.segment.kind === 'text' && looksLikeMarkdown(props.segment.text),
)
const isRichRendered = computed(() => props.segment.kind === 'html' || isMarkdown.value)

const rendered = computed(() => {
  const holder = document.createElement('div')
  if (props.segment.kind === 'html') {
    holder.innerHTML = safeChatHtml(props.segment.html)
  } else if (isMarkdown.value) {
    holder.innerHTML = renderChatMarkdown(props.segment.text)
  } else {
    holder.textContent = props.segment.text
  }

  for (const span of Array.from(holder.querySelectorAll<HTMLElement>('span[data-chat-attachment]'))) {
    const rawIdx = span.getAttribute('data-chat-attachment')
    if (rawIdx == null || !/^\d+$/.test(rawIdx)) {
      span.remove()
      continue
    }
    const rawAria = span.getAttribute('aria-label') || ''
    const match = /^(\d+):(.*)$/.exec(rawAria)
    const num = match?.[1] || ''
    const name = (match?.[2] ?? rawAria) || '图片'
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'im-bubble-image-chip'
    btn.setAttribute('data-chip-attachment-index', rawIdx)
    if (num) btn.setAttribute('data-image-number', num)
    const label = num ? `查看图片 #${num} · ${name}` : `查看图片 ${name}`
    btn.setAttribute('aria-label', label)
    btn.title = label
    const icon = document.createElement('i')
    icon.className = 'ri-image-line'
    icon.setAttribute('aria-hidden', 'true')
    const text = document.createElement('span')
    text.textContent = num ? `#${num}` : '图片'
    btn.append(icon, text)
    span.replaceWith(btn)
  }

  const walker = document.createTreeWalker(holder, NodeFilter.SHOW_TEXT)
  const texts: Text[] = []
  while (walker.nextNode()) texts.push(walker.currentNode as Text)
  for (const node of texts) {
    if (node.parentElement?.closest('a,code,pre,button')) continue
    const content = node.data
    const matches = content.matchAll(/https?:\/\/[^\s<>"'，。！？；、【】《》]+/gi)
    const parts = document.createDocumentFragment()
    let end = 0
    for (const match of matches) {
      const url = match[0]
        .replace(/[.,!?:;]+$/, '')
        .replace(/\)$/, (suffix) => (match[0].includes('(') ? suffix : ''))
      if (!chatLinkUrl(url)) continue
      parts.append(content.slice(end, match.index))
      const a = document.createElement('a')
      a.href = url
      a.textContent = url
      parts.append(a)
      end = match.index + url.length
    }
    if (end) {
      parts.append(content.slice(end))
      node.replaceWith(parts)
    }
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

function syncHighlights() {
  const el = rootRef.value
  if (!el) return
  for (const chip of el.querySelectorAll<HTMLButtonElement>('button.im-bubble-image-chip')) {
    const idx = Number(chip.getAttribute('data-chip-attachment-index'))
    chip.classList.toggle(
      'is-highlighted',
      props.highlightedAttachmentIdx != null && idx === props.highlightedAttachmentIdx,
    )
  }
}

watch([() => props.highlightedAttachmentIdx, rendered], () => void nextTick(syncHighlights), {
  immediate: true,
})

function chipIndexFromTarget(target: EventTarget | null): number | null {
  if (!(target instanceof Element)) return null
  const btn = target.closest<HTMLButtonElement>('button.im-bubble-image-chip')
  if (!btn) return null
  const idx = Number(btn.getAttribute('data-chip-attachment-index'))
  return Number.isInteger(idx) ? idx : null
}

function onClick(event: MouseEvent) {
  const idx = chipIndexFromTarget(event.target)
  if (idx === null) return
  event.preventDefault()
  event.stopPropagation()
  emit('previewAttachment', idx)
}

function onPointerOver(event: PointerEvent) {
  const idx = chipIndexFromTarget(event.target)
  if (idx !== null) emit('hoverAttachment', idx)
}

function onPointerOut(event: PointerEvent) {
  const fromIdx = chipIndexFromTarget(event.target)
  if (fromIdx === null) return
  const toIdx = chipIndexFromTarget(event.relatedTarget)
  if (toIdx !== fromIdx) emit('hoverAttachment', toIdx)
}

function onCopy(event: ClipboardEvent) {
  if (!isRichRendered.value || !event.clipboardData || !rootRef.value) return
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || !selection.rangeCount) return
  const range = selection.getRangeAt(0)
  if (!rootRef.value.contains(range.commonAncestorContainer)) return
  const container = document.createElement('div')
  container.append(range.cloneContents())
  container.querySelectorAll('button.im-link-options, button.im-bubble-image-chip').forEach((n) => n.remove())
  const plain = htmlElementToPlainText(container)
  if (!plain) return
  const html = safeChatHtml(container.innerHTML)
  event.clipboardData.setData('text/plain', plain)
  if (html) {
    event.clipboardData.setData('text/html', html)
  }
  event.preventDefault()
}
</script>

<template>
  <div
    ref="rootRef"
    :class="isRichRendered ? (isMarkdown ? 'im-formatted im-markdown-rendered' : 'im-formatted') : 'im-body'"
    @click="onClick"
    @pointerover="onPointerOver"
    @pointerout="onPointerOut"
    @copy="onCopy"
    v-html="rendered"
  />
</template>

<style scoped>
:deep(.im-link-options) {
  display: inline-grid;
  place-items: center;
  min-width: 1.5em;
  min-height: 1.5em;
  margin-inline-start: 0.15em;
  padding: 0;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-primary-text);
  cursor: pointer;
  vertical-align: middle;
}
:deep(.im-link-options:hover),
:deep(.im-link-options:focus-visible) {
  background: var(--wao-primary-soft);
}
:deep(button.im-bubble-image-chip) {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 1.45em;
  margin: 0 3px;
  padding: 0 6px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  line-height: 1;
  vertical-align: text-bottom;
  cursor: pointer;
  transition:
    background-color 0.14s ease,
    border-color 0.14s ease,
    color 0.14s ease;
}
:deep(button.im-bubble-image-chip i) {
  font-size: 1em;
  color: var(--wao-primary-text);
}
:deep(button.im-bubble-image-chip:hover),
:deep(button.im-bubble-image-chip:focus-visible),
:deep(button.im-bubble-image-chip.is-highlighted) {
  border-color: var(--wao-primary-line);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}
:deep(button.im-bubble-image-chip:focus-visible) {
  outline: 2px solid var(--wao-primary);
  outline-offset: 1px;
}
</style>
