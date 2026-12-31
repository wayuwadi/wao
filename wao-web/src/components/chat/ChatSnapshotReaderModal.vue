<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { Marked, type Token, type Tokens } from 'marked'
import { readConversationFile } from '@/api/conversations'
import { useConversations } from '@/stores/conversations'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'
import { useMessageLinks } from '@/composables/messageLinks'
import { toast } from '@/composables/toast'
import { copyText } from '@/utils/clipboard'
import {
  isSafeConversationAttachmentUrl,
  markdownToReadableText,
  parseChatSnapshotPayload,
  parseSnapImageIndex,
  type ParsedSnapshotContent,
  type SnapshotCard,
  type SnapshotCompanionAttachment,
} from '@/utils/chatSnapshot'
import type { NormalizedAttachment } from '@/utils/chatMessageSegments'

const props = defineProps<{
  card: SnapshotCard
  item: NormalizedAttachment
  mine: boolean
}>()
const emit = defineEmits<{ close: [] }>()

const router = useRouter()
const links = useMessageLinks()
const data = useDataStore()
const session = useSessionStore()
const conversations = useConversations()

const lexer = new Marked({ gfm: true, breaks: true })

const loading = ref(false)
const error = ref('')
const parsed = ref<ParsedSnapshotContent | null>(null)
const copied = ref(false)
const saving = ref(false)
const moreOpen = ref(false)
const moreRef = ref<HTMLElement | null>(null)
const lightboxIndex = ref<number | null>(null)
const loadedImages = ref<Record<number, boolean>>({})
const failedImages = ref<Record<number, boolean>>({})
const objectUrls = ref<Map<number, string>>(new Map())

let request: AbortController | undefined
let copiedTimer: ReturnType<typeof setTimeout> | undefined

const kindBadge = computed(() => {
  const kind = parsed.value?.kind ?? props.card.kind
  if (kind === 'task') return { text: '待办', cls: 'kind-badge--task' }
  if (kind === 'note') return { text: '小记', cls: 'kind-badge--note' }
  return { text: '知识库', cls: 'kind-badge--document' }
})

const saveActionLabel = computed(() => {
  const kind = parsed.value?.kind ?? props.card.kind
  return kind === 'task' ? '存为我的待办' : '存为我的小记'
})

const originalActionLabel = computed(() => {
  const kind = parsed.value?.kind ?? props.card.kind
  if (kind === 'task') return '打开原待办'
  if (kind === 'note') return '打开原小记'
  return '打开原文档'
})

const canOpenOriginal = computed(() => {
  const kind = parsed.value?.kind ?? props.card.kind
  const sourceId = parsed.value?.sourceId ?? props.card.id
  if (props.mine) return true
  if (kind === 'task') return Boolean(data.taskById(sourceId)?.id === sourceId)
  return Boolean(data.docById(sourceId)?.id === sourceId)
})

const metaSubtitle = computed(() => {
  if (!parsed.value || parsed.value.kind !== 'task') return ''
  const parts: string[] = []
  if (parsed.value.status) parts.push(parsed.value.status)
  if (parsed.value.due) {
    const shortDue = /^\d{4}-\d{2}-\d{2}$/.test(parsed.value.due)
      ? parsed.value.due.slice(5)
      : parsed.value.due
    parts.push(shortDue)
  }
  return parts.join(' · ')
})

const displayTitle = computed(() => {
  const title = (parsed.value?.title || props.card.title || '').trim()
  return title || kindBadge.value.text
})

const showBodyTitle = computed(() => {
  if ((parsed.value?.kind ?? props.card.kind) === 'note') {
    const body = (parsed.value?.markdown ?? '').trim()
    if (body && displayTitle.value && body.startsWith(displayTitle.value)) {
      return false
    }
  }
  return Boolean(displayTitle.value)
})

const attachmentByIdx = computed(() => {
  const map = new Map<number, SnapshotCompanionAttachment>()
  for (const img of props.card.images ?? []) {
    map.set(img.idx, img)
  }
  return map
})

interface ResolvedSnapImage {
  idx: number
  alt: string
  fileName: string
  src: string
}

function resolveAttachmentSrc(att: SnapshotCompanionAttachment): string {
  if (typeof att.source !== 'string') {
    return objectUrls.value.get(att.idx) ?? ''
  }
  if (!isSafeConversationAttachmentUrl(att.source)) return ''
  if (conversations.chatImageCacheEnabled?.()) {
    return conversations.resolveChatImage(att.source) || att.source
  }
  return att.source
}

const resolvedImages = computed<ResolvedSnapImage[]>(() => {
  const list: ResolvedSnapImage[] = []
  const metaByIdx = new Map((parsed.value?.images ?? []).map((img) => [img.idx, img]))
  for (const att of props.card.images ?? []) {
    const src = resolveAttachmentSrc(att)
    if (!src) continue
    const meta = metaByIdx.get(att.idx)
    list.push({
      idx: att.idx,
      alt: meta?.alt || att.fileName || `图片 ${att.idx}`,
      fileName: meta?.fileName || att.fileName,
      src,
    })
  }
  return list
})

const resolvedImageByIdx = computed(() => new Map(resolvedImages.value.map((img) => [img.idx, img])))

const activeLightboxImage = computed(() => {
  if (lightboxIndex.value === null) return null
  return resolvedImages.value[lightboxIndex.value] ?? null
})

function syncFileObjectUrls() {
  for (const url of objectUrls.value.values()) {
    URL.revokeObjectURL(url)
  }
  const next = new Map<number, string>()
  for (const att of props.card.images ?? []) {
    if (typeof att.source !== 'string') {
      next.set(att.idx, URL.createObjectURL(att.source))
    } else if (isSafeConversationAttachmentUrl(att.source)) {
      conversations.pinChatImage?.(att.source)
    }
  }
  objectUrls.value = next
}

function cleanupImages() {
  for (const url of objectUrls.value.values()) {
    URL.revokeObjectURL(url)
  }
  objectUrls.value = new Map()
  for (const att of props.card.images ?? []) {
    if (typeof att.source === 'string' && isSafeConversationAttachmentUrl(att.source)) {
      conversations.unpinChatImage?.(att.source)
    }
  }
}

async function readBlobText(blob: Blob): Promise<string> {
  if (typeof blob.text === 'function') return blob.text()
  const buf = await blob.slice(0, blob.size).arrayBuffer()
  return new TextDecoder('utf-8').decode(buf)
}

async function load() {
  request?.abort()
  error.value = ''
  parsed.value = null
  const controller = new AbortController()
  request = controller
  loading.value = true
  try {
    const file =
      typeof props.item.source === 'string'
        ? await readConversationFile(props.item.source, controller.signal)
        : props.item.source
    controller.signal.throwIfAborted()
    const rawText = await readBlobText(file)
    controller.signal.throwIfAborted()
    parsed.value = parseChatSnapshotPayload(rawText, props.card)
  } catch (cause) {
    if (!controller.signal.aborted) {
      error.value = cause instanceof Error ? cause.message : '内容读取失败，请重试。'
    }
  } finally {
    if (request === controller) loading.value = false
  }
}

// ---------- 安全白名单 AST 解析（0 v-html，杜绝外链与 XSS） ----------

type SafeInlineNode =
  | { kind: 'text'; text: string }
  | { kind: 'br' }
  | { kind: 'strong'; children: SafeInlineNode[] }
  | { kind: 'em'; children: SafeInlineNode[] }
  | { kind: 'del'; children: SafeInlineNode[] }
  | { kind: 'code'; text: string }
  | { kind: 'link'; href: string; text: string }
  | { kind: 'image'; idx: number; alt: string }

type SafeBlockNode =
  | { kind: 'heading'; depth: number; children: SafeInlineNode[] }
  | { kind: 'paragraph'; children: SafeInlineNode[] }
  | { kind: 'image'; idx: number; alt: string }
  | { kind: 'hr' }
  | { kind: 'blockquote'; blocks: SafeBlockNode[] }
  | { kind: 'code'; lang: string; text: string }
  | {
      kind: 'list'
      ordered: boolean
      start: number
      items: Array<{ checked: boolean | null; blocks: SafeBlockNode[] }>
    }
  | { kind: 'table'; header: SafeInlineNode[][]; rows: SafeInlineNode[][][] }

function isSafeHttpHref(href: string): boolean {
  return /^https?:\/\//i.test(href.trim())
}

function parseInlineTokens(tokens?: Token[]): SafeInlineNode[] {
  if (!tokens?.length) return []
  const result: SafeInlineNode[] = []
  for (const token of tokens) {
    switch (token.type) {
      case 'text': {
        const t = token as Tokens.Text
        if (t.tokens?.length) {
          result.push(...parseInlineTokens(t.tokens))
        } else {
          result.push({ kind: 'text', text: t.text })
        }
        break
      }
      case 'escape':
        result.push({ kind: 'text', text: (token as Tokens.Escape).text })
        break
      case 'br':
        result.push({ kind: 'br' })
        break
      case 'strong':
        result.push({ kind: 'strong', children: parseInlineTokens((token as Tokens.Strong).tokens) })
        break
      case 'em':
        result.push({ kind: 'em', children: parseInlineTokens((token as Tokens.Em).tokens) })
        break
      case 'del':
        result.push({ kind: 'del', children: parseInlineTokens((token as Tokens.Del).tokens) })
        break
      case 'codespan':
        result.push({ kind: 'code', text: (token as Tokens.Codespan).text })
        break
      case 'link': {
        const link = token as Tokens.Link
        const label = link.text || link.href
        if (isSafeHttpHref(link.href)) {
          result.push({ kind: 'link', href: link.href.trim(), text: label })
        } else {
          result.push({ kind: 'text', text: label })
        }
        break
      }
      case 'image': {
        const img = token as Tokens.Image
        const idx = parseSnapImageIndex(img.href || '')
        if (idx !== null && attachmentByIdx.value.has(idx)) {
          result.push({ kind: 'image', idx, alt: img.text || `图片 ${idx}` })
        } else if (img.text) {
          result.push({ kind: 'text', text: `[图片：${img.text}]` })
        }
        break
      }
      default: {
        const raw = (token as { text?: string; raw?: string }).text ?? ''
        if (raw) result.push({ kind: 'text', text: raw })
      }
    }
  }
  return result
}

function parseBlockTokens(tokens: Token[]): SafeBlockNode[] {
  const blocks: SafeBlockNode[] = []
  for (const token of tokens) {
    switch (token.type) {
      case 'space':
        break
      case 'heading': {
        const h = token as Tokens.Heading
        blocks.push({ kind: 'heading', depth: h.depth, children: parseInlineTokens(h.tokens) })
        break
      }
      case 'hr':
        blocks.push({ kind: 'hr' })
        break
      case 'code': {
        const c = token as Tokens.Code
        blocks.push({ kind: 'code', lang: c.lang || '', text: c.text })
        break
      }
      case 'blockquote': {
        const bq = token as Tokens.Blockquote
        blocks.push({ kind: 'blockquote', blocks: parseBlockTokens(bq.tokens ?? []) })
        break
      }
      case 'list': {
        const list = token as Tokens.List
        blocks.push({
          kind: 'list',
          ordered: Boolean(list.ordered),
          start: typeof list.start === 'number' ? list.start : 1,
          items: list.items.map((item) => ({
            checked: item.task ? Boolean(item.checked) : null,
            blocks: parseBlockTokens(item.tokens ?? []),
          })),
        })
        break
      }
      case 'table': {
        const table = token as Tokens.Table
        blocks.push({
          kind: 'table',
          header: table.header.map((cell) => parseInlineTokens(cell.tokens)),
          rows: table.rows.map((row) => row.map((cell) => parseInlineTokens(cell.tokens))),
        })
        break
      }
      case 'paragraph':
      case 'text': {
        const p = token as Tokens.Paragraph
        const inline = parseInlineTokens(p.tokens)
        let buffer: SafeInlineNode[] = []
        const flushBuffer = () => {
          const hasMeaningful = buffer.some((n) => n.kind !== 'text' || n.text.trim().length > 0)
          if (hasMeaningful) {
            blocks.push({ kind: 'paragraph', children: buffer })
          }
          buffer = []
        }
        for (const node of inline) {
          if (node.kind === 'image') {
            flushBuffer()
            blocks.push({ kind: 'image', idx: node.idx, alt: node.alt })
          } else {
            buffer.push(node)
          }
        }
        flushBuffer()
        break
      }
      default: {
        const raw = (token as { text?: string }).text?.trim()
        if (raw) {
          blocks.push({ kind: 'paragraph', children: [{ kind: 'text', text: raw }] })
        }
      }
    }
  }
  return blocks
}

function markdownToSafeBlocks(markdown: string): SafeBlockNode[] {
  if (!markdown?.trim()) return []
  const tokens = lexer.lexer(markdown)
  return parseBlockTokens(tokens)
}

const bodyBlocks = computed(() => markdownToSafeBlocks(parsed.value?.markdown ?? ''))

const subtaskViews = computed(() =>
  (parsed.value?.subtasks ?? []).map((sub) => ({
    ...sub,
    blocks: sub.markdown ? markdownToSafeBlocks(sub.markdown) : [],
  })),
)

// ---------- 顶栏操作与灯箱 ----------

function cleanFullText(): string {
  if (!parsed.value) return props.card.excerpt
  const parts: string[] = []
  if (displayTitle.value) parts.push(displayTitle.value)
  const bodyPlain = markdownToReadableText(parsed.value.markdown)
  if (bodyPlain) parts.push(bodyPlain)
  if (parsed.value.subtasks.length) {
    parts.push(
      parsed.value.subtasks
        .map((s) => `${s.done ? '[x]' : '[ ]'} ${s.text}${s.markdown ? '\n' + markdownToReadableText(s.markdown) : ''}`)
        .join('\n'),
    )
  }
  return parts.join('\n\n').trim()
}

function cleanMarkdownForExport(): string {
  if (!parsed.value) return ''
  const parts: string[] = []
  if (displayTitle.value) parts.push(`# ${displayTitle.value}`)
  if (parsed.value.markdown.trim()) parts.push(parsed.value.markdown.trim())
  if (parsed.value.subtasks.length) {
    parts.push(
      parsed.value.subtasks
        .map((s) => `- [${s.done ? 'x' : ' '}] ${s.text}${s.markdown ? '\n  ' + s.markdown.replace(/\n/g, '\n  ') : ''}`)
        .join('\n'),
    )
  }
  return parts.join('\n\n').trim()
}

async function copyAll() {
  const text = cleanFullText()
  if (!text) return
  await copyText(text, '已复制')
  copied.value = true
  if (copiedTimer) clearTimeout(copiedTimer)
  copiedTimer = setTimeout(() => {
    copied.value = false
    copiedTimer = undefined
  }, 1800)
}

async function saveToWorkspace() {
  if (!parsed.value || saving.value) return
  saving.value = true
  try {
    const kind = parsed.value.kind
    const cleanMd = parsed.value.markdown
      .replace(/!\[([^\]]*)\]\(wao-snap-img:\/\/\d+\)/g, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
    if (kind === 'task') {
      await data.addTask({
        project: '',
        pr: 'P2',
        owner: session.userId,
        title: displayTitle.value,
        desc: cleanMd,
        due: parsed.value.due || '',
        subs: parsed.value.subtasks.map((s) => ({
          text: s.text,
          done: s.done,
          due: s.due || undefined,
          desc: s.markdown?.replace(/!\[([^\]]*)\]\(wao-snap-img:\/\/\d+\)/g, '').trim() || undefined,
        })),
      })
      toast('已存为我的待办', 'ri-checkbox-circle-line')
    } else {
      await data.addNote(cleanMd || displayTitle.value, displayTitle.value)
      toast('已存为我的小记', 'ri-sticky-note-line')
    }
  } catch (cause) {
    toast(cause instanceof Error ? cause.message : '保存失败，请重试', 'ri-error-warning-line')
  } finally {
    saving.value = false
  }
}

function openOriginal() {
  const kind = parsed.value?.kind ?? props.card.kind
  const sourceId = parsed.value?.sourceId ?? props.card.id
  moreOpen.value = false
  emit('close')
  if (kind === 'note') {
    const path = router.resolve({
      path: '/notes',
      query: { note: sourceId, findRequest: crypto.randomUUID(), match: 'title' },
    }).fullPath
    links.openSidebar({ kind: 'workspace', path, title: displayTitle.value, icon: 'ri-sticky-note-line' })
    return
  }
  if (kind === 'task') {
    const query: Record<string, string> = { task: sourceId }
    if (parsed.value?.subId) query.sub = parsed.value.subId
    const path = router.resolve({ path: '/todo', query }).fullPath
    links.openSidebar({ kind: 'workspace', path, title: displayTitle.value, icon: 'ri-checkbox-circle-line' })
    return
  }
  const doc = data.docById(sourceId)
  const kbId = doc?.kbId || 'kb-default'
  const path = router.resolve({ path: `/kb/${kbId}`, query: { doc: sourceId } }).fullPath
  links.openSidebar({ kind: 'workspace', path, title: displayTitle.value, icon: 'ri-file-text-line' })
}

function downloadMarkdown() {
  moreOpen.value = false
  const content = cleanMarkdownForExport()
  if (!content) return
  const safeName = (displayTitle.value || 'snapshot').replace(/[\\/:*?"<>|]/g, '_').slice(0, 80)
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${safeName}.md`
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

function openLightboxByIdx(idx: number) {
  const pos = resolvedImages.value.findIndex((img) => img.idx === idx)
  if (pos >= 0) lightboxIndex.value = pos
}

function stepLightbox(delta: number) {
  if (lightboxIndex.value === null || resolvedImages.value.length <= 1) return
  const total = resolvedImages.value.length
  lightboxIndex.value = (lightboxIndex.value + delta + total) % total
}

function closeLightbox() {
  lightboxIndex.value = null
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault()
    if (lightboxIndex.value !== null) {
      closeLightbox()
    } else if (moreOpen.value) {
      moreOpen.value = false
    } else {
      emit('close')
    }
    return
  }
  if (lightboxIndex.value !== null) {
    if (event.key === 'ArrowLeft') {
      event.preventDefault()
      stepLightbox(-1)
    } else if (event.key === 'ArrowRight') {
      event.preventDefault()
      stepLightbox(1)
    }
  }
}

function onDocumentPointerDown(event: PointerEvent) {
  if (!moreOpen.value) return
  const target = event.target as Node | null
  if (moreRef.value && target && !moreRef.value.contains(target)) {
    moreOpen.value = false
  }
}

watch([() => props.item.source, () => props.card.id, () => props.card.version], () => {
  syncFileObjectUrls()
  void load()
}, { immediate: true })

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
  window.addEventListener('pointerdown', onDocumentPointerDown)
})

onBeforeUnmount(() => {
  request?.abort()
  if (copiedTimer) {
    clearTimeout(copiedTimer)
    copiedTimer = undefined
  }
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('pointerdown', onDocumentPointerDown)
  cleanupImages()
})
</script>

<template>
  <Teleport to="body">
    <div
      class="snap-reader-overlay"
      role="presentation"
      @click.self="emit('close')"
    >
      <article
        class="snap-reader-dialog"
        role="dialog"
        aria-modal="true"
        :aria-label="displayTitle"
      >
        <header class="snap-reader-header">
          <div class="snap-reader-header-left">
            <span class="snap-kind-badge" :class="kindBadge.cls">{{ kindBadge.text }}</span>
            <span v-if="metaSubtitle" class="snap-header-meta">{{ metaSubtitle }}</span>
          </div>

          <div class="snap-reader-actions">
            <button
              type="button"
              class="snap-action-btn"
              :disabled="loading || !!error"
              @click="copyAll"
            >
              {{ copied ? '已复制' : '复制' }}
            </button>
            <button
              type="button"
              class="snap-action-btn"
              :disabled="loading || !!error || saving"
              @click="saveToWorkspace"
            >
              {{ saving ? '保存中…' : saveActionLabel }}
            </button>
            <div ref="moreRef" class="snap-more-wrap">
              <button
                type="button"
                class="snap-action-btn snap-action-btn--icon"
                aria-label="更多操作"
                title="更多"
                :aria-expanded="moreOpen"
                aria-haspopup="menu"
                @click="moreOpen = !moreOpen"
              >
                <i class="ri-more-fill" aria-hidden="true" />
              </button>
              <div v-if="moreOpen" class="snap-more-menu" role="menu">
                <button
                  v-if="canOpenOriginal"
                  type="button"
                  role="menuitem"
                  @click="openOriginal"
                >
                  {{ originalActionLabel }}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  :disabled="!parsed"
                  @click="downloadMarkdown"
                >
                  下载副本 (.md)
                </button>
              </div>
            </div>
            <button
              type="button"
              class="snap-action-btn snap-action-btn--icon"
              aria-label="关闭"
              title="关闭"
              @click="emit('close')"
            >
              <i class="ri-close-line" aria-hidden="true" />
            </button>
          </div>
        </header>

        <div class="snap-reader-body" :aria-busy="loading">
          <div v-if="loading" class="snap-state" role="status">
            正在读取内容…
          </div>

          <div v-else-if="error" class="snap-state snap-state--error" role="alert">
            <span>{{ error }}</span>
            <button type="button" class="snap-action-btn" @click="load">重试</button>
          </div>

          <template v-else-if="parsed">
            <h2 v-if="showBodyTitle" class="snap-reader-title">{{ displayTitle }}</h2>

            <div v-if="bodyBlocks.length" class="snap-prose">
              <template v-for="(block, bIdx) in bodyBlocks" :key="bIdx">
                <component
                  :is="'h' + Math.min(6, Math.max(2, block.depth + 1))"
                  v-if="block.kind === 'heading'"
                  class="snap-heading"
                >
                  <template v-for="(node, nIdx) in block.children" :key="nIdx">
                    <br v-if="node.kind === 'br'" />
                    <strong v-else-if="node.kind === 'strong'">
                      <template v-for="(c, ci) in node.children" :key="ci">{{ c.kind === 'text' ? c.text : '' }}</template>
                    </strong>
                    <em v-else-if="node.kind === 'em'">
                      <template v-for="(c, ci) in node.children" :key="ci">{{ c.kind === 'text' ? c.text : '' }}</template>
                    </em>
                    <code v-else-if="node.kind === 'code'" class="snap-inline-code">{{ node.text }}</code>
                    <template v-else-if="node.kind === 'text'">{{ node.text }}</template>
                  </template>
                </component>

                <hr v-else-if="block.kind === 'hr'" class="snap-hr" />

                <figure
                  v-else-if="block.kind === 'image' && resolvedImageByIdx.get(block.idx)"
                  class="snap-img-box"
                  :class="{ 'is-loading': !loadedImages[block.idx] && !failedImages[block.idx] }"
                  @click="openLightboxByIdx(block.idx)"
                >
                  <img
                    v-if="!failedImages[block.idx]"
                    class="snap-img"
                    :src="resolvedImageByIdx.get(block.idx)!.src"
                    :alt="block.alt"
                    decoding="async"
                    @load="loadedImages[block.idx] = true"
                    @error="failedImages[block.idx] = true"
                  />
                  <div v-else class="snap-img-fallback">图片加载失败</div>
                  <figcaption v-if="resolvedImages.length > 0" class="snap-img-cap">
                    点击放大查看 · {{ resolvedImages.findIndex((i) => i.idx === block.idx) + 1 }} / {{ resolvedImages.length }}
                  </figcaption>
                </figure>

                <pre v-else-if="block.kind === 'code'" class="snap-code-block"><code>{{ block.text }}</code></pre>

                <blockquote v-else-if="block.kind === 'blockquote'" class="snap-quote">
                  <p v-for="(qb, qIdx) in block.blocks" :key="qIdx">
                    <template v-if="qb.kind === 'paragraph'">
                      <template v-for="(node, nIdx) in qb.children" :key="nIdx">
                        <template v-if="node.kind === 'text'">{{ node.text }}</template>
                        <code v-else-if="node.kind === 'code'" class="snap-inline-code">{{ node.text }}</code>
                        <strong v-else-if="node.kind === 'strong'">
                          <template v-for="(c, ci) in node.children" :key="ci">{{ c.kind === 'text' ? c.text : '' }}</template>
                        </strong>
                      </template>
                    </template>
                  </p>
                </blockquote>

                <component
                  :is="block.ordered ? 'ol' : 'ul'"
                  v-else-if="block.kind === 'list'"
                  class="snap-list"
                  :class="{ 'snap-task-list': block.items.some((i) => i.checked !== null) }"
                  :start="block.ordered && block.start !== 1 ? block.start : undefined"
                >
                  <li v-for="(item, iIdx) in block.items" :key="iIdx" class="snap-list-item">
                    <span
                      v-if="item.checked !== null"
                      class="snap-chk"
                      :class="{ done: item.checked }"
                      aria-hidden="true"
                    >
                      <template v-if="item.checked">✓</template>
                    </span>
                    <div class="snap-list-body">
                      <template v-for="(ib, ibIdx) in item.blocks" :key="ibIdx">
                        <p v-if="ib.kind === 'paragraph'">
                          <template v-for="(node, nIdx) in ib.children" :key="nIdx">
                            <br v-if="node.kind === 'br'" />
                            <strong v-else-if="node.kind === 'strong'">
                              <template v-for="(c, ci) in node.children" :key="ci">{{ c.kind === 'text' ? c.text : '' }}</template>
                            </strong>
                            <em v-else-if="node.kind === 'em'">
                              <template v-for="(c, ci) in node.children" :key="ci">{{ c.kind === 'text' ? c.text : '' }}</template>
                            </em>
                            <del v-else-if="node.kind === 'del'">
                              <template v-for="(c, ci) in node.children" :key="ci">{{ c.kind === 'text' ? c.text : '' }}</template>
                            </del>
                            <code v-else-if="node.kind === 'code'" class="snap-inline-code">{{ node.text }}</code>
                            <a
                              v-else-if="node.kind === 'link'"
                              class="snap-link"
                              :href="node.href"
                              target="_blank"
                              rel="noopener noreferrer"
                            >{{ node.text }}</a>
                            <button
                              v-else-if="node.kind === 'image' && resolvedImageByIdx.get(node.idx)"
                              type="button"
                              class="snap-inline-img-btn"
                              @click="openLightboxByIdx(node.idx)"
                            >
                              <img
                                class="snap-img"
                                :src="resolvedImageByIdx.get(node.idx)!.src"
                                :alt="node.alt"
                                decoding="async"
                              />
                            </button>
                            <template v-else-if="node.kind === 'text'">{{ node.text }}</template>
                          </template>
                        </p>
                        <figure
                          v-else-if="ib.kind === 'image' && resolvedImageByIdx.get(ib.idx)"
                          class="snap-img-box"
                          @click="openLightboxByIdx(ib.idx)"
                        >
                          <img
                            class="snap-img"
                            :src="resolvedImageByIdx.get(ib.idx)!.src"
                            :alt="ib.alt"
                            decoding="async"
                          />
                        </figure>
                      </template>
                    </div>
                  </li>
                </component>

                <div v-else-if="block.kind === 'table'" class="snap-table-wrap">
                  <table class="snap-table">
                    <thead>
                      <tr>
                        <th v-for="(cell, cIdx) in block.header" :key="cIdx">
                          <template v-for="(node, nIdx) in cell" :key="nIdx">
                            <template v-if="node.kind === 'text'">{{ node.text }}</template>
                            <code v-else-if="node.kind === 'code'" class="snap-inline-code">{{ node.text }}</code>
                          </template>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr v-for="(row, rIdx) in block.rows" :key="rIdx">
                        <td v-for="(cell, cIdx) in row" :key="cIdx">
                          <template v-for="(node, nIdx) in cell" :key="nIdx">
                            <template v-if="node.kind === 'text'">{{ node.text }}</template>
                            <code v-else-if="node.kind === 'code'" class="snap-inline-code">{{ node.text }}</code>
                          </template>
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                <p v-else-if="block.kind === 'paragraph'" class="snap-paragraph">
                  <template v-for="(node, nIdx) in block.children" :key="nIdx">
                    <br v-if="node.kind === 'br'" />
                    <strong v-else-if="node.kind === 'strong'">
                      <template v-for="(c, ci) in node.children" :key="ci">
                        <code v-if="c.kind === 'code'" class="snap-inline-code">{{ c.text }}</code>
                        <template v-else-if="c.kind === 'text'">{{ c.text }}</template>
                      </template>
                    </strong>
                    <em v-else-if="node.kind === 'em'">
                      <template v-for="(c, ci) in node.children" :key="ci">{{ c.kind === 'text' ? c.text : '' }}</template>
                    </em>
                    <del v-else-if="node.kind === 'del'">
                      <template v-for="(c, ci) in node.children" :key="ci">{{ c.kind === 'text' ? c.text : '' }}</template>
                    </del>
                    <code v-else-if="node.kind === 'code'" class="snap-inline-code">{{ node.text }}</code>
                    <a
                      v-else-if="node.kind === 'link'"
                      class="snap-link"
                      :href="node.href"
                      target="_blank"
                      rel="noopener noreferrer"
                    >{{ node.text }}</a>
                    <button
                      v-else-if="node.kind === 'image' && resolvedImageByIdx.get(node.idx)"
                      type="button"
                      class="snap-inline-img-btn"
                      @click="openLightboxByIdx(node.idx)"
                    >
                      <img
                        class="snap-img"
                        :src="resolvedImageByIdx.get(node.idx)!.src"
                        :alt="node.alt"
                        decoding="async"
                      />
                    </button>
                    <template v-else-if="node.kind === 'text'">{{ node.text }}</template>
                  </template>
                </p>
              </template>
            </div>

            <section v-if="subtaskViews.length" class="snap-sub-list" aria-label="子任务列表">
              <div v-for="(sub, sIdx) in subtaskViews" :key="sIdx" class="snap-sub-item">
                <div class="snap-sub-row">
                  <span class="snap-chk" :class="{ done: sub.done }" aria-hidden="true">
                    <template v-if="sub.done">✓</template>
                  </span>
                  <span class="snap-sub-text" :class="{ done: sub.done }">{{ sub.text }}</span>
                  <span v-if="sub.due" class="snap-sub-due">{{ sub.due }}</span>
                </div>
                <div v-if="sub.blocks.length" class="snap-sub-desc">
                  <template v-for="(sb, sbIdx) in sub.blocks" :key="sbIdx">
                    <p v-if="sb.kind === 'paragraph'">
                      <template v-for="(node, nIdx) in sb.children" :key="nIdx">
                        <template v-if="node.kind === 'text'">{{ node.text }}</template>
                        <strong v-else-if="node.kind === 'strong'">
                          <template v-for="(c, ci) in node.children" :key="ci">{{ c.kind === 'text' ? c.text : '' }}</template>
                        </strong>
                        <code v-else-if="node.kind === 'code'" class="snap-inline-code">{{ node.text }}</code>
                      </template>
                    </p>
                    <figure
                      v-else-if="sb.kind === 'image' && resolvedImageByIdx.get(sb.idx)"
                      class="snap-img-box snap-img-box--sub"
                      @click="openLightboxByIdx(sb.idx)"
                    >
                      <img
                        class="snap-img"
                        :src="resolvedImageByIdx.get(sb.idx)!.src"
                        :alt="sb.alt"
                        decoding="async"
                      />
                    </figure>
                  </template>
                </div>
              </div>
            </section>
          </template>
        </div>
      </article>

      <div
        v-if="activeLightboxImage"
        class="snap-lightbox"
        role="dialog"
        aria-modal="true"
        :aria-label="activeLightboxImage.alt"
        @click.self="closeLightbox"
      >
        <div class="snap-lightbox-bar">
          <span class="snap-lightbox-counter">
            {{ activeLightboxImage.alt }} · {{ (lightboxIndex ?? 0) + 1 }} / {{ resolvedImages.length }}
          </span>
          <button
            type="button"
            class="snap-lightbox-close"
            aria-label="关闭大图预览"
            @click="closeLightbox"
          >
            <i class="ri-close-line" aria-hidden="true" /> 关闭
          </button>
        </div>
        <div class="snap-lightbox-stage" @click.self="closeLightbox">
          <button
            v-if="resolvedImages.length > 1"
            type="button"
            class="snap-lightbox-nav snap-lightbox-nav--prev"
            aria-label="上一张"
            @click="stepLightbox(-1)"
          >
            <i class="ri-arrow-left-s-line" aria-hidden="true" />
          </button>
          <img
            class="snap-lightbox-img"
            :src="activeLightboxImage.src"
            :alt="activeLightboxImage.alt"
          />
          <button
            v-if="resolvedImages.length > 1"
            type="button"
            class="snap-lightbox-nav snap-lightbox-nav--next"
            aria-label="下一张"
            @click="stepLightbox(1)"
          >
            <i class="ri-arrow-right-s-line" aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.snap-reader-overlay {
  position: fixed;
  inset: 0;
  z-index: 1200;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background: rgba(15, 23, 42, 0.48);
}

.snap-reader-dialog {
  width: min(680px, calc(100vw - 32px));
  max-height: min(82vh, 780px);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border-radius: var(--wao-radius-modal);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  border: 1px solid var(--wao-line);
  box-shadow: var(--wao-shadow-modal);
}

.snap-reader-header {
  height: 52px;
  flex-shrink: 0;
  padding: 0 14px 0 20px;
  border-bottom: 1px solid var(--wao-line);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.snap-reader-header-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.snap-kind-badge {
  font-size: var(--wao-font-caption);
  font-weight: 700;
  line-height: 1.2;
  padding: 3px 8px;
  border-radius: var(--wao-radius-pill);
  flex-shrink: 0;
}

.kind-badge--task {
  background: color-mix(in srgb, var(--wao-success-strong) 14%, transparent);
  color: var(--wao-success-strong);
}

.kind-badge--note {
  background: color-mix(in srgb, var(--wao-warning-strong) 15%, transparent);
  color: var(--wao-warning-strong);
}

.kind-badge--document {
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}

.snap-header-meta {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.snap-reader-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.snap-action-btn {
  height: 30px;
  padding: 0 10px;
  border-radius: var(--wao-radius-control);
  border: 1px solid var(--wao-line-control);
  background: transparent;
  color: var(--wao-text);
  font-size: var(--wao-font-caption);
  font-weight: 600;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  white-space: nowrap;
}

.snap-action-btn:hover:not(:disabled) {
  background: var(--wao-primary-soft);
  border-color: color-mix(in srgb, var(--wao-primary) 35%, transparent);
  color: var(--wao-primary-text);
}

.snap-action-btn:disabled {
  opacity: 0.5;
  cursor: default;
}

.snap-action-btn--icon {
  width: 30px;
  padding: 0;
  border-color: transparent;
  color: var(--wao-text-2);
  font-size: var(--wao-font-card-title);
}

.snap-more-wrap {
  position: relative;
}

.snap-more-menu {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  width: 176px;
  max-width: 180px;
  padding: 5px;
  border-radius: var(--wao-radius-nav);
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line);
  box-shadow: var(--wao-shadow-pop);
  display: flex;
  flex-direction: column;
  gap: 2px;
  z-index: 20;
}

.snap-more-menu button {
  border: 0;
  background: transparent;
  color: var(--wao-text);
  text-align: left;
  padding: 8px 10px;
  border-radius: var(--wao-radius-control);
  font-size: var(--wao-font-help);
  font-weight: 500;
  cursor: pointer;
}

.snap-more-menu button:hover:not(:disabled) {
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}

.snap-reader-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 24px 28px 30px;
  font-size: var(--wao-font-doc);
  line-height: 1.72;
  color: var(--wao-text);
  user-select: text;
  overflow-wrap: anywhere;
}

.snap-state {
  min-height: 180px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
}

.snap-state--error {
  color: var(--wao-danger-strong);
}

.snap-reader-title {
  margin: 0 0 16px;
  font-size: var(--wao-font-title);
  font-weight: 700;
  line-height: 1.38;
  letter-spacing: -0.01em;
  color: var(--wao-text);
}

.snap-prose > :first-child {
  margin-top: 0;
}

.snap-prose > :last-child {
  margin-bottom: 0;
}

.snap-paragraph {
  margin: 0 0 12px;
}

.snap-heading {
  margin: 18px 0 10px;
  font-weight: 700;
  line-height: 1.4;
  color: var(--wao-text);
}

.snap-hr {
  border: 0;
  border-top: 1px solid var(--wao-line);
  margin: 18px 0;
}

.snap-img-box {
  margin: 14px 0 16px;
  border-radius: var(--wao-radius-nav);
  overflow: hidden;
  border: 1px solid var(--wao-line);
  background: var(--wao-bg-sub);
  cursor: zoom-in;
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
}

.snap-img-box.is-loading {
  min-height: 160px;
}

.snap-img-box--sub {
  margin: 8px 0 4px;
}

.snap-img {
  display: block;
  max-width: 100%;
  max-height: 420px;
  width: auto;
  height: auto;
  object-fit: contain;
}

.snap-img-fallback {
  padding: 24px;
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
}

.snap-img-cap {
  position: absolute;
  right: 10px;
  bottom: 10px;
  padding: 3px 8px;
  border-radius: var(--wao-radius-pill);
  background: rgba(23, 27, 36, 0.72);
  color: var(--wao-on-primary);
  font-size: var(--wao-font-caption);
  font-weight: 600;
  pointer-events: none;
}

.snap-inline-img-btn {
  display: inline-flex;
  padding: 0;
  margin: 6px 0;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-nav);
  overflow: hidden;
  background: var(--wao-bg-sub);
  cursor: zoom-in;
}

.snap-list {
  margin: 8px 0 14px;
  padding-left: 22px;
}

.snap-task-list {
  list-style: none;
  padding-left: 0;
}

.snap-list-item {
  margin-bottom: 6px;
}

.snap-task-list .snap-list-item {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}

.snap-list-body p {
  margin: 0;
}

.snap-quote {
  margin: 12px 0;
  padding: 6px 14px;
  border-left: 3px solid var(--wao-primary);
  background: var(--wao-bg-sub);
  border-radius: var(--wao-radius-control);
  color: var(--wao-text-2);
}

.snap-quote p {
  margin: 0;
}

.snap-code-block {
  margin: 12px 0;
  padding: 12px 14px;
  border-radius: var(--wao-radius-nav);
  background: var(--wao-bg-sub);
  border: 1px solid var(--wao-line);
  overflow-x: auto;
  font-family: var(--wao-font-mono);
  font-size: var(--wao-font-help);
  line-height: 1.55;
}

.snap-inline-code {
  font-family: var(--wao-font-mono);
  font-size: 0.9em;
  padding: 1px 5px;
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-bg-sub);
}

.snap-link {
  color: var(--wao-primary-text);
  text-decoration: underline;
  text-underline-offset: 2px;
}

.snap-table-wrap {
  margin: 12px 0;
  overflow-x: auto;
}

.snap-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--wao-font-help);
}

.snap-table th,
.snap-table td {
  border: 1px solid var(--wao-line);
  padding: 6px 10px;
  text-align: left;
}

.snap-table th {
  background: var(--wao-bg-sub);
  font-weight: 600;
}

.snap-sub-list {
  margin-top: 18px;
  padding: 12px 14px;
  border-radius: var(--wao-radius-nav);
  background: var(--wao-bg-sub);
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: var(--wao-font-help);
}

.snap-sub-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.snap-sub-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.snap-chk {
  width: 15px;
  height: 15px;
  border-radius: var(--wao-radius-checkbox);
  border: 1.5px solid var(--wao-text-3);
  display: inline-grid;
  place-items: center;
  font-size: var(--wao-font-caption);
  line-height: 1;
  flex-shrink: 0;
  margin-top: 2px;
}

.snap-chk.done {
  background: var(--wao-success-strong);
  border-color: var(--wao-success-strong);
  color: var(--wao-on-primary);
}

.snap-sub-text.done {
  text-decoration: line-through;
  color: var(--wao-text-3);
}

.snap-sub-due {
  margin-left: auto;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  flex-shrink: 0;
}

.snap-sub-desc {
  padding-left: 23px;
  font-size: var(--wao-font-help);
  color: var(--wao-text-2);
}

.snap-sub-desc p {
  margin: 0 0 4px;
}

.snap-lightbox {
  position: fixed;
  inset: 0;
  z-index: 1300;
  background: rgba(12, 15, 22, 0.88);
  display: flex;
  flex-direction: column;
}

.snap-lightbox-bar {
  height: 52px;
  padding: 0 20px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  color: var(--wao-on-primary);
  font-size: var(--wao-font-help);
}

.snap-lightbox-close {
  border: 1px solid rgba(255, 255, 255, 0.24);
  background: rgba(255, 255, 255, 0.08);
  color: var(--wao-on-primary);
  height: 32px;
  padding: 0 12px;
  border-radius: var(--wao-radius-control);
  font-size: var(--wao-font-caption);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.snap-lightbox-stage {
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px 56px 28px;
  position: relative;
}

.snap-lightbox-img {
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
  border-radius: var(--wao-radius-nav);
}

.snap-lightbox-nav {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  width: 40px;
  height: 40px;
  border-radius: var(--wao-radius-pill);
  border: 1px solid rgba(255, 255, 255, 0.22);
  background: rgba(23, 27, 36, 0.72);
  color: var(--wao-on-primary);
  font-size: var(--wao-font-title);
  cursor: pointer;
  display: grid;
  place-items: center;
}

.snap-lightbox-nav--prev {
  left: 16px;
}

.snap-lightbox-nav--next {
  right: 16px;
}

@media (max-width: 600px) {
  .snap-reader-body {
    padding: 18px 16px 24px;
  }
  .snap-reader-header {
    padding: 0 10px 0 14px;
  }
}
</style>
