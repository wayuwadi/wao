<script lang="ts">
import { toRaw } from 'vue'
import type { Doc, RichDocNode } from '@/types'

export interface NoteSourceConversation {
  roomId: string
  seqs?: number[]
  seq?: number
  roomTitle?: string
}

export type NoteWithSourceConversation = Doc & {
  sourceConversation?: NoteSourceConversation | null
}

export type NoteSourceItem =
  | {
      kind: 'conversation'
      key: string
      roomId: string
      seq: number
      roomTitle: string
      label: string
    }
  | {
      kind: 'reading'
      key: string
      bookId: string
      noteId: string
      label: string
    }

interface LinkCandidate {
  href: string
  text: string
}

const MARKDOWN_LINK_RE = /\[([^\]]*)\]\(([^)\s]+)\)/g
const BARE_SOURCE_URL_RE = /(?:^|[\s(>])(\/(?:reading|communication)\?[^\s)>]+)/g

function collectRichDocLinks(node: RichDocNode | null | undefined, out: LinkCandidate[]) {
  const raw = node && typeof node === 'object' ? toRaw(node) : node
  if (!raw) return
  if (raw.type === 'text' && Array.isArray(raw.marks)) {
    for (const mark of raw.marks) {
      const rawMark = mark && typeof mark === 'object' ? toRaw(mark) : mark
      if (rawMark?.type !== 'link') continue
      const attrs = rawMark.attrs && typeof rawMark.attrs === 'object' ? toRaw(rawMark.attrs) : rawMark.attrs
      const href = typeof attrs?.href === 'string' ? attrs.href.trim() : ''
      if (href) {
        out.push({ href, text: (raw.text ?? '').trim() })
      }
    }
  }
  const children = raw.content ? toRaw(raw.content) : null
  if (Array.isArray(children)) {
    for (const child of children) {
      collectRichDocLinks(child, out)
    }
  }
}

function collectMarkdownLinks(markdown: string, out: LinkCandidate[]) {
  if (!markdown || (!markdown.includes('/reading?') && !markdown.includes('/communication?'))) {
    return
  }
  MARKDOWN_LINK_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = MARKDOWN_LINK_RE.exec(markdown)) !== null) {
    const href = (match[2] ?? '').trim()
    if (href.includes('/reading?') || href.includes('/communication?')) {
      out.push({ href, text: (match[1] ?? '').trim() })
    }
  }
  BARE_SOURCE_URL_RE.lastIndex = 0
  while ((match = BARE_SOURCE_URL_RE.exec(markdown)) !== null) {
    const href = (match[1] ?? '').trim()
    if (href) {
      out.push({ href, text: '' })
    }
  }
}

function cleanReadingLabel(raw: string): string {
  const trimmed = raw
    .trim()
    .replace(/^[—\-–\s]*(?:摘自|来自|来源[：:]?)\s*/u, '')
    .trim()
  return trimmed || '微信读书书摘'
}

function parseSourceUrl(href: string): URL | null {
  const trimmed = href.trim()
  if (!trimmed) return null
  if (!trimmed.startsWith('/reading?') && !trimmed.startsWith('/communication?')) {
    if (!/^https?:\/\//i.test(trimmed)) return null
  }
  try {
    const parsed = new URL(trimmed, 'https://wao.local')
    if (parsed.pathname === '/reading' || parsed.pathname === '/communication') {
      return parsed
    }
    return null
  } catch {
    return null
  }
}

export function extractNoteSources(input: {
  sourceConversation?: NoteSourceConversation | null
  markdown?: string | null
  document?: RichDocNode | null
  resolveRoomTitle?: (roomId: string) => string | undefined
}): NoteSourceItem[] {
  const items: NoteSourceItem[] = []
  const seen = new Set<string>()

  const sc = input.sourceConversation
  if (sc && typeof sc.roomId === 'string' && sc.roomId.trim()) {
    const roomId = sc.roomId.trim()
    const seq =
      typeof sc.seq === 'number' && Number.isFinite(sc.seq) && sc.seq > 0
        ? Math.floor(sc.seq)
        : (sc.seqs ?? []).find((n) => typeof n === 'number' && Number.isFinite(n) && n > 0)
    if (seq) {
      const key = `conv:${roomId}:${seq}`
      if (!seen.has(key)) {
        seen.add(key)
        const roomTitle = sc.roomTitle?.trim() || input.resolveRoomTitle?.(roomId)?.trim() || ''
        items.push({
          kind: 'conversation',
          key,
          roomId,
          seq,
          roomTitle,
          label: roomTitle || '原会话',
        })
      }
    }
  }

  const candidates: LinkCandidate[] = []
  collectRichDocLinks(input.document, candidates)
  if (input.markdown) {
    collectMarkdownLinks(input.markdown, candidates)
  }

  for (const candidate of candidates) {
    const url = parseSourceUrl(candidate.href)
    if (!url) continue
    if (url.pathname === '/reading') {
      const bookId = url.searchParams.get('book')?.trim() || ''
      const noteId = url.searchParams.get('note')?.trim() || ''
      if (!bookId) continue
      const key = `reading:${bookId}:${noteId}`
      if (seen.has(key)) continue
      seen.add(key)
      items.push({
        kind: 'reading',
        key,
        bookId,
        noteId,
        label: cleanReadingLabel(candidate.text),
      })
    } else if (url.pathname === '/communication') {
      const roomId = url.searchParams.get('room')?.trim() || ''
      const rawSeq = Number(url.searchParams.get('message'))
      if (!roomId || !Number.isFinite(rawSeq) || rawSeq <= 0) continue
      const seq = Math.floor(rawSeq)
      const key = `conv:${roomId}:${seq}`
      if (seen.has(key)) continue
      seen.add(key)
      const roomTitle = input.resolveRoomTitle?.(roomId)?.trim() || candidate.text.trim() || ''
      items.push({
        kind: 'conversation',
        key,
        roomId,
        seq,
        roomTitle,
        label: roomTitle || '原会话',
      })
    }
  }

  return items
}
</script>

<script setup lang="ts">
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { useConversations } from '@/stores/conversations'

const props = defineProps<{
  note: NoteWithSourceConversation
  markdown?: string | null
  document?: RichDocNode | null
}>()

const emit = defineEmits<{
  navigate: [source: NoteSourceItem]
}>()

const router = useRouter()
const conversations = useConversations()

const sources = computed<NoteSourceItem[]>(() =>
  extractNoteSources({
    sourceConversation: props.note.sourceConversation ?? null,
    markdown: props.markdown ?? props.note.content?.markdown ?? '',
    document: props.document ?? props.note.content?.document ?? null,
    resolveRoomTitle: (roomId) => conversations.state.rooms.find((room) => room.id === roomId)?.title,
  }),
)

function tooltipFor(item: NoteSourceItem): string {
  if (item.kind === 'conversation') {
    return item.roomTitle
      ? `跳回「${item.roomTitle}」的原聊天消息`
      : '跳回原聊天消息上下文'
  }
  return `回到书摘：${item.label}`
}

async function jumpToSource(item: NoteSourceItem) {
  emit('navigate', item)
  if (item.kind === 'conversation') {
    await router.push({
      path: '/communication',
      query: {
        room: item.roomId,
        message: String(item.seq),
      },
    })
    return
  }
  await router.push({
    path: '/reading',
    query: item.noteId
      ? { book: item.bookId, note: item.noteId }
      : { book: item.bookId },
  })
}
</script>

<template>
  <div v-if="sources.length" class="note-source-pill-row" data-testid="note-source-pill-row">
    <button
      v-for="item in sources"
      :key="item.key"
      type="button"
      class="note-source-pill"
      :class="item.kind === 'reading' ? 'is-reading' : 'is-conversation'"
      :data-source-kind="item.kind"
      :data-testid="`note-source-pill-${item.kind}`"
      :title="tooltipFor(item)"
      :aria-label="tooltipFor(item)"
      @click.stop="jumpToSource(item)"
    >
      <i
        :class="item.kind === 'reading' ? 'ri-book-open-line' : 'ri-chat-3-line'"
        class="note-source-pill-icon"
        aria-hidden="true"
      />
      <template v-if="item.kind === 'conversation'">
        <span v-if="item.roomTitle" class="note-source-pill-prefix">来自「</span>
        <span v-if="item.roomTitle" class="note-source-pill-label">{{ item.roomTitle }}</span>
        <span v-if="item.roomTitle" class="note-source-pill-suffix">」的消息</span>
        <span v-else class="note-source-pill-prefix">来自聊天消息</span>
        <span class="note-source-pill-dot" aria-hidden="true">·</span>
        <span class="note-source-pill-action">跳回上下文</span>
      </template>
      <template v-else>
        <span class="note-source-pill-prefix">摘自</span>
        <span class="note-source-pill-label">{{ item.label }}</span>
        <span class="note-source-pill-dot" aria-hidden="true">·</span>
        <span class="note-source-pill-action">回到书摘</span>
      </template>
      <i class="ri-arrow-right-up-line note-source-pill-arrow" aria-hidden="true" />
    </button>
  </div>
</template>

<style scoped>
.note-source-pill-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
  max-width: 100%;
  margin: 4px 0 var(--wao-space-2);
}

.note-source-pill {
  display: inline-flex;
  align-items: center;
  min-width: 0;
  max-width: 100%;
  box-sizing: border-box;
  gap: 4px;
  padding: 4px 10px;
  border-radius: var(--wao-radius-pill);
  border: 1px solid var(--wao-primary-line);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-family: var(--wao-font);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-body);
  line-height: var(--wao-line-heading);
  text-align: left;
  cursor: pointer;
  transition:
    background-color 0.16s ease,
    border-color 0.16s ease,
    color 0.16s ease;
}

.note-source-pill:hover {
  background: var(--wao-primary-soft-2);
  border-color: var(--wao-primary);
  color: var(--wao-primary-text);
}

.note-source-pill:focus-visible {
  outline: none;
  box-shadow: var(--wao-focus-ring);
}

.note-source-pill-icon,
.note-source-pill-arrow {
  flex: 0 0 auto;
  font-size: var(--wao-font-help);
  line-height: 1;
}

.note-source-pill-prefix,
.note-source-pill-suffix,
.note-source-pill-dot,
.note-source-pill-action {
  flex: 0 0 auto;
  white-space: nowrap;
}

.note-source-pill-label {
  min-width: 0;
  max-width: 20ch;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: var(--wao-weight-heading);
}

.note-source-pill-dot {
  opacity: 0.6;
}

.note-source-pill-action {
  font-weight: var(--wao-weight-heading);
}

@media (max-width: 640px) {
  .note-source-pill {
    padding: 5px 10px;
  }

  .note-source-pill-label {
    max-width: 12ch;
  }
}

@media (prefers-reduced-motion: reduce) {
  .note-source-pill {
    transition: none;
  }
}
</style>
