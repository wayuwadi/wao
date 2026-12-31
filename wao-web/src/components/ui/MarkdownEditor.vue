<script setup lang="ts">
import { vDialogFocus } from '@/utils/dialogFocus'
import { vScrollIndicator } from '@/utils/scrollbar'
import { freezeNoteAiInput, retainNoteAiResult, type NoteAiOrigin, type NoteSourceContent } from '@/api/noteOriginals'
import { editorSearchRanges, type EditorSearchRange } from '@/utils/contentSearch'
import { replaceEditorSearchRanges } from '@/utils/editorSearchReplace'
import { indentEditorSelection } from '@/utils/editorIndent'
import WaoSelect from '@/components/ui/WaoSelect.vue'
/**
 * 所见即所得的描述编辑器 —— 全项目文字描述输入的统一控件。
 *
 * 没有「编辑 / 预览」两态：敲 `## ` 当场变标题、`- ` 当场变列表，看到的就是最终样子
 * （对齐飞书文档的手感）。底层是 Tiptap/ProseMirror，中文输入法的合成事件、撤销栈、
 * 选区都由它处理；普通描述仍以 Markdown 收发，知识库文档额外输出版本化 JSON
 * 与 Markdown 投影（见 ADR-015、ADR-198）。
 *
 * 粘贴 / 拖入图片会上传到图床，并**内联插入到光标处**，不再堆到底部的附件区。
 *
 * 普通描述场景保持无工具条；`advanced` 文档场景提供可展开工具栏、选区浮层和 `/` 菜单。
 *
 * 传入 `peers` 时会在左侧落一条协作者轨道：每个人的头像贴在他光标所在的那一行，
 * 正在输入的还会给那一行加一道颜色条（见 ADR-017）。不传就是普通编辑器，行为不变。
 */
import { computed, defineAsyncComponent, getCurrentInstance, nextTick, onBeforeUnmount, onMounted, ref, toRaw, watch } from 'vue'
import { sameJson } from '@/utils/mergeServerList'
import { EditorContent, useEditor, VueNodeViewRenderer } from '@tiptap/vue-3'
import { BubbleMenu } from '@tiptap/vue-3/menus'
import { DragHandle } from '@tiptap/extension-drag-handle-vue-3'
import StarterKit from '@tiptap/starter-kit'
import Heading from '@tiptap/extension-heading'
import Image, { type ImageOptions } from '@tiptap/extension-image'
import Placeholder from '@tiptap/extension-placeholder'
import { TaskItem } from '@tiptap/extension-list'
import { Markdown } from '@tiptap/markdown'
import { CommandManager, Extension, mergeAttributes, type Editor } from '@tiptap/core'
import { TableKit } from '@tiptap/extension-table'
import { CellSelection } from '@tiptap/pm/tables'
import { NodeSelection, TextSelection, Plugin, PluginKey, type Transaction } from '@tiptap/pm/state'
import { Fragment, Slice, type Node as ProseMirrorNode } from '@tiptap/pm/model'
import NoteImageNavigator from '@/components/notes/NoteImageNavigator.vue'
import { useImagePreviewRotation } from '@/composables/useImagePreviewRotation'
import { notePreviewImages, type NotePreviewImage } from '@/utils/notePreviewImages'
import { imageDisplayName } from '@/utils/imageDisplayName'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { closeHistory } from '@tiptap/pm/history'
import { imageResizeControls } from './imageResizeControls'
import { imageToolbar } from './imageToolbar'
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight'
import { Mathematics } from '@tiptap/extension-mathematics'
import { TextStyle } from '@tiptap/extension-text-style'
import {
  DOC_HIGHLIGHT_COLORS,
  DOC_PASTE_COLORS,
  DOC_TEXT_COLORS,
  ThemedColor,
  ThemedHighlight,
  docColorKey,
  safeDocColor,
  themedHighlightColor,
  themedTextColor,
} from './docPalette'
import { looksLikeMarkdown, singleHttpUrl } from '@/utils/markdownPaste'
import {
  convertBlockType,
  deleteBlock,
  duplicateBlock,
  getBlockMenuState,
  isBlockGripClick,
  moveBlock,
  type BlockConvertType,
  type BlockMenuState,
  type PointerPoint,
} from '@/utils/editorBlockActions'
import BlockActionMenu from './BlockActionMenu.vue'
import SelectionStylePanels, { type SelectionSubmenuKind } from './SelectionStylePanels.vue'
import TextAlign from '@tiptap/extension-text-align'
import Underline from '@tiptap/extension-underline'
import { Details, DetailsContent, DetailsSummary } from '@tiptap/extension-details'
import UniqueID from '@tiptap/extension-unique-id'
import CodeBlockNodeView from './CodeBlockNodeView.vue'
import { codeLowlight } from './codeHighlight'
import '@/styles/code-highlight.css'
import { isCodexThreadUrl, normalizedLinkUrl, parseWaoInternalUrl, sanitizeContentHtml } from '@/utils/contentLinks'
import { searchWikiLinkCandidates, type WikiLinkCandidate } from '@/utils/wikiBacklinks'
import WikiLinkPopover from './WikiLinkPopover.vue'
import { useDataStore } from '@/stores/data'
import { useUiStore } from '@/stores/ui'
import 'katex/dist/katex.min.css'
import { polishDocumentText } from '@/api/assistant'
import { newPolishRequestId } from '@/api/polishJobs'
import PolishProgress from './PolishProgress.vue'
import { getActivePinia } from 'pinia'
import { useSessionStore } from '@/stores/session'
import { loadRotationImage } from '@/api/imageRotation'
import { rotateImage } from '@/utils/rotateImage'
import { openEditorSelectionTask, type EditorTaskSource } from '@/composables/editorSelectionTask'
import { copyRichContent, portableClipboardHtml, plainClipboardText } from '@/utils/richClipboard'
import { DocumentLink, repairFilePathLinks, shouldAutoLink } from './editorLink'
import NoteMediaCopyDialog from '@/components/notes/NoteMediaCopyDialog.vue'
import { noteMediaCopyText } from '@/utils/noteMediaClipboard'
import { useOverlayDismiss } from '@/composables/overlayDismiss'
import { toast } from '@/composables/toast'
import { countCharacters } from '@/utils/characterCount'
import { editorBlockImages } from '@/utils/richDoc'
import { notePreviewSource } from '@/utils/notePreviewImages'
import ArticleImageAction from './ArticleImageAction.vue'
import { openLookup, lookupSentence } from '@/composables/lookup'
import SelectionImageAction from './SelectionImageAction.vue'
import ImageCopyMenu from './ImageCopyMenu.vue'
import SettingsDialogShell from './SettingsDialogShell.vue'
import WaoButton from './WaoButton.vue'
import { createDrawing, fetchDrawing, fetchDrawings, type DrawingFileSummary } from '@/api/drawings'
import { renderDrawingSnapshotBlob } from '@/utils/drawingImageExport'
import type { FileItem, RichDocContent, RichDocNode } from '@/types'
import { copyText } from '@/utils/clipboard'
import { registerEditorFlush } from '@/utils/editorFlushRegistry'
import {
  Callout,
  Column,
  DocumentTableCell,
  DocumentTableHeader,
  createColumns,
  createDocumentTable,
  createResourceCards,
  MermaidBlock,
} from './richEditorExtensions'
import {
  TABLE_CELL_ALIGN_OPTIONS,
  TABLE_CELL_BG_OPTIONS,
  normalizeTableCellAlign,
  normalizeTableCellBg,
  tableCellBgToken,
  type TableCellAlign,
  type TableCellBgKey,
} from './tableCellStyle'
import { IndentableBulletList, IndentableOrderedList, IndentableTaskList, ListIndentAttributes } from './listIndentExtensions'
import { LIST_TYPES, listIndent } from '@/utils/listIndent'

const HighlightedCodeBlock = CodeBlockLowlight.extend({
  addNodeView() { return VueNodeViewRenderer(CodeBlockNodeView) },
})
const PASTE_COLORS = DOC_PASTE_COLORS

/** Markdown 标题会裁掉开头空白；用安全实体保留行首缩进，节点结构不变。 */
const IndentableHeading = Heading.extend({
  parseMarkdown: (token, helpers) => helpers.createNode('heading', { level: token.depth || 1 },
    helpers.parseInline((token.tokens ?? []).map(part => part.type === 'text'
      ? { ...part, text: (part.text ?? '').replace(/^(?:&nbsp;)+/, spaces => '\u00a0'.repeat(spaces.length / 6)) }
      : part))),
  renderMarkdown: (node, helpers) => {
    if (!node.content) return ''
    const text = helpers.renderChildren(node.content).replace(/^\u00a0+/, spaces => '&nbsp;'.repeat(spaces.length))
    return `${'#'.repeat(Number(node.attrs?.level) || 1)} ${text}`
  },
})

/** 合并相邻的默认有序列表，确保在列表前插入新条目后原条目自动顺延。 */
const OrderedListContinuation = Extension.create({
  name: 'orderedListContinuation',
  addProseMirrorPlugins() {
    return [new Plugin({
      appendTransaction: (transactions, _oldState, newState) => {
        if (!transactions.some(transaction => transaction.docChanged)) return null
        let joinPosition: number | null = null
        newState.doc.descendants((node, position, parent, index) => {
          if (joinPosition !== null || !LIST_TYPES.includes(node.type.name) || !parent || index >= parent.childCount - 1) return
          const next = parent.child(index + 1)
          const numberingContinues = node.type.name !== 'orderedList'
            || (node.attrs.start === 1 && next.attrs.start === 1)
            || next.attrs.start === node.attrs.start + node.childCount
          if (next.type === node.type && numberingContinues && node.attrs.type === next.attrs.type
            && listIndent(node.attrs.indent) === listIndent(next.attrs.indent)) {
            joinPosition = position + node.nodeSize
          }
        })
        return joinPosition === null ? null : newState.tr.join(joinPosition)
      },
    })]
  },
})

/** 清理 Word / 飞书粘贴 HTML：保留语义标签，去掉脚本、事件、任意样式和危险 URL。 */
function sanitizePastedHtml(source: string): string {
  const safe = sanitizeContentHtml(source, {
    FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form'],
    FORBID_ATTR: ['srcdoc'],
  })
  const document = new DOMParser().parseFromString(safe, 'text/html')
  document.body.querySelectorAll<HTMLElement>('*').forEach((element) => {
    for (const attribute of [...element.attributes]) {
      if (attribute.name.startsWith('on')) element.removeAttribute(attribute.name)
    }
    const style = element.getAttribute('style') ?? ''
    element.removeAttribute('style')
    const kept: string[] = []
    for (const declaration of style.split(';')) {
      const [rawName, rawValue] = declaration.split(':', 2)
      const name = rawName?.trim().toLowerCase()
      const value = rawValue?.trim().toLowerCase()
      if ((name === 'color' || name === 'background-color') && value) {
        if (PASTE_COLORS.has(value)) kept.push(`${name}:${value}`)
        else {
          const safe = safeDocColor(value)
          if (safe && safe.startsWith('var(--wao-doc-')) kept.push(`${name}:${safe}`)
        }
      }
      if (name === 'text-align' && ['left', 'center', 'right'].includes(value ?? '')) kept.push(`${name}:${value}`)
    }
    if (kept.length) element.setAttribute('style', kept.join(';'))
    for (const name of ['href', 'src']) {
      const value = element.getAttribute(name)
      if (value && /^(?:javascript|data):/i.test(value.trim())) element.removeAttribute(name)
    }
  })
  return document.body.innerHTML
}

/** 协作者标记：把某个人钉在他光标所在的那一行（顶层块序号）。 */
export interface EditorPeer {
  id: string
  name: string
  initial: string
  color: string
  line: number
  editing: boolean
}

const props = withDefaults(
  defineProps<{
    modelValue: string
    /** Read-only search selection; never inserts or replaces content. */
    searchTerm?: string
    searchRequest?: string
    placeholder?: string
    /** 编辑区最小高度（px）。 */
    minHeight?: number
    /** 只读展示，不可编辑。 */
    readonly?: boolean
    /** 小记清单隐藏正文图片时，仍只请求轻量预览。 */
    previewImages?: boolean
    /** 阅读模式以图号引用展示原图片节点，保留文档位置。 */
    imageReferences?: boolean
    /** 小记图文按正文、原图分步复制，以兼容 ChatGPT 图片附件。 */
    retryNoteUploads?: boolean
    noteMediaCopy?: boolean
    activeImageReference?: number | null
    /** 原地编辑首次挂载后将焦点交给正文。 */
    autofocus?: boolean
    /** 首页写作入场的一次性请求，编辑器和草稿就绪后聚焦末尾。 */
    focusRequest?: number
    initialPosition?: number
    initialViewportTop?: number
    /** 文档正文等沉浸场景不显示输入框边框与底色。 */
    bare?: boolean
    /** 文档正文允许一级标题；任务描述等场景仍从二级标题开始。 */
    allowH1?: boolean
    /** 此刻也在这篇文档里的人；空数组即不显示协作轨道。 */
    peers?: EditorPeer[]
    /** 通用选区操作：润色与记录待办绑定显示。 */
    polishable?: boolean
    /** 兼容旧调用；与 polishable 一样开启润色和待办这一组选区操作。 */
    taskable?: boolean
    /** 可选来源；新草稿不传 docId，避免关联尚未保存的文档。 */
    taskSource?: EditorTaskSource
    /** 文档正文允许点击打开、创建和维护链接。 */
    linkControls?: boolean
    /** 文档正文允许按比例或像素长宽调整图片。 */
    imageControls?: boolean
    imageContextControls?: boolean
    /** 小记或知识库文档的文章总览图入口；key 用于跨页面恢复生成任务。 */
    articleImageKey?: string
    /** 小记保存后自动配图，隐藏整篇手动生成入口。 */
    articleImageGeneration?: boolean
    /** 小记收口底部操作，图片仍可粘贴、拖拽或通过斜线插入。 */
    articleImageUpload?: boolean
    /** 小记选中文字可生成图片，图片作为正文附件节点保存。 */
    selectionImage?: boolean
    sketchPosition?: number
    noteTitleOnImage?: boolean
    noteAiOrigin?: NoteAiOrigin
    /** 知识库文档的完整工具栏、斜杠菜单和高级内容块。 */
    slashCommands?: boolean
    markdownLayout?: boolean
    advanced?: boolean
    /** 小记使用紧凑工具栏，并隐藏需要进入完整文档继续编辑的重型内容块。 */
    compact?: boolean
    /** 保留斜线与选区能力，但不显示顶部格式工具栏。 */
    hideToolbar?: boolean
    /** 禁用划词时弹出的浮动格式与选区操作条。 */
    disableSelectionMenu?: boolean
    /** 划词浮条优先方向：知识库默认向下避让顶栏，小记可向上避让底部发布按钮。 */
    selectionMenuPlacement?: 'bottom' | 'top'
    /** 宿主在自己的操作栏显示字数时，避免编辑器重复占用一行。 */
    hideImageButton?: boolean
    hideCharacterCount?: boolean
    /** 挂到 body 的菜单层级；全屏容器需显式提升，避免菜单被遮挡。 */
    menuZIndex?: number
    /** 知识库页面的常驻顶部工具栏挂载点。 */
    toolbarTarget?: HTMLElement | null
    /** 已持久化的完整 Tiptap JSON；存在时优先于 Markdown 装载。 */
    document?: RichDocNode | null
    /** 可选覆盖 [[ 站内引用候选列表（默认自动从已加载文档/小记/待办聚合）。 */
    wikiCandidates?: WikiLinkCandidate[]
    /** 当前文档/小记 ID，用于在 [[ 候选中排除自身。 */
    wikiExcludeId?: string
  }>(),
  {
    placeholder: '写点什么…支持 Markdown 快捷输入',
    minHeight: 84,
    readonly: false,
    previewImages: false,
    imageReferences: false,
    activeImageReference: null,
    autofocus: false,
    bare: false,
    allowH1: false,
    peers: () => [],
    polishable: false,
    taskable: false,
    linkControls: false,
    imageControls: false,
    imageContextControls: false,
    articleImageKey: '',
    articleImageGeneration: true,
    articleImageUpload: true,
    selectionImage: false,
    noteTitleOnImage: false,
    slashCommands: false,
    advanced: false,
    compact: false,
    hideToolbar: false,
    disableSelectionMenu: false,
    selectionMenuPlacement: 'bottom',
    hideCharacterCount: false,
    menuZIndex: 1000,
    toolbarTarget: null,
    document: null,
  },
)
const emit = defineEmits<{
  'sketch-position': [position: number]
  'update:modelValue': [value: string]
  /** 需要把图片存起来并换回可引用地址；返回 null 表示上传失败。 */
  'upload-image': [file: File, done: (url: string | null, name: string) => void]
  /** 自己的光标落在第几个顶层块上（-1 = 没有落点），供上报协同在场。 */
  'caret-line': [line: number]
  'update:document': [value: RichDocNode]
  'content-change': [value: RichDocContent]
  'character-count': [value: number]
  'image-reference': [index: number]
  'upload-file': [file: File, done: (item: FileItem | null) => void]
  'add-task': [text: string]
  'task-opened': []
  'generated-title': [title: string]
  'ai-applied': [request: string]
  'open-wiki-link': [target: { type: 'doc' | 'note' | 'task'; id: string }]
}>()

function noteSourceContent(): NoteSourceContent { return { title: props.noteAiOrigin?.title ?? '', markdown: props.modelValue, document: editor.value?.getJSON() as RichDocNode ?? null, blocks: props.noteAiOrigin?.blocks ?? [], links: props.noteAiOrigin?.links ?? [] } }
const previewImage = ref<{ src: string; alt: string } | null>(null)
const imageLightbox = ref<HTMLElement | null>(null)
const previewPhoto = ref<HTMLImageElement | null>(null)
const {
  rotation: previewRotation,
  syncFitScale: syncPreviewRotationFit,
  rotate: rotatePreview,
  resetRotation: resetPreviewRotation,
  imageStyle: previewImageStyle,
} = useImagePreviewRotation({ container: imageLightbox, image: previewPhoto, padX: 64, padY: 150 })
const galleryImages = ref<NotePreviewImage[]>([])
const galleryIndex = ref(0)
let navigatingGallery = false
let galleryTrigger: HTMLElement | null = null
watch(previewImage, async image => {
  resetPreviewRotation()
  if (!image) { await nextTick(); if (galleryTrigger?.isConnected) galleryTrigger.focus({ preventScroll: true }); galleryTrigger = null; return }
  if (navigatingGallery) return
  galleryTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
  galleryImages.value = notePreviewImages({ version: 1, markdown: props.modelValue, document: editor.value?.getJSON() as RichDocNode })
  if (!galleryImages.value.length) galleryImages.value = [{ ...image }]
  galleryIndex.value = Math.max(0, galleryImages.value.findIndex(item => item.src === image.src && item.alt === image.alt))
  await nextTick()
  if (previewImage.value === image) shell.value?.querySelector<HTMLButtonElement>('.image-lightbox-close')?.focus()
})
function galleryKeys(event: KeyboardEvent) {
  if (event.key !== 'Tab' || !(event.currentTarget instanceof HTMLElement)) return
  const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
  if (event.shiftKey && document.activeElement === buttons[0]) { event.preventDefault(); buttons[buttons.length - 1]?.focus() }
  else if (!event.shiftKey && document.activeElement === buttons[buttons.length - 1]) { event.preventDefault(); buttons[0]?.focus() }
}
function changeGallery(index: number) {
  navigatingGallery = true
  galleryIndex.value = index
  previewImage.value = galleryImages.value[index] ?? null
  void nextTick(() => { navigatingGallery = false })
}
/** 在相邻文字块放置真实光标；没有文字块时创建普通段落，保持既有图片事实结构。 */
function focusImageBoundary(position: number, after: boolean) {
  const e = editor.value
  if (!e || props.readonly) return
  const node = e.state.doc.nodeAt(position)
  if (node?.type.name !== 'image') return
  const boundary = after ? position + node.nodeSize : position
  const resolved = e.state.doc.resolve(boundary)
  const adjacent = after ? resolved.nodeAfter : resolved.nodeBefore
  const tr = e.state.tr
  let cursor: number
  if (adjacent?.isTextblock) cursor = after ? boundary + 1 : boundary - 1
  else {
    const paragraph = e.schema.nodes.paragraph?.create()
    if (!paragraph) return
    tr.insert(boundary, paragraph)
    cursor = boundary + 1
  }
  tr.setSelection(TextSelection.create(tr.doc, cursor))
  e.view.dispatch(tr.scrollIntoView()); e.view.focus()
}
const imageMenu = ref<{ src: string; x: number; y: number } | null>(null)
const imageNameTarget = ref<{ position: number; alt: unknown } | null>(null)
function selectedImageNumber() {
  const e = editor.value
  if (!e) return 1
  let count = 0, selected = 1
  e.state.doc.descendants((node, position) => {
    if (node.type.name !== 'image' || !/^(https?:\/\/|\/(?!\/))/i.test(String(node.attrs.src))) return
    count++
    if (position === e.state.selection.from) selected = count
  })
  return selected
}
function showImageMenu(src: string, x: number, y: number) {
  imageNameTarget.value = editor.value ? { position: editor.value.state.selection.from, alt: editor.value.getAttributes('image').alt } : null
  imageNameInput.value = imageDisplayName(editor.value?.getAttributes('image').alt, selectedImageNumber())
  imageNameError.value = ''
  imageNameSaved.value = false
  imageMenu.value = { src, x, y }
}
/** 从编辑侧栏的名称直接进入同一图片菜单，不触发上传或保存。 */
function renameImageAt(index: number, event: MouseEvent): boolean {
  const e = editor.value
  if (!e || props.readonly) return false
  let count = 0, position: number | null = null
  e.state.doc.descendants((node, pos) => {
    if (node.type.name !== 'image' || !/^(https?:\/\/|\/(?!\/))/i.test(String(node.attrs.src))) return
    if (++count === index) position = pos
  })
  if (position === null) return false
  e.commands.setNodeSelection(position)
  syncSelectionControls(e)
  imageApplyAll.value = false
  const rect = (event.currentTarget as HTMLElement | null)?.getBoundingClientRect()
  showImageMenu(e.getAttributes('image').src, rect?.left ?? event.clientX, rect?.bottom ?? event.clientY)
  nextTick(() => document.querySelector<HTMLInputElement>('.note-image-menu [aria-label="图片名称"]')?.select())
  return true
}
function fullImageSource(image: HTMLImageElement): string {
  return image.dataset.fullSrc || image.currentSrc || image.src
}
function openImageMenu(event: MouseEvent) {
  const target = event.target
  if (!(target instanceof HTMLImageElement)) return
  event.preventDefault()
  event.stopPropagation()
  if (props.imageContextControls && !props.readonly && editor.value) {
    editor.value.commands.setNodeSelection(editor.value.view.posAtDOM(target, 0))
    syncSelectionControls(editor.value)
    imageApplyAll.value = false
  }
  const src = props.imageContextControls && !props.readonly ? editor.value?.getAttributes('image').src : undefined
  showImageMenu(typeof src === 'string' ? src : fullImageSource(target), event.clientX, event.clientY)
}

type ImageDimension = number | `${number}%` | null

/**
 * 图片尺寸继续存进 Markdown，而不是另开一份浏览器状态：用图片 title 的 WAO 元数据
 * 保存百分比或像素长宽，普通 Markdown 阅读器仍能照常显示图片。
 */
const IMAGE_SIZE_PREFIX = 'wao-image-size:'
const IMAGE_SCALES = [25, 50, 75, 100] as const

function parseImageDimension(value: unknown): ImageDimension {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 4000) {
    return Math.round(value)
  }
  if (typeof value !== 'string') return null
  if (/^(25|50|75|100)%$/.test(value)) return value as `${number}%`
  if (!/^\d{1,4}$/.test(value)) return null
  const parsed = Number(value)
  return parsed > 0 && parsed <= 4000 ? parsed : null
}

function imageIndent(value: unknown): number {
  const n = Number(value)
  return Number.isInteger(n) && n >= 0 && n <= 8 ? n : 0
}

function decodeImageTitle(value: unknown) {
  const title = typeof value === 'string' ? value : ''
  if (!title.startsWith(IMAGE_SIZE_PREFIX)) {
    return { title: title || null, width: null as ImageDimension, height: null as ImageDimension, indent: 0 }
  }
  const match = /^wao-image-size:([^x;]+)x([^;]+)(?:;indent=([1-8]))?(?:;align=(left|center|right))?(?:;border=([0-8]),(solid|dashed),(auto|[0-9a-fA-F]{6}))?(?:;title=(.*))?$/.exec(title)
  if (!match) return { title: null, width: null as ImageDimension, height: null as ImageDimension, indent: 0 }
  const width = match[1] === 'auto' ? null : parseImageDimension(match[1])
  const height = match[2] === 'auto' ? null : parseImageDimension(match[2])
  const valid = (typeof width === 'string' && height == null)
    || (typeof width !== 'string' && typeof height !== 'string' && (width != null || height != null || !!match[3] || !!match[4] || !!match[5]))
  if ((match[1] !== 'auto' && width == null)
    || (match[2] !== 'auto' && height == null)
    || !valid) {
    return { title: null, width: null as ImageDimension, height: null as ImageDimension, indent: 0 }
  }
  let originalTitle: string | null = null
  if (match[8]) {
    try {
      originalTitle = decodeURIComponent(match[8])
    } catch {
      originalTitle = null
    }
  }
  return {
    title: originalTitle,
    width,
    height,
    indent: imageIndent(match[3]),
    align: match[4] || null,
    borderWidth: Number(match[5] || 0),
    borderStyle: match[6] || 'solid',
    borderColor: match[7] && match[7] !== 'auto' ? `#${match[7].toLowerCase()}` : null,
  }
}

function encodeImageTitle(width: unknown, height: unknown, title: unknown, indent: unknown, attrs: Record<string, unknown> = {}): string {
  const level = imageIndent(indent)
  const safeWidth = parseImageDimension(width)
  const safeHeight = parseImageDimension(height)
  const originalTitle = typeof title === 'string' ? title : ''
  const align = ['left', 'center', 'right'].includes(String(attrs.align)) ? `;align=${attrs.align}` : ''
  const border = Number.isInteger(attrs.borderWidth) && Number(attrs.borderWidth) > 0 && Number(attrs.borderWidth) <= 8
    ? `;border=${attrs.borderWidth},${attrs.borderStyle === 'dashed' ? 'dashed' : 'solid'},${typeof attrs.borderColor === 'string' && /^#[0-9a-f]{6}$/i.test(attrs.borderColor) ? attrs.borderColor.slice(1).toLowerCase() : 'auto'}` : ''
  if (safeWidth == null && safeHeight == null && !level && !align && !border) return originalTitle
  if (typeof safeHeight === 'string' || (typeof safeWidth === 'string' && safeHeight != null)) {
    return originalTitle
  }
  const suffix = originalTitle ? `;title=${encodeURIComponent(originalTitle)}` : ''
  return `${IMAGE_SIZE_PREFIX}${safeWidth ?? 'auto'}x${safeHeight ?? 'auto'}${level ? `;indent=${level}` : ''}${align}${border}${suffix}`
}

function imageBorderStyle(attrs: Record<string, unknown>): string {
  const width = Number(attrs.borderWidth)
  if (!Number.isInteger(width) || width < 1 || width > 8) return ''
  const color = typeof attrs.borderColor === 'string' && /^#[0-9a-f]{6}$/i.test(attrs.borderColor) ? attrs.borderColor : 'currentColor'
  return `border:${width}px ${attrs.borderStyle === 'dashed' ? 'dashed' : 'solid'} ${color};box-sizing:border-box`
}

function imageStyle(attributes: Record<string, unknown>): string {
  const width = parseImageDimension(attributes.width)
  const height = parseImageDimension(attributes.height)
  const styles: string[] = []
  styles.push(imageBorderStyle(attributes))
  const indent = imageIndent(attributes.indent) * 24
  if (indent) styles.push(`margin-left:min(${indent}px,50%)`, 'margin-right:auto', `max-width:calc(100% - min(${indent}px,50%))`)
  else if (attributes.align === 'center') styles.push('margin-left:auto', 'margin-right:auto')
  else if (attributes.align === 'right') styles.push('margin-left:auto', 'margin-right:0')
  else if (attributes.align === 'left') styles.push('margin-left:0', 'margin-right:auto')
  if (typeof width === 'string') {
    styles.push(`width:${width}`, 'height:auto')
  } else if (width != null && height != null) {
    // 窄屏仍由 max-width 收住；aspect-ratio 让按长宽设置的图片等比缩小而不变形。
    styles.push(`width:${width}px`, `aspect-ratio:${width}/${height}`, 'height:auto', 'object-fit:contain')
  } else if (width != null) {
    styles.push(`width:${width}px`, 'height:auto')
  } else if (typeof height === 'number') {
    styles.push(`height:${height}px`, 'width:auto')
  }
  return styles.join(';')
}

const imageNodeViews = new Set<() => void>()

/** Tiptap 自带 Image 已有 width/height 属性；这里只补 Markdown 往返和百分比渲染。 */
const DocumentImage = Image.extend<ImageOptions & { previewImages: boolean; contextControls: boolean }>({
  addOptions() {
    return { ...this.parent!(), previewImages: false, contextControls: false }
  },
  addAttributes() {
    return { ...this.parent?.(),
      borderWidth: { default: 0, parseHTML: el => Number(el.getAttribute('data-image-border-width') || 0), renderHTML: attrs => ({ 'data-image-border-width': attrs.borderWidth }) },
      borderStyle: { default: 'solid', parseHTML: el => el.getAttribute('data-image-border-style') === 'dashed' ? 'dashed' : 'solid', renderHTML: attrs => ({ 'data-image-border-style': attrs.borderStyle }) },
      borderColor: { default: null, parseHTML: el => el.getAttribute('data-image-border-color'), renderHTML: attrs => attrs.borderColor ? ({ 'data-image-border-color': attrs.borderColor }) : {} },
      align: { default: null }, indent: { default: 0,
      parseHTML: (element: HTMLElement) => imageIndent(element.getAttribute('data-image-indent')),
      renderHTML: (attrs: Record<string, unknown>) => ({ 'data-image-indent': imageIndent(attrs.indent) }),
    } }
  },
  parseMarkdown: (token, helpers) => {
    const size = decodeImageTitle(token.title)
    return helpers.createNode('image', {
      src: token.href,
      alt: token.text,
      title: size.title,
      width: size.width,
      height: size.height,
      indent: size.indent,
      align: size.align ?? null,
      borderWidth: size.borderWidth ?? 0,
      borderStyle: size.borderStyle ?? 'solid',
      borderColor: size.borderColor ?? null,
    })
  },
  renderMarkdown: (node) => {
    const src = node.attrs?.src ?? ''
    const alt = String(node.attrs?.alt ?? '').replace(/\\/g, '\\\\').replace(/\[/g, '\\[').replace(/\]/g, '\\]')
    const title = encodeImageTitle(node.attrs?.width, node.attrs?.height, node.attrs?.title, node.attrs?.indent, node.attrs)
    return title ? `![${alt}](${src} "${title}")` : `![${alt}](${src})`
  },
  renderHTML({ HTMLAttributes }) {
    const attributes = { ...HTMLAttributes }
    if (this.options.previewImages && typeof attributes.src === 'string') {
      const preview = notePreviewSource(attributes.src)
      if (preview !== attributes.src) {
        attributes['data-full-src'] = attributes.src
        attributes.src = preview
      }
    }
    const style = imageStyle({ ...attributes, indent: attributes['data-image-indent'], borderWidth: attributes['data-image-border-width'], borderStyle: attributes['data-image-border-style'], borderColor: attributes['data-image-border-color'] })
    delete attributes.width
    delete attributes.height
    delete attributes.style
    return [
      'img',
      mergeAttributes(this.options.HTMLAttributes, attributes, style ? { style } : {}),
    ]
  },
  addNodeView() {
    if (props.readonly && props.imageReferences && !this.options.contextControls) return ({ node }) => {
      let current = node
      const dom = document.createElement('span')
      dom.className = 'reading-image-node'
      dom.contentEditable = 'false'
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'reading-image-reference'
      button.dataset.imageReference = '0'
      const icon = document.createElement('i')
      icon.className = 'ri-image-line'
      icon.setAttribute('aria-hidden', 'true')
      const number = document.createElement('span')
      number.className = 'reading-image-number'
      const caption = document.createElement('span')
      caption.className = 'reading-image-caption'
      const arrow = document.createElement('i')
      arrow.className = 'ri-arrow-right-up-line'
      arrow.setAttribute('aria-hidden', 'true')
      button.append(icon, number, caption, arrow)
      button.addEventListener('click', event => {
        event.stopPropagation()
        emit('image-reference', Number(button.dataset.imageReference))
      })
      dom.append(button)
      const update = () => {
        button.hidden = typeof current.attrs.src !== 'string' || !/^(https?:\/\/|\/(?!\/))/i.test(current.attrs.src)
        button.dataset.imageName = current.attrs.alt || ''
        caption.textContent = current.attrs.alt ? ` · ${current.attrs.alt}` : ''
      }
      update()
      return { dom, update(next) { if (next.type !== current.type) return false; current = next; update(); return true },
        selectNode() {}, deselectNode() {},
        stopEvent: () => true, ignoreMutation: () => true }
    }
    if (!this.options.contextControls) return null
    const usePreview = this.options.previewImages
    return ({ node, getPos }) => {
      let current = node
      const dom = document.createElement('span')
      dom.className = 'note-image-node'
      dom.contentEditable = 'false'
      dom.draggable = true
      const image = document.createElement('img')
      image.className = 'md-img'
      image.draggable = false
      image.addEventListener('load', () => {
        const src = current.attrs.src
        if (typeof src !== 'string' || !uploadedLocalImagePreviews.has(src)) return
        dom.style.backgroundImage = ''
        dom.style.backgroundSize = ''
        dom.style.backgroundRepeat = ''
        if (parseImageDimension(current.attrs.width) === null && parseImageDimension(current.attrs.height) === null) {
          image.style.width = ''
          image.style.aspectRatio = ''
          image.style.height = 'auto'
        }
        const handoff = uploadedLocalImagePreviews.get(src)
        uploadedLocalImagePreviews.delete(src)
        if (handoff) revokeLocalImagePreview(handoff.blobUrl)
      })
      const overlayActions = document.createElement('span')
      overlayActions.className = 'note-image-overlay-actions'
      overlayActions.contentEditable = 'false'
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'note-image-fullscreen'
      button.setAttribute('aria-label', '全屏查看图片')
      button.title = '全屏查看'
      button.innerHTML = '<i class="ri-fullscreen-line" aria-hidden="true"></i>'
      button.addEventListener('mousedown', event => event.preventDefault())
      button.addEventListener('click', event => {
        event.stopPropagation()
        previewImage.value = { src: current.attrs.src, alt: current.attrs.alt || '' }
      })
      const overlaySep = document.createElement('span')
      overlaySep.className = 'note-image-overlay-sep'
      overlaySep.setAttribute('aria-hidden', 'true')
      const moreButton = document.createElement('button')
      moreButton.type = 'button'
      moreButton.className = 'note-image-more'
      moreButton.setAttribute('aria-label', '更多图片操作')
      moreButton.title = '更多操作'
      moreButton.innerHTML = '<i class="ri-more-fill" aria-hidden="true"></i>'
      moreButton.addEventListener('mousedown', event => event.preventDefault())
      moreButton.addEventListener('click', event => {
        event.stopPropagation()
        const e = editor.value, pos = getPos()
        if (e && pos != null && !props.readonly) {
          e.commands.setNodeSelection(pos)
          syncSelectionControls(e)
          imageApplyAll.value = false
        }
        const rect = moreButton.getBoundingClientRect()
        showImageMenu(current.attrs.src, rect.left, rect.bottom + 4)
      })
      overlayActions.append(button, overlaySep, moreButton)
      const reference = document.createElement('button')
      reference.type = 'button'
      reference.className = 'reading-image-reference'
      reference.dataset.imageReference = '0'
      reference.innerHTML = '<i class="ri-image-line" aria-hidden="true"></i><span class="reading-image-number"></span><span class="reading-image-caption"></span><i class="ri-arrow-right-up-line" aria-hidden="true"></i>'
      reference.addEventListener('mousedown', event => event.preventDefault())
      reference.addEventListener('click', event => {
        event.stopPropagation()
        const pos = getPos()
        emit('image-reference', Number(reference.dataset.imageReference))
        if (!props.readonly && pos != null) editor.value?.chain().focus().setNodeSelection(pos).run()
      })
      const boundaryButton = (after: boolean) => {
        const control = document.createElement('button')
        control.type = 'button'; control.className = 'image-reference-caret'
        control.setAttribute('aria-label', after ? '在图片引用后输入文字' : '在图片引用前输入文字')
        control.title = after ? '在后面写字' : '在前面写字'
        control.textContent = '|'
        control.addEventListener('mousedown', event => event.preventDefault())
        control.addEventListener('click', event => { event.stopPropagation(); const pos = getPos(); if (pos != null) focusImageBoundary(pos, after) })
        return control
      }
      const before = boundaryButton(false), after = boundaryButton(true)
      dom.addEventListener('contextmenu', event => {
        if (!props.imageReferences || props.readonly || !editor.value) return
        const pos = getPos()
        if (pos == null) return
        event.preventDefault(); event.stopPropagation()
        editor.value.commands.setNodeSelection(pos)
        syncSelectionControls(editor.value)
        imageApplyAll.value = false
        showImageMenu(current.attrs.src, event.clientX, event.clientY)
      })
      const update = () => {
        const attrs = current.attrs
        dom.classList.toggle('reading-image-node', props.imageReferences)
        dom.classList.toggle('note-image-node', !props.imageReferences)
        dom.draggable = !props.readonly
        if (props.imageReferences) {
          dom.style.cssText = ''
          const indent = imageIndent(attrs.indent) * 24
          if (indent) dom.style.marginLeft = `min(${indent}px,50%)`
          reference.hidden = typeof attrs.src !== 'string' || !/^(https?:\/\/|\/(?!\/))/i.test(attrs.src)
          reference.dataset.imageName = attrs.alt || ''
          reference.querySelector('.reading-image-caption')!.textContent = attrs.alt ? ` · ${attrs.alt}` : ''
          before.hidden = after.hidden = props.readonly
          if (!dom.contains(reference)) { image.removeAttribute('src'); dom.replaceChildren(before, reference, after) }
          return
        }
        if (dom.firstChild !== image) dom.replaceChildren(image, overlayActions, resize.dom, toolbar.dom)
        resize.dom.hidden = !props.imageControls || props.readonly
        toolbar.update(attrs)
        image.src = usePreview ? notePreviewSource(attrs.src) : attrs.src
        image.dataset.fullSrc = attrs.src
        image.alt = attrs.alt || ''
        image.title = attrs.title || ''
        image.setAttribute('data-image-indent', String(imageIndent(attrs.indent)))
        const width = parseImageDimension(attrs.width), height = parseImageDimension(attrs.height)
        dom.style.cssText = 'max-width:100%;'
        const indent = imageIndent(attrs.indent) * 24
        if (indent) { dom.style.marginLeft = `min(${indent}px,50%)`; dom.style.maxWidth = `calc(100% - min(${indent}px,50%))` }
        dom.classList.toggle('image-aligned', !!indent || !!attrs.align)
        if (attrs.align === 'left') { dom.style.marginLeft = '0'; dom.style.marginRight = 'auto' }
        if (attrs.align === 'center') { dom.style.marginLeft = 'auto'; dom.style.marginRight = 'auto' }
        if (attrs.align === 'right') { dom.style.marginLeft = 'auto'; dom.style.marginRight = '0' }
        if (typeof width === 'string') dom.style.width = `calc(${width} - 8px)`
        else if (typeof width === 'number') dom.style.width = `${width}px`
        image.style.cssText = `display:block;margin:0;max-width:100%;object-fit:contain;${imageBorderStyle(attrs)}`
        if (width !== null) image.style.width = '100%'
        if (typeof height === 'number' && typeof width === 'number') {
          image.style.aspectRatio = `${width}/${height}`
          image.style.height = 'auto'
        } else if (typeof height === 'number') image.style.height = `${height}px`
        else image.style.height = 'auto'
        const handoff = typeof attrs.src === 'string' ? uploadedLocalImagePreviews.get(attrs.src) : undefined
        if (handoff && (!image.complete || image.naturalWidth === 0)) {
          dom.style.backgroundImage = `url("${handoff.blobUrl}")`
          dom.style.backgroundSize = '100% 100%'
          dom.style.backgroundRepeat = 'no-repeat'
          if (width === null && height === null && handoff.width > 0 && handoff.height > 0) {
            image.style.width = `${handoff.width}px`
            image.style.aspectRatio = `${handoff.width}/${handoff.height}`
            image.style.height = 'auto'
          }
        }
      }
      const changeImageAttrs = (attrs: Record<string, unknown>) => {
        const e = editor.value, pos = getPos()
        if (!e?.isEditable || props.readonly || pos == null || e.state.doc.nodeAt(pos) !== current) return
        e.view.dispatch(closeHistory(e.state.tr).setNodeMarkup(pos, undefined, { ...current.attrs, ...attrs }))
        e.view.dispatch(closeHistory(e.state.tr))
      }
      const toolbar = imageToolbar({
        anchor: dom,
        enabled: () => props.imageControls && !props.readonly && !props.imageReferences,
        change: changeImageAttrs,
        dimensions(anchor, focusName = false) {
          const e = editor.value, pos = getPos()
          if (!e || pos == null) return
          e.commands.setNodeSelection(pos); syncSelectionControls(e); imageApplyAll.value = false
          const rect = anchor.getBoundingClientRect()
          showImageMenu(current.attrs.src, rect.left, rect.bottom + 4)
          if (focusName) void nextTick(() => document.querySelector<HTMLInputElement>('.note-image-menu input[aria-label="图片名称"]')?.focus())
        },
        rotate() {
          const e = editor.value, pos = getPos()
          if (!e || pos == null || props.readonly) return
          e.commands.setNodeSelection(pos)
          syncSelectionControls(e)
          void rotateSelectedImage(true)
        },
        preview() {
          previewImage.value = { src: current.attrs.src, alt: current.attrs.alt || '' }
        },
        close() { const e = editor.value, pos = getPos(); if (e && pos != null) e.chain().setTextSelection(Math.min(pos + current.nodeSize, e.state.doc.content.size)).focus().run() },
      })
      dom.addEventListener('mouseenter', () => { if (!props.readonly && props.imageControls && !props.imageReferences) toolbar.position() })
      dom.addEventListener('mouseleave', () => { if (!dom.classList.contains('ProseMirror-selectednode')) toolbar.closePopovers() })
      const resize = imageResizeControls({ dom, image,
        enabled: () => !!editor.value?.isEditable && props.imageControls && !props.readonly && !props.imageReferences,
        restore: update,
        commit(width, height) {
          const e = editor.value, pos = getPos()
          if (!e || pos == null || e.state.doc.nodeAt(pos) !== current) return
          e.view.dispatch(closeHistory(e.state.tr).setNodeMarkup(pos, undefined, { ...current.attrs, width, height }))
          e.view.dispatch(closeHistory(e.state.tr))
        },
      })
      const cancelOnChange = ({ transaction }: { transaction: import('@tiptap/pm/state').Transaction }) => {
        if (transaction.docChanged) resize.cancel()
      }
      this.editor.on('transaction', cancelOnChange)
      update()
      imageNodeViews.add(update)
      const owningEditor = this.editor
      return { dom, destroy() { resize.destroy(); toolbar.destroy(); owningEditor.off('transaction', cancelOnChange); imageNodeViews.delete(update) }, update(next) { if (next.type !== current.type) return false; current = next; update(); return true },
        selectNode() { dom.classList.add('ProseMirror-selectednode'); toolbar.position() }, deselectNode() { dom.classList.remove('ProseMirror-selectednode'); toolbar.closePopovers() },
        stopEvent(event) { return event.target instanceof Element && !!event.target.closest('button, .image-inline-toolbar') }, ignoreMutation: () => true }
    }
  },
})

/** 整表选中时删除表格本身；局部选区仍沿用清空单元格的行为。 */
const WholeTableDeletion = Extension.create({
  name: 'wholeTableDeletion',
  priority: 1100,
  addKeyboardShortcuts() {
    const remove = () => {
      const selection = this.editor.state.selection
      if (!this.editor.isEditable || !(selection instanceof CellSelection)
        || !selection.isRowSelection() || !selection.isColSelection()) return false
      this.editor.view.dispatch(closeHistory(this.editor.state.tr))
      const removed = this.editor.commands.deleteTable()
      this.editor.view.dispatch(closeHistory(this.editor.state.tr))
      return removed
    }
    return { Backspace: remove, Delete: remove }
  },
})

/** Tab 留在编辑区，选中文字、混合块或图片时均不能替换已有内容。 */
const TabIndent = Extension.create({
  name: 'tabIndent',
  priority: 1100,
  addKeyboardShortcuts() {
    return {
      Tab: () => indentEditorSelection(this.editor, 1),
      'Shift-Tab': () => indentEditorSelection(this.editor, -1),
    }
  },
})

interface PolishDialog {
  startedAt?: number
  requestId?: string
  taskId?: string
  sourceContent?: NoteSourceContent
  progress?: string
  failed?: boolean
  applyError?: boolean
  applying?: boolean
  from: number
  to: number
  original: string
  sourceDocument: string
  inline: boolean
  marks: { type: string; attrs?: Record<string, unknown> }[]
  polished: string
  loading: boolean
  error: string
}
const polishDialog = ref<PolishDialog | null>(null)
const polishMinimized = ref(false)
function dismissPolish() {
  if (polishDialog.value?.loading) polishMinimized.value = true
  else keepOriginal()
}
const polishSession = getActivePinia() ? useSessionStore() : null
let polishMounted = true
function polishStorageKey() {
  if (!polishSession?.userId) return ''
  return `wao-polish-selection-v1:${polishSession.userId}:${props.taskSource?.id ?? location.pathname}:${props.placeholder}`
}
function persistPolish(dialog: PolishDialog | null) {
  const key = polishStorageKey()
  if (!key) return
  try {
    if (dialog) localStorage.setItem(key, JSON.stringify({ dialog, savedAt: Date.now() }))
    else localStorage.removeItem(key)
  } catch { /* 浏览器存储受限不阻止本次润色；服务端任务仍保留。 */ }
}
function restorePolish() {
  if (polishDialog.value || !editor.value || !selectionActionsEnabled.value || props.readonly) return
  const key = polishStorageKey()
  if (!key) return
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (!saved) return
    if (Date.now() - saved.savedAt > 24 * 60 * 60_000) { localStorage.removeItem(key); return }
    const dialog = saved.dialog as PolishDialog
    // 通用页面可能同时挂载多个编辑器，只在完整正文匹配时恢复冻结选区。
    if (!dialog.requestId?.match(/^[a-f0-9]{32}$/) || dialog.sourceDocument !== editor.value.getMarkdown()) return
    polishDialog.value = { ...dialog, loading: false, applying: false }
    if (!dialog.polished && !dialog.failed) void requestPolish(polishDialog.value)
  } catch { /* 无效缓存不覆盖正文。 */ }
}
const editorReady = ref(!props.advanced)
const SERIALIZE_DEBOUNCE_MS = 350
const METRICS_DEBOUNCE_MS = 200
let serializeTimer: ReturnType<typeof setTimeout> | null = null
let metricsTimer: ReturnType<typeof setTimeout> | null = null
let hasPendingEmit = false
let hasPendingMetrics = false
let applyingExternal = false

const characterCount = ref(0)
function updateCharacterCount(e: Editor) {
  // 从正文读取，避免把 Markdown 标记、图片地址和附件元数据计入创作量。
  characterCount.value = countCharacters(e.state.doc.textContent)
  emit('character-count', characterCount.value)
}

function flushPendingMetrics(target: Editor | null | undefined = editor.value) {
  if (metricsTimer != null) {
    clearTimeout(metricsTimer)
    metricsTimer = null
  }
  if (!hasPendingMetrics) return
  hasPendingMetrics = false
  if (!target || target.isDestroyed) return
  refreshImageReferences(target)
  updateCharacterCount(target)
}

function scheduleMetricsRefresh(target: Editor) {
  hasPendingMetrics = true
  if (metricsTimer != null) clearTimeout(metricsTimer)
  metricsTimer = setTimeout(() => {
    metricsTimer = null
    flushPendingMetrics(target)
  }, METRICS_DEBOUNCE_MS)
}

function flushPendingUpdate(allowWhenReadonly = false): boolean {
  if (serializeTimer != null) {
    clearTimeout(serializeTimer)
    serializeTimer = null
  }
  if (!hasPendingEmit) return false
  hasPendingEmit = false
  const e = editor.value
  if (!e || e.isDestroyed || !editorReady.value || (!allowWhenReadonly && props.readonly)) return false
  pendingExternal = null
  pendingExternalDocument = null
  const markdown = e.getMarkdown()
  const document = e.getJSON() as RichDocNode
  emit('update:modelValue', markdown)
  emit('update:document', document)
  emit('content-change', { version: 1, document, markdown })
  return true
}

function scheduleSerialize() {
  hasPendingEmit = true
  if (serializeTimer != null) clearTimeout(serializeTimer)
  serializeTimer = setTimeout(() => {
    serializeTimer = null
    flushPendingUpdate()
  }, SERIALIZE_DEBOUNCE_MS)
}

/** 立即将待去抖的序列化与统计结果刷出，供失焦/切后台/切文档/手动保存/卸载调用。 */
function flush(): boolean {
  const flushed = flushPendingUpdate()
  flushPendingMetrics()
  return flushed
}

function onVisibilityChange() {
  if (document.visibilityState === 'hidden') flush()
}

const unregisterEditorFlush = registerEditorFlush(flush)
onMounted(() => {
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('pagehide', flush)
})
// 必须在 useEditor() 之前注册卸载钩子，确保在 Tiptap 销毁实例前将去抖中的正文立即刷出。
onBeforeUnmount(() => {
  flush()
  unregisterEditorFlush()
  document.removeEventListener('visibilitychange', onVisibilityChange)
  window.removeEventListener('pagehide', flush)
  if (serializeTimer != null) { clearTimeout(serializeTimer); serializeTimer = null }
  if (metricsTimer != null) { clearTimeout(metricsTimer); metricsTimer = null }
})
const toolbarOpen = ref(false)
const toolbarHost = ref<HTMLElement>()
function closeFloatingToolbar() {
  toolbarOpen.value = false
  toolbarHost.value?.querySelector<HTMLElement>('.toolbar-toggle')?.focus({ preventScroll: true })
}
useOverlayDismiss(() => toolbarOpen.value && !props.toolbarTarget && !!toolbarHost.value, closeFloatingToolbar, event => {
  if (!toolbarHost.value?.contains(event.target as Node)) toolbarOpen.value = false
})
const mediaCopyContent = ref<RichDocContent | null>(null)
const mediaTextCopied = ref(false)

const autofocusOrigin = typeof document === 'undefined' ? null : document.activeElement
const MAX_FIND_QUERY_LENGTH = 1000
const MAX_SEARCH_HIGHLIGHTS = 500
const inlineImageUploadKey = new PluginKey<DecorationSet>('inlineImageUploadPreviews')
interface InlineImageUpload {
  id: string
  file: File
  previewUrl: string
  state: 'queued' | 'uploading' | 'done' | 'failed'
  retryable: boolean
  order: number
  resolvePos: () => number | null
}
let inlineImageOrder = 0
const inlineImageUploads = new Map<string, InlineImageUpload>()
const inlineImageWidgets = new Map<string, { dom: HTMLElement; badge: HTMLElement; img: HTMLImageElement | null }>()
const uploadedLocalImagePreviews = new Map<string, { blobUrl: string; width: number; height: number }>()

function preserveUploadedImagePreview(uploadId: string, serverUrl: string) {
  const entry = inlineImageUploads.get(uploadId)
  if (!entry?.previewUrl) return
  const cached = inlineImageWidgets.get(uploadId)
  const width = cached?.img?.naturalWidth || cached?.img?.getBoundingClientRect().width || 0
  const height = cached?.img?.naturalHeight || cached?.img?.getBoundingClientRect().height || 0
  const previous = uploadedLocalImagePreviews.get(serverUrl)
  if (previous && previous.blobUrl !== entry.previewUrl) revokeLocalImagePreview(previous.blobUrl)
  uploadedLocalImagePreviews.set(serverUrl, { blobUrl: entry.previewUrl, width, height })
  entry.previewUrl = ''
}

function clearUploadedLocalImagePreviews() {
  for (const item of uploadedLocalImagePreviews.values()) revokeLocalImagePreview(item.blobUrl)
  uploadedLocalImagePreviews.clear()
}

function createLocalImagePreview(file: File): string {
  try {
    return typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : ''
  } catch {
    return ''
  }
}

function revokeLocalImagePreview(url: string) {
  if (!url) return
  try {
    if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url)
  } catch { /* ignore */ }
}

function updateInlineUploadBadge(entry: InlineImageUpload, dom: HTMLElement, badge: HTMLElement) {
  dom.dataset.uploadState = entry.state
  badge.classList.toggle('failed', entry.state === 'failed')
  badge.hidden = entry.state === 'done'
  if (entry.state === 'done') return
  badge.replaceChildren()
  if (entry.state === 'failed') {
    const icon = document.createElement('i')
    icon.className = 'ri-error-warning-line'
    icon.setAttribute('aria-hidden', 'true')
    const label = document.createElement('span')
    label.textContent = '上传失败'
    badge.append(icon, label)
    if (entry.retryable) {
      const retryBtn = document.createElement('button')
      retryBtn.type = 'button'
      retryBtn.className = 'upload-badge-action'
      retryBtn.textContent = '重试'
      retryBtn.addEventListener('mousedown', event => event.preventDefault())
      retryBtn.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); retryFileUpload(entry.id) })
      const removeBtn = document.createElement('button')
      removeBtn.type = 'button'
      removeBtn.className = 'upload-badge-action'
      removeBtn.textContent = '移除'
      removeBtn.addEventListener('mousedown', event => event.preventDefault())
      removeBtn.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); removeFileUpload(entry.id) })
      badge.append(retryBtn, removeBtn)
    }
    return
  }
  const icon = document.createElement('i')
  icon.className = 'ri-loader-4-line spin'
  icon.setAttribute('aria-hidden', 'true')
  const label = document.createElement('span')
  label.textContent = '上传中'
  badge.append(icon, label)
}

function inlineUploadWidgetDom(entry: InlineImageUpload): HTMLElement {
  let cached = inlineImageWidgets.get(entry.id)
  if (!cached) {
    const dom = document.createElement('span')
    dom.className = 'note-image-node note-image-uploading'
    dom.contentEditable = 'false'
    let img: HTMLImageElement | null = null
    if (entry.previewUrl) {
      img = document.createElement('img')
      img.className = 'md-img note-image-upload-preview'
      img.src = entry.previewUrl
      img.alt = entry.file.name
      img.draggable = false
      dom.append(img)
    } else {
      const placeholder = document.createElement('span')
      placeholder.className = 'note-image-upload-placeholder'
      placeholder.textContent = entry.file.name || '图片'
      dom.append(placeholder)
    }
    const badge = document.createElement('span')
    badge.className = 'note-image-upload-badge'
    badge.setAttribute('role', 'status')
    badge.setAttribute('aria-live', 'polite')
    dom.append(badge)
    cached = { dom, badge, img }
    inlineImageWidgets.set(entry.id, cached)
  }
  updateInlineUploadBadge(entry, cached.dom, cached.badge)
  return cached.dom
}

function buildInlineImageDecorations(doc: ProseMirrorNode) {
  if (!inlineImageUploads.size) return DecorationSet.empty
  const decorations: Decoration[] = []
  const entries = [...inlineImageUploads.values()].sort((a, b) => a.order - b.order)
  for (const entry of entries) {
    const rawPos = entry.resolvePos()
    if (rawPos === null) continue
    const pos = Math.max(0, Math.min(rawPos, doc.content.size))
    decorations.push(Decoration.widget(pos, () => inlineUploadWidgetDom(entry), {
      key: `wao-img-upload-${entry.id}`,
      side: 1,
      stopEvent: event => event.target instanceof Element && !!event.target.closest('button, .note-image-upload-badge'),
    }))
  }
  return decorations.length ? DecorationSet.create(doc, decorations) : DecorationSet.empty
}

function refreshInlineImageDecorations(target: Editor | null | undefined = editor.value) {
  if (!target || target.isDestroyed) return
  target.view.dispatch(target.state.tr.setMeta(inlineImageUploadKey, true).setMeta('addToHistory', false))
}

function addInlineImageUpload(entry: Omit<InlineImageUpload, 'previewUrl' | 'order'>, target: Editor) {
  const full: InlineImageUpload = {
    ...entry,
    previewUrl: createLocalImagePreview(entry.file),
    order: ++inlineImageOrder,
  }
  inlineImageUploads.set(full.id, full)
  refreshInlineImageDecorations(target)
}

function setInlineImageUploadState(id: string, state: InlineImageUpload['state'], target: Editor | null | undefined = editor.value) {
  const entry = inlineImageUploads.get(id)
  if (!entry) return
  entry.state = state
  const cached = inlineImageWidgets.get(id)
  if (cached) updateInlineUploadBadge(entry, cached.dom, cached.badge)
  refreshInlineImageDecorations(target)
}

function removeInlineImageUpload(id: string, refresh = true, target: Editor | null | undefined = editor.value) {
  const entry = inlineImageUploads.get(id)
  if (!entry) return
  inlineImageUploads.delete(id)
  inlineImageWidgets.delete(id)
  revokeLocalImagePreview(entry.previewUrl)
  if (refresh) refreshInlineImageDecorations(target)
}

function clearInlineImageUploads(refresh = true) {
  for (const entry of inlineImageUploads.values()) revokeLocalImagePreview(entry.previewUrl)
  inlineImageUploads.clear()
  inlineImageWidgets.clear()
  if (refresh) refreshInlineImageDecorations()
}

const InlineImageUploadPreviews = Extension.create({
  name: 'inlineImageUploadPreviews',
  addProseMirrorPlugins() {
    return [new Plugin({
      key: inlineImageUploadKey,
      state: {
        init: (_config, state) => buildInlineImageDecorations(state.doc),
        apply(tr, previous) {
          if (tr.getMeta(inlineImageUploadKey) || tr.docChanged) return buildInlineImageDecorations(tr.doc)
          return previous
        },
      },
      props: { decorations: state => inlineImageUploadKey.getState(state) },
    })]
  },
})

const searchHighlightKey = new PluginKey<DecorationSet>('contentSearchHighlight')
const SearchHighlight = Extension.create({
  name: 'contentSearchHighlight',
  addProseMirrorPlugins() {
    return [new Plugin({
      key: searchHighlightKey,
      state: {
        init: () => DecorationSet.empty,
        apply(tr, previous) {
          const search = tr.getMeta(searchHighlightKey) as { ranges: EditorSearchRange[]; active: number } | null | undefined
          if (search !== undefined) {
            if (!search) return DecorationSet.empty
            // Navigation/count/replacement still use every result; avoid thousands of extra DOM spans.
            const start = Math.max(0, Math.min(search.active - MAX_SEARCH_HIGHLIGHTS / 2, search.ranges.length - MAX_SEARCH_HIGHLIGHTS))
            return DecorationSet.create(tr.doc, search.ranges.slice(start, start + MAX_SEARCH_HIGHLIGHTS).map((range, index) =>
              Decoration.inline(range.from, range.to, { class: start + index === search.active ? 'content-search-match content-search-hit' : 'content-search-match' })))
          }
          // Mapping decorations needs no full-document text comparison on every keystroke.
          return tr.docChanged ? previous.map(tr.mapping, tr.doc) : previous
        },
      },
      props: { decorations: state => searchHighlightKey.getState(state) },
    })]
  },
})

/** 统一修正初次解析和后续 Markdown 插入，避免段落内块图片使 UniqueID 初始化失败。 */
const DocumentMarkdown = Markdown.extend({
  onBeforeCreate(event) {
    this.parent?.(event)
    const manager = this.editor.markdown
    if (!manager) return
    const parse = manager.parse.bind(manager)
    manager.parse = source => repairFilePathLinks(editorBlockImages(parse(source) as RichDocNode))
    const content = this.editor.options.content
    if (content && typeof content === 'object' && !Array.isArray(content)) this.editor.options.content = repairFilePathLinks(editorBlockImages(content as RichDocNode))
  },
})

const editor = useEditor({
  content: props.document ? editorBlockImages(toRaw(props.document)) : props.modelValue,
  contentType: props.document ? 'json' : 'markdown',
  editable: !props.readonly,
  extensions: [
    InlineImageUploadPreviews,
    SearchHighlight,
    OrderedListContinuation,
    StarterKit.configure({
      // 只有知识库文档开放 h1；描述场景仍限制成 h2–h4，避免压过页面标题。
      heading: false,
      bulletList: false,
      orderedList: false,
      codeBlock: false,
      underline: false,
      link: false,
    }),
    DocumentLink.configure({
        // 可编辑态由下方 handleClick 统一“选中整段 + 安全新开窗口”，避免插件与编辑菜单各开一次。
        openOnClick: false,
        enableClickSelection: false,
        shouldAutoLink,
        protocols: ['codex'],
        isAllowedUri: (url, context) => /^codex:/i.test(url)
          ? isCodexThreadUrl(url) : context.defaultValidate(url),
        HTMLAttributes: { rel: 'noopener noreferrer', target: '_blank' },
    }),
    IndentableHeading.configure({ levels: props.allowH1 ? [1, 2, 3, 4] : [2, 3, 4] }),
    IndentableBulletList,
    IndentableOrderedList,
    ListIndentAttributes,
    DocumentImage.configure({ inline: false, previewImages: props.previewImages, contextControls: props.imageContextControls, HTMLAttributes: { class: 'md-img' } }),
    IndentableTaskList,
    TaskItem.configure({ nested: true }),
    Placeholder.configure({
      placeholder: ({ node, editor }) => {
        if (node.type.name === 'heading') return ['一级标题', '二级标题', '三级标题', '四级标题'][node.attrs.level - 1] ?? '标题'
        return editor.isEmpty ? props.placeholder : '输入 / 插入内容'
      },
    }),
    DocumentMarkdown,
    TabIndent,
    WholeTableDeletion,
    Underline,
    TextStyle,
    ThemedColor,
    ThemedHighlight.configure({ multicolor: true }),
    TextAlign.configure({ types: ['heading', 'paragraph'] }),
    TableKit.configure({ table: false, tableCell: false, tableHeader: false }),
    DocumentTableCell,
    DocumentTableHeader,
    createDocumentTable(!!props.markdownLayout).configure({ resizable: true }),
    HighlightedCodeBlock.configure({ lowlight: codeLowlight, enableTabIndentation: true, tabSize: 2 }),
    Mathematics.configure({ katexOptions: { throwOnError: false, strict: 'warn' } }),
    Details.configure({ persist: false }),
    DetailsSummary,
    DetailsContent,
    UniqueID.configure({
      attributeName: 'uid',
      types: props.advanced
        ? ['paragraph', 'heading', 'blockquote', 'codeBlock', 'callout', 'columns', 'table',
          'horizontalRule', 'details', 'fileCard', 'mediaCard', 'linkCard', 'drawingCard', 'mermaid']
        : [],
    }),
    Callout,
    createColumns(!!props.markdownLayout),
    Column,
    ...createResourceCards(!!props.markdownLayout),
    MermaidBlock,
  ],
  editorProps: {
    attributes: { role: 'textbox', 'aria-label': '文档正文', 'aria-multiline': 'true', 'aria-readonly': String(props.readonly), 'data-note-drawings': String(!!props.noteMediaCopy) },
    handleDOMEvents: {
      copy: (view, event) => {
        if (view.state.selection.empty) return false
        if (!event.clipboardData) {
          hideSelectionMenu()
          return false
        }
        const slice = view.state.selection.content()
        const { dom } = view.serializeForClipboard(slice)
        const markdown = editor.value?.markdown?.serialize({ type: 'doc', content: slice.content.toJSON() })
          || view.state.doc.textBetween(view.state.selection.from, view.state.selection.to, '\n')
        const selectedContent: RichDocContent = { version: 1, document: { type: 'doc', content: slice.content.toJSON() }, markdown }
        if (props.noteMediaCopy && notePreviewImages(selectedContent).length) {
          event.clipboardData.setData('text/plain', noteMediaCopyText(selectedContent))
          event.preventDefault()
          mediaTextCopied.value = true
          mediaCopyContent.value = selectedContent
          hideSelectionMenu()
          return true
        }
        event.clipboardData.setData('text/html', portableClipboardHtml(dom.innerHTML))
        event.clipboardData.setData('text/plain', plainClipboardText(dom.innerHTML))
        event.preventDefault()
        hideSelectionMenu()
        return true
      },
    },
    transformPastedHTML: sanitizePastedHtml,
    handlePaste: (view, event) => {
      if (consumeImages(event.clipboardData)) return true
      if (handleUrlSelectionPaste(view, event)) return true
      if (handleSmartMarkdownPaste(view, event)) return true
      return false
    },
    handleDrop: (view, event, _slice, moved) => {
      if (moved || view.dragging || props.readonly) return false
      const files = Array.from(event.dataTransfer?.files ?? [])
      if (!files.length) return false
      const position = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos
      if (position != null) editor.value?.commands.setTextSelection(position)
      // Images keep their inline rendering; other files use persistent attachment cards.
      insertImages(files.filter(file => file.type.startsWith('image/')))
      queueFiles(files.filter(file => !file.type.startsWith('image/')))
      return true
    },
    handleClick: (_view, pos, event) => {
      const target = event.target
      if (target instanceof Element && target.closest('.drawingCard')) return false
      imageMenuRequested.value = target instanceof HTMLImageElement && props.imageControls && !props.imageContextControls && !props.readonly
      if (target instanceof HTMLImageElement) {
        if (props.imageControls && !props.readonly) {
          // 用户在尺寸输入框或“应用”上操作后，ProseMirror 仍保留原来的
          // NodeSelection，但浏览器焦点已离开编辑器。此时只重复设置相同选区不会产生
          // 可让 BubbleMenu 重新显示的状态变化，所以点击图片时必须同时取回焦点。
          // 坐标推导的 pos 可能落在紧邻图片的空段落；以被点击节点自身定位。
          const imagePos = _view.posAtDOM(target, 0)
          editor.value?.chain().focus().setNodeSelection(imagePos).run()
          return true
        }
        if (props.imageContextControls) return true
        previewImage.value = { src: fullImageSource(target), alt: target.alt }
        return true
      }
      return false
    },
    handleDoubleClick: (_view, _pos, event) => {
      const target = event.target
      if (target instanceof Element && target.closest('.drawingCard')) return false
      if (!(target instanceof HTMLImageElement)) return false
      if (props.imageContextControls) return true
      previewImage.value = { src: fullImageSource(target), alt: target.alt }
      return true
    },
  },
  onCreate: ({ editor: e }) => nextTick(() => {
    refreshImageReferences(e)
    imageMenuRequested.value = false
    updateCharacterCount(e)
    editorReady.value = true
    if (props.initialPosition != null && !props.readonly && !e.isDestroyed) {
      const position = Math.max(0, Math.min(props.initialPosition, e.state.doc.content.size))
      e.commands.setTextSelection(position)
      e.view.focus()
      if (props.initialViewportTop != null) {
        const delta = e.view.coordsAtPos(position).top - props.initialViewportTop
        let scrollParent = e.view.dom.parentElement
        while (scrollParent && !(scrollParent.scrollHeight > scrollParent.clientHeight && /auto|scroll/.test(getComputedStyle(scrollParent).overflowY))) scrollParent = scrollParent.parentElement
        if (scrollParent) scrollParent.scrollTop += delta
        else window.scrollBy(0, delta)
      }
      return
    }
    if (props.autofocus && !props.readonly && !e.isDestroyed) {
      const active = document.activeElement
      const editingElsewhere = active instanceof HTMLElement
        && (active.matches('input, textarea, select') || active.isContentEditable || active.getAttribute('contenteditable') === 'true')
      // 异步组件可能迟于标题输入挂载；只有原触发控件仍聚焦或没有焦点时才进入正文。
      // view.focus 同步完成，避免 commands.focus 内的下一帧再次抢走用户刚切换的焦点。
      if (!editingElsewhere && (active === document.body || active === autofocusOrigin) && !e.view.hasFocus()) e.view.focus()
    }
  }),
  onTransaction: ({ editor: e, transaction }) => {
    if (transaction.docChanged && props.sketchPosition != null) {
      emit('sketch-position', transaction.mapping.map(props.sketchPosition, -1))
    }
    if (transaction.docChanged) {
      if (!applyingSmartPaste && smartPasteVisible.value) dismissSmartPasteBanner()
      if (applyingExternal) {
        if (metricsTimer != null) { clearTimeout(metricsTimer); metricsTimer = null }
        hasPendingMetrics = false
        refreshImageReferences(e)
        updateCharacterCount(e)
      } else {
        scheduleMetricsRefresh(e)
      }
      scheduleFindRefresh()
    }
  },
  onUpdate: ({ editor: e }) => {
    tableMenu.value = null
    selectionDismissed.value = false
    if (!editorReady.value || props.readonly) return
    // 后续输入已经推进正文，不能在失焦时恢复输入前暂存的外部快照。
    pendingExternal = null
    pendingExternalDocument = null
    lastAppliedRawDocument = null
    scheduleSerialize()
    syncSelectionControls(e)
    scheduleMeasure()
    updateSlashMenu(e)
    updateWikiLinkMenu(e)
  },
  onSelectionUpdate: ({ editor: e }) => {
    tableMenu.value = null
    selectionDismissed.value = false
    emit('caret-line', caretLine(e))
    syncSelectionControls(e)
    updateWikiLinkMenu(e)
  },
  onBlur: () => {
    if (flush()) {
      pendingExternal = null
      pendingExternalDocument = null
      return
    }
    flushExternal()
  },
})

function refreshImageReferences(e: Editor) {
  if (!props.imageReferences || e.isDestroyed) return
  ;[...e.view.dom.querySelectorAll<HTMLButtonElement>('[data-image-reference]')].filter(button => !button.hidden).forEach((button, offset) => {
    const index = offset + 1
    button.dataset.imageReference = String(index)
    button.querySelector('.reading-image-number')!.textContent = `图 ${index}`
    const name = imageDisplayName(button.dataset.imageName, index)
    button.querySelector('.reading-image-caption')!.textContent = ` · ${name}`
    button.title = name
    button.setAttribute('aria-label', `查看图 ${index}${button.title ? `：${button.title}` : ''}`)
    button.setAttribute('aria-current', String(props.activeImageReference === index))
  })
}
watch(() => props.imageReferences, () => {
  imageMenu.value = null
  for (const update of imageNodeViews) update()
  if (editor.value) refreshImageReferences(editor.value)
  scheduleMeasure()
})
watch(() => props.activeImageReference, () => { if (editor.value) refreshImageReferences(editor.value) })
function focusImageReference(index: number) {
  const button = editor.value?.view.dom.querySelector<HTMLButtonElement>(`[data-image-reference="${index}"]`)
  button?.scrollIntoView?.({ block: 'center', inline: 'nearest' })
  button?.focus({ preventScroll: true })
  return !!button
}

const selectionMenuEl = ref<HTMLElement | null>(null)
const selectionStylePanels = ref<InstanceType<typeof SelectionStylePanels> | null>(null)
const selectionBlockTrigger = ref<HTMLButtonElement | null>(null)
const selectionColorTrigger = ref<HTMLButtonElement | null>(null)
const selectionTableBgTrigger = ref<HTMLButtonElement | null>(null)
const selectionSubmenu = ref<SelectionSubmenuKind>(null)
const selectionSubmenuAnchor = computed<HTMLElement | null>(() =>
  selectionSubmenu.value === 'block'
    ? selectionBlockTrigger.value
    : selectionSubmenu.value === 'color'
      ? selectionColorTrigger.value
      : selectionSubmenu.value === 'tableBg'
        ? selectionTableBgTrigger.value
        : null,
)
const selectionImageAction = ref<InstanceType<typeof SelectionImageAction> | null>(null)
const selectedText = ref('')
const selectedCharacterCount = computed(() => countCharacters(selectedText.value))
const selectionCanLink = ref(false)
const selectionMenuParent = () => window.document.body
const editorBounds = ref<{ left: number; right: number; width: number } | null>(null)
let editorBoundsObserver: ResizeObserver | null = null

function syncEditorBounds() {
  const el = shell.value
  if (!el) return
  const rect = el.getBoundingClientRect()
  if (rect.width <= 0) return
  const next = {
    left: Math.round(rect.left),
    right: Math.round(rect.right),
    width: Math.round(rect.width),
  }
  const prev = editorBounds.value
  if (
    prev &&
    Math.abs(prev.left - next.left) < 1 &&
    Math.abs(prev.right - next.right) < 1 &&
    Math.abs(prev.width - next.width) < 1
  ) {
    return
  }
  editorBounds.value = next
}

const selectionMenuMaxWidth = computed(() => {
  const width = editorBounds.value?.width
  if (!width) return undefined
  const bounded = Math.max(220, width - 16)
  return `min(560px, calc(100vw - 24px), ${bounded}px)`
})
const selectionMenuNarrowWrap = computed(
  () => editorBounds.value != null && editorBounds.value.width < 460,
)

const selectionMenuOptions = computed(() => {
  const preferTop = props.selectionMenuPlacement === 'top'
  const padTop = preferTop ? 8 : 96
  const padBottom = preferTop ? 64 : 8
  const bounds = editorBounds.value
  let boundary: { x: number; y: number; width: number; height: number } | undefined
  if (bounds && typeof window !== 'undefined') {
    const x = Math.max(0, bounds.left)
    const right = Math.min(window.innerWidth, bounds.right)
    if (right > x) {
      boundary = { x, y: 0, width: right - x, height: window.innerHeight }
    }
  }
  return {
    strategy: 'fixed' as const,
    placement: preferTop ? ('top' as const) : ('bottom' as const),
    offset: 8,
    flip: {
      ...(boundary ? { boundary } : {}),
      fallbackPlacements: [preferTop ? ('bottom' as const) : ('top' as const)],
      padding: { top: padTop, right: 8, bottom: padBottom, left: 8 },
    },
    shift: {
      ...(boundary ? { boundary } : {}),
      padding: { top: padTop, right: 8, bottom: padBottom, left: 8 },
    },
  }
})
const selectionDismissed = ref(false)
const selectionRevision = ref(0)
const tableMenu = ref<{ x: number; y: number; ready: boolean } | null>(null)
const tableMenuEl = ref<HTMLElement | null>(null)

const activeSelectionBlockType = computed<BlockConvertType>(() => {
  void selectionRevision.value
  const e = editor.value
  if (!e) return 'paragraph'
  if (e.isActive('heading', { level: 1 })) return 'h1'
  if (e.isActive('heading', { level: 2 })) return 'h2'
  if (e.isActive('heading', { level: 3 })) return 'h3'
  if (e.isActive('taskList')) return 'taskList'
  if (e.isActive('bulletList')) return 'bulletList'
  if (e.isActive('orderedList')) return 'orderedList'
  if (e.isActive('blockquote')) return 'blockquote'
  return 'paragraph'
})

const activeSelectionBlockLabel = computed(() => {
  switch (activeSelectionBlockType.value) {
    case 'h1': return 'H1'
    case 'h2': return 'H2'
    case 'h3': return 'H3'
    case 'bulletList': return '列表'
    case 'orderedList': return '编号'
    case 'taskList': return '待办'
    case 'blockquote': return '引用'
    default: return '正文'
  }
})

const activeSelectionTextColor = computed(() => {
  void selectionRevision.value
  const raw = editor.value?.getAttributes('textStyle')?.color
  return typeof raw === 'string' && raw ? raw : null
})
const activeSelectionHighlightColor = computed(() => {
  void selectionRevision.value
  const raw = editor.value?.getAttributes('highlight')?.color
  return typeof raw === 'string' && raw ? raw : null
})
const activeSelectionTextKey = computed(() => docColorKey(DOC_TEXT_COLORS, activeSelectionTextColor.value))
const activeSelectionHighlightKey = computed(() => docColorKey(DOC_HIGHLIGHT_COLORS, activeSelectionHighlightColor.value))
const selectionColorPreviewStyle = computed(() => ({
  color: activeSelectionTextColor.value ? themedTextColor(activeSelectionTextColor.value) : undefined,
  backgroundColor: activeSelectionHighlightColor.value ? themedHighlightColor(activeSelectionHighlightColor.value) : undefined,
}))

function toggleSelectionSubmenu(kind: Exclude<SelectionSubmenuKind, null>) {
  selectionSubmenu.value = selectionSubmenu.value === kind ? null : kind
}

function applySelectionBlockType(type: BlockConvertType) {
  const e = editor.value
  selectionSubmenu.value = null
  if (!e || props.readonly) return
  convertBlockType(e, type)
  e.commands.focus()
}

function applySelectionTextColor(value: string | null) {
  const e = editor.value
  if (!e || props.readonly) return
  if (value) e.chain().focus().setColor(value).run()
  else e.chain().focus().unsetColor().run()
}

function applySelectionHighlightColor(value: string | null) {
  const e = editor.value
  if (!e || props.readonly) return
  if (value) e.chain().focus().setHighlight({ color: value }).run()
  else e.chain().focus().unsetHighlight().run()
}

function multipleCells(e: Editor) {
  const selection = e.state.selection
  return selection instanceof CellSelection && selection.$anchorCell.pos !== selection.$headCell.pos
}

function collectSelectedTableCells(e: Editor): { node: ProseMirrorNode; pos: number }[] {
  const cells: { node: ProseMirrorNode; pos: number }[] = []
  const { selection } = e.state
  if (selection instanceof CellSelection) {
    selection.forEachCell((node, pos) => {
      cells.push({ node, pos })
    })
    return cells
  }
  const { $from } = selection
  for (let depth = $from.depth; depth > 0; depth--) {
    const node = $from.node(depth)
    if (node.type.name === 'tableCell' || node.type.name === 'tableHeader') {
      cells.push({ node, pos: $from.before(depth) })
      break
    }
  }
  return cells
}

const activeTableCellBg = computed<TableCellBgKey | null | undefined>(() => {
  void selectionRevision.value
  const e = editor.value
  if (!e) return undefined
  const cells = collectSelectedTableCells(e)
  if (!cells.length) return undefined
  const first = normalizeTableCellBg(cells[0]!.node.attrs?.cellBg)
  for (let i = 1; i < cells.length; i++) {
    if (normalizeTableCellBg(cells[i]!.node.attrs?.cellBg) !== first) return undefined
  }
  return first
})

const activeTableCellAlign = computed<TableCellAlign | null>(() => {
  void selectionRevision.value
  const e = editor.value
  if (!e) return null
  const cells = collectSelectedTableCells(e)
  if (!cells.length) return null
  const first = normalizeTableCellAlign(cells[0]!.node.attrs?.align)
  for (let i = 1; i < cells.length; i++) {
    if (normalizeTableCellAlign(cells[i]!.node.attrs?.align) !== first) return null
  }
  return first
})

const activeTableCellBgStyle = computed(() => {
  const token = tableCellBgToken(activeTableCellBg.value)
  return token ? { backgroundColor: `var(${token})` } : undefined
})

function applyTableCellStyle(
  updates: { cellBg?: TableCellBgKey | null; align?: TableCellAlign | null },
  fromContextMenu = false,
) {
  const e = editor.value
  if (!e || props.readonly) return
  const cells = collectSelectedTableCells(e)
  if (!cells.length) return
  if (fromContextMenu) tableMenu.value = null
  else if ('cellBg' in updates) selectionSubmenu.value = null
  e.view.dispatch(closeHistory(e.state.tr))
  const tr = e.state.tr
  for (const { node, pos } of cells) {
    const nextAttrs = { ...node.attrs }
    if ('cellBg' in updates) nextAttrs.cellBg = updates.cellBg ?? null
    if ('align' in updates) nextAttrs.align = updates.align ?? null
    tr.setNodeMarkup(pos, undefined, nextAttrs)
    if ('align' in updates) {
      node.descendants((child, offset) => {
        if ((child.type.name === 'paragraph' || child.type.name === 'heading') && child.attrs.textAlign) {
          tr.setNodeMarkup(pos + 1 + offset, undefined, { ...child.attrs, textAlign: null })
        }
      })
    }
  }
  e.view.dispatch(tr)
  e.view.dispatch(closeHistory(e.state.tr))
  selectionRevision.value++
  if (fromContextMenu) {
    hideSelectionMenu()
    e.commands.focus()
  }
  flushPendingUpdate()
}

type TableCommand = 'addRowBefore' | 'addRowAfter' | 'addColumnBefore' | 'addColumnAfter'
  | 'deleteRow' | 'deleteColumn' | 'toggleHeaderRow' | 'mergeCells' | 'splitCell' | 'deleteTable'
const tableActions: { command: TableCommand; label: string; icon: string; danger?: boolean }[] = [
  { command: 'addRowBefore', label: '向上插入行', icon: 'ri-insert-row-top' },
  { command: 'addRowAfter', label: '向下插入行', icon: 'ri-insert-row-bottom' },
  { command: 'addColumnBefore', label: '向左插入列', icon: 'ri-insert-column-left' },
  { command: 'addColumnAfter', label: '向右插入列', icon: 'ri-insert-column-right' },
  { command: 'mergeCells', label: '合并单元格', icon: 'ri-merge-cells-horizontal' },
  { command: 'splitCell', label: '拆分单元格', icon: 'ri-split-cells-horizontal' },
  { command: 'toggleHeaderRow', label: '切换表头', icon: 'ri-table-line' },
  { command: 'deleteRow', label: '删除行', icon: 'ri-delete-row', danger: true },
  { command: 'deleteColumn', label: '删除列', icon: 'ri-delete-column', danger: true },
  { command: 'deleteTable', label: '删除表格', icon: 'ri-delete-bin-line', danger: true },
]

function hideSelectionMenu() {
  selectionSubmenu.value = null
  selectionDismissed.value = true
  editor.value?.commands.setMeta('documentSelectionMenu', 'hide')
}

function closeTableMenu(restoreFocus = false) {
  if (!tableMenu.value) return
  tableMenu.value = null
  hideSelectionMenu()
  if (restoreFocus) editor.value?.commands.focus()
}

function runTableAction(command: TableCommand) {
  const e = editor.value
  if (!e || props.readonly || !e.can()[command]()) return
  tableMenu.value = null
  e.view.dispatch(closeHistory(e.state.tr))
  e.chain().focus()[command]().run()
  e.view.dispatch(closeHistory(e.state.tr))
  hideSelectionMenu()
  flushPendingUpdate()
}

/** 右键以实际命中的单元格为目标；在已有多选范围内右键保留整组选区。 */
async function openTableMenu(event: MouseEvent) {
  const e = editor.value
  const cell = event.target instanceof Element ? event.target.closest('td, th') : null
  if (!e || !props.advanced || props.readonly || !cell || !e.view.dom.contains(cell)) return
  event.preventDefault()
  const $pos = e.state.doc.resolve(e.view.posAtDOM(cell, 0))
  let cellPos: number | null = null
  for (let depth = $pos.depth; depth > 0; depth--) {
    if (['tableCell', 'tableHeader'].includes($pos.node(depth).type.name)) {
      cellPos = $pos.before(depth)
      break
    }
  }
  if (cellPos == null) return
  let selected = false
  if (e.state.selection instanceof CellSelection) {
    e.state.selection.forEachCell((_node, pos) => { if (pos === cellPos) selected = true })
  }
  if (!selected) e.commands.setCellSelection({ anchorCell: cellPos })
  hideSelectionMenu()
  const menu = { x: event.clientX, y: event.clientY, ready: false }
  tableMenu.value = menu
  await nextTick()
  if (!tableMenu.value || !tableMenuEl.value) return
  const rect = tableMenuEl.value.getBoundingClientRect()
  tableMenu.value = {
    x: Math.max(8, Math.min(menu.x, window.innerWidth - rect.width - 8)),
    y: Math.max(8, Math.min(menu.y, window.innerHeight - rect.height - 8)),
    ready: true,
  }
  await nextTick()
  tableMenuEl.value?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
}

function onTableMenuKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' || event.key === 'Tab') {
    event.preventDefault()
    closeTableMenu(true)
    return
  }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
  event.preventDefault()
  const buttons = [...(tableMenuEl.value?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])]
  const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
    : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
  buttons[next]?.focus()
}

function dismissTableMenu(event: Event) {
  if (event.target instanceof Node && tableMenuEl.value?.contains(event.target)) return
  closeTableMenu()
}

function preserveTableSelection(event: MouseEvent) {
  if (event.button === 2 && editor.value?.state.selection instanceof CellSelection
    && event.target instanceof Element && event.target.closest('td, th')) event.preventDefault()
}

/** 所有文字与块操作共享一个浮层，图片使用互斥的尺寸编辑器。 */
function shouldShowSelection({ editor: e, from, to, state }: MenuContext) {
  syncEditorBounds()
  if (props.readonly || props.disableSelectionMenu || selectionDismissed.value || tableMenu.value || blockMenuOpen.value || e.isActive('image') || linkDialog.value || polishDialog.value || slashOpen.value || findOpen.value) {
    selectionSubmenu.value = null
    return false
  }
  const activeEl = document.activeElement
  if (!e.isFocused && !selectionMenuEl.value?.contains(activeEl) && !selectionStylePanels.value?.contains(activeEl)) {
    selectionSubmenu.value = null
    return false
  }
  if (e.state.selection instanceof CellSelection) return props.advanced && multipleCells(e)
  if (e.isActive('codeBlock') || (e.isActive('table') && from === to)) {
    selectionSubmenu.value = null
    return false
  }
  if (hoveredLink.value && from === to && e.isActive('link')) return false
  const text = from !== to && state.doc.textBetween(from, to, '\n').trim().length > 0
  if (!text) selectionSubmenu.value = null
  return text || (props.linkControls && e.isActive('link'))
}

const component = getCurrentInstance()
const selectionActionsEnabled = computed(() => props.polishable || props.taskable)
function lookupSelection() {
  const e = editor.value
  if (!e || !selectedText.value) return
  const { $from, $to } = e.state.selection
  const context = $from.sameParent($to)
    ? lookupSentence($from.parent.textContent, $from.parentOffset, $to.parentOffset) : ''
  openLookup({ text: selectedText.value, context, anchor: selectionMenuEl.value?.getBoundingClientRect() })
  hideSelectionMenu()
}

function startSelectionImage() {
  const e = editor.value
  if (!e || props.readonly || !props.selectionImage) return
  const { from, to } = e.state.selection
  if (from === to) return
  selectionImageAction.value?.open(e.state.doc.textBetween(from, to, '\n').trim())
}
function insertSelectionImage(url: string) {
  const e = editor.value
  if (!e || e.isDestroyed || props.readonly) return false
  // 图像节点仍随富文本保存；小记编辑和预览把全部图像集中显示在右侧。
  return e.chain().insertContentAt(e.state.doc.content.size, { type: 'image', attrs: { src: url, alt: '选段生成图' } }).run()
}
function removeImageAt(index: number) {
  const e = editor.value
  if (!e || props.readonly || index < 0) return false
  let seen = 0
  let position = -1
  let size = 0
  e.state.doc.descendants((node, pos) => {
    if (node.type.name === 'image' && seen++ === index) { position = pos; size = node.nodeSize; return false }
    return position < 0
  })
  return position >= 0 && e.commands.deleteRange({ from: position, to: position + size })
}
function insertNoteDrawing(position: number, attrs: Record<string, string>) {
  const e = editor.value
  if (!e || e.isDestroyed || !e.isEditable) return false
  let found = -1
  e.state.doc.descendants((node, pos) => {
    if (node.type.name === 'drawingCard' && node.attrs.id === attrs.id) found = pos
  })
  if (found < 0 && !e.commands.insertContentAt(Math.min(position, e.state.doc.content.size), { type: 'drawingCard', attrs })) return false
  e.state.doc.descendants((node, pos) => {
    if (node.type.name === 'drawingCard' && node.attrs.id === attrs.id) found = pos
  })
  if (found < 0) return false
  const after = found + 1
  if (!e.state.doc.nodeAt(after)?.isTextblock) e.commands.insertContentAt(after, { type: 'paragraph' })
  return e.commands.setTextSelection(after + 1)
}
function focusNoteBody() { editor.value?.commands.focus() }
function drawingPosition() { return editor.value?.state.selection.from }
function insertTextAtSelection(value: string, deleteBefore = 0) {
  const instance = editor.value
  if (!instance) return false
  const cursor = instance.state.selection.from
  const from = Math.max(1, cursor - Math.max(0, deleteBefore))
  return instance.chain().focus().insertContentAt({ from, to: cursor }, value).run()
}
function appendPlainText(value: string) {
  const instance = editor.value
  if (!instance || instance.isDestroyed || props.readonly || !value.trim()) return false
  const paragraphs = value.replace(/\r\n?/g, '\n').split('\n').map(text => ({
    type: 'paragraph', ...(text ? { content: [{ type: 'text', text }] } : {}),
  }))
  return instance.chain().focus().insertContentAt(instance.state.doc.content.size, paragraphs).run()
}
let preparingTask = false
async function addSelectionTask() {
  const e = editor.value
  if (!e || props.readonly || !selectionActionsEnabled.value || preparingTask) return
  const { from, to } = e.state.selection
  const text = e.state.doc.textBetween(from, to, '\n').trim()
  if (from === to || !text) return
  preparingTask = true
  try {
    // 保留已有宿主事件扩展；没有处理器的编辑器直接使用通用待办表单。
    if (component?.vnode.props?.onAddTask) emit('add-task', text)
    else await openEditorSelectionTask(text, props.taskSource)
    e.commands.setTextSelection(to)
    e.commands.blur()
    emit('task-opened')
  } catch (cause) {
    toast(cause instanceof Error ? cause.message : '暂时无法准备待办，请重试；正文未改变', 'ri-error-warning-line')
  } finally {
    preparingTask = false
  }
}

/**
 * 把当前选区转成适合交给 AI 的文字：单段只取纯文本，多块选区保留 Markdown 结构。
 * 同时冻结选区与整篇正文，避免等待 AI 时的协同更新导致结果替换到错误位置。
 */
async function startPolish() {
  if (polishDialog.value) { polishMinimized.value = false; return }
  const e = editor.value
  if (!e) return
  const { from, to, $from } = e.state.selection
  if (from === to) return
  const inline = $from.sameParent(e.state.doc.resolve(to)) && $from.parent.isTextblock
  const original = inline
    ? e.state.doc.textBetween(from, to, '\n')
    : (e.markdown?.serialize({
        type: 'doc',
        content: e.state.doc.slice(from, to).content.toJSON(),
      }) ?? e.state.doc.textBetween(from, to, '\n'))
  const dialog: PolishDialog = {
    from,
    to,
    original: original.trim(),
    sourceDocument: e.getMarkdown(),
    inline,
    marks: $from.marks().map((mark) => mark.toJSON()),
    polished: '',
    loading: false,
    error: '',
  }
  polishDialog.value = dialog
  e.commands.blur()
  // ref 会把对象转成响应式代理；后续异步状态必须写代理，界面才能及时更新。
  const current = polishDialog.value
  if (!current.original) {
    current.error = '请先选中需要润色的文字'
    return
  }
  if (current.original.length > 4000) {
    current.error = '一次最多润色 4000 字，请缩小选区后重试'
    return
  }
  await requestPolish(current)
}

const polishPreview = ref('')

async function requestPolish(dialog: PolishDialog) {
  polishPreview.value = ''
  dialog.startedAt ??= Date.now()
  polishMinimized.value = false
  dialog.requestId ??= newPolishRequestId()
  const owner = polishSession?.userId
  dialog.loading = true
  dialog.error = ''
  dialog.progress = '正在提交润色任务…'
  persistPolish(dialog)
  try {
    if (props.noteAiOrigin) {
      dialog.sourceContent ??= { title: props.noteAiOrigin.title, markdown: props.modelValue, document: editor.value?.getJSON() as RichDocNode, blocks: props.noteAiOrigin.blocks, links: props.noteAiOrigin.links }
      await freezeNoteAiInput({ requestId: dialog.requestId!, stableId: props.noteAiOrigin.stableId, docId: props.noteAiOrigin.docId ?? null, sourceRev: props.noteAiOrigin.sourceRev ?? null, stage: 'polish', content: dialog.sourceContent, inputText: dialog.original, selection: { from: dialog.from, to: dialog.to, original: dialog.original } })
    }
    if(!polishMounted || polishDialog.value !== dialog || polishSession?.userId !== owner) return
    const result = await polishDocumentText(dialog.original, {
      requestId: dialog.requestId,
      isActive: () => polishMounted && polishDialog.value === dialog && polishSession?.userId === owner,
      onProgress: (job) => {
        polishPreview.value = job.preview ?? ''
        dialog.progress = job.message
        dialog.failed = job.status === 'FAILED'
        persistPolish(dialog)
      },
    })
    if (polishDialog.value !== dialog) return
    dialog.taskId = result.taskId
    dialog.polished = result.polished.trim()
    if (!dialog.polished) dialog.error = 'AI 没有返回可用内容，请重试'
  } catch (cause) {
    if (polishDialog.value !== dialog) return
    polishPreview.value = ''
    dialog.error = cause instanceof Error ? cause.message : '润色失败，请重试'
  } finally {
    if (polishDialog.value === dialog) { dialog.loading = false; persistPolish(dialog) }
  }
}

async function retryPolish() {
  if (polishDialog.value) {
    // 网络错误重查同一任务；终态失败或主动重新润色才创建新任务。
    if (polishDialog.value.failed || polishDialog.value.polished) {
      polishDialog.value.requestId = newPolishRequestId()
      polishDialog.value.startedAt = Date.now()
      polishDialog.value.failed = false
      polishDialog.value.polished = ''
      polishDialog.value.taskId = undefined
    }
    polishDialog.value.applyError = false
    await requestPolish(polishDialog.value)
  }
}

function keepOriginal() {
  persistPolish(null)
  polishDialog.value = null
}

/** 用户明确选择“替换选区”后才修改正文；修改会走既有 update:modelValue 与自动保存链路。 */
async function applyPolish() {
  const e = editor.value
  const dialog = polishDialog.value
  if (!e || !dialog || !dialog.polished || dialog.applying || dialog.loading) return
  dialog.error = ''
  dialog.applyError = false
  if (e.getMarkdown() !== dialog.sourceDocument) {
    dialog.error = '等待润色期间文档已发生变化。为避免覆盖新内容，请保留原文后重新选择。'
    return
  }
  const replacement = dialog.inline
    ? {
        type: 'text',
        text: dialog.polished.replace(/\s*\n+\s*/g, ' '),
        marks: dialog.marks.length ? dialog.marks : undefined,
      }
    : dialog.polished
  const options = dialog.inline
    ? undefined
    : { contentType: 'markdown' as const, updateSelection: true }
  let proposed: Transaction | undefined
  if (props.noteAiOrigin) {
    if(!dialog.sourceContent || !dialog.requestId || !dialog.taskId) { dialog.error = '来源或任务关联缺失，请重新润色；原稿保留'; return }
    // 在真正修改编辑器前确认结果留存；数据库失败不能应用并丢掉来源。
    // 与最终写入使用同一命令和事务，避免跨段拟合产生空段导致留存与保存不一致。
    const commands = new CommandManager({ editor: e, state: e.state })
    commands.chain().insertContentAt({ from: dialog.from, to: dialog.to }, replacement, options)
      .command(({ tr }) => { proposed = tr; return true }).run()
    if (!proposed) { dialog.error = '结果无法应用到当前选区，原稿保留'; return }
    const candidate = e.markdown?.serialize(proposed.doc.toJSON()) ?? dialog.sourceContent.markdown
    dialog.applying = true
    try { await retainNoteAiResult(dialog.requestId, dialog.taskId, { ...dialog.sourceContent, markdown: candidate, document: proposed.doc.toJSON() as RichDocNode }) }
    catch(cause) { dialog.applyError = true; dialog.error = cause instanceof Error ? cause.message : '结果留存失败，请重试替换；原稿保留'; persistPolish(dialog); return }
    finally { dialog.applying = false }
    if (e.getMarkdown() !== dialog.sourceDocument || polishDialog.value !== dialog) { dialog.error = '内容已更新，旧结果未应用'; return }
  }
  if (proposed) {
    e.view.dispatch(proposed)
    e.commands.focus()
  } else e.chain()
    .focus()
    .insertContentAt({ from: dialog.from, to: dialog.to }, replacement, options)
    .run()
  if(props.noteAiOrigin && dialog.requestId) emit('ai-applied', dialog.requestId)
  flushPendingUpdate()
  persistPolish(null)
  polishDialog.value = null
}

watch([() => polishSession?.userId, () => props.taskSource?.id], () => {
  polishDialog.value = null
  void nextTick(restorePolish)
})
watch([editor, () => props.modelValue], () => { void nextTick(restorePolish) })
onBeforeUnmount(() => { polishMounted = false })

// ---- 文档链接与图片尺寸 ----

interface MenuContext {
  editor: Editor
  from: number
  to: number
  state: Editor['state']
}

interface LinkDialog {
  x: number
  y: number
  from: number
  to: number
  name: string
  url: string
  marks: { type: string; attrs?: Record<string, unknown> }[]
  error: string
}

interface HoveredLink {
  href: string
  from: number
  to: number
  x: number
  y: number
  copied: boolean
}

const linkDialog = ref<LinkDialog | null>(null)
const hoveredLink = ref<HoveredLink | null>(null)
let hoveredLinkHideTimer: number | null = null
let hoveredLinkCopyTimer: number | null = null
const linkSelectionActive = ref(false)
const imageWidthInput = ref('')
const imageHeightInput = ref('')
const imageAltInput = ref('')
const imageTitleInput = ref('')
const imageNameInput = ref('')
const imageNameError = ref('')
const imageNameSaved = ref(false)
const selectedImageScale = ref<number | null>(null)
const imageSizeError = ref('')
const imageMenuRequested = ref(false)
const imageApplyAll = ref(false)

function updateImageSizes(width: ImageDimension, height: ImageDimension) {
  const e = editor.value
  if (!e?.isActive('image') || props.readonly) return
  if (props.imageContextControls && imageApplyAll.value) {
    const tr = e.state.tr
    tr.doc.descendants((node, position) => {
      if (node.type.name === 'image') tr.setNodeMarkup(position, undefined, { ...node.attrs, width, height })
    })
    e.view.dispatch(tr)
  } else e.commands.updateAttributes('image', { width, height })
}

function chooseUniformHeight() {
  imageWidthInput.value = ''
  imageHeightInput.value ||= '240'
  selectedImageScale.value = null
  imageApplyAll.value = true
  applyImageDimensions()
}

function changeImageRow(join: boolean) {
  const e = editor.value
  if (!e || props.readonly || !(e.state.selection instanceof NodeSelection) || !e.isActive('image')) return
  const { from, to, $from, $to } = e.state.selection
  const tr = e.state.tr
  if (join) {
    const previous = $from.nodeBefore
    if (previous?.type.name === 'paragraph' && previous.content.size === 0 && $from.index() > 1
      && $from.parent.child($from.index() - 2).type.name === 'image') tr.delete(from - previous.nodeSize, from)
  } else {
    if ($to.nodeAfter?.type.name === 'image') tr.insert(to, e.schema.nodes.paragraph!.create())
    if ($from.nodeBefore?.type.name === 'image') tr.insert(from, e.schema.nodes.paragraph!.create())
  }
  if (tr.docChanged) e.view.dispatch(tr)
  imageMenu.value = null
}

function syncSelectionControls(e: Editor) {
  selectionRevision.value++
  const { from, to } = e.state.selection
  selectedText.value = from === to || e.state.selection instanceof CellSelection ? '' : e.state.doc.textBetween(from, to, '\n').trim()
  selectionCanLink.value = shouldShowLink({ editor: e, from, to, state: e.state })
  linkSelectionActive.value = e.isActive('link')
  if (!e.isActive('image')) return
  const attrs = e.getAttributes('image')
  const width = parseImageDimension(attrs.width)
  const height = parseImageDimension(attrs.height)
  selectedImageScale.value = typeof width === 'string' ? Number(width.slice(0, -1)) : null
  imageWidthInput.value = typeof width === 'number' ? String(width) : ''
  imageHeightInput.value = typeof height === 'number' ? String(height) : ''
  imageAltInput.value = typeof attrs.alt === 'string' ? attrs.alt : ''
  imageTitleInput.value = typeof attrs.title === 'string' ? attrs.title : ''
  imageSizeError.value = ''
}

/** 只给同一文本块内的选区提供链接维护，跨段选区不能成为一个 HTML 链接。 */
function shouldShowLink({ editor: e, from, to, state }: MenuContext) {
  if (!(props.linkControls || props.advanced) || props.readonly) return false
  if (state.selection instanceof CellSelection) return false
  if (e.isActive('image')) return false
  if (e.isActive('link')) return true
  return from !== to && state.doc.resolve(from).sameParent(state.doc.resolve(to))
}

function shouldShowImage({ editor: e }: MenuContext) {
  return props.imageControls && !props.readonly && imageMenuRequested.value && e.isActive('image')
}

function closeImageToolbar() {
  imageMenuRequested.value = false
  editor.value?.commands.blur()
}

async function openLinkEditor() {
  const e = editor.value
  if (!e || props.readonly) return
  if (e.isActive('link')) e.commands.extendMarkRange('link')
  const { from, to } = e.state.selection
  if (!e.state.doc.resolve(from).sameParent(e.state.doc.resolve(to))) return
  const attrs = e.getAttributes('link')
  const anchor = e.view.coordsAtPos(from)
  linkDialog.value = {
    x: Math.max(8, Math.min(anchor.left, window.innerWidth - 376)),
    y: Math.max(8, Math.min(anchor.bottom + 8, window.innerHeight - 310)),
    from,
    to,
    name: e.state.doc.textBetween(from, to, ''),
    url: typeof attrs.href === 'string' ? attrs.href : '',
    marks: e.state.doc
      .resolve(from)
      .marks()
      .filter((mark) => mark.type.name !== 'link')
      .map((mark) => mark.toJSON()),
    error: '',
  }
  e.commands.blur()
  await nextTick()
  shell.value?.querySelector<HTMLInputElement>('.link-editor-popover input')?.focus()
}

function saveLink() {
  const e = editor.value
  const dialog = linkDialog.value
  if (!e || !dialog || props.readonly) return
  const name = dialog.name.trim()
  const href = normalizedLinkUrl(dialog.url)
  if (!name) {
    dialog.error = '显示名称不能为空'
    return
  }
  if (!href) {
    dialog.error = '请输入网页、邮件、电话、站内地址或有效的 Codex 聊天链接'
    return
  }
  const inserted = e
    .chain()
    .focus()
    .insertContentAt(
      { from: dialog.from, to: dialog.to },
      {
        type: 'text',
        text: name,
        marks: [
          ...dialog.marks,
          {
            type: 'link',
            attrs: { href, target: '_blank', rel: 'noopener noreferrer' },
          },
        ],
      },
    )
    .setTextSelection(dialog.from + name.length)
    .run()
  if (!inserted) {
    dialog.error = '链接没有写入，请重试'
    return
  }
  flushPendingUpdate()
  linkDialog.value = null
}

function removeActiveLink() {
  const e = editor.value
  if (!e || !e.isActive('link')) return
  e.chain().focus().extendMarkRange('link').unsetLink().run()
  linkDialog.value = null
}

function dismissLinkEditor(event: Event) {
  if (event.target instanceof Element && event.target.closest('.link-editor-popover')) return
  linkDialog.value = null
}

const editorInstance = getCurrentInstance()

async function openWaoInternalLink(href: string): Promise<boolean> {
  const target = parseWaoInternalUrl(href)
  if (!target) return false
  emit('open-wiki-link', target)
  const pinia = getActivePinia()
  const router = editorInstance?.appContext.config.globalProperties.$router as { push: (to: unknown) => Promise<unknown> | void } | undefined
  if (!pinia) return true
  const data = useDataStore(pinia)
  const ui = useUiStore(pinia)
  if (target.type === 'task') {
    const task = data.taskById(target.id)
    if (!task) {
      toast('目标待办不存在或已被删除', 'ri-information-line')
      return true
    }
    ui.openTask(target.id)
    return true
  }
  if (target.type === 'note') {
    let note = data.docById(target.id)
    if (!note && data.apiLive) {
      await data.ensureDocLoaded(target.id).catch(() => false)
      note = data.docById(target.id)
    }
    if (!note) {
      toast('目标小记不存在或已被删除', 'ri-information-line')
      return true
    }
    if (router) void router.push({ path: '/notes', query: { note: target.id } })
    return true
  }
  let doc = data.docById(target.id)
  if (!doc && data.apiLive) {
    await data.ensureDocLoaded(target.id).catch(() => false)
    doc = data.docById(target.id)
  }
  const kb = (doc?.kbId ? data.kbs.find(item => item.id === doc!.kbId) : undefined)
    ?? data.kbs.find(item => item.folders.some(folder => folder.docs.includes(target.id)))
  if (!doc && !kb) {
    toast('目标文档不存在或已被删除', 'ri-information-line')
    return true
  }
  if (router) {
    if (doc?.kbId === 'kb-notes' || kb?.notes) {
      void router.push({ path: '/notes', query: { note: target.id } })
    } else if (kb) {
      void router.push({ path: `/kb/${kb.id}`, query: { doc: target.id } })
    } else {
      void router.push('/knowledge')
    }
  }
  return true
}

function openLinkUrl(href: string) {
  const safeHref = normalizedLinkUrl(href)
  if (!safeHref) return
  if (parseWaoInternalUrl(safeHref)) {
    void openWaoInternalLink(safeHref)
    return
  }
  if (/^https?:\/\//i.test(safeHref) && window.waoOpenExternalLink) {
    void window.waoOpenExternalLink(safeHref)
    return
  }
  window.open(safeHref, '_blank', 'noopener,noreferrer')
}

function openActiveLink() {
  const href = editor.value?.getAttributes('link').href
  if (typeof href === 'string') openLinkUrl(href)
}

function clearHoveredLinkTimers() {
  if (hoveredLinkHideTimer !== null) {
    window.clearTimeout(hoveredLinkHideTimer)
    hoveredLinkHideTimer = null
  }
  if (hoveredLinkCopyTimer !== null) {
    window.clearTimeout(hoveredLinkCopyTimer)
    hoveredLinkCopyTimer = null
  }
}

function hideHoveredLinkNow() {
  clearHoveredLinkTimers()
  hoveredLink.value = null
}

function cancelHideHoveredLink() {
  if (hoveredLinkHideTimer !== null) {
    window.clearTimeout(hoveredLinkHideTimer)
    hoveredLinkHideTimer = null
  }
}

function scheduleHideHoveredLink() {
  cancelHideHoveredLink()
  hoveredLinkHideTimer = window.setTimeout(() => {
    hoveredLink.value = null
    hoveredLinkHideTimer = null
  }, 180)
}

function onEditorContentMouseOver(event: MouseEvent) {
  if (props.readonly || !(props.linkControls || props.advanced) || linkDialog.value) return
  const target = event.target
  const link = target instanceof Element ? target.closest<HTMLAnchorElement>('a[href]') : null
  const e = editor.value
  if (!link || !e) {
    if (hoveredLink.value) scheduleHideHoveredLink()
    return
  }
  const href = normalizedLinkUrl(link.getAttribute('href') ?? '')
  if (!href) return
  cancelHideHoveredLink()
  let from = 0
  let to = 0
  try {
    from = e.view.posAtDOM(link, 0)
    to = e.view.posAtDOM(link, link.childNodes.length)
  } catch {
    return
  }
  const rect = link.getBoundingClientRect()
  const toolbarWidth = 176
  const x = Math.max(8, Math.min(rect.left, window.innerWidth - toolbarWidth - 8))
  const y = rect.bottom + 46 > window.innerHeight ? Math.max(8, rect.top - 42) : rect.bottom + 6
  hoveredLink.value = {
    href,
    from,
    to,
    x,
    y,
    copied: hoveredLink.value?.href === href ? hoveredLink.value.copied : false,
  }
}

function openHoveredLink() {
  const item = hoveredLink.value
  if (!item) return
  openLinkUrl(item.href)
  hideHoveredLinkNow()
}

function editHoveredLink() {
  const item = hoveredLink.value
  const e = editor.value
  if (!item || !e) return
  hideHoveredLinkNow()
  try {
    e.chain().setTextSelection({ from: item.from, to: item.to }).extendMarkRange('link').run()
  } catch {
    // 若位置已变更，仍尝试以当前光标打开编辑
  }
  void openLinkEditor()
}

async function copyHoveredLink() {
  const item = hoveredLink.value
  if (!item) return
  await copyText(item.href)
  if (!hoveredLink.value || hoveredLink.value.href !== item.href) return
  hoveredLink.value = { ...hoveredLink.value, copied: true }
  if (hoveredLinkCopyTimer !== null) window.clearTimeout(hoveredLinkCopyTimer)
  hoveredLinkCopyTimer = window.setTimeout(() => {
    if (hoveredLink.value) hoveredLink.value = { ...hoveredLink.value, copied: false }
    hoveredLinkCopyTimer = null
  }, 1500)
}

function unlinkHoveredLink() {
  const item = hoveredLink.value
  const e = editor.value
  if (!item || !e) return
  hideHoveredLinkNow()
  try {
    e.chain().focus().setTextSelection({ from: item.from, to: item.to }).extendMarkRange('link').unsetLink().run()
  } catch {
    removeActiveLink()
  }
}

interface TableQuickInsert {
  axis: 'col' | 'row'
  placement: 'before' | 'after'
  cell: HTMLTableCellElement
  lineLeft: number
  lineTop: number
  lineWidth: number
  lineHeight: number
  btnLeft: number
  btnTop: number
}

const tableQuickInsert = ref<TableQuickInsert | null>(null)
let tableQuickHideTimer: number | null = null

function cancelHideTableQuickInsert() {
  if (tableQuickHideTimer !== null) {
    window.clearTimeout(tableQuickHideTimer)
    tableQuickHideTimer = null
  }
}

function hideTableQuickInsertNow() {
  cancelHideTableQuickInsert()
  tableQuickInsert.value = null
}

function scheduleHideTableQuickInsert() {
  cancelHideTableQuickInsert()
  tableQuickHideTimer = window.setTimeout(() => {
    tableQuickInsert.value = null
    tableQuickHideTimer = null
  }, 220)
}

function onEditorContentMouseMove(event: MouseEvent) {
  const e = editor.value
  if (props.readonly || !e || !e.isEditable || tableMenu.value || slashOpen.value) {
    if (tableQuickInsert.value) hideTableQuickInsertNow()
    return
  }
  const target = event.target instanceof Element ? event.target : null
  let table = target?.closest('table') as HTMLTableElement | null
  if (!table) {
    const tables = e.view.dom.querySelectorAll<HTMLTableElement>('table')
    for (const candidate of tables) {
      const rect = candidate.getBoundingClientRect()
      if (
        rect.width >= 10 &&
        rect.height >= 10 &&
        event.clientX >= rect.left - 26 &&
        event.clientX <= rect.right + 12 &&
        event.clientY >= rect.top - 26 &&
        event.clientY <= rect.bottom + 12
      ) {
        table = candidate
        break
      }
    }
  }
  if (!table) {
    if (tableQuickInsert.value) scheduleHideTableQuickInsert()
    return
  }

  const tableRect = table.getBoundingClientRect()
  if (tableRect.width < 10 || tableRect.height < 10) return

  let bestCol: { x: number; dist: number; placement: 'before' | 'after'; cell: HTMLTableCellElement } | null = null
  const cells = table.querySelectorAll<HTMLTableCellElement>('tr > th, tr > td')
  for (const cell of cells) {
    const rect = cell.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) continue
    const rightDist = Math.abs(event.clientX - rect.right)
    if (!bestCol || rightDist < bestCol.dist) {
      bestCol = { x: rect.right, dist: rightDist, placement: 'after', cell }
    }
    if (Math.abs(rect.left - tableRect.left) <= 3) {
      const leftDist = Math.abs(event.clientX - rect.left)
      if (leftDist < bestCol.dist) {
        bestCol = { x: rect.left, dist: leftDist, placement: 'before', cell }
      }
    }
  }

  let bestRow: { y: number; dist: number; placement: 'before' | 'after'; cell: HTMLTableCellElement } | null = null
  const rows = table.querySelectorAll<HTMLTableRowElement>('tr')
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
    const row = rows[rowIndex]!
    const firstCell = row.querySelector<HTMLTableCellElement>('th, td')
    if (!firstCell) continue
    const rect = row.getBoundingClientRect()
    if (rect.height <= 0) continue
    const bottomDist = Math.abs(event.clientY - rect.bottom)
    if (!bestRow || bottomDist < bestRow.dist) {
      bestRow = { y: rect.bottom, dist: bottomDist, placement: 'after', cell: firstCell }
    }
    if (rowIndex === 0) {
      const topDist = Math.abs(event.clientY - rect.top)
      if (topDist < bestRow.dist) {
        bestRow = { y: rect.top, dist: topDist, placement: 'before', cell: firstCell }
      }
    }
  }

  const nearTopStrip = event.clientY >= tableRect.top - 26 && event.clientY <= tableRect.top + 18
  const nearLeftStrip = event.clientX >= tableRect.left - 26 && event.clientX <= tableRect.left + 22
  const colThreshold = nearTopStrip ? 18 : 10
  const rowThreshold = nearLeftStrip ? 16 : 9
  const colMatch = bestCol && bestCol.dist <= colThreshold
  const rowMatch = bestRow && bestRow.dist <= rowThreshold

  if (!colMatch && !rowMatch) {
    if (tableQuickInsert.value) scheduleHideTableQuickInsert()
    return
  }

  let axis: 'col' | 'row'
  if (colMatch && rowMatch) {
    if (nearTopStrip && !nearLeftStrip) axis = 'col'
    else if (nearLeftStrip && !nearTopStrip) axis = 'row'
    else axis = bestCol!.dist <= bestRow!.dist ? 'col' : 'row'
  } else {
    axis = colMatch ? 'col' : 'row'
  }

  cancelHideTableQuickInsert()
  if (axis === 'col' && bestCol) {
    tableQuickInsert.value = {
      axis: 'col',
      placement: bestCol.placement,
      cell: bestCol.cell,
      lineLeft: Math.round(bestCol.x) - 1,
      lineTop: Math.round(tableRect.top),
      lineWidth: 2,
      lineHeight: Math.round(tableRect.height),
      btnLeft: Math.max(4, Math.min(window.innerWidth - 26, Math.round(bestCol.x) - 11)),
      btnTop: Math.max(4, Math.round(tableRect.top) - 24),
    }
  } else if (bestRow) {
    tableQuickInsert.value = {
      axis: 'row',
      placement: bestRow.placement,
      cell: bestRow.cell,
      lineLeft: Math.round(tableRect.left),
      lineTop: Math.round(bestRow.y) - 1,
      lineWidth: Math.round(tableRect.width),
      lineHeight: 2,
      btnLeft: Math.max(4, Math.round(tableRect.left) - 24),
      btnTop: Math.max(4, Math.min(window.innerHeight - 26, Math.round(bestRow.y) - 11)),
    }
  }
}

function runTableQuickInsert() {
  const item = tableQuickInsert.value
  const e = editor.value
  if (!item || !e || !e.isEditable) return
  hideTableQuickInsertNow()
  try {
    const domPos = e.view.posAtDOM(item.cell, 0)
    const clamped = Math.max(0, Math.min(domPos, e.state.doc.content.size))
    e.view.dispatch(e.state.tr.setSelection(TextSelection.near(e.state.doc.resolve(clamped))))
    const chain = e.chain().focus()
    if (item.axis === 'col') {
      if (item.placement === 'before') chain.addColumnBefore().run()
      else chain.addColumnAfter().run()
    } else {
      if (item.placement === 'before') chain.addRowBefore().run()
      else chain.addRowAfter().run()
    }
  } catch {
    // 表格节点变化后忽略过期悬停句柄
  }
}

watch(() => props.readonly, (ro) => { if (ro) { hideHoveredLinkNow(); hideTableQuickInsertNow() } })
watch(linkDialog, (dialog) => { if (dialog) hideHoveredLinkNow() })
watch(tableMenu, (menu) => { if (menu) hideTableQuickInsertNow() })
onMounted(() => {
  window.addEventListener('scroll', hideTableQuickInsertNow, { capture: true, passive: true })
  window.addEventListener('resize', hideTableQuickInsertNow, { passive: true })
})
onBeforeUnmount(() => {
  window.removeEventListener('scroll', hideTableQuickInsertNow, true)
  window.removeEventListener('resize', hideTableQuickInsertNow)
  clearHoveredLinkTimers()
  hideTableQuickInsertNow()
})

/** 点击链接直接在新窗口/浏览器打开；桌面端优先交由系统浏览器打开。 */
function onEditorContentClick(event: MouseEvent) {
  const target = event.target
  // EditorContent 的外层会撑满编辑框。点击正文末尾以下的空白区域时，
  // 也要把光标交给真正的 ProseMirror 编辑节点。
  if (target === event.currentTarget && !props.readonly) {
    editor.value?.chain().focus('end').run()
    return
  }
  const link = target instanceof Element ? target.closest<HTMLAnchorElement>('a[href]') : null
  const e = editor.value
  if (!link || !e) return
  const href = normalizedLinkUrl(link.getAttribute('href') ?? '')
  if (!href) return
  if (parseWaoInternalUrl(href)) {
    event.preventDefault()
    hideHoveredLinkNow()
    void openWaoInternalLink(href)
    return
  }
  if (props.readonly) {
    if (/^https?:\/\//i.test(href) && window.waoOpenExternalLink) {
      event.preventDefault()
      void window.waoOpenExternalLink(href)
    }
    return
  }
  // 拖拽划选文字经过链接时不误触发跳转
  const domSelection = window.getSelection()
  if (domSelection && !domSelection.isCollapsed && domSelection.toString().trim().length > 0 && !event.metaKey && !event.ctrlKey) {
    return
  }
  event.preventDefault()
  hideHoveredLinkNow()
  openLinkUrl(href)
}

function setImageScale(percent: 25 | 50 | 75 | 100) {
  const e = editor.value
  if (!e?.isActive('image')) return
  if (props.imageContextControls) updateImageSizes(`${percent}%`, null)
  else e.chain().updateAttributes('image', { width: `${percent}%`, height: null }).run()
  selectedImageScale.value = percent
  imageWidthInput.value = ''
  imageHeightInput.value = ''
  imageSizeError.value = ''
  flushPendingUpdate()
}

const imageRotating = ref(false)
async function rotateSelectedImage(clockwise: boolean) {
  const e = editor.value
  if (!e?.isActive('image') || imageRotating.value) return
  const position = e.state.selection.from
  const original = e.state.doc.nodeAt(position)
  if (original?.type.name !== 'image' || typeof original.attrs.src !== 'string') return
  imageRotating.value = true
  imageSizeError.value = ''
  // Map the node through intervening typing; a late upload must never replace another image.
  let mappedPosition = position
  let removed = false
  const track = ({ transaction }: { transaction: import('@tiptap/pm/state').Transaction }) => {
    const mapped = transaction.mapping.mapResult(mappedPosition, 1)
    mappedPosition = mapped.pos
    removed ||= mapped.deleted
  }
  e.on('transaction', track)
  try {
    const file = await rotateImage(await loadRotationImage(original.attrs.src), clockwise)
    const url = await new Promise<string | null>(resolve => emit('upload-image', file, value => resolve(value)))
    if (!url) throw new Error('旋转图片上传失败，请重试；原图仍保留')
    const current = e.state.doc.nodeAt(mappedPosition)
    if (e.isDestroyed || removed || current?.type.name !== 'image' || current.attrs.src !== original.attrs.src) {
      throw new Error('原图片已被修改，本次旋转未覆盖新内容')
    }
    const attrs = { ...current.attrs, src: url, width: null, height: null }
    e.view.dispatch(e.state.tr.setNodeMarkup(mappedPosition, undefined, attrs))
    flushPendingUpdate()
  } catch (error) { imageSizeError.value = error instanceof Error ? error.message : '旋转失败，请重试' }
  finally { e.off('transaction', track); imageRotating.value = false }
}

function applyImageDimensions() {
  const e = editor.value
  if (!e?.isActive('image')) return
  const width = String(imageWidthInput.value).trim()
  const height = String(imageHeightInput.value).trim()
  const parsedWidth = width ? parseImageDimension(width) : props.imageContextControls && selectedImageScale.value ? `${selectedImageScale.value}%` as ImageDimension : null
  const parsedHeight = height ? parseImageDimension(height) : null
  if ((!parsedWidth && !parsedHeight) || (width && typeof parsedWidth !== 'number') || (height && typeof parsedHeight !== 'number')) {
    imageSizeError.value = '长宽至少填写一项，范围为 1–4000 像素'
    return
  }
  updateImageSizes(parsedWidth, typeof parsedWidth === 'string' ? null : parsedHeight)
  selectedImageScale.value = null
  imageSizeError.value = ''
  flushPendingUpdate()
}

function clearImageSize() {
  const e = editor.value
  if (!e?.isActive('image')) return
  updateImageSizes(null, null)
  selectedImageScale.value = null
  imageWidthInput.value = ''
  imageHeightInput.value = ''
  imageSizeError.value = ''
  flushPendingUpdate()
}

function applyImageDescription() {
  editor.value?.chain().focus().updateAttributes('image', {
    alt: imageAltInput.value.trim(),
    title: imageTitleInput.value.trim() || null,
  }).run()
}

function saveImageName() {
  const e = editor.value
  if (!e || props.readonly || !(e.state.selection instanceof NodeSelection)
    || e.state.selection.node.type.name !== 'image' || e.state.selection.node.attrs.src !== imageMenu.value?.src
    || e.state.selection.from !== imageNameTarget.value?.position || e.state.selection.node.attrs.alt !== imageNameTarget.value?.alt) {
    imageNameError.value = '图片位置已变化，请重新打开菜单；输入的名称仍保留'
    return
  }
  const name = imageNameInput.value.trim()
  if (name.length > 120 || /[\r\n]/.test(name)) {
    imageNameError.value = '名称最多 120 字，请使用单行文字'
    return
  }
  e.commands.updateAttributes('image', { alt: name })
  imageNameTarget.value = { position: e.state.selection.from, alt: name }
  imageNameInput.value = imageDisplayName(name, selectedImageNumber())
  imageNameError.value = ''
  imageNameSaved.value = true
}

function openSelectedImage() {
  const attrs = editor.value?.getAttributes('image')
  if (typeof attrs?.src === 'string' && attrs.src) {
    previewImage.value = { src: attrs.src, alt: typeof attrs.alt === 'string' ? attrs.alt : '' }
  }
}

// ---- 协作者行标记 ----

const shell = ref<HTMLElement | null>(null)
const imagePicker = ref<HTMLInputElement | null>(null)
const filePicker = ref<HTMLInputElement | null>(null)
const blockPosition = ref(-1)
const blockHeadingLevel = ref<number | null>(null)
const blockGripEl = ref<HTMLElement | null>(null)
const blockMenuOpen = ref(false)
const blockMenuPos = ref(-1)
const blockMenuState = ref<BlockMenuState | null>(null)
let blockGripDown: PointerPoint | null = null
let blockGripDragging = false
let blockGripSuppressClick = false

function onBlockNodeChange({ node, pos }: { node: { type?: { name?: string }; attrs?: { level?: number } } | null; pos: number }) {
  if (blockMenuOpen.value) return
  blockPosition.value = pos
  blockHeadingLevel.value = node?.type?.name === 'heading' && typeof node.attrs?.level === 'number'
    ? node.attrs.level
    : null
}

function onBlockDragStart() {
  blockGripDragging = true
  blockGripSuppressClick = true
  closeBlockMenu(false)
}

function onBlockDragEnd() {
  blockGripDragging = false
  blockGripDown = null
}

function onBlockGripPointerDown(event: PointerEvent) {
  if (event.button !== 0 || props.readonly) return
  blockGripDragging = false
  blockGripSuppressClick = false
  blockGripDown = { x: event.clientX, y: event.clientY }
}

function onBlockGripPointerUp(event: PointerEvent) {
  if (event.button !== 0 || props.readonly) return
  const down = blockGripDown
  blockGripDown = null
  if (blockGripDragging || !isBlockGripClick(down, { x: event.clientX, y: event.clientY })) {
    blockGripSuppressClick = true
    return
  }
  blockGripSuppressClick = false
}

function onBlockGripClick(event: MouseEvent) {
  if (props.readonly) return
  if (blockGripSuppressClick || blockGripDragging) {
    blockGripSuppressClick = false
    return
  }
  event.stopPropagation()
  if (blockMenuOpen.value) {
    closeBlockMenu(false)
    return
  }
  openBlockMenu()
}

function openBlockMenu() {
  const e = editor.value
  if (!e || props.readonly || blockPosition.value < 0) return
  const state = getBlockMenuState(e, blockPosition.value)
  if (!state) return
  slashOpen.value = false
  closeTableMenu()
  hideSelectionMenu()
  blockMenuPos.value = state.pos
  blockMenuState.value = state
  blockMenuOpen.value = true
  e.commands.setMeta('lockDragHandle', true)
}

function closeBlockMenu(restoreEditorFocus = false) {
  if (!blockMenuOpen.value) return
  blockMenuOpen.value = false
  blockMenuState.value = null
  blockMenuPos.value = -1
  editor.value?.commands.setMeta('lockDragHandle', false)
  if (restoreEditorFocus) editor.value?.commands.focus()
}

function onBlockMenuConvert(type: BlockConvertType) {
  const e = editor.value
  const pos = blockMenuPos.value
  closeBlockMenu(false)
  if (!e || pos < 0) return
  convertBlockType(e, type, pos)
  e.commands.focus()
}

function onBlockMenuDuplicate() {
  const e = editor.value
  const pos = blockMenuPos.value
  closeBlockMenu(false)
  if (!e || pos < 0) return
  duplicateBlock(e, pos)
  e.commands.focus()
}

function onBlockMenuMove(direction: -1 | 1) {
  const e = editor.value
  const pos = blockMenuPos.value
  closeBlockMenu(false)
  if (!e || pos < 0) return
  moveBlock(e, direction, pos)
  e.commands.focus()
}

function onBlockMenuDelete() {
  const e = editor.value
  const pos = blockMenuPos.value
  closeBlockMenu(false)
  if (!e || pos < 0) return
  deleteBlock(e, pos)
  e.commands.focus()
}

// ---- D1 纯文本 Markdown 智能粘贴与 4 秒「改回纯文本」胶囊 ----
const SMART_PASTE_DURATION_MS = 4000
const smartPasteVisible = ref(false)
let smartPasteTimer: ReturnType<typeof setTimeout> | null = null
let smartPasteRemaining = SMART_PASTE_DURATION_MS
let smartPasteStartedAt = 0
let applyingSmartPaste = false

function clearSmartPasteTimer() {
  if (smartPasteTimer != null) {
    clearTimeout(smartPasteTimer)
    smartPasteTimer = null
  }
}

function dismissSmartPasteBanner() {
  clearSmartPasteTimer()
  smartPasteVisible.value = false
  smartPasteRemaining = SMART_PASTE_DURATION_MS
}

function startSmartPasteTimer(ms = SMART_PASTE_DURATION_MS) {
  clearSmartPasteTimer()
  smartPasteRemaining = ms
  smartPasteStartedAt = Date.now()
  smartPasteTimer = setTimeout(() => {
    smartPasteVisible.value = false
    smartPasteTimer = null
  }, ms)
}

function pauseSmartPasteTimer() {
  if (!smartPasteVisible.value || smartPasteTimer == null) return
  const elapsed = Date.now() - smartPasteStartedAt
  smartPasteRemaining = Math.max(300, smartPasteRemaining - elapsed)
  clearSmartPasteTimer()
}

function resumeSmartPasteTimer() {
  if (!smartPasteVisible.value || smartPasteTimer != null) return
  startSmartPasteTimer(smartPasteRemaining)
}

function revertSmartPaste() {
  const e = editor.value
  dismissSmartPasteBanner()
  if (!e || e.isDestroyed || props.readonly) return
  e.chain().focus().undo().run()
}

function handleUrlSelectionPaste(view: Editor['view'], event: ClipboardEvent): boolean {
  const e = editor.value
  if (!e || props.readonly || e.isActive('codeBlock') || e.isActive('code')) return false
  const { selection } = view.state
  if (!(selection instanceof TextSelection) || selection.empty) return false
  const selected = view.state.doc.textBetween(selection.from, selection.to, '').trim()
  if (!selected) return false
  const plain = event.clipboardData?.getData('text/plain') ?? ''
  const url = singleHttpUrl(plain)
  if (!url) return false
  event.preventDefault()
  view.dispatch(closeHistory(view.state.tr))
  e.chain().focus().setLink({ href: url }).run()
  view.dispatch(closeHistory(e.state.tr))
  return true
}

function handleSmartMarkdownPaste(view: Editor['view'], event: ClipboardEvent): boolean {
  const e = editor.value
  if (!e || props.readonly || !e.markdown) return false
  if (e.isActive('codeBlock') || e.isActive('code')) return false
  const dt = event.clipboardData
  if (!dt) return false
  // 仅当剪贴板为纯文本（不含富 text/html）且命中明确 Markdown 结构特征时接管。
  if ((dt.getData('text/html') ?? '').trim()) return false
  const raw = dt.getData('text/plain') ?? ''
  if (!looksLikeMarkdown(raw)) return false

  const normalized = raw.replace(/\r\n?/g, '\n')
  const parsed = e.markdown.parse(normalized) as RichDocNode | null
  if (!parsed || !Array.isArray(parsed.content) || !parsed.content.length) return false

  event.preventDefault()
  applyingSmartPaste = true
  try {
    const { from, to } = view.state.selection
    // 第一步：先以纯文本落盘并关闭历史边界，保证单步 Cmd/Ctrl+Z 可无损退回原纯文本。
    view.dispatch(closeHistory(view.state.tr))
    let plainTr = e.state.tr
    if (!normalized.includes('\n')) {
      plainTr = plainTr.insertText(normalized, from, to)
    } else {
      const paragraphType = e.state.schema.nodes.paragraph
      if (!paragraphType) return false
      const paragraphs = normalized.split('\n').map((line) =>
        paragraphType.create(null, line ? e.state.schema.text(line) : undefined),
      )
      plainTr = plainTr.replaceRange(from, to, new Slice(Fragment.from(paragraphs), 1, 1))
    }
    const plainFrom = from
    const plainTo = plainTr.mapping.map(to, 1)
    view.dispatch(plainTr)

    // 第二步：独立历史边界，将刚插入的纯文本区间替换为 Markdown 富文本结构。
    view.dispatch(closeHistory(e.state.tr))
    const singleParagraph =
      parsed.content.length === 1 && parsed.content[0]?.type === 'paragraph'
    const richContent = singleParagraph
      ? (parsed.content[0]?.content ?? [])
      : parsed.content
    e.chain().focus().insertContentAt({ from: plainFrom, to: plainTo }, richContent).run()
    view.dispatch(closeHistory(e.state.tr))

    smartPasteVisible.value = true
    startSmartPasteTimer(SMART_PASTE_DURATION_MS)
  } finally {
    applyingSmartPaste = false
  }
  return true
}
const blockInsertPosition = ref<number | null>(null)
const slashOpen = ref(false)
const slashMenuEl = ref<HTMLElement | null>(null)
const slashOptionsEl = ref<HTMLElement | null>(null)
const slashCanScrollDown = ref(false)
const slashSearchInput = ref<HTMLInputElement | null>(null)
const slashMenuId = `editor-slash-${component?.uid ?? 'menu'}`
const slashPosition = ref({ left: '12px', top: '12px', maxHeight: '360px' })

function syncSlashScrollCue() {
  const el = slashOptionsEl.value
  if (!el || !slashOpen.value) {
    slashCanScrollDown.value = false
    return
  }
  slashCanScrollDown.value =
    el.scrollHeight > el.clientHeight + 2 &&
    el.scrollTop + el.clientHeight < el.scrollHeight - 2
}

function positionSlashMenu(anchor?: HTMLElement) {
  const e = editor.value
  if (!e) return
  let rect
  try { rect = anchor?.getBoundingClientRect() ?? e.view.coordsAtPos(e.state.selection.from) }
  catch { rect = shell.value?.getBoundingClientRect() }
  if (!rect) return
  const width = Math.min(340, window.innerWidth - 24)
  const below = window.innerHeight - rect.bottom - 20
  const above = rect.top - 20
  const maxCap = props.compact ? 248 : 360
  const height = Math.max(48, Math.min(maxCap, Math.max(below, above)))
  slashPosition.value = {
    left: `${Math.max(12, Math.min(rect.left, window.innerWidth - width - 12))}px`,
    top: `${Math.max(12, below >= height ? rect.bottom + 8 : rect.top - height - 8)}px`,
    maxHeight: `${height}px`,
  }
}

function dismissToolPalettes(event?: Event) {
  const host = toolbarEl.value
  if (!host) return
  const target = event?.target as Node | null
  host.querySelectorAll<HTMLDetailsElement>('details.tool-palette[open]').forEach((details) => {
    if (event?.type === 'pointerdown' && target && details.contains(target)) return
    details.open = false
  })
}

function onToolPaletteToggle(event: Event) {
  const details = event.currentTarget as HTMLDetailsElement | null
  if (!details) return
  const panel = details.querySelector<HTMLElement>(':scope > div')
  if (!details.open) {
    if (panel) {
      panel.style.removeProperty('left')
      panel.style.removeProperty('top')
    }
    return
  }
  // 展开一个工具栏色板时收起另一个，避免两个弹层互相叠盖。
  const toolbar = details.closest('.advanced-toolbar')
  toolbar?.querySelectorAll<HTMLDetailsElement>('details.tool-palette[open]').forEach((other) => {
    if (other !== details) other.open = false
  })
  if (!panel) return
  // 使用 fixed 定位脱离浮动工具栏的 overflow: auto 裁切，并严格夹紧在「容器 ∩ 视口」内。
  const triggerRect = details.getBoundingClientRect()
  const panelWidth = panel.offsetWidth || 248
  const panelHeight = panel.offsetHeight || 46
  const edge = 8
  const containerRect = shell.value?.getBoundingClientRect()
  const minLeft = containerRect && containerRect.width > 0
    ? Math.max(edge, containerRect.left + edge)
    : edge
  const maxRight = containerRect && containerRect.width > 0
    ? Math.min(window.innerWidth - edge, containerRect.right - edge)
    : window.innerWidth - edge
  const clampedLeft = Math.max(minLeft, Math.min(triggerRect.left, Math.max(minLeft, maxRight - panelWidth)))
  const spaceBelow = window.innerHeight - triggerRect.bottom - edge
  const top = spaceBelow < panelHeight + 6 && triggerRect.top > panelHeight + edge + 6
    ? triggerRect.top - panelHeight - 6
    : triggerRect.bottom + 6
  panel.style.left = `${Math.round(clampedLeft)}px`
  panel.style.top = `${Math.round(top)}px`
}

function closeToolPaletteFromEvent(event: Event) {
  const details = (event.currentTarget as HTMLElement | null)?.closest('details.tool-palette') as HTMLDetailsElement | null
  if (details) details.open = false
}
function dismissSlashMenu(event: Event) {
  if (!slashOpen.value) return
  const target = event.target as Node | null
  if (target && slashMenuEl.value?.contains(target)) return
  if (event.type === 'pointerdown' && target instanceof Element && target.closest('.block-drag-handle, [aria-label="插入内容块"]')
    && (shell.value?.contains(target) || props.toolbarTarget?.contains(target))) return
  slashOpen.value = false
}

const slashFromInput = ref(false)
const slashQuery = ref('')
const slashIndex = ref(0)
watch(slashIndex, () => nextTick(() => slashMenuEl.value?.querySelector('.active')?.scrollIntoView?.({ block: 'nearest' })))
const composing = ref(false)
const findOpen = ref(false)
const findPanel = ref<HTMLElement>()
const helpOpen = ref(false)
const findText = ref('')
const replaceText = ref('')
const findInput = ref<HTMLInputElement | null>(null)
const findCaseSensitive = ref(false)
const findMatches = ref<EditorSearchRange[]>([])
const findIndex = ref(-1)
const findNotice = ref('')
const replaceAllUploadHintId = `editor-replace-upload-${component?.uid ?? 'hint'}`
const replaceAllUploadHint = '图片或附件仍在处理中，完成后可全部替换'
const replaceAllUploadBlocked = computed(() => hasPendingUploads())
const findStatus = computed(() => findText.value.length > MAX_FIND_QUERY_LENGTH ? '查找内容过长，请缩短至 1000 字以内' : !findText.value ? '输入关键词查找正文' : findMatches.value.length
  ? `${findIndex.value + 1} / ${findMatches.value.length}` : '当前内容未找到')
let findTimer: ReturnType<typeof setTimeout> | undefined
let searchCache: { doc: ProseMirrorNode; text: string; caseSensitive: boolean; ranges: EditorSearchRange[] } | null = null
const MaterialPicker = defineAsyncComponent(() => import('@/components/files/MaterialPicker.vue'))
const materialPickerOpen = ref(false)
function insertMaterial(name: string, href: string) {
  const instance = editor.value
  if (!instance || instance.isDestroyed || props.readonly) return
  const inserted = instance.chain().focus().insertContent({
    type: 'text', text: name, marks: [{ type: 'link', attrs: { href } }],
  }).unsetLink().run()
  if (inserted) materialPickerOpen.value = false
  else toast('请先将光标移到可编辑的正文位置')
}
const drawingsOpen = ref(false)
const drawingsLoading = ref(false)
const drawingsBusy = ref(false)
const drawingCreating = ref(false)
const drawingsError = ref('')
const drawingActionError = ref('')
const drawingSearch = ref('')
const drawings = ref<DrawingFileSummary[]>([])
const visibleDrawings = computed(() => {
  const query = drawingSearch.value.trim().toLocaleLowerCase()
  return query
    ? drawings.value.filter(item => item.title.toLocaleLowerCase().includes(query))
    : drawings.value.slice(0, 5)
})
interface PendingUpload { id: string; file: File; inlineImage: boolean; state: 'queued' | 'uploading' | 'failed' }
const pendingUploads = ref<PendingUpload[]>([])
const pendingFileUploads = computed(() => pendingUploads.value.filter(item => !item.inlineImage))
const fileUploadAnchors = new Map<string, { editor: Editor; resolve: (release?: boolean) => number | null }>()
const COLOR_OPTIONS = DOC_TEXT_COLORS
const HIGHLIGHT_OPTIONS = DOC_HIGHLIGHT_COLORS

interface SlashAction {
  id: string
  label: string
  hint: string
  icon: string
  shortcut?: string
  keywords?: string
  run: () => void
  full?: boolean
}

function insertBlock(content: Record<string, unknown>) {
  editor.value?.chain().focus().insertContent(content).run()
}

function insertCallout(kind = 'info') {
  insertBlock({ type: 'callout', attrs: { kind }, content: [{ type: 'paragraph' }] })
}

function insertColumns(count: 2 | 3 | 4 = 2) {
  insertBlock({
    type: 'columns',
    content: Array.from({ length: count }, () => ({
      type: 'column', content: [{ type: 'paragraph' }],
    })),
  })
}

function insertDetails() {
  insertBlock({
    type: 'details',
    content: [
      { type: 'detailsSummary', content: [{ type: 'text', text: '折叠标题' }] },
      { type: 'detailsContent', content: [{ type: 'paragraph' }] },
    ],
  })
}

function insertMath(block: boolean) {
  const latex = window.prompt(block ? '输入块级 LaTeX 公式' : '输入行内 LaTeX 公式', 'E = mc^2')
  if (latex == null) return
  if (block) editor.value?.chain().focus().insertBlockMath({ latex }).run()
  else editor.value?.chain().focus().insertInlineMath({ latex }).run()
}

function insertMermaid(type: 'flowchart' | 'sequence' | 'mindmap' = 'flowchart') {
  const source = type === 'sequence'
    ? 'sequenceDiagram\n  participant A as 用户\n  participant B as WAO\n  A->>B: 发起请求\n  B-->>A: 返回结果'
    : type === 'mindmap'
      ? 'mindmap\n  root((主题))\n    分支一\n    分支二'
      : 'flowchart TD\n  A[开始] --> B{判断}\n  B -->|是| C[完成]\n  B -->|否| D[继续]'
  insertBlock({ type: 'mermaid', attrs: { source } })
}

function insertTable() {
  editor.value?.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
  flushPendingUpdate()
}

function insertLinkCard() {
  const raw = window.prompt('输入 HTTPS 或 WAO 站内地址')?.trim()
  if (!raw) return
  const url = normalizedLinkUrl(raw)
  if (!url || (!url.startsWith('https://') && !url.startsWith('/'))) return
  const title = window.prompt('卡片显示名称', raw)?.trim() || raw
  let host = url
  try { host = new URL(url, window.location.origin).host } catch { /* 站内相对地址 */ }
  insertBlock({ type: 'linkCard', attrs: { title, url, name: host } })
}

function openDrawings() {
  drawingsOpen.value = true
  drawingSearch.value = ''
  drawingActionError.value = ''
  loadDrawings()
}

function loadDrawings() {
  drawingsError.value = ''
  drawingsLoading.value = true
  void fetchDrawings()
    .then((items) => (drawings.value = items))
    .catch(() => (drawingsError.value = '画板列表加载失败，请重试'))
    .finally(() => (drawingsLoading.value = false))
}

async function createDrawingSnapshot(item: DrawingFileSummary): Promise<string> {
  try {
    const drawing = await fetchDrawing(item.id)
    const blob = await renderDrawingSnapshotBlob(drawing.sceneJson, { skipEmptyExcalidraw: true })
    if (!blob) return ''
    const file = new File([blob], `${item.title || '画板'}.png`, { type: 'image/png' })
    return await new Promise<string>((resolve) => {
      emit('upload-image', file, (url) => resolve(url ?? ''))
    })
  } catch {
    return ''
  }
}

async function insertDrawingContent(item: DrawingFileSummary) {
  const snapshot = await createDrawingSnapshot(item)
  insertBlock({
    type: 'drawingCard',
    attrs: { id: item.id, title: item.title, snapshot, url: `/drawings?drawing=${encodeURIComponent(item.id)}` },
  })
  drawingsOpen.value = false
}

async function insertDrawing(item: DrawingFileSummary) {
  if (drawingsBusy.value) return
  drawingsBusy.value = true
  drawingActionError.value = ''
  try {
    await insertDrawingContent(item)
  } catch {
    drawingActionError.value = '插入画板失败，请重试'
  } finally {
    drawingsBusy.value = false
  }
}

async function createAndInsertDrawing() {
  if (drawingsBusy.value) return
  drawingsBusy.value = true
  drawingCreating.value = true
  drawingActionError.value = ''
  try {
    const item = await createDrawing('文档画板')
    await insertDrawingContent(item)
  } catch {
    drawingActionError.value = '新建画板失败，请重试'
  } finally {
    drawingCreating.value = false
    drawingsBusy.value = false
  }
}

function onFilePicked(event: Event) {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  queueFiles(files)
}

function queueFiles(files: File[], inlineImage = false) {
  const target = editor.value
  if (props.readonly || !target || target.isDestroyed) return
  for (const file of files) {
    const upload: PendingUpload = { id: crypto.randomUUID(), file, inlineImage, state: 'queued' }
    // Capture every item now, including files waiting behind an active upload.
    const resolve = uploadAnchor(target)
    fileUploadAnchors.set(upload.id, { editor: target, resolve })
    pendingUploads.value.push(upload)
    if (inlineImage) {
      addInlineImageUpload({ id: upload.id, file, state: 'queued', retryable: true, resolvePos: () => resolve(false) }, target)
    }
  }
  runNextFileUpload()
}

function removeFileUpload(id: string) {
  fileUploadAnchors.get(id)?.resolve()
  fileUploadAnchors.delete(id)
  pendingUploads.value = pendingUploads.value.filter(upload => upload.id !== id)
  removeInlineImageUpload(id)
}

function invalidateExternalUploads() {
  externalContentVersion++
  pendingImageCount.value = 0
  imageInsertionQueue = Promise.resolve()
  for (const anchor of fileUploadAnchors.values()) anchor.resolve()
  fileUploadAnchors.clear()
  pendingUploads.value = []
  clearInlineImageUploads(true)
}

function runNextFileUpload() {
  if (pendingUploads.value.some(item => item.state === 'uploading')) return
  const next = pendingUploads.value.find(item => item.state === 'queued')
  if (next) runFileUpload(next.id)
}

function retryFileUpload(uploadId: string) {
  const upload = pendingUploads.value.find(item => item.id === uploadId)
  if (upload) {
    upload.state = 'queued'
    if (upload.inlineImage) setInlineImageUploadState(upload.id, 'queued')
  }
  runNextFileUpload()
}

// Saving a note waits for insertion into the document, including retries.
async function finishNoteUploads() {
  const version = externalContentVersion
  for (const item of pendingUploads.value) {
    if (item.state === 'failed') {
      item.state = 'queued'
      if (item.inlineImage) setInlineImageUploadState(item.id, 'queued')
    }
  }
  runNextFileUpload()
  const busy = () => pendingUploads.value.some(item => item.state !== 'failed')
  if (busy()) await new Promise<void>(resolve => {
    const stop = watch(busy, active => { if (!active) { stop(); resolve() } })
  })
  return version === externalContentVersion && !pendingUploads.value.length
}

function runFileUpload(uploadId: string) {
  const upload = pendingUploads.value.find((item) => item.id === uploadId)
  const anchor = fileUploadAnchors.get(uploadId)
  const target = anchor?.editor
  if (!upload || !anchor || !target || target.isDestroyed || props.readonly) return
  if (anchor.resolve(false) === null) { removeFileUpload(uploadId); runNextFileUpload(); return }
  upload.state = 'uploading'
  if (upload.inlineImage) setInlineImageUploadState(upload.id, 'uploading', target)
  let handled = false
  const finish = (node: { type: string; attrs: Record<string, unknown> } | null) => {
    if (handled) return
    handled = true
    const position = anchor.resolve(false)
    if (target.isDestroyed || target !== editor.value) return
    if (position === null) {
      removeFileUpload(uploadId)
      if (node) toast('附件已上传，原插入位置已改变。可从资料重新插入。', 'ri-information-line')
      runNextFileUpload()
      return
    }
    if (!node) {
      upload.state = 'failed'
      if (upload.inlineImage) setInlineImageUploadState(upload.id, 'failed', target)
      runNextFileUpload()
      return
    }
    if (upload.inlineImage) {
      if (typeof node.attrs.src === 'string') preserveUploadedImagePreview(upload.id, node.attrs.src)
      removeInlineImageUpload(upload.id, false, target)
    }
    target.view.dispatch(closeHistory(target.state.tr))
    target.chain().command(({ tr }) => { tr.setMeta('wao-upload-insertion', true); return true }).insertContentAt(position, node, { updateSelection: false }).run()
    if (!target.isDestroyed) target.view.dispatch(closeHistory(target.state.tr))
    removeFileUpload(uploadId)
    runNextFileUpload()
  }
  if (upload.inlineImage) {
    emit('upload-image', upload.file, (url, name) => finish(url ? { type: 'image', attrs: { src: url, alt: name } } : null))
    return
  }
  emit('upload-file', upload.file, item => {
    if (!item) return finish(null)
    const mime = item.contentType || upload.file.type || 'application/octet-stream'
    const media = mime.startsWith('audio/') || mime.startsWith('video/')
    const id = item.id ?? ''
    finish({
      type: media ? 'mediaCard' : 'fileCard',
      attrs: {
        id,
        name: item.displayName || item.name,
        title: item.displayName || item.name,
        size: item.size,
        mime,
        url: media && id ? `/api/files/${encodeURIComponent(id)}/stream` : item.link,
      },
    })
  })
}

function clearFormatting() {
  editor.value?.chain().focus().unsetAllMarks().clearNodes().run()
}

function searchMatches() {
  const e = editor.value
  if (!e || e.isDestroyed || !findText.value || findText.value.length > MAX_FIND_QUERY_LENGTH) return []
  if (!searchCache || searchCache.doc !== e.state.doc || searchCache.text !== findText.value || searchCache.caseSensitive !== findCaseSensitive.value) {
    searchCache = { doc: e.state.doc, text: findText.value, caseSensitive: findCaseSensitive.value,
      ranges: editorSearchRanges(e.state.doc, findText.value, { caseSensitive: findCaseSensitive.value, trim: false }) }
  }
  return searchCache.ranges
}

function showFindMatch(index: number, reveal = true) {
  const e = editor.value
  if (!e || e.isDestroyed) return
  findIndex.value = findMatches.value.length ? Math.max(0, Math.min(index, findMatches.value.length - 1)) : -1
  const match = findMatches.value[findIndex.value]
  let transaction = e.state.tr.setMeta(searchHighlightKey, { ranges: findMatches.value, active: findIndex.value })
  if (match && reveal) transaction = transaction.setSelection(TextSelection.create(e.state.doc, match.from, match.to)).scrollIntoView()
  e.view.dispatch(transaction)
  const hit = match && e.view.dom.querySelector('.content-search-hit')
  if (hit && reveal) hit.scrollIntoView?.({ block: 'nearest' })
  // 页首命中可能在浮动查找条下，只让查找条避开它，保持正文和光标位置。
  const panel = findPanel.value
  if (!panel) return
  panel.style.removeProperty('translate')
  if (!hit) return
  const box = panel.getBoundingClientRect()
  const rect = hit.getClientRects()[0] ?? hit.getBoundingClientRect()
  if (rect.right > box.left && rect.left < box.right && rect.top < box.bottom && rect.bottom > box.top) {
    const offset = Math.min(rect.bottom + 8, window.innerHeight - box.height - 8) - box.top
    panel.style.translate = `0 ${Math.max(0, offset)}px`
  }
}

function refreshFind(reset = false, reveal = false) {
  clearTimeout(findTimer)
  const active = findMatches.value[findIndex.value]
  findMatches.value = searchMatches()
  const index = !reset && active ? findMatches.value.findIndex(match => match.from >= active.from) : 0
  showFindMatch(index < 0 ? 0 : index, reveal)
}

function scheduleFindRefresh() {
  if (!findOpen.value) return
  clearTimeout(findTimer)
  findTimer = setTimeout(() => { if (findOpen.value) refreshFind() }, 120)
}

function runFind(direction: 1 | -1 | 0 = 1) {
  clearTimeout(findTimer)
  const current = findMatches.value[findIndex.value]
  findMatches.value = searchMatches()
  const previous = current ? findMatches.value.findIndex(match => match.from === current.from && match.to === current.to) : -1
  const total = findMatches.value.length
  const index = !direction || previous < 0 ? (direction === -1 ? total - 1 : 0) : (previous + direction + total) % total
  showFindMatch(index)
}

async function openSearch() {
  if (!props.advanced) return
  const e = editor.value
  if (!findOpen.value && !findText.value && e && !e.state.selection.empty) {
    const selection = e.state.doc.textBetween(e.state.selection.from, e.state.selection.to, '\n')
    if (selection.length <= 120 && !selection.includes('\n')) findText.value = selection
  }
  toolbarOpen.value = false
  findOpen.value = true
  slashOpen.value = false
  hideSelectionMenu()
  await nextTick()
  refreshFind(false)
  findInput.value?.focus({ preventScroll: true })
  findInput.value?.select()
}

function closeSearch(restoreFocus = true) {
  findOpen.value = false
  if (restoreFocus) editor.value?.view.focus()
}

function onFindKeydown(event: KeyboardEvent) {
  if (event.isComposing) return
  if (event.key === 'Escape') {
    event.preventDefault(); event.stopPropagation(); closeSearch()
  } else if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
    event.preventDefault(); event.stopPropagation(); runFind(event.shiftKey ? -1 : 1)
  } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
    event.preventDefault(); event.stopPropagation(); void openSearch()
  }
}

function replaceCurrent() {
  const e = editor.value
  if (!e || props.readonly || !findText.value) return
  // Recheck against the current document, including changes made while the panel had focus.
  const active = findMatches.value[findIndex.value]
  findMatches.value = searchMatches()
  const match = active && findMatches.value.find(range => range.from === active.from && range.to === active.to)
  if (!match) { showFindMatch(0); return }
  // insertText preserves literal angle brackets and cannot turn replacement text into HTML.
  e.view.dispatch(closeHistory(e.state.tr).insertText(replaceText.value, match.from, match.to))
  e.view.dispatch(closeHistory(e.state.tr))
  findMatches.value = searchMatches()
  const following = findMatches.value.findIndex(range => range.from >= match.from + replaceText.value.length)
  showFindMatch(following < 0 ? 0 : following)
  findNotice.value = '已替换 1 处，可撤销'
}

function replaceAll() {
  const e = editor.value
  if (!e || props.readonly || !findText.value || hasPendingUploads()) return
  const matches = searchMatches()
  if (!matches.length) return
  // One structural replacement keeps thousands of matches from generating thousands of plugin steps.
  // Existing nodes, attributes and marks are retained; unlike setContent, this is fully undoable.
  const replaced = replaceEditorSearchRanges(e.state.doc, matches, replaceText.value)
  const transaction = closeHistory(e.state.tr).replaceWith(0, e.state.doc.content.size, replaced.content)
  e.view.dispatch(transaction)
  e.view.dispatch(closeHistory(e.state.tr))
  refreshFind(true)
  findNotice.value = `已替换 ${matches.length} 处，可撤销`
}

watch([findText, findCaseSensitive], () => {
  findNotice.value = ''
  if (findOpen.value) refreshFind(true)
})

const slashActions = computed<SlashAction[]>(() => [
  { id: 'h1', label: '一级标题', hint: '章节主标题', icon: 'ri-h-1', shortcut: '/h1', keywords: 'bt bt1 yjbt biaoti heading title', run: () => editor.value?.chain().focus().setHeading({ level: 1 }).run() },
  { id: 'h2', label: '二级标题', hint: '章节标题', icon: 'ri-h-2', shortcut: '/h2', keywords: 'bt bt2 ejbt biaoti heading', run: () => editor.value?.chain().focus().setHeading({ level: 2 }).run() },
  { id: 'h3', label: '三级标题', hint: '子章节标题', icon: 'ri-h-3', shortcut: '/h3', keywords: 'bt bt3 sjbt biaoti heading', run: () => editor.value?.chain().focus().setHeading({ level: 3 }).run() },
  { id: 'h4', label: '四级标题', hint: '细分章节标题', icon: 'ri-h-4', shortcut: '/h4', keywords: 'bt bt4 biaoti heading', run: () => editor.value?.chain().focus().setHeading({ level: 4 }).run() },
  { id: 'paragraph', label: '正文', hint: '普通段落', icon: 'ri-text', shortcut: '/zw', keywords: 'zw zhengwen text', run: () => editor.value?.chain().focus().setParagraph().run() },
  { id: 'bullet', label: '无序列表', hint: '项目清单', icon: 'ri-list-unordered', shortcut: '/lb', keywords: 'wxlb lb liebiao ul list', run: () => editor.value?.chain().focus().toggleBulletList().run() },
  { id: 'number', label: '有序列表', hint: '步骤清单', icon: 'ri-list-ordered-2', shortcut: '/yxlb', keywords: 'yxlb lb liebiao ol list', run: () => editor.value?.chain().focus().toggleOrderedList().run() },
  { id: 'task', label: '任务列表', hint: '可勾选事项', icon: 'ri-list-check-3', shortcut: '/db', keywords: 'rwlb db todo daiban check', run: toggleTaskList },
  { id: 'quote', label: '引用', hint: '引用一段文字', icon: 'ri-double-quotes-l', shortcut: '/yy', keywords: 'yy yinyong blockquote', run: () => editor.value?.chain().focus().toggleBlockquote().run() },
  { id: 'callout', label: '提示块', hint: '高亮提示 · 点击图标切换 4 种语义色', icon: 'ri-lightbulb-flash-line', shortcut: '/ts', keywords: 'ts xxts cgts jgts wxts tishikuai callout info success warning danger', run: () => insertCallout('info'), full: true },
  { id: 'table', label: '表格', hint: '3 × 3 可调整表格', icon: 'ri-table-2', shortcut: '/bg', keywords: 'bg biaoge table', run: insertTable, full: true },
  { id: 'code', label: '代码块', hint: '代码编辑 · 语言、高亮与复制', icon: 'ri-code-box-line', shortcut: '/dm', keywords: 'dm dmk daima code', run: () => editor.value?.chain().focus().toggleCodeBlock().run() },
  { id: 'math-inline', label: '行内公式', hint: 'LaTeX 行内公式', icon: 'ri-functions', shortcut: '/gs', keywords: 'hngs gs gongshi math latex', run: () => insertMath(false), full: true },
  { id: 'math-block', label: '块级公式', hint: '独立展示 LaTeX 公式', icon: 'ri-functions', shortcut: '/kjgs', keywords: 'kjgs gs gongshi math latex', run: () => insertMath(true), full: true },
  { id: 'diagram-flowchart', label: '流程图', hint: 'Mermaid 流程可视化', icon: 'ri-flow-chart', shortcut: '/lct', keywords: 'lct liuchengtu flowchart', run: () => insertMermaid('flowchart'), full: true },
  { id: 'diagram-sequence', label: '时序图', hint: 'Mermaid 交互时序', icon: 'ri-git-branch-line', shortcut: '/sxt', keywords: 'sxt shixutu sequence', run: () => insertMermaid('sequence'), full: true },
  { id: 'diagram-mindmap', label: '思维导图', hint: 'Mermaid 层级脑图', icon: 'ri-node-tree', shortcut: '/swdt', keywords: 'swdt naotu mindmap', run: () => insertMermaid('mindmap'), full: true },
  { id: 'columns-2', label: '两栏', hint: '分栏 · 默认两栏，最多五栏', icon: 'ri-layout-column-line', shortcut: '/fl2', keywords: 'f fl fl2 fenlan fen 分栏 columns', run: () => insertColumns(2), full: true },
  { id: 'columns-3', label: '三栏', hint: '使用分栏组织页面', icon: 'ri-layout-column-line', shortcut: '/fl3', keywords: 'f fl fl3 fenlan fen 分栏 columns', run: () => insertColumns(3), full: true },
  { id: 'columns-4', label: '四栏', hint: '使用分栏组织页面', icon: 'ri-layout-column-line', shortcut: '/fl4', keywords: 'f fl fl4 fenlan fen 分栏 columns', run: () => insertColumns(4), full: true },
  { id: 'details', label: '折叠块', hint: '收起补充内容', icon: 'ri-arrow-right-s-line', shortcut: '/zd', keywords: 'zd zdk zhedie details collapse', run: insertDetails, full: true },
  { id: 'screenshot', label: '截图', hint: '框选和标注后插入正文', icon: 'ri-scissors-cut-line', shortcut: '/jt', keywords: 'jt jietu screenshot', run: insertScreenshot },
  { id: 'image', label: '图片', hint: '上传、粘贴或拖入', icon: 'ri-image-add-line', shortcut: '/tp', keywords: 'tp tupian image img', run: chooseImage },
  { id: 'materials', label: '从资料引用', hint: '插入已有文件、图片或网页链接', icon: 'ri-folder-3-line', shortcut: '/zl', keywords: 'zl ziliao material', run: () => { materialPickerOpen.value = true }, full: true },
  { id: 'file', label: '附件 / 音视频', hint: '上传到 WAO 文件库', icon: 'ri-attachment-2', shortcut: '/fj', keywords: 'f fj fujian file attachment', run: () => filePicker.value?.click(), full: true },
  { id: 'link-card', label: '链接卡片', hint: '安全展示外部地址', icon: 'ri-links-line', shortcut: '/lj', keywords: 'lj lianjie link', run: insertLinkCard, full: true },
  { id: 'drawing', label: '画板', hint: '引用个人 Excalidraw 草图', icon: 'ri-shape-line', shortcut: '/hb', keywords: 'hb huaban ct caotu drawing', run: openDrawings, full: true },
  { id: 'divider', label: '分隔线', hint: '分隔章节', icon: 'ri-separator', shortcut: '/fgx', keywords: 'f fg fgx fenge fengexian hr divider', run: () => editor.value?.chain().focus().setHorizontalRule().run() },
].filter((action) => ((props.advanced && !props.compact) || !action.full) && (action.id !== 'h1' || props.allowH1)))

const filteredSlashActions = computed(() => {
  const query = slashQuery.value.trim().toLowerCase()
  if (!query) return slashActions.value
  return slashActions.value.filter((item) =>
    `${item.label} ${item.hint} ${item.id} ${item.shortcut ?? ''} ${item.keywords ?? ''}`.toLowerCase().includes(query),
  )
})

watch([slashOpen, slashIndex, filteredSlashActions], () => nextTick(() => {
  syncSlashScrollCue()
  const current = editor.value
  if (!current || current.isDestroyed) return
  const body = current.view.dom
  if (slashOpen.value && slashFromInput.value) {
    body.setAttribute('aria-controls', slashMenuId)
    body.setAttribute('aria-expanded', 'true')
    const active = filteredSlashActions.value[slashIndex.value]
    if (active) body.setAttribute('aria-activedescendant', `${slashMenuId}-${active.id}`)
    else body.removeAttribute('aria-activedescendant')
  } else {
    body.removeAttribute('aria-controls')
    body.removeAttribute('aria-expanded')
    body.removeAttribute('aria-activedescendant')
  }
}))

function onSlashKeydown(event: KeyboardEvent) {
  if (props.readonly || !slashOpen.value || event.isComposing || composing.value) return false
  if (event.key === 'Escape') {
    event.preventDefault(); event.stopPropagation()
    slashOpen.value = false
    editor.value?.view.focus()
    return true
  }
  const actions = filteredSlashActions.value
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault(); event.stopPropagation()
    if (actions.length) slashIndex.value = (slashIndex.value + (event.key === 'ArrowDown' ? 1 : -1) + actions.length) % actions.length
    return true
  }
  if (event.key === 'Enter') {
    event.preventDefault(); event.stopPropagation()
    const action = actions[slashIndex.value]
    if (action) chooseSlash(action)
    return true
  }
  return false
}

function updateSlashMenu(e: Editor) {
  if (!(props.advanced || props.slashCommands) || props.readonly || composing.value) return
  blockInsertPosition.value = null
  if (e.isActive('codeBlock')) {
    slashOpen.value = false
    slashFromInput.value = false
    return
  }
  const { $from } = e.state.selection
  const text = $from.parent.textBetween(0, $from.parentOffset, undefined, '\ufffc')
  const match = e.state.selection.empty ? /^[／/]([^\s／/]*)$/.exec(text) : null
  if (match) positionSlashMenu()
  slashOpen.value = !!match
  slashFromInput.value = !!match
  slashQuery.value = match?.[1] ?? ''
  slashIndex.value = 0
}

function chooseSlash(action: SlashAction) {
  const e = editor.value
  if (!e || e.isDestroyed || props.readonly) return
  if (slashFromInput.value) {
    const { $from, empty } = e.state.selection
    const prefix = $from.parent.textBetween(0, $from.parentOffset, undefined, '\ufffc')
    if (!empty || !/^[／/]/.test(prefix) || prefix.slice(1) !== slashQuery.value) {
      slashOpen.value = false
      return
    }
  }
  if (blockInsertPosition.value !== null) {
    const pos = blockInsertPosition.value
    blockInsertPosition.value = null
    if (pos > e.state.doc.content.size) return
    e.chain().focus().insertContentAt(pos, { type: 'paragraph' }).setTextSelection(pos + 1).run()
  }
  if (slashFromInput.value) {
    const { $from } = e.state.selection
    const from = $from.start()
    e.chain().focus().deleteRange({ from, to: e.state.selection.from }).run()
  }
  slashOpen.value = false
  slashFromInput.value = false
  action.run()
}

function insertAtBlock(event: MouseEvent) {
  const e = editor.value, pos = blockPosition.value
  const node = e && pos >= 0 ? e.state.doc.nodeAt(pos) : null
  if (!e || !node || props.readonly) return
  // An empty paragraph already provides the insertion point. Reuse it
  // without creating a second blank line or changing content on dismissal.
  const reuse = node.type.name === 'paragraph' && node.content.size === 0
  if (reuse) e.commands.setTextSelection(pos + 1)
  toggleInsertMenu(event)
  if (!reuse) blockInsertPosition.value = pos + node.nodeSize
}

function toggleInsertMenu(event?: MouseEvent) {
  if (props.readonly) return
  blockInsertPosition.value = null
  positionSlashMenu(event?.currentTarget as HTMLElement | undefined)
  slashFromInput.value = false
  slashQuery.value = ''
  slashIndex.value = 0
  slashOpen.value = !slashOpen.value
  if (slashOpen.value) void nextTick(() => slashSearchInput.value?.focus({ preventScroll: true }))
}

const wikiLinkOpen = ref(false)
const wikiLinkQuery = ref('')
const wikiLinkIndex = ref(0)
const wikiLinkRange = ref<{ from: number; to: number } | null>(null)
const wikiLinkPosition = ref({ left: '12px', top: '12px', maxHeight: '300px' })

const wikiLinkCandidates = computed<WikiLinkCandidate[]>(() => {
  if (!wikiLinkOpen.value) return []
  if (props.wikiCandidates) {
    const q = wikiLinkQuery.value.trim().toLocaleLowerCase()
    return props.wikiCandidates
      .filter(item => !q || `${item.title} ${item.subtitle ?? ''}`.toLocaleLowerCase().includes(q))
      .slice(0, 24)
  }
  const pinia = getActivePinia()
  if (!pinia) return []
  const data = useDataStore(pinia)
  const noteKbIds = new Set(data.kbs.filter(kb => kb.notes).map(kb => kb.id))
  const kbNames = new Map(data.kbs.map(kb => [kb.id, kb.name]))
  const projectNames = new Map(data.projects.map(project => [project.id, project.name]))
  return searchWikiLinkCandidates(wikiLinkQuery.value, {
    docs: Object.values(toRaw(data.docs)),
    tasks: toRaw(data.tasks),
    noteKbIds,
    kbNames,
    projectNames,
    excludeId: props.wikiExcludeId ?? props.taskSource?.docId,
    limit: 24,
  })
})

function positionWikiLinkMenu() {
  const e = editor.value
  if (!e) return
  let rect
  try { rect = e.view.coordsAtPos(e.state.selection.from) }
  catch { rect = shell.value?.getBoundingClientRect() }
  if (!rect) return
  const width = Math.min(380, window.innerWidth - 24)
  const below = window.innerHeight - rect.bottom - 20
  const above = rect.top - 20
  const height = Math.max(120, Math.min(300, Math.max(below, above)))
  wikiLinkPosition.value = {
    left: `${Math.max(12, Math.min(rect.left, window.innerWidth - width - 12))}px`,
    top: `${Math.max(12, below >= height ? rect.bottom + 8 : rect.top - height - 8)}px`,
    maxHeight: `${height}px`,
  }
}

function closeWikiLinkMenu() {
  wikiLinkOpen.value = false
  wikiLinkQuery.value = ''
  wikiLinkRange.value = null
  wikiLinkIndex.value = 0
}

function updateWikiLinkMenu(e: Editor) {
  if (props.readonly || composing.value || e.isActive('codeBlock')) {
    if (wikiLinkOpen.value) closeWikiLinkMenu()
    return
  }
  const { $from, empty } = e.state.selection
  if (!empty) {
    if (wikiLinkOpen.value) closeWikiLinkMenu()
    return
  }
  const beforeText = $from.parent.textBetween(0, $from.parentOffset, undefined, '\ufffc')
  const match = /\[\[([^\[\]\n]*)$/.exec(beforeText)
  if (!match) {
    if (wikiLinkOpen.value) closeWikiLinkMenu()
    return
  }
  wikiLinkRange.value = { from: $from.pos - match[0].length, to: $from.pos }
  wikiLinkQuery.value = match[1] ?? ''
  wikiLinkIndex.value = 0
  wikiLinkOpen.value = true
  positionWikiLinkMenu()
}

function chooseWikiLink(candidate: WikiLinkCandidate) {
  const e = editor.value
  const range = wikiLinkRange.value
  if (!e || e.isDestroyed || props.readonly || !range) {
    closeWikiLinkMenu()
    return
  }
  const href = `wao://${candidate.type}/${candidate.id}`
  const label = candidate.title.trim() || candidate.id
  e.chain()
    .focus()
    .deleteRange(range)
    .insertContent([
      {
        type: 'text',
        text: label,
        marks: [{ type: 'link', attrs: { href } }],
      },
      {
        type: 'text',
        text: ' ',
      },
    ])
    .run()
  closeWikiLinkMenu()
}

function onWikiLinkKeydown(event: KeyboardEvent): boolean {
  if (props.readonly || !wikiLinkOpen.value || event.isComposing || composing.value) return false
  if (event.key === 'Escape') {
    event.preventDefault(); event.stopPropagation()
    closeWikiLinkMenu()
    editor.value?.view.focus()
    return true
  }
  const items = wikiLinkCandidates.value
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault(); event.stopPropagation()
    if (items.length) {
      wikiLinkIndex.value = (wikiLinkIndex.value + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
    }
    return true
  }
  if (event.key === 'Enter') {
    event.preventDefault(); event.stopPropagation()
    const item = items[wikiLinkIndex.value]
    if (item) chooseWikiLink(item)
    else closeWikiLinkMenu()
    return true
  }
  return false
}

function onEditorKeydown(event: KeyboardEvent) {
  if (event.isComposing || composing.value || event.keyCode === 229) return
  if (onWikiLinkKeydown(event)) return
  if (onSlashKeydown(event)) return
  const activeEditor = editor.value
  if (!props.readonly && activeEditor) {
    if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault()
      event.stopPropagation()
      moveBlock(activeEditor, event.key === 'ArrowUp' ? -1 : 1)
      return
    }
    if ((event.metaKey || event.ctrlKey) && event.shiftKey && !event.altKey && event.key.toLowerCase() === 'd') {
      event.preventDefault()
      event.stopPropagation()
      duplicateBlock(activeEditor)
      return
    }
  }
  const imageEditor = editor.value
  if (props.imageContextControls && !props.readonly && imageEditor?.state.selection instanceof NodeSelection && imageEditor.isActive('image')) {
    if (props.imageReferences && ['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown'].includes(event.key)) {
      event.preventDefault(); event.stopPropagation()
      focusImageBoundary(imageEditor.state.selection.from, event.key === 'ArrowRight' || event.key === 'ArrowDown')
      return
    }
    if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      event.preventDefault()
      event.stopPropagation()
      const pos = imageEditor.state.selection.to
      imageEditor.chain().insertContentAt(pos, { type: 'paragraph' }).setTextSelection(pos + 1).focus().run()
      return
    }
    if (event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10') {
      event.preventDefault()
      const element = imageEditor.view.nodeDOM(imageEditor.state.selection.from) as HTMLElement | null
      const image = element?.querySelector('img, .reading-image-reference')
      if (image) { const rect = image.getBoundingClientRect(); image.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: rect.left, clientY: rect.top })) }
      return
    }
  }
  if (props.imageControls && !props.readonly && ['ArrowDown', 'ArrowLeft', 'ArrowRight', 'ArrowUp'].includes(event.key)) {
    imageMenuRequested.value = true
  }
  if (event.key === 'Escape') {
    if (selectionSubmenu.value) {
      event.preventDefault()
      event.stopPropagation()
      selectionSubmenu.value = null
      editor.value?.commands.focus()
      return
    }
    if (blockMenuOpen.value) {
      event.preventDefault()
      event.stopPropagation()
      closeBlockMenu(true)
      return
    }
    if (smartPasteVisible.value) {
      event.preventDefault()
      event.stopPropagation()
      dismissSmartPasteBanner()
      return
    }
    if (linkDialog.value || tableMenu.value || findOpen.value || helpOpen.value || toolbarOverflowOpen.value) {
      event.preventDefault()
      event.stopPropagation()
    }
    linkDialog.value = null
    closeTableMenu()
    hideSelectionMenu()
    slashOpen.value = false
    toolbarOverflowOpen.value = false
    findOpen.value = false
    helpOpen.value = false
    return
  }
  if ((event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) && editor.value?.isActive('table')) {
    const cell = editor.value.view.domAtPos(editor.value.state.selection.from).node
    const element = (cell instanceof Element ? cell : cell.parentElement)?.closest('td, th')
    if (element) {
      event.preventDefault()
      const rect = element.getBoundingClientRect()
      const context = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: rect.left, clientY: rect.bottom })
      element.dispatchEvent(context)
    }
    return
  }
  if ((event.ctrlKey || event.metaKey) && event.key === '/' && (props.advanced || props.slashCommands) && !props.readonly) {
    event.preventDefault()
    helpOpen.value = !helpOpen.value
    return
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k' && (props.linkControls || props.advanced)) {
    event.preventDefault()
    openLinkEditor()
    return
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f' && props.advanced) {
    event.preventDefault()
    event.stopPropagation()
    void openSearch()
    return
  }
}

function preserveToolbarSelection(event: MouseEvent) {
  if (event.target instanceof Element && event.target.closest('button')) event.preventDefault()
}

function onToolbarKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault(); event.stopPropagation()
    if (props.toolbarTarget) editor.value?.view.focus()
    else closeFloatingToolbar()
    return
  }
  if (event.target instanceof HTMLSelectElement || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
  const toolbar = event.currentTarget as HTMLElement
  const controls = [...toolbar.querySelectorAll<HTMLElement>('button:not(:disabled), select, summary')]
    .filter(control => !control.closest('details:not([open]) > div'))
  const current = controls.indexOf(event.target as HTMLElement)
  if (current < 0 || !controls.length) return
  event.preventDefault()
  const index = event.key === 'Home' ? 0 : event.key === 'End' ? controls.length - 1
    : (current + (event.key === 'ArrowRight' ? 1 : -1) + controls.length) % controls.length
  controls[index]?.focus()
}

function dismissTransientUi() {
  if (previewImage.value) { previewImage.value = null; return true }
  if (selectionSubmenu.value) { selectionSubmenu.value = null; return true }
  if (blockMenuOpen.value) { closeBlockMenu(true); return true }
  if (smartPasteVisible.value) { dismissSmartPasteBanner(); return true }
  const selectedText = !!editor.value && !editor.value.state.selection.empty && !editor.value.isActive('image') && !selectionDismissed.value
  if (!tableMenu.value && !selectedText && !slashOpen.value && !findOpen.value && !helpOpen.value && !imageMenu.value) return false
  closeTableMenu(); hideSelectionMenu()
  slashOpen.value = false; findOpen.value = false; helpOpen.value = false; imageMenu.value = null
  return true
}

const blockTypeOptions = computed(() => [
  { value: 'paragraph', label: '正文' },
  ...(props.allowH1 ? [{ value: 'h1', label: '一级标题' }] : []),
  { value: 'h2', label: '二级标题' },
  { value: 'h3', label: '三级标题' },
  { value: 'h4', label: '四级标题' },
])
function setBlockType(value: string) {
  const chain = editor.value?.chain().focus()
  if (!chain) return
  if (value === 'paragraph') chain.setParagraph().run()
  else chain.setHeading({ level: Number(value.slice(1)) as 1 | 2 | 3 | 4 }).run()
}

function toggleLinkFromToolbar() {
  if (editor.value?.isActive('link')) openLinkEditor()
  else openLinkEditor()
}

/** 协作者头像在编辑区里的纵向位置（顶层块序号 → px）。 */
const lineTops = ref<Record<number, number>>({})

/** 光标所在的顶层块序号；取不到时给 -1（只在查看）。 */
function caretLine(e: {
  state: {
    selection: { from: number }
    doc: { resolve: (pos: number) => { index: (depth: number) => number } }
  }
}): number {
  try {
    return e.state.doc.resolve(e.state.selection.from).index(0)
  } catch {
    return -1
  }
}

/**
 * 量一遍每个协作者所在行在编辑区里的 y 坐标。
 *
 * <p>只量协作者真正落在的那几行 —— 文档几百行时挨个量 DOM 会明显掉帧，而同时在线的人
 * 通常只有个位数。
 */
function measure() {
  const view = editor.value?.view
  const doc = editor.value?.state.doc
  if (!view || !doc) return
  const wanted = [...new Set(props.peers.map((p) => p.line))].filter(
    (l) => l >= 0 && l < doc.childCount,
  )
  const next: Record<number, number> = {}
  for (const line of wanted) {
    let pos = 0
    for (let i = 0; i < line; i++) pos += doc.child(i).nodeSize
    const dom = view.nodeDOM(pos)
    if (dom instanceof HTMLElement) next[line] = dom.offsetTop
  }
  lineTops.value = next
}
function scheduleMeasure() {
  nextTick(measure)
}

/** 有位置可画的协作者标记（同一行上多个人依次错开，像飞书那样叠着放）。 */
const peerMarks = computed(() => {
  const perLine: Record<number, number> = {}
  return props.peers
    .filter((p) => lineTops.value[p.line] != null)
    .map((p) => {
      const seen = perLine[p.line] ?? 0
      perLine[p.line] = seen + 1
      return { ...p, top: lineTops.value[p.line]!, offset: seen * 14 }
    })
})

interface ToolbarTrailingItem {
  id: string
  title: string
  ariaLabel: string
  icon: string
  label?: string
  active?: boolean
  ariaPressed?: boolean
  ariaExpanded?: boolean
  ariaControls?: string
  preventMouseDown?: boolean
  width: number
  run: () => void
}
const toolbarEl = ref<HTMLElement | null>(null)
const toolbarCoreEl = ref<HTMLElement | null>(null)
const toolbarOverflowEl = ref<HTMLElement | null>(null)
const toolbarVisibleCount = ref(Number.POSITIVE_INFINITY)
const toolbarOverflowOpen = ref(false)
const toolbarCompactWrap = ref(false)
let toolbarResizeObserver: ResizeObserver | null = null
let toolbarMeasureFrame = 0

const toolbarTrailingItems = computed<ToolbarTrailingItem[]>(() => {
  const e = editor.value
  if (!e) return []
  const items: ToolbarTrailingItem[] = [
    { id: 'underline', title: '下划线', ariaLabel: '下划线', icon: 'ri-underline', active: e.isActive('underline'), ariaPressed: e.isActive('underline'), width: 36, run: () => e.chain().focus().toggleUnderline().run() },
    { id: 'strike', title: '删除线', ariaLabel: '删除线', icon: 'ri-strikethrough', active: e.isActive('strike'), ariaPressed: e.isActive('strike'), width: 36, run: () => e.chain().focus().toggleStrike().run() },
    { id: 'code', title: '行内代码', ariaLabel: '行内代码', icon: 'ri-code-line', active: e.isActive('code'), ariaPressed: e.isActive('code'), width: 36, run: () => e.chain().focus().toggleCode().run() },
    { id: 'align-left', title: '左对齐', ariaLabel: '左对齐', icon: 'ri-align-left', active: e.isActive({ textAlign: 'left' }), ariaPressed: e.isActive({ textAlign: 'left' }), width: 36, run: () => e.chain().focus().setTextAlign('left').run() },
    { id: 'align-center', title: '居中', ariaLabel: '居中', icon: 'ri-align-center', active: e.isActive({ textAlign: 'center' }), ariaPressed: e.isActive({ textAlign: 'center' }), width: 36, run: () => e.chain().focus().setTextAlign('center').run() },
    { id: 'align-right', title: '右对齐', ariaLabel: '右对齐', icon: 'ri-align-right', active: e.isActive({ textAlign: 'right' }), ariaPressed: e.isActive({ textAlign: 'right' }), width: 36, run: () => e.chain().focus().setTextAlign('right').run() },
    { id: 'bullet-list', title: '无序列表', ariaLabel: '无序列表', icon: 'ri-list-unordered', active: e.isActive('bulletList'), ariaPressed: e.isActive('bulletList'), width: 36, run: () => e.chain().focus().toggleBulletList().run() },
    { id: 'ordered-list', title: '有序列表', ariaLabel: '有序列表', icon: 'ri-list-ordered-2', active: e.isActive('orderedList'), ariaPressed: e.isActive('orderedList'), width: 36, run: () => e.chain().focus().toggleOrderedList().run() },
    { id: 'task-list', title: '任务列表', ariaLabel: '任务列表', icon: 'ri-list-check-3', active: e.isActive('taskList'), ariaPressed: e.isActive('taskList'), width: 36, run: () => toggleTaskList() },
    { id: 'link', title: '链接', ariaLabel: '链接', icon: 'ri-link', width: 36, run: () => toggleLinkFromToolbar() },
    { id: 'screenshot', title: '截图并插入', ariaLabel: '截图并插入', icon: 'ri-scissors-cut-line', width: 36, run: () => { void insertScreenshot() } },
    { id: 'image', title: '图片', ariaLabel: '图片', icon: 'ri-image-add-line', width: 36, run: () => chooseImage() },
  ]
  if (!props.compact) {
    items.push({ id: 'table', title: '表格', ariaLabel: '表格', icon: 'ri-table-2', width: 36, run: () => insertTable() })
  }
  if (e.isActive('table')) {
    items.push({ id: 'delete-table', title: '删除整个表格（可撤销）', ariaLabel: '删除当前表格', icon: 'ri-delete-bin-line', label: '删除表格', preventMouseDown: true, width: 96, run: () => runTableAction('deleteTable') })
  }
  items.push(
    { id: 'insert-more', title: '更多内容块（输入 / 也可打开）', ariaLabel: '更多内容块（输入 / 也可打开）', icon: 'ri-add-circle-line', ariaExpanded: slashOpen.value && !slashFromInput.value, ariaControls: slashMenuId, width: 36, run: () => toggleInsertMenu() },
    { id: 'find', title: '查找替换（Ctrl/⌘+F）', ariaLabel: '查找替换', icon: 'ri-search-line', ariaExpanded: findOpen.value, width: 36, run: () => (findOpen.value ? closeSearch() : openSearch()) },
    { id: 'clear-format', title: '清除格式', ariaLabel: '清除格式', icon: 'ri-format-clear', width: 36, run: () => clearFormatting() },
    { id: 'help', title: '快捷键帮助（Ctrl/⌘+/）', ariaLabel: '快捷键帮助（Ctrl/⌘+/）', icon: 'ri-question-line', width: 36, run: () => { helpOpen.value = true } },
  )
  return items
})

const visibleTrailingTools = computed(() =>
  props.toolbarTarget ? toolbarTrailingItems.value.slice(0, toolbarVisibleCount.value) : toolbarTrailingItems.value,
)
const overflowTrailingTools = computed(() =>
  props.toolbarTarget && toolbarVisibleCount.value < toolbarTrailingItems.value.length
    ? toolbarTrailingItems.value.slice(toolbarVisibleCount.value)
    : [],
)

function measureToolbarOverflow() {
  if (!props.toolbarTarget || !toolbarEl.value) {
    toolbarVisibleCount.value = Number.POSITIVE_INFINITY
    toolbarOverflowOpen.value = false
    toolbarCompactWrap.value = false
    return
  }
  const hostWidth = props.toolbarTarget.clientWidth || toolbarEl.value.parentElement?.clientWidth || 0
  const totalWidth = hostWidth > 0 ? Math.min(hostWidth, toolbarEl.value.clientWidth || hostWidth) : toolbarEl.value.clientWidth
  if (totalWidth <= 0) return
  const coreWidth = toolbarCoreEl.value?.scrollWidth ?? toolbarCoreEl.value?.offsetWidth ?? 0
  const available = Math.max(0, totalWidth - 24 - coreWidth - 8)
  const items = toolbarTrailingItems.value
  const needed = items.reduce((sum, item) => sum + item.width, 0)
  toolbarCompactWrap.value = coreWidth + 40 + 24 > totalWidth
  if (needed <= available) {
    toolbarVisibleCount.value = items.length
    toolbarOverflowOpen.value = false
    return
  }
  const budget = Math.max(0, available - 42)
  let used = 0
  let count = 0
  for (const item of items) {
    if (used + item.width > budget) break
    used += item.width
    count++
  }
  toolbarVisibleCount.value = count
}

function scheduleToolbarMeasure() {
  if (toolbarMeasureFrame) cancelAnimationFrame(toolbarMeasureFrame)
  toolbarMeasureFrame = requestAnimationFrame(() => {
    toolbarMeasureFrame = 0
    measureToolbarOverflow()
  })
}

function dismissToolbarOverflow(event: Event) {
  if (!toolbarOverflowOpen.value) return
  const target = event.target as Node | null
  if (target && toolbarOverflowEl.value?.contains(target)) return
  toolbarOverflowOpen.value = false
}

function runOverflowTool(item: ToolbarTrailingItem) {
  toolbarOverflowOpen.value = false
  item.run()
}

watch([toolbarEl, () => props.toolbarTarget], ([el, target]) => {
  toolbarResizeObserver?.disconnect()
  toolbarResizeObserver = null
  editorBoundsObserver?.disconnect()
  editorBoundsObserver = null
  window.removeEventListener('resize', syncEditorBounds)
  if (toolbarMeasureFrame) {
    cancelAnimationFrame(toolbarMeasureFrame)
    toolbarMeasureFrame = 0
  }
  if (!el || !target) {
    toolbarVisibleCount.value = Number.POSITIVE_INFINITY
    toolbarOverflowOpen.value = false
    toolbarCompactWrap.value = false
    return
  }
  if (typeof ResizeObserver !== 'undefined') {
    toolbarResizeObserver = new ResizeObserver(scheduleToolbarMeasure)
    toolbarResizeObserver.observe(el)
    toolbarResizeObserver.observe(target)
  }
  void nextTick(scheduleToolbarMeasure)
  document.fonts?.ready?.then(() => scheduleToolbarMeasure()).catch(() => undefined)
}, { flush: 'post' })

watch(() => toolbarTrailingItems.value.length, () => {
  if (props.toolbarTarget) void nextTick(scheduleToolbarMeasure)
})

watch(() => props.peers, scheduleMeasure, { deep: true })
function syncEditorBoundsObserver() {
  if (props.readonly || !shell.value || typeof ResizeObserver === 'undefined') {
    editorBoundsObserver?.disconnect()
    editorBoundsObserver = null
    return
  }
  if (!editorBoundsObserver) {
    editorBoundsObserver = new ResizeObserver(() => syncEditorBounds())
    editorBoundsObserver.observe(shell.value)
  }
}
watch(() => props.readonly, () => {
  syncEditorBoundsObserver()
})
onMounted(() => {
  scheduleMeasure()
  syncEditorBounds()
  syncEditorBoundsObserver()
  window.addEventListener('resize', syncEditorBounds)
  window.addEventListener('resize', scheduleMeasure)
  window.addEventListener('resize', measureToolbarOverflow)
  document.addEventListener('pointerdown', dismissToolbarOverflow, true)
  document.addEventListener('pointerdown', dismissToolPalettes, true)
  window.addEventListener('resize', dismissToolPalettes)
  document.addEventListener('pointerdown', dismissSlashMenu, true)
  document.addEventListener('scroll', dismissSlashMenu, true)
  window.addEventListener('resize', dismissSlashMenu)
  document.addEventListener('pointerdown', dismissLinkEditor, true)
  document.addEventListener('pointerdown', dismissTableMenu, true)
  document.addEventListener('scroll', dismissTableMenu, true)
  window.addEventListener('resize', dismissTableMenu)
})

/**
 * 从剪贴板 / 拖拽数据里挑出图片交给父组件上传。
 *
 * @return 是否已经接管这次事件（接管后 ProseMirror 不再走默认粘贴逻辑）
 */
function consumeImages(dt: DataTransfer | null | undefined): boolean {
  const files = Array.from(dt?.files ?? []).filter((f) => f.type.startsWith('image/'))
  if (files.length) {
    insertImages(files)
    return true
  }

  // 部分应用（尤其是文档和截图工具）复制图片时不放 File，只放一段
  // <img src="data:image/...;base64,..."> HTML。如果放行给 ProseMirror，整串 Base64
  // 会进入 Markdown，一张小图就可能占数万字。只在剪贴板内容是纯图片时
  // 接管，避免复制图文混排内容时丢掉其中的文字。
  const embedded = embeddedImageFiles(dt)
  if (!embedded.length) return false
  insertImages(embedded)
  return true
}

/** 把只含 Base64 图片的剪贴板 HTML 还原成 File，复用统一图床上传链路。 */
function embeddedImageFiles(dt: DataTransfer | null | undefined): File[] {
  const html = dt?.getData?.('text/html')?.trim() ?? ''
  if (!html) return []
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const images = Array.from(doc.body.querySelectorAll('img[src^="data:image/"]'))
  if (!images.length) return []

  const textCheck = doc.body.cloneNode(true) as HTMLElement
  textCheck.querySelectorAll('img').forEach((image) => image.remove())
  if (textCheck.textContent?.trim()) return []

  const files = images.map((image, index) =>
    dataImageFile(image.getAttribute('src') ?? '', image.getAttribute('alt') ?? '', index),
  )
  return files.every((file): file is File => file != null) ? files : []
}

/** 仅接受 Base64 图片 data URL；解码失败时交回默认粘贴流程。 */
function dataImageFile(src: string, alt: string, index: number): File | null {
  const match = /^data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=\s]+)$/i.exec(src)
  if (!match) return null
  try {
    const binary = atob(match[2]!.replace(/\s/g, ''))
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0))
    const mime = match[1]!.toLowerCase()
    const subtype =
      mime
        .split('/')[1]!
        .replace(/^jpeg$/, 'jpg')
        .replace(/[^a-z0-9]+/g, '') || 'png'
    const baseName = alt
      .trim()
      .replace(/[\\/:*?"<>|]/g, '-')
      .slice(0, 80)
    return new File([bytes], baseName || `clipboard-image-${index + 1}.${subtype}`, { type: mime })
  } catch {
    return null
  }
}

type UploadedImage = { url: string; name: string }
const pendingImageCount = ref(0)
let externalContentVersion = 0

/** Keep uploads attached to their original document and insertion point while typing continues. */
function uploadAnchor(target: Editor) {
  let position = target.state.selection.to
  let removed = false
  const version = externalContentVersion
  const mapPosition = ({ transaction }: { transaction: Transaction }) => {
    if (!transaction.docChanged) return
    const mapped = transaction.mapping.mapResult(position, 1)
    position = mapped.pos
    removed ||= mapped.deletedAcross && !transaction.getMeta('wao-upload-insertion')
  }
  target.on('transaction', mapPosition)
  return (release = true) => {
    if (release) target.off('transaction', mapPosition)
    return !removed && version === externalContentVersion && !target.isDestroyed && target === editor.value && !props.readonly
      ? Math.min(position, target.state.doc.content.size) : null
  }
}

function hasPendingUploads() {
  return pendingImageCount.value > 0 || imageRotating.value || drawingsBusy.value || drawingCreating.value
    || pendingUploads.value.some(upload => upload.state !== 'failed')
}

/**
 * 同一批图片并行上传，但等整批完成后按剪贴板 / 选择器里的原顺序插入。
 *
 * <p>上传耗时不稳定，逐张回调就插入会让后完成的第一张跑到最后；批次之间再用一条
 * Promise 队列串起来，连续粘贴两批图片时也不会互相穿插。
 */
let imageInsertionQueue = Promise.resolve()
function insertImages(files: File[]) {
  if (props.retryNoteUploads) return queueFiles(files, true)
  const target = editor.value
  if (!files.length || !target || target.isDestroyed || props.readonly) return
  const version = externalContentVersion
  const resolveAnchor = uploadAnchor(target)
  const previewIds = files.map(file => {
    const id = crypto.randomUUID()
    addInlineImageUpload({ id, file, state: 'uploading', retryable: false, resolvePos: () => resolveAnchor(false) }, target)
    return id
  })
  pendingImageCount.value += files.length
  const uploaded = Promise.all(
    files.map(
      (file, index) =>
        new Promise<UploadedImage | null>((resolve) => {
          emit('upload-image', file, (url, name) => {
            const previewId = previewIds[index]!
            if (url) {
              preserveUploadedImagePreview(previewId, url)
              setInlineImageUploadState(previewId, 'done', target)
            } else {
              removeInlineImageUpload(previewId, true, target)
            }
            resolve(url ? { url, name } : null)
          })
        }),
    ),
  )
  imageInsertionQueue = imageInsertionQueue.then(async () => {
    const images = (await uploaded).filter((item): item is UploadedImage => item != null)
    const position = resolveAnchor()
    for (const id of previewIds) removeInlineImageUpload(id, false, target)
    if (!images.length || target.isDestroyed || target !== editor.value) {
      refreshInlineImageDecorations(target)
      return
    }
    if (position === null) {
      refreshInlineImageDecorations(target)
      toast('图片已上传，原插入位置已改变。可从资料重新插入。', 'ri-information-line')
      return
    }
    // Do not steal focus or replace a selection the user made while the upload was pending.
    target.view.dispatch(closeHistory(target.state.tr))
    target.chain().command(({ tr }) => { tr.setMeta('wao-upload-insertion', true); return true })
      .insertContentAt(position, images.map(image => ({ type: 'image', attrs: { src: image.url, alt: image.name } })), { updateSelection: false }).run()
    if (!target.isDestroyed) target.view.dispatch(closeHistory(target.state.tr))
  }).catch(() => {
    for (const id of previewIds) removeInlineImageUpload(id, false, target)
    refreshInlineImageDecorations(target)
    if (!target.isDestroyed) toast('图片插入失败，已上传图片仍可在资料中找到。', 'ri-error-warning-line')
  })
    .finally(() => {
      for (const id of previewIds) removeInlineImageUpload(id, false, target)
      resolveAnchor()
      if (version === externalContentVersion) pendingImageCount.value -= files.length
    })
}

/** 打开系统图片选择器；不设置 capture，以便手机优先提供图册/文件选择。 */
async function insertScreenshot() {
  const target = editor.value
  const version = externalContentVersion
  if (!target || props.readonly) return
  try {
    const { useScreenshotCapture } = await import('@/composables/screenshotCapture')
    const file = await useScreenshotCapture().captureForFile()
    if (!file) return
    if (target.isDestroyed || target !== editor.value || version !== externalContentVersion || props.readonly) {
      toast('编辑内容已切换，未插入截图。', 'ri-information-line')
      return
    }
    insertImages([file])
  } catch (error) {
    if (!(error instanceof DOMException && error.name === 'NotAllowedError')) {
      toast(String(error).replace(/^SCREEN_PERMISSION_REQUIRED:/, ''), 'ri-error-warning-line')
    }
  }
}

function chooseImage() {
  imagePicker.value?.click()
}

/** 选择后的图片复用粘贴、拖入时的真实图床上传与内联插入链路。 */
function onImagePicked(event: Event) {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? []).filter((file) => file.type.startsWith('image/'))
  // 清空值，允许连续选择同一张图片。
  input.value = ''
  if (files.length) insertImages(files)
}

/** 将总览图放在当前正文最前面；重复生成时替换上一张总览图。 */
const generatedCoverUrls = new Set<string>()
watch([() => props.articleImageKey, () => props.noteAiOrigin?.stableId, () => polishSession?.userId], () => generatedCoverUrls.clear())
function confirmGeneratedCover(url: string | null) { if(url) generatedCoverUrls.add(url) }
function articleImageResult(url: string): NoteSourceContent {
  const e = editor.value, source = noteSourceContent()
  if(!e) throw new Error('编辑器暂不可用，当前内容保留')
  const first = e.state.doc.firstChild, tr = e.state.tr
  const to = first?.type.name === 'image' && generatedCoverUrls.has(String(first.attrs.src)) ? first.nodeSize : 0
  tr.replaceWith(0,to,e.schema.nodes.image!.create({ src:url,alt:'文章总览图',width:'50%',height:null,align:'left' }))
  return { ...source, markdown:e.markdown?.serialize(tr.doc.toJSON()) ?? source.markdown,document:tr.doc.toJSON() as RichDocNode }
}
function insertArticleImageAtStart(url: string): boolean {
  const e = editor.value
  if (!e || props.readonly || !/^\/api\/images\/[A-Za-z0-9_-]+\/raw$/.test(url)) return false
  const first = e.state.doc.firstChild
  const range = first?.type.name === 'image' && generatedCoverUrls.has(String(first.attrs.src))
    ? { from: 0, to: first.nodeSize } : 0
  generatedCoverUrls.add(url)
  const inserted = e.commands.insertContentAt(range, { type: 'image', attrs: { src: url, alt: '文章总览图', width: '50%', height: null, align: 'left' } }, { updateSelection: false })
  if (inserted) flushPendingUpdate()
  return inserted
}

function currentArticleImage(): string | null {
  const first = editor.value?.state.doc.firstChild
  return first?.type.name === 'image' && generatedCoverUrls.has(String(first.attrs.src)) ? String(first.attrs.src) : null
}

function articleText(): string { return editor.value?.state.doc.textContent ?? '' }

/**
 * 外部值回灌 —— 只在编辑器没有焦点时做。
 *
 * <p>等于自己刚发出的内容时不动，否则光标会跳。**正在输入时也一律不灌**：语音听写会持续
 * 往同一个位置追加文本，中途被 setContent 换掉整篇内容，听写引擎会把这一段从头再念一遍，
 * 结果就是内容重复。外部更新暂存在 {@link pendingExternal}；收到更新值确认或继续输入后
 * 立即作废旧快照。失焦仅应用仍然对应当前 props 且没有被后续输入替代的更新。
 */
let pendingExternal: string | null = null
let pendingExternalDocument: RichDocNode | null = null
let lastAppliedRawDocument: RichDocNode | null = props.document ? toRaw(props.document) : null
function setExternalContent(e: Editor, content: string | RichDocNode, options?: { contentType?: 'markdown' }) {
  if (serializeTimer != null) { clearTimeout(serializeTimer); serializeTimer = null }
  hasPendingEmit = false
  applyingExternal = true
  try {
    if (options?.contentType === 'markdown' && typeof content === 'string') {
      e.commands.setContent(content, { contentType: 'markdown', emitUpdate: false })
    } else {
      e.commands.setContent(content, { emitUpdate: false })
    }
  } finally {
    applyingExternal = false
  }
}
function applyExternal(next: string) {
  const e = editor.value
  // 相等也是最新值的确认，必须作废此前暂存的旧值。
  pendingExternal = null
  if (!e || next === e.getMarkdown()) return
  if (e.isFocused) {
    pendingExternal = next
    return
  }
  invalidateExternalUploads()
  lastAppliedRawDocument = null
  setExternalContent(e, next, { contentType: 'markdown' })
}
function applyExternalDocument(next: RichDocNode | null) {
  const e = editor.value
  pendingExternalDocument = null
  const rawNext = next ? toRaw(next) : null
  if (!e || !rawNext || rawNext === lastAppliedRawDocument) return
  if (sameJson(rawNext, e.getJSON())) {
    lastAppliedRawDocument = rawNext
    return
  }
  if (e.isFocused) {
    pendingExternalDocument = rawNext
    return
  }
  invalidateExternalUploads()
  lastAppliedRawDocument = rawNext
  setExternalContent(e, repairFilePathLinks(editorBlockImages(rawNext)))
}
/** 失焦时把输入期间错过的外部更新补灌回来。 */
function flushExternal() {
  const nextDocument = pendingExternalDocument
  pendingExternalDocument = null
  const currentRawDoc = props.document ? toRaw(props.document) : null
  if (nextDocument && editor.value && sameJson(nextDocument, currentRawDoc)
    && !sameJson(nextDocument, editor.value.getJSON())) {
    invalidateExternalUploads()
    lastAppliedRawDocument = nextDocument
    setExternalContent(editor.value, repairFilePathLinks(editorBlockImages(nextDocument)))
    pendingExternal = null
    return
  }
  const next = pendingExternal
  pendingExternal = null
  if (next != null && next === props.modelValue && editor.value && next !== editor.value.getMarkdown()) {
    invalidateExternalUploads()
    lastAppliedRawDocument = null
    setExternalContent(editor.value, next, { contentType: 'markdown' })
  }
}
/** Explicit send acknowledgement; never discard text typed while the request was pending. */
function clearSentContent(expected: string): boolean {
  const e = editor.value
  if (!e || e.getMarkdown() !== expected) return false
  if (serializeTimer != null) { clearTimeout(serializeTimer); serializeTimer = null }
  hasPendingEmit = false
  pendingExternal = null
  pendingExternalDocument = null
  lastAppliedRawDocument = null
  invalidateExternalUploads()
  e.commands.clearContent(true)
  return true
}
/** 将用户主动插入的附件或语音追加到最新内容，避免聚焦时后台回灌延迟。 */
function appendMarkdown(text: string): boolean {
  const e = editor.value
  if (!e) return false
  return e.commands.insertContentAt(e.state.doc.content.size, text, { contentType: 'markdown' })
}
async function copyFormatted() {
  const e = editor.value
  if (!e) return
  const content: RichDocContent = { version: 1, document: e.getJSON(), markdown: e.getMarkdown() }
  if (props.noteMediaCopy && notePreviewImages(content).length) {
    mediaTextCopied.value = false; mediaCopyContent.value = content; return
  }
  const ok = await copyRichContent(e.getHTML(), e.getMarkdown())
  toast(ok ? '已复制，支持富文本与纯文本粘贴' : '复制失败，请手动选择复制', ok ? 'ri-file-copy-line' : 'ri-error-warning-line')
}
async function focusSearch(term: string) {
  findText.value = term
  findOpen.value = !!term
  await nextTick()
  if (term) runFind(0)
}
watch(findOpen, open => {
  if (!open) {
    clearTimeout(findTimer)
    searchCache = null
    findMatches.value = []
    findIndex.value = -1
    findNotice.value = ''
    if (editor.value && !editor.value.isDestroyed) editor.value.view.dispatch(editor.value.state.tr.setMeta(searchHighlightKey, null))
  }
})
watch([() => props.searchTerm, editor, () => props.searchRequest], ([term], previous) => { if (term) void focusSearch(term); else if (previous?.[0]) findOpen.value = false }, { immediate: true })
let handledFocusRequest = 0
watch([() => props.focusRequest, editor, () => props.readonly], async ([request, current, readonly]) => {
  if (!request || request === handledFocusRequest || !current || readonly || current.isDestroyed) return
  await nextTick()
  if (current.isDestroyed || !current.view.dom.isConnected) return
  handledFocusRequest = request
  const active = document.activeElement
  if (active instanceof HTMLElement && active !== document.body && !current.view.dom.contains(active) && active.closest('input,textarea,[contenteditable="true"],[role="dialog"]')) return
  current.commands.focus('end', { scrollIntoView: false })
  current.view.dom.scrollIntoView({ block: 'nearest', behavior: 'auto' })
}, { immediate: true, flush: 'post' })
function positionAtPoint(left: number, top: number) {
  const e = editor.value
  if (!e || e.isDestroyed) return null
  try {
    const found = e.view.posAtCoords({ left, top })
    return found ? { position: found.pos, viewportTop: e.view.coordsAtPos(found.pos).top } : null
  } catch { return null /* 布局尚未就绪时仍允许进入编辑，不阻塞用户。 */ }
}
function currentContent(): RichDocContent | null {
  const e = editor.value
  return e && editorReady.value ? { version: 1, document: e.getJSON(), markdown: e.getMarkdown() } : null
}
function toggleTaskList() {
  editor.value?.chain().focus().toggleTaskList().run()
}
defineExpose({ flush, toggleTaskList, chooseImage, chooseAttachment: () => filePicker.value?.click(), finishNoteUploads, hasNoteUploads: () => pendingUploads.value.length > 0, drawingPosition, insertNoteDrawing, focusNoteBody, currentContent, hasPendingUploads, dismissTransientUi, clearSentContent, appendMarkdown, copyFormatted, removeImageAt, insertTextAtSelection, appendPlainText, focusSearch, openSearch, positionAtPoint, focusImageReference, renameImageAt, insertImages })
watch(() => props.modelValue, applyExternal)
watch(() => props.document, applyExternalDocument)
watch(
  () => props.readonly,
  // 只读切换不是正文修改；不能回发 content-change 把父组件的保存中状态重置为 idle。
  // 但若切换为只读前仍有未去抖刷出的编辑，需立即刷出避免草稿丢失。
  (ro, wasReadonly) => {
    if (ro && !wasReadonly) flushPendingUpdate(true)
    closeTableMenu()
    closeBlockMenu(false)
    dismissSmartPasteBanner()
    if (ro) { slashOpen.value = false; slashFromInput.value = false; blockInsertPosition.value = null }
    editor.value?.setEditable(!ro, false)
    editor.value?.view.dom.setAttribute('aria-readonly', String(ro))
    for (const update of imageNodeViews) update()
    if (!ro) runNextFileUpload()
  },
)

onBeforeUnmount(() => {
  invalidateExternalUploads()
  clearUploadedLocalImagePreviews()
  toolbarResizeObserver?.disconnect()
  toolbarResizeObserver = null
  editorBoundsObserver?.disconnect()
  editorBoundsObserver = null
  window.removeEventListener('resize', syncEditorBounds)
  if (toolbarMeasureFrame) {
    cancelAnimationFrame(toolbarMeasureFrame)
    toolbarMeasureFrame = 0
  }
  clearTimeout(findTimer)
  clearSmartPasteTimer()
  searchCache = null
  window.removeEventListener('resize', scheduleMeasure)
  window.removeEventListener('resize', measureToolbarOverflow)
  document.removeEventListener('pointerdown', dismissToolbarOverflow, true)
  document.removeEventListener('pointerdown', dismissToolPalettes, true)
  window.removeEventListener('resize', dismissToolPalettes)
  document.removeEventListener('pointerdown', dismissSlashMenu, true)
  document.removeEventListener('scroll', dismissSlashMenu, true)
  window.removeEventListener('resize', dismissSlashMenu)
  document.removeEventListener('pointerdown', dismissLinkEditor, true)
  document.removeEventListener('pointerdown', dismissTableMenu, true)
  document.removeEventListener('scroll', dismissTableMenu, true)
  window.removeEventListener('resize', dismissTableMenu)
  editor.value?.destroy()
})
</script>

<template>
  <div ref="shell" class="md" :class="{ ro: readonly, collab: peers.length > 0, bare, writing: advanced || slashCommands }" @contextmenu="openImageMenu">
    <ImageCopyMenu v-if="imageMenu" v-bind="imageMenu" @close="imageMenu = null">
      <form v-if="imageContextControls && imageControls && !readonly" class="note-image-menu" @submit.prevent="saveImageName">
        <header><b>图片操作</b><button type="button" aria-label="关闭图片操作" @click="imageMenu = null"><i class="ri-close-line"></i></button></header>
        <label class="image-name-label">图片名称<div class="image-name-field"><input v-model="imageNameInput" aria-label="图片名称" maxlength="120" placeholder="输入易读名称" @input="imageNameSaved = false" /><button type="submit" aria-label="保存图片名称" title="保存名称（Enter）"><i class="ri-check-line" aria-hidden="true"></i></button></div></label>
        <p v-if="imageNameError" class="image-name-error" role="alert">{{ imageNameError }}</p>
        <p v-else-if="imageNameSaved" class="image-name-saved" role="status">名称已更新，随小记保存</p>
        <button type="button" class="image-menu-row" @click="openSelectedImage(); imageMenu = null"><i class="ri-fullscreen-line"></i>全屏查看</button>
        <div class="image-menu-section">
          <div class="image-size-scope" role="group" aria-label="图片尺寸调整范围"><button type="button" :aria-pressed="!imageApplyAll" @click="imageApplyAll = false">当前图片</button><button type="button" :aria-pressed="imageApplyAll" @click="imageApplyAll = true">本篇全部</button></div>
          <div class="image-scale-options"><button v-for="percent in IMAGE_SCALES" :key="percent" type="button" :aria-pressed="selectedImageScale === percent" :class="{ active: selectedImageScale === percent }" @click="setImageScale(percent)">{{ percent }}%</button></div>
        </div>
        <div class="image-row-options"><button type="button" class="image-menu-row" @click="changeImageRow(false)"><i class="ri-corner-down-left-line"></i>独占一行</button><button type="button" class="image-menu-row" @click="changeImageRow(true)"><i class="ri-layout-column-line"></i>与上一张并排</button></div>
        <details class="image-menu-section"><summary>更多尺寸与布局</summary>
          <div class="note-image-pixels"><label>宽度 · px<input v-model="imageWidthInput" type="number" min="1" max="4000" placeholder="自动" aria-label="图片宽度（像素）" @input="selectedImageScale = null" @keydown.enter.prevent="applyImageDimensions" /></label><label>高度 · px<input v-model="imageHeightInput" type="number" min="1" max="4000" placeholder="自动" aria-label="图片高度（像素）" @input="selectedImageScale = null" @keydown.enter.prevent="applyImageDimensions" /></label></div>
          <button type="button" class="image-menu-apply" @click="applyImageDimensions">应用固定尺寸 <span aria-hidden="true">↵</span></button>
          <button type="button" class="image-menu-row" @click="chooseUniformHeight"><i class="ri-align-top"></i>统一本篇图片高度<span class="image-uniform-value">{{ imageHeightInput || '240' }} px</span></button>
          <button type="button" class="image-menu-row" @click="clearImageSize">恢复原始尺寸</button>
          <div v-if="imageSizeError" class="image-size-error" role="alert">{{ imageSizeError }}</div>
        </details>
      </form>
    </ImageCopyMenu>
    <input
      ref="imagePicker"
      class="image-picker"
      type="file"
      accept="image/*"
      multiple
      tabindex="-1"
      aria-hidden="true"
      @change="onImagePicked"
    />
    <input
      ref="filePicker"
      class="image-picker"
      type="file"
      multiple
      tabindex="-1"
      aria-hidden="true"
      @change="onFilePicked"
    />
    <Teleport :to="toolbarTarget || 'body'" :disabled="!toolbarTarget">
    <div v-if="advanced && !hideToolbar && !readonly && editor" ref="toolbarHost" class="editor-tools" :class="{ docked: toolbarTarget }">
      <button v-if="!toolbarTarget" type="button" class="toolbar-toggle" :aria-expanded="toolbarOpen" :title="toolbarOpen ? '收起编辑工具' : '展开编辑工具'" @mousedown.prevent @click="if (findOpen) closeSearch(false); toolbarOpen = !toolbarOpen">
        <i class="ri-equalizer-line" aria-hidden="true"></i>
        <span>编辑工具</span>
        <i :class="toolbarOpen ? 'ri-arrow-up-s-line' : 'ri-arrow-down-s-line'" aria-hidden="true"></i>
      </button>
    <div v-show="toolbarTarget || toolbarOpen" ref="toolbarEl" class="advanced-toolbar" :class="{ 'is-compact-wrap': toolbarCompactWrap }" role="toolbar" aria-label="文档格式工具栏" @mousedown="preserveToolbarSelection" @keydown="onToolbarKeydown">
      <div ref="toolbarCoreEl" class="toolbar-core">
        <button type="button" title="撤销" :disabled="!editor.can().undo()" @click="editor.chain().focus().undo().run()" aria-label="撤销"><i class="ri-arrow-go-back-line" aria-hidden="true"></i></button>
        <button type="button" title="重做" :disabled="!editor.can().redo()" @click="editor.chain().focus().redo().run()" aria-label="重做"><i class="ri-arrow-go-forward-line" aria-hidden="true"></i></button>
        <span class="tool-sep"></span>
        <WaoSelect
          class="toolbar-block-select"
          size="compact"
          preserve-focus
          menu-width="148px"
          aria-label="段落样式"
          :model-value="editor.isActive('heading', { level: 1 }) ? 'h1' : editor.isActive('heading', { level: 2 }) ? 'h2' : editor.isActive('heading', { level: 3 }) ? 'h3' : editor.isActive('heading', { level: 4 }) ? 'h4' : 'paragraph'"
          :options="blockTypeOptions"
          @change="setBlockType"
        />
        <button type="button" title="粗体" :class="{ active: editor.isActive('bold') }" :aria-pressed="editor.isActive('bold')" @click="editor.chain().focus().toggleBold().run()" aria-label="粗体"><i class="ri-bold" aria-hidden="true"></i></button>
        <button type="button" title="斜体" :class="{ active: editor.isActive('italic') }" :aria-pressed="editor.isActive('italic')" @click="editor.chain().focus().toggleItalic().run()" aria-label="斜体"><i class="ri-italic" aria-hidden="true"></i></button>
        <details class="tool-palette" @toggle="onToolPaletteToggle"><summary title="文字颜色" aria-label="文字颜色"><i class="ri-font-color" aria-hidden="true"></i></summary><div role="group" aria-label="6 色柔和文字"><button type="button" class="tool-swatch tool-swatch-text" :class="{ active: activeSelectionTextKey === null }" title="默认文字色" aria-label="默认文字色" :aria-pressed="activeSelectionTextKey === null" @click="editor.chain().focus().unsetColor().run(); closeToolPaletteFromEvent($event)">A</button><button v-for="item in COLOR_OPTIONS" :key="item.key" type="button" class="tool-swatch tool-swatch-text" :class="{ active: activeSelectionTextKey === item.key }" :style="{ color: `var(${item.token})` }" :title="`文字：${item.label}`" :aria-label="`文字颜色 ${item.label}`" :aria-pressed="activeSelectionTextKey === item.key" @click="editor.chain().focus().setColor(item.value).run(); closeToolPaletteFromEvent($event)">A</button></div></details>
        <details class="tool-palette" @toggle="onToolPaletteToggle"><summary title="高亮颜色" aria-label="高亮颜色"><i class="ri-mark-pen-line" aria-hidden="true"></i></summary><div role="group" aria-label="6 色柔和荧光高亮"><button type="button" class="tool-swatch tool-swatch-hl is-none" :class="{ active: activeSelectionHighlightKey === null }" title="清除高亮" aria-label="清除高亮" :aria-pressed="activeSelectionHighlightKey === null" @click="editor.chain().focus().unsetHighlight().run(); closeToolPaletteFromEvent($event)"><i class="ri-prohibited-2-line" aria-hidden="true"></i></button><button v-for="item in HIGHLIGHT_OPTIONS" :key="item.key" type="button" class="tool-swatch tool-swatch-hl" :class="{ active: activeSelectionHighlightKey === item.key }" :style="{ backgroundColor: `var(${item.token})` }" :title="`高亮：${item.label}`" :aria-label="`高亮颜色 ${item.label}`" :aria-pressed="activeSelectionHighlightKey === item.key" @click="editor.chain().focus().toggleHighlight({ color: item.value }).run(); closeToolPaletteFromEvent($event)"><span aria-hidden="true">A</span></button></div></details>
        <span v-if="visibleTrailingTools.length" class="tool-sep"></span>
      </div>
      <button v-for="item in visibleTrailingTools" :key="item.id" type="button" :title="item.title" :aria-label="item.ariaLabel" :class="{ active: item.active }" :aria-pressed="item.ariaPressed" :aria-expanded="item.ariaExpanded" :aria-controls="item.ariaControls" @mousedown="item.preventMouseDown ? $event.preventDefault() : undefined" @click="item.run()">
        <i :class="item.icon" aria-hidden="true"></i><span v-if="item.label">{{ item.label }}</span>
      </button>
      <div v-if="overflowTrailingTools.length" ref="toolbarOverflowEl" class="toolbar-overflow">
        <button type="button" class="toolbar-overflow-toggle" :class="{ active: toolbarOverflowOpen }" title="展开更多工具" aria-label="更多格式工具" :aria-expanded="toolbarOverflowOpen" @mousedown.prevent @click="toolbarOverflowOpen = !toolbarOverflowOpen">
          <i class="ri-arrow-right-double-line" aria-hidden="true"></i>
        </button>
        <div v-if="toolbarOverflowOpen" class="toolbar-overflow-panel" role="group" aria-label="收起的格式工具">
          <button v-for="item in overflowTrailingTools" :key="item.id" type="button" :title="item.title" :aria-label="item.ariaLabel" :class="{ active: item.active }" :aria-pressed="item.ariaPressed" :aria-expanded="item.ariaExpanded" :aria-controls="item.ariaControls" @mousedown="item.preventMouseDown ? $event.preventDefault() : undefined" @click="runOverflowTool(item)">
            <i :class="item.icon" aria-hidden="true"></i><span v-if="item.label">{{ item.label }}</span>
          </button>
        </div>
      </div>
      <template v-if="$slots['toolbar-options']"><span class="tool-sep"></span><slot name="toolbar-options" /></template>
    </div>
    </div>
    </Teleport>
    <div v-if="advanced && findOpen" class="find-anchor">
    <form ref="findPanel" class="find-panel" role="search" aria-label="文内查找" @submit.prevent="runFind()" @keydown="onFindKeydown">
      <div class="find-row">
        <div class="find-field"><i class="ri-search-line" aria-hidden="true"></i><input ref="findInput" v-model="findText" placeholder="查找正文" aria-label="查找内容" :maxlength="MAX_FIND_QUERY_LENGTH" autocomplete="off" spellcheck="false" /></div>
        <span class="find-status" role="status" aria-live="polite" :title="findMatches.length > MAX_SEARCH_HIGHLIGHTS ? '高亮显示当前位置附近的匹配，所有结果均可跳转和替换' : undefined">{{ findStatus }}</span>
        <button type="button" class="find-icon" title="区分大小写" aria-label="区分大小写" :aria-pressed="findCaseSensitive" @click="findCaseSensitive = !findCaseSensitive">Aa</button>
        <button type="button" class="find-icon" title="上一处（Shift+Enter）" aria-label="上一个匹配" :disabled="!findMatches.length" @click="runFind(-1)"><i class="ri-arrow-up-line" aria-hidden="true"></i></button>
        <button type="submit" class="find-icon" title="下一处（Enter）" aria-label="下一个匹配" :disabled="!findMatches.length"><i class="ri-arrow-down-line" aria-hidden="true"></i></button>
        <button type="button" class="find-icon" title="关闭（Esc）" aria-label="关闭查找替换" @click="closeSearch()"><i class="ri-close-line" aria-hidden="true"></i></button>
      </div>
      <div v-if="!readonly" class="find-row find-replace-row">
        <div class="find-field"><i class="ri-find-replace-line" aria-hidden="true"></i><input v-model="replaceText" placeholder="替换为" aria-label="替换内容" autocomplete="off" spellcheck="false" /></div>
        <WaoButton variant="ghost" :disabled="!findMatches.length" @click="replaceCurrent">替换</WaoButton>
        <WaoButton variant="ghost" :disabled="!findMatches.length || replaceAllUploadBlocked" :aria-describedby="replaceAllUploadBlocked ? replaceAllUploadHintId : undefined" :title="replaceAllUploadBlocked ? replaceAllUploadHint : undefined" @click="replaceAll">全部替换</WaoButton>
        <span v-if="replaceAllUploadBlocked" :id="replaceAllUploadHintId" class="find-notice" role="status">{{ replaceAllUploadHint }}</span>
        <span v-else-if="findNotice" class="find-notice" role="status">{{ findNotice }}</span>
      </div>
    </form>
    </div>
    <div v-if="peerMarks.length" class="peer-track" aria-hidden="true">
      <template v-for="m in peerMarks" :key="m.id">
        <span
          v-if="m.editing"
          class="peer-line"
          :style="{ top: m.top + 'px', background: m.color }"
        ></span>
        <span
          class="peer-av"
          :class="{ typing: m.editing }"
          :style="{ top: m.top + 'px', left: m.offset + 'px', background: m.color }"
          :title="`${m.name} ${m.editing ? '正在编辑这一行' : '在这一行'}`"
          >{{ m.initial }}</span
        >
      </template>
    </div>
    <div class="md-editor-wrap" :class="{ 'block-controls': advanced && !readonly }">
      <!-- BubbleMenu 会把自己的根节点移出原位置；保留 Vue 管理的外壳，
           避免保存时切换 readonly 后 v-if 在已脱离 DOM 的节点上插入占位符。 -->
      <div v-if="editor && !props.disableSelectionMenu && (advanced || linkControls || polishable || taskable || selectionImage) && !readonly" class="bubble-menu-anchor">
        <BubbleMenu
          :editor="editor"
          plugin-key="documentSelectionMenu"
          :style="{ zIndex: menuZIndex }"
          :append-to="selectionMenuParent"
          :should-show="shouldShowSelection"
          :options="selectionMenuOptions"
        >
          <div ref="selectionMenuEl" class="selection-menu" :class="{ 'link-actions': linkSelectionActive, 'is-narrow-wrap': selectionMenuNarrowWrap }" :style="{ maxWidth: selectionMenuMaxWidth }" role="toolbar" :aria-label="multipleCells(editor) ? '选中单元格操作' : '选中文字操作'" @keydown.esc="if (selectionSubmenu) { selectionSubmenu = null } else { hideSelectionMenu() }; editor.commands.focus()">
            <template v-if="advanced && selectedText && !linkSelectionActive">
            <button ref="selectionBlockTrigger" type="button" class="selection-block-trigger" title="切换段落或标题类型" aria-label="切换段落或标题类型" aria-haspopup="menu" :aria-expanded="selectionSubmenu === 'block'" @mousedown.prevent @click="toggleSelectionSubmenu('block')"><span>{{ activeSelectionBlockLabel }}</span><i class="ri-arrow-down-s-line" aria-hidden="true"></i></button>
            <span class="selection-divider" aria-hidden="true"></span>
            <button type="button" title="粗体" aria-label="粗体" :aria-pressed="editor.isActive('bold')" @mousedown.prevent @click="editor.chain().focus().toggleBold().run()"><i class="ri-bold" aria-hidden="true"></i></button>
            <button type="button" title="斜体" aria-label="斜体" :aria-pressed="editor.isActive('italic')" @mousedown.prevent @click="editor.chain().focus().toggleItalic().run()"><i class="ri-italic" aria-hidden="true"></i></button>
            <button type="button" title="下划线" aria-label="下划线" :aria-pressed="editor.isActive('underline')" @mousedown.prevent @click="editor.chain().focus().toggleUnderline().run()"><i class="ri-underline" aria-hidden="true"></i></button>
            <button type="button" title="删除线" aria-label="删除线" :aria-pressed="editor.isActive('strike')" @mousedown.prevent @click="editor.chain().focus().toggleStrike().run()"><i class="ri-strikethrough" aria-hidden="true"></i></button>
            <button type="button" title="行内代码" aria-label="行内代码" :aria-pressed="editor.isActive('code')" @mousedown.prevent @click="editor.chain().focus().toggleCode().run()"><i class="ri-code-line" aria-hidden="true"></i></button>
            <button ref="selectionColorTrigger" type="button" class="selection-color-trigger" title="文字颜色与荧光高亮" aria-label="文字颜色与荧光高亮" aria-haspopup="dialog" :aria-expanded="selectionSubmenu === 'color'" :aria-pressed="Boolean(activeSelectionTextKey || activeSelectionHighlightKey)" @mousedown.prevent @click="toggleSelectionSubmenu('color')"><span class="selection-color-glyph" :style="selectionColorPreviewStyle">A</span><i class="ri-arrow-down-s-line" aria-hidden="true"></i></button>
            <button type="button" title="清除格式" aria-label="清除格式"  @mousedown.prevent @click="clearFormatting"><i class="ri-format-clear" aria-hidden="true"></i></button>
            <span class="selection-divider" aria-hidden="true"></span>
            </template>
            <button v-if="selectedText && !linkSelectionActive && !composing" type="button" title="查词或翻译" aria-label="查词或翻译" @mousedown.prevent @click="lookupSelection"><i class="ri-translate-2" aria-hidden="true"></i></button>
            <button type="button" title="添加到待办" aria-label="添加到待办" v-if="selectionActionsEnabled && selectedText && !linkSelectionActive" class="selection-task" @mousedown.prevent @click="addSelectionTask"><i class="ri-checkbox-circle-line" aria-hidden="true"></i></button>
            <button type="button" title="润色选中文字" aria-label="润色选中文字" v-if="selectionActionsEnabled && selectedText && !linkSelectionActive" @mousedown.prevent @click="startPolish"><i class="ri-magic-line" aria-hidden="true"></i></button>
            <button type="button" class="selection-generate" title="根据选中文字生图" aria-label="生图" v-if="selectionImage && selectedText && !linkSelectionActive" @mousedown.prevent @click="startSelectionImage"><i class="ri-image-add-line" aria-hidden="true"></i><span>生图</span></button>
            <button v-if="selectionCanLink && linkSelectionActive" type="button" title="在新窗口打开链接" aria-label="在新窗口打开链接" @mousedown.prevent @click="openActiveLink"><i class="ri-external-link-line" aria-hidden="true"></i></button>
            <button v-if="selectionCanLink" type="button" :title="linkSelectionActive ? '编辑链接' : '添加链接'" :aria-label="linkSelectionActive ? '编辑链接' : '添加链接'" @mousedown.prevent @click="openLinkEditor"><i :class="linkSelectionActive ? 'ri-pencil-line' : 'ri-link'" aria-hidden="true"></i></button>
            <button v-if="selectionCanLink && linkSelectionActive" type="button" aria-label="复制链接" title="复制链接" @mousedown.prevent @click="copyText(editor.getAttributes('link').href)"><i class="ri-file-copy-line" /></button>
            <button v-if="selectionCanLink && linkSelectionActive" type="button" title="移除链接" aria-label="移除链接" @mousedown.prevent @click="removeActiveLink"><i class="ri-link-unlink-m" aria-hidden="true"></i></button>
            <template v-if="advanced && multipleCells(editor)">
              <span v-if="selectedText || linkSelectionActive" class="selection-divider" aria-hidden="true"></span>
              <button
                ref="selectionTableBgTrigger"
                type="button"
                class="selection-table-bg-trigger"
                title="单元格底纹"
                aria-label="单元格底纹"
                aria-haspopup="dialog"
                :aria-expanded="selectionSubmenu === 'tableBg'"
                :aria-pressed="Boolean(activeTableCellBg)"
                @mousedown.prevent
                @click="toggleSelectionSubmenu('tableBg')"
              >
                <span class="selection-table-bg-dot" :class="{ 'is-none': !activeTableCellBg }" :style="activeTableCellBgStyle">
                  <i v-if="!activeTableCellBg" class="ri-paint-fill" aria-hidden="true"></i>
                </span>
                <i class="ri-arrow-down-s-line" aria-hidden="true"></i>
              </button>
              <button
                v-for="alignItem in TABLE_CELL_ALIGN_OPTIONS"
                :key="alignItem.value"
                type="button"
                :title="alignItem.label"
                :aria-label="alignItem.label"
                :aria-pressed="activeTableCellAlign === alignItem.value"
                @mousedown.prevent
                @click="applyTableCellStyle({ align: alignItem.value })"
              >
                <i :class="alignItem.icon" aria-hidden="true"></i>
              </button>
              <span class="selection-divider" aria-hidden="true"></span>
              <button v-for="action in tableActions" :key="action.command" type="button" :title="action.label" :aria-label="action.label" :disabled="!editor.can()[action.command]()" @mousedown.prevent @click="runTableAction(action.command)"><i :class="action.icon" aria-hidden="true"></i></button>
            </template>

          </div>
        </BubbleMenu>
        <SelectionStylePanels
          ref="selectionStylePanels"
          :kind="selectionSubmenu"
          :anchor="selectionSubmenuAnchor"
          :boundary-el="shell"
          :z-index="menuZIndex + 2"
          :allow-h1="allowH1"
          :current-block-type="activeSelectionBlockType"
          :active-text-key="activeSelectionTextKey"
          :active-highlight-key="activeSelectionHighlightKey"
          :active-table-bg="activeTableCellBg"
          @close="selectionSubmenu = null"
          @select-block="applySelectionBlockType"
          @select-text-color="applySelectionTextColor"
          @select-highlight-color="applySelectionHighlightColor"
          @select-table-bg="applyTableCellStyle({ cellBg: $event })"
        />
      </div>
      <div v-if="editor && imageControls && !imageContextControls" class="bubble-menu-anchor">
        <BubbleMenu
          :editor="editor"
          plugin-key="documentImageMenu"
          :should-show="shouldShowImage"
          :options="{ placement: 'bottom', offset: 8 }"
        >
          <form class="image-size-toolbar" aria-label="调整图片大小" @submit.prevent="applyImageDimensions">
            <header class="image-toolbar-heading">
              <span><b>图片设置</b><small>选中图片时显示 · 点击图片外关闭</small></span>
              <button type="button" aria-label="关闭图片设置" title="关闭图片设置" @mousedown.prevent @click="closeImageToolbar"><i class="ri-close-line" aria-hidden="true"></i></button>
            </header>
            <div class="image-scale-options">
              <button
                v-for="percent in IMAGE_SCALES"
                :key="percent"
                type="button"
                :class="{ active: selectedImageScale === percent }"
                @click="setImageScale(percent)"
              >
                {{ percent }}%
              </button>
            </div>
            <div class="image-pixel-fields">
              <label>宽 <input v-model="imageWidthInput" type="number" min="1" max="4000" inputmode="numeric" aria-label="图片宽度（像素）" /></label>
              <span>×</span>
              <label>高 <input v-model="imageHeightInput" type="number" min="1" max="4000" inputmode="numeric" aria-label="图片高度（像素）" /></label>
              <button type="submit">应用</button>
            </div>
            <div class="image-description-fields">
              <label>替代文字<input v-model="imageAltInput" maxlength="300" placeholder="为无法查看图片的人说明内容" /></label>
              <label>图片标题<input v-model="imageTitleInput" maxlength="300" placeholder="可选" /></label>
              <button type="button" @click="applyImageDescription">应用说明</button>
            </div>
            <div class="image-align-actions">
              <span>对齐</span>
              <button type="button" @click="editor?.chain().focus().updateAttributes('image', { align: 'left' }).run()">左</button>
              <button type="button" @click="editor?.chain().focus().updateAttributes('image', { align: 'center' }).run()">中</button>
              <button type="button" @click="editor?.chain().focus().updateAttributes('image', { align: 'right' }).run()">右</button>
            </div>
            <div v-if="imageSizeError" class="image-size-error" role="alert">{{ imageSizeError }}</div>
            <div class="image-size-actions">
              <button type="button" :disabled="imageRotating" @click="rotateSelectedImage(false)">向左旋转 90°</button>
              <button type="button" :disabled="imageRotating" @click="rotateSelectedImage(true)">{{ imageRotating ? '正在旋转并上传…' : '向右旋转 90°' }}</button>
              <button type="button" @click="clearImageSize">原始大小</button>
              <button type="button" @click="openSelectedImage"><i class="ri-zoom-in-line"></i>查看原图</button>
            </div>
          </form>
        </BubbleMenu>
      </div>
      <EditorContent
        v-scroll-indicator="1000"
        :editor="editor"
        class="md-body"
        :data-lookup-reader="(readonly || !(advanced || linkControls || polishable || taskable || selectionImage)) && !findOpen && !composing ? '' : undefined"
        @contextmenu="openTableMenu"
        @mousedown.capture="preserveTableSelection"
        :style="{ minHeight: minHeight + 'px' }"
        @keydown.capture="onEditorKeydown"
        @compositionstart="composing = true"
        @compositionend="composing = false; editor && updateSlashMenu(editor)"
        @click="onEditorContentClick"
        @mouseover="onEditorContentMouseOver"
        @mousemove="onEditorContentMouseMove"
        @mouseleave="scheduleHideHoveredLink(); scheduleHideTableQuickInsert()"
        @scroll.passive="hideHoveredLinkNow(); hideTableQuickInsertNow()"
      />
      <DragHandle
        v-if="editor && advanced && !readonly"
        :editor="editor"
        :on-node-change="onBlockNodeChange"
        :on-element-drag-start="onBlockDragStart"
        :on-element-drag-end="onBlockDragEnd"
        class="block-drag-handle"
        :data-heading-level="blockHeadingLevel || undefined"
      >
        <span v-if="blockHeadingLevel" class="block-heading-badge" aria-hidden="true">H{{ blockHeadingLevel }}</span>
        <button type="button" aria-label="在此块后插入内容" title="插入内容" @mousedown.prevent @click.stop="insertAtBlock"><i class="ri-add-line" aria-hidden="true"></i></button>
        <span
          ref="blockGripEl"
          class="block-grip"
          role="button"
          tabindex="0"
          aria-label="块操作菜单"
          aria-haspopup="menu"
          :aria-expanded="blockMenuOpen"
          title="单击打开块操作菜单，拖动调整段落顺序"
          @pointerdown="onBlockGripPointerDown"
          @pointerup="onBlockGripPointerUp"
          @click="onBlockGripClick"
          @keydown.enter.prevent.stop="openBlockMenu"
          @keydown.space.prevent.stop="openBlockMenu"
        ><i class="ri-draggable" aria-hidden="true"></i></span>
      </DragHandle>
      <BlockActionMenu
        v-if="blockMenuOpen && blockGripEl && blockMenuState && !readonly"
        :anchor="blockGripEl"
        :state="blockMenuState"
        :allow-h1="allowH1"
        :compact="compact"
        :z-index="menuZIndex + 2"
        @close="closeBlockMenu(false)"
        @convert="onBlockMenuConvert"
        @duplicate="onBlockMenuDuplicate"
        @move="onBlockMenuMove"
        @delete="onBlockMenuDelete"
      />
      <div
        v-if="smartPasteVisible && !readonly"
        class="smart-paste-toast"
        role="status"
        aria-live="polite"
        @mouseenter="pauseSmartPasteTimer"
        @mouseleave="resumeSmartPasteTimer"
        @focusin="pauseSmartPasteTimer"
        @focusout="resumeSmartPasteTimer"
      >
        <span>已按 Markdown 排版</span>
        <span class="smart-paste-dot" aria-hidden="true">·</span>
        <button type="button" class="smart-paste-revert" @mousedown.prevent @click="revertSmartPaste">改回纯文本</button>
      </div>
      <Teleport to="body">
        <div
          v-if="hoveredLink && !readonly && !linkDialog"
          class="link-hover-toolbar"
          role="toolbar"
          aria-label="链接操作"
          :style="{ left: `${hoveredLink.x}px`, top: `${hoveredLink.y}px`, zIndex: menuZIndex + 1 }"
          @mouseenter="cancelHideHoveredLink"
          @mouseleave="scheduleHideHoveredLink"
          @mousedown.prevent
        >
          <button type="button" title="在浏览器打开链接" aria-label="在浏览器打开链接" @click="openHoveredLink"><i class="ri-external-link-line" aria-hidden="true"></i></button>
          <button type="button" title="编辑链接" aria-label="编辑链接" @click="editHoveredLink"><i class="ri-pencil-line" aria-hidden="true"></i></button>
          <button type="button" :title="hoveredLink.copied ? '已复制链接' : '复制链接'" aria-label="复制链接" @click="copyHoveredLink"><i :class="hoveredLink.copied ? 'ri-check-line' : 'ri-file-copy-line'" aria-hidden="true"></i></button>
          <span class="link-hover-sep" aria-hidden="true"></span>
          <button type="button" title="取消链接" aria-label="取消链接" @click="unlinkHoveredLink"><i class="ri-link-unlink-m" aria-hidden="true"></i></button>
        </div>
      </Teleport>
      <Teleport to="body">
        <template v-if="tableQuickInsert && !readonly && !tableMenu">
          <div
            class="table-quick-line"
            aria-hidden="true"
            :style="{
              left: `${tableQuickInsert.lineLeft}px`,
              top: `${tableQuickInsert.lineTop}px`,
              width: `${tableQuickInsert.lineWidth}px`,
              height: `${tableQuickInsert.lineHeight}px`,
              zIndex: menuZIndex,
            }"
          />
          <button
            type="button"
            class="table-quick-add"
            :aria-label="tableQuickInsert.axis === 'col' ? '在此插入一列' : '在此插入一行'"
            :title="tableQuickInsert.axis === 'col' ? '在此插入一列' : '在此插入一行'"
            :style="{
              left: `${tableQuickInsert.btnLeft}px`,
              top: `${tableQuickInsert.btnTop}px`,
              zIndex: menuZIndex + 1,
            }"
            @mouseenter="cancelHideTableQuickInsert"
            @mouseleave="scheduleHideTableQuickInsert"
            @mousedown.prevent
            @click="runTableQuickInsert"
          >
            <i class="ri-add-line" aria-hidden="true"></i>
          </button>
        </template>
      </Teleport>
      <Teleport to="body">
      <div v-if="slashOpen && !readonly" ref="slashMenuEl" class="slash-menu" :class="{ 'is-compact': compact }" :style="{ ...slashPosition, zIndex: menuZIndex }" @keydown="onSlashKeydown">
        <div v-if="!slashFromInput" class="slash-search"><i class="ri-search-line" aria-hidden="true"></i><input ref="slashSearchInput" v-model="slashQuery" aria-label="搜索内容块" placeholder="搜索内容块…" role="combobox" aria-autocomplete="list" aria-expanded="true" :aria-controls="slashMenuId" :aria-activedescendant="filteredSlashActions[slashIndex] ? `${slashMenuId}-${filteredSlashActions[slashIndex]!.id}` : undefined" @input="slashIndex = 0" /></div>
        <div v-else class="slash-heading">插入内容<span>{{ filteredSlashActions.length }} 项</span></div>
        <div class="slash-options-wrap" :class="{ 'has-more-below': slashCanScrollDown }">
          <div :id="slashMenuId" ref="slashOptionsEl" class="slash-options" role="listbox" aria-label="插入内容块" @scroll.passive="syncSlashScrollCue">
            <button v-for="(action, index) in filteredSlashActions" :id="`${slashMenuId}-${action.id}`" :key="action.id" type="button" class="slash-option" :class="{ active: slashIndex === index }" role="option" :aria-selected="slashIndex === index" tabindex="-1" @mousedown.prevent @mousemove="slashIndex = index" @click="chooseSlash(action)">
              <i :class="action.icon" aria-hidden="true"></i><span class="slash-copy"><b>{{ action.label }}</b><small>{{ action.hint }}</small></span><kbd v-if="action.shortcut" class="slash-shortcut">{{ action.shortcut }}</kbd>
            </button>
          </div>
        </div>
        <div v-if="!filteredSlashActions.length" class="slash-empty">没有匹配的内容块</div>
        <div class="slash-footer" aria-hidden="true"><span>↑↓ 选择</span><span>Enter 插入</span><span>Esc 关闭</span></div>
      </div>
      </Teleport>
      <WikiLinkPopover
        :open="wikiLinkOpen && !readonly"
        :query="wikiLinkQuery"
        :candidates="wikiLinkCandidates"
        :active-index="wikiLinkIndex"
        :position="wikiLinkPosition"
        :z-index="menuZIndex"
        @hover="wikiLinkIndex = $event"
        @select="chooseWikiLink"
        @close="closeWikiLinkMenu"
      />
      <div v-if="pendingFileUploads.length" class="upload-queue" aria-live="polite">
        <div v-for="upload in pendingFileUploads" :key="upload.id" :class="upload.state">
          <i :class="upload.state === 'uploading' ? 'ri-loader-4-line spin' : 'ri-error-warning-line'"></i>
          <span><b>{{ upload.file.name }}</b><small>{{ upload.state === 'uploading' ? '正在上传，正文可继续编辑' : upload.state === 'queued' ? '等待上传' : '上传失败，本地文件尚未插入' }}</small></span>
          <button v-if="upload.state === 'failed'" type="button" @click="retryFileUpload(upload.id)">重试</button>
          <button v-if="upload.state === 'failed'" type="button" @click="removeFileUpload(upload.id)">移除</button>
        </div>
      </div>
      <div v-if="!readonly && !articleImageKey && !hideImageButton" class="image-actions">
        <button type="button" class="image-upload" title="从图册选择图片"
          aria-label="从图册选择图片" @mousedown.prevent @click="chooseImage">
          <i class="ri-image-add-line"></i><span>图片</span>
        </button>
      </div>
    </div>
    <div v-if="articleImageKey && (!hideCharacterCount || articleImageGeneration || articleImageUpload || $slots['footer-tags'])" class="article-footer" aria-label="文章编辑操作">
      <div class="article-footer-left">
        <div v-if="!readonly" class="article-image-actions">
          <ArticleImageAction v-if="articleImageGeneration" :scope-key="articleImageKey"
            :get-text="articleText" :insert-image="insertArticleImageAtStart" :get-current-image="currentArticleImage"
            :note-ai-origin="noteAiOrigin" :get-source-content="noteSourceContent" :confirm-cover="confirmGeneratedCover" :get-image-result="articleImageResult" :generate-title="noteTitleOnImage" @ai-applied="emit('ai-applied', $event)" @generated-title="emit('generated-title', $event)" />
          <button v-if="articleImageUpload" type="button" class="image-upload" title="从图册选择图片"
            aria-label="从图册选择图片" @mousedown.prevent @click="chooseImage">
            <i class="ri-image-add-line"></i><span>图片</span>
          </button>
        </div>
        <slot name="footer-tags" />
      </div>
      <div v-if="!hideCharacterCount" class="character-count article-count" title="正文字符数（含标点，不含空白、格式标记及图片附件地址）" aria-label="当前正文字数">
        <template v-if="selectedCharacterCount">已选中 {{ selectedCharacterCount.toLocaleString('zh-CN') }} 字 · 全文 </template>{{ characterCount.toLocaleString('zh-CN') }} 字
      </div>
    </div>
    <SelectionImageAction v-if="selectionImage && articleImageKey && !readonly" ref="selectionImageAction" :scope-key="articleImageKey" :insert-image="insertSelectionImage" />
    <NoteMediaCopyDialog v-if="mediaCopyContent" :content="mediaCopyContent" :initial-text-copied="mediaTextCopied" @close="mediaCopyContent = null" />
    <Teleport v-if="!articleImageKey && !hideCharacterCount" :to="toolbarTarget || 'body'" :disabled="!toolbarTarget">
      <div class="character-count" :class="{ docked: toolbarTarget }" title="正文字符数（含标点，不含空白、格式标记及图片附件地址）" aria-label="当前正文字数">
        <template v-if="selectedCharacterCount">已选中 {{ selectedCharacterCount.toLocaleString('zh-CN') }} 字 · 全文 </template>{{ characterCount.toLocaleString('zh-CN') }} 字
      </div>
    </Teleport>
    <MaterialPicker v-if="materialPickerOpen" @close="materialPickerOpen = false" @pick="insertMaterial" />
    <SettingsDialogShell v-if="drawingsOpen" title="插入画板" width="500px" height="auto" icon="ri-shape-line" :close-disabled="drawingsBusy" @close="drawingsOpen = false">
      <div class="drawing-picker">
        <div class="drawing-search">
          <i class="ri-search-line" aria-hidden="true"></i>
          <input v-model="drawingSearch" type="search" aria-label="搜索画板" placeholder="搜索画板" :disabled="drawingsLoading || drawingsBusy" />
        </div>
        <div v-if="drawingsLoading" class="drawing-state" aria-busy="true"></div>
        <div v-else-if="drawingsError" class="drawing-state error" role="alert">{{ drawingsError }} <button type="button" @click="loadDrawings">重试</button></div>
        <template v-else>
          <div class="drawing-list-heading">{{ drawingSearch.trim() ? '搜索结果' : '最近编辑' }}</div>
          <div v-if="visibleDrawings.length" class="drawing-list">
            <button v-for="item in visibleDrawings" :key="item.id" type="button" :title="item.title" :disabled="drawingsBusy" @click="insertDrawing(item)">
              <i class="ri-shape-line" aria-hidden="true"></i><span>{{ item.title }}</span>
            </button>
          </div>
          <p v-else class="drawing-state">{{ drawingSearch.trim() ? '没有匹配的画板' : '还没有画板，可以直接新建一个。' }}</p>
        </template>
      </div>
      <template #footer>
        <div class="drawing-actions">
          <span v-if="drawingActionError" class="drawing-action-error" role="alert">{{ drawingActionError }}</span>
          <WaoButton variant="primary" :loading="drawingCreating" :disabled="drawingsLoading || drawingsBusy" @click="createAndInsertDrawing"><i v-if="!drawingCreating" class="ri-add-line" aria-hidden="true"></i>新建并插入</WaoButton>
        </div>
      </template>
    </SettingsDialogShell>
    <div v-if="helpOpen" class="link-dialog-mask" @click.self="helpOpen = false">
      <section class="link-dialog shortcut-dialog" role="dialog" aria-modal="true" aria-labelledby="shortcut-dialog-title">
        <header><div><small>文档快捷键</small><h2 id="shortcut-dialog-title">更快地编辑内容</h2></div><button type="button" aria-label="关闭快捷键帮助" @click="helpOpen = false"><i class="ri-close-line"></i></button></header>
        <div class="shortcut-grid">
          <span><b>Ctrl/⌘ + B</b><small>粗体</small></span><span><b>Ctrl/⌘ + I</b><small>斜体</small></span>
          <span><b>Ctrl/⌘ + U</b><small>下划线</small></span><span><b>Ctrl/⌘ + K</b><small>添加或编辑链接</small></span>
          <span><b>Ctrl/⌘ + Z</b><small>撤销</small></span><span><b>Ctrl/⌘ + Shift + Z</b><small>重做</small></span>
          <span><b>Ctrl/⌘ + F</b><small>查找与替换</small></span><span><b>/</b><small>插入内容块</small></span>
          <span><b>Option/Alt + ↑ / ↓</b><small>上移 / 下移当前块或列表项</small></span><span><b>Ctrl/⌘ + Shift + D</b><small>复制当前块</small></span>
          <span><b>Tab / Shift + Tab</b><small>当前行或所选行缩进 / 减少缩进；列表调整层级，图片调整位置</small></span><span><b>Ctrl/⌘ + /</b><small>打开本帮助</small></span>
        </div>
      </section>
    </div>
    <div
      v-if="previewImage"
      ref="imageLightbox"
      class="image-lightbox"
      role="dialog"
      aria-modal="true"
      :aria-label="previewImage.alt || '图片预览'"
      @click.self="previewImage = null"
      @keydown.esc.stop.prevent="previewImage = null"
      @keydown="galleryKeys"
    >
      <button
        type="button"
        class="image-lightbox-close"
        aria-label="关闭图片预览"
        @click="previewImage = null"
      >
        <i class="ri-close-line"></i>
      </button>
      <img
        ref="previewPhoto"
        :src="previewImage.src"
        :alt="previewImage.alt"
        :data-rotation="previewRotation"
        :style="previewImageStyle"
        @load="syncPreviewRotationFit"
      />
      <NoteImageNavigator
        :images="galleryImages"
        :index="galleryIndex"
        rotatable
        :rotation="previewRotation"
        @change="changeGallery"
        @rotate="rotatePreview"
        @reset-rotation="resetPreviewRotation"
      />
    </div>
    <div v-if="linkDialog" class="link-editor-popover" :style="{ left: `${linkDialog.x}px`, top: `${linkDialog.y}px`, zIndex: menuZIndex + 1 }" @keydown.esc.stop.prevent="linkDialog = null; editor?.commands.focus()">
      <form v-dialog-focus class="link-dialog" role="dialog" aria-labelledby="link-dialog-title" @submit.prevent="saveLink">
        <header>
          <div>
            <small>文档超链接</small>
            <h2 id="link-dialog-title">编辑链接</h2>
          </div>
          <button type="button" aria-label="关闭链接编辑" @click="linkDialog = null"><i class="ri-close-line"></i></button>
        </header>
        <label>显示名称<input v-model="linkDialog.name" maxlength="500" autofocus /></label>
        <label>URL<input v-model="linkDialog.url" maxlength="2048" inputmode="url" placeholder="https://example.com/page" /></label>
        <div v-if="linkDialog.error" class="link-dialog-error" role="alert">{{ linkDialog.error }}</div>
        <footer>
          <button v-if="linkSelectionActive" type="button" class="link-remove" @click="removeActiveLink">移除链接</button>
          <button type="button" class="link-cancel" @click="linkDialog = null">取消</button>
          <button type="submit" class="link-save">保存链接</button>
        </footer>
      </form>
    </div>
    <button v-if="polishDialog && polishMinimized" type="button" class="polish-resume" @click="polishMinimized = false" role="status">
      {{ polishDialog.loading ? '润色正在后台处理 · 查看进度' : polishDialog.error ? '润色遇到问题 · 查看并重试' : '润色已完成 · 查看结果' }}
    </button>
    <div v-if="polishDialog && !polishMinimized" class="polish-mask" @click.self="dismissPolish">
      <section class="polish-dialog" role="dialog" aria-modal="true" aria-labelledby="polish-title">
        <header>
          <div>
            <small>AI 文档助手</small>
            <h2 id="polish-title">对照后再决定是否替换</h2>
          </div>
          <button
            type="button"
            class="polish-close"
            :aria-label="polishDialog.loading ? '收起并继续后台润色' : '关闭并保留原文'"
            @click="dismissPolish"
          >
            <i class="ri-close-line"></i>
          </button>
        </header>

        <div class="polish-compare">
          <article>
            <div class="polish-card-title"><span>原文</span><em>当前文档保持不变</em></div>
            <pre>{{ polishDialog.original }}</pre>
          </article>
          <article>
            <div class="polish-card-title"><span>润色结果</span><em>{{ polishDialog.loading && polishPreview ? '正在生成，完成后可替换' : '确认后才会写入' }}</em></div>
            <pre v-if="polishDialog.loading && polishPreview">{{ polishPreview }}<span class="streaming-indicator"> ▍</span></pre>
            <div v-if="polishDialog.loading && !polishPreview" class="polish-state">
              <PolishProgress :message="polishDialog.progress" :started-at="polishDialog.startedAt" />
            </div>
            <pre v-else-if="!polishDialog.loading && polishDialog.polished">{{ polishDialog.polished }}</pre>
            <div v-else-if="!polishDialog.loading" class="polish-state">
              <i class="ri-quill-pen-line"></i><span>暂时没有候选内容</span>
            </div>
          </article>
        </div>

        <div v-if="polishDialog.error" class="polish-error" role="alert">
          <i class="ri-error-warning-line"></i><span>{{ polishDialog.error }}</span>
          <button
            v-if="polishDialog.original.length <= 4000"
            type="button"
            :disabled="polishDialog.loading || polishDialog.applying"
            @click="polishDialog.applyError ? applyPolish() : retryPolish()"
          >
            {{ polishDialog.applyError ? '重试替换' : '重试' }}
          </button>
        </div>

        <footer>
          <button type="button" class="polish-keep" @click="dismissPolish">{{ polishDialog.loading ? '收起，继续做其他事' : '保留原文' }}</button>
          <button
            type="button"
            class="polish-retry"
            :disabled="polishDialog.loading || polishDialog.applying"
            @click="retryPolish"
          >
            <i class="ri-refresh-line"></i>重新润色
          </button>
          <button
            type="button"
            class="polish-apply"
            :disabled="polishDialog.loading || polishDialog.applying || !polishDialog.polished || (!!polishDialog.error && !polishDialog.applyError)"
            @click="applyPolish"
          >
            <i class="ri-check-line"></i>{{ polishDialog.applying ? '正在替换…' : polishDialog.applyError ? '重试替换' : '替换选区' }}
          </button>
        </footer>
      </section>
    </div>
  <Teleport to="body">
    <div v-if="tableMenu && editor && !readonly" ref="tableMenuEl" class="table-context-menu" role="menu" aria-label="表格操作" :style="{ left: `${tableMenu.x}px`, top: `${tableMenu.y}px`, visibility: tableMenu.ready ? 'visible' : 'hidden', zIndex: menuZIndex }" @keydown="onTableMenuKeydown" @contextmenu.prevent>
      <div class="table-menu-style-section">
        <div class="table-menu-section-label">单元格底纹</div>
        <div class="table-menu-swatch-grid" role="group" aria-label="单元格底纹">
          <button
            v-for="item in TABLE_CELL_BG_OPTIONS"
            :key="item.key ?? 'none'"
            type="button"
            class="table-menu-swatch"
            :class="{ active: activeTableCellBg === item.key, 'is-none': item.key === null }"
            :title="item.label"
            :aria-label="`单元格底纹：${item.label}`"
            :aria-pressed="activeTableCellBg === item.key"
            :style="item.token ? { backgroundColor: `var(${item.token})` } : undefined"
            @mousedown.prevent
            @click="applyTableCellStyle({ cellBg: item.key }, true)"
          >
            <i v-if="item.key === null" class="ri-prohibited-2-line" aria-hidden="true"></i>
            <span v-else aria-hidden="true">A</span>
          </button>
        </div>
        <div class="table-menu-section-label">对齐方式</div>
        <div class="table-menu-align-row" role="group" aria-label="单元格对齐">
          <button
            v-for="alignItem in TABLE_CELL_ALIGN_OPTIONS"
            :key="alignItem.value"
            type="button"
            class="table-menu-align-btn"
            :class="{ active: activeTableCellAlign === alignItem.value }"
            :title="alignItem.label"
            :aria-label="alignItem.label"
            :aria-pressed="activeTableCellAlign === alignItem.value"
            @mousedown.prevent
            @click="applyTableCellStyle({ align: alignItem.value }, true)"
          >
            <i :class="alignItem.icon" aria-hidden="true"></i>
            <span>{{ alignItem.shortLabel }}</span>
          </button>
        </div>
      </div>
      <div class="table-menu-divider" aria-hidden="true"></div>
      <button v-for="action in tableActions" :key="action.command" type="button" role="menuitem" class="table-menu-action" :class="{ danger: action.danger }" :disabled="!editor.can()[action.command]()" @mousedown.prevent @click="runTableAction(action.command)"><i :class="action.icon" aria-hidden="true"></i>{{ action.label }}</button>
    </div>
  </Teleport>
  </div>
</template>

<style scoped>
.md-body :deep(.reading-image-node) { display: inline-block; max-width: 100%; margin: 6px 8px 6px 0; vertical-align: middle; }
.md-body :deep(.reading-image-reference) { display: inline-flex; align-items: center; gap: 5px; max-width: 100%; padding: 5px 9px; border: 1px solid var(--wao-line-control); border-radius: 8px; color: var(--wao-primary-text); background: var(--wao-primary-soft); font: inherit; font-size: 12px; line-height: 1.6; cursor: pointer; }
.md-body :deep(.reading-image-reference[hidden]) { display: none; }
.md-body :deep(.reading-image-reference:hover), .md-body :deep(.reading-image-reference[aria-current='true']) { border-color: var(--wao-primary); }
.md-body :deep(.reading-image-number), .md-body :deep(.reading-image-reference i) { flex: none; }
.md-body :deep(.reading-image-caption) { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.md-body :deep(.reading-image-reference:focus-visible) { outline: 2px solid var(--wao-primary); outline-offset: -2px; }
.md-body :deep(.note-image-node) { display: inline-block; position: relative; vertical-align: top; box-sizing: border-box; max-width: 100%; margin: var(--wao-space-1) 0; border-radius: var(--wao-radius-control); line-height: 0; }
.md-body :deep(.note-image-node.image-aligned) { display: block; }
.md-body :deep(.note-image-node img) { border-radius: var(--wao-radius-control); cursor: default; }
.md-body :deep(.note-image-node.ProseMirror-selectednode) { outline: 2px solid var(--wao-primary); outline-offset: 0; }
.md-body :deep(.note-image-uploading) { display: block; width: fit-content; max-width: 100%; }
.md-body :deep(.note-image-upload-preview) { display: block; max-width: 100%; height: auto; opacity: 0.92; }
.md-body :deep(.note-image-upload-placeholder) { display: inline-flex; align-items: center; min-width: 180px; min-height: 76px; padding: var(--wao-space-2); border: 1px dashed var(--wao-line-control); border-radius: var(--wao-radius-control); background: var(--wao-bg-sub); color: var(--wao-text-3); font-size: var(--wao-font-caption); line-height: 1.4; }
.md-body :deep(.note-image-upload-badge) { position: absolute; right: 10px; bottom: 10px; z-index: 4; display: inline-flex; align-items: center; gap: 6px; padding: 5px 10px; border-radius: var(--wao-radius-control); background: var(--wao-media-overlay-bg); color: var(--wao-media-overlay-fg); font: 400 var(--wao-font-caption) / 1.3 var(--wao-font); white-space: nowrap; }
.md-body :deep(.note-image-upload-badge[hidden]) { display: none; }
.md-body :deep(.note-image-upload-badge.failed) { background: var(--wao-media-overlay-danger-bg); }
.md-body :deep(.note-image-upload-badge i) { font-size: var(--wao-font-body); flex: none; }
.md-body :deep(.upload-badge-action) { border: 0; padding: 2px 6px; border-radius: var(--wao-radius-checkbox); background: color-mix(in srgb, var(--wao-media-overlay-fg) 18%, transparent); color: var(--wao-media-overlay-fg); font: 500 var(--wao-font-caption) / 1.2 var(--wao-font); cursor: pointer; }
.md-body :deep(.upload-badge-action:hover) { background: color-mix(in srgb, var(--wao-media-overlay-fg) 30%, transparent); }
.md-body :deep(.upload-badge-action:focus-visible) { outline: 2px solid var(--wao-media-overlay-fg); outline-offset: 1px; }
.md-body :deep(.image-resize-controls) { display: none; }
.md-body :deep(.image-inline-toolbar) { box-sizing: border-box; display: none; position: absolute; left: 0; bottom: calc(100% + 6px); top: auto; z-index: 8; width: max-content; max-width: min(460px, calc(100vw - 48px)); align-items: center; gap: 2px; padding: 2px 4px; border: 1px solid var(--wao-line); border-radius: var(--wao-radius-control); background: var(--wao-bg-card); color: var(--wao-text); box-shadow: var(--wao-shadow-pop); font: 400 var(--wao-font-caption) / 1.3 var(--wao-font); }
.md-body :deep(.image-inline-toolbar::before) { content: ''; position: absolute; left: 0; right: 0; top: 100%; height: 10px; }
.md-body :deep(.image-inline-toolbar.toolbar-below) { top: calc(100% + 6px); bottom: auto; }
.md-body :deep(.image-inline-toolbar.toolbar-below::before) { top: auto; bottom: 100%; }
.md-body :deep(.ProseMirror-selectednode .image-inline-toolbar:not([hidden])),
.md-body :deep(.note-image-node:hover .image-inline-toolbar:not([hidden])),
.md-body :deep(.note-image-node:focus-within .image-inline-toolbar:not([hidden])) { display: inline-flex; }
.md-body :deep(.image-resizing .image-inline-toolbar) { display: none; }
.md-body :deep(.image-toolbar-btn) { display: inline-flex; align-items: center; justify-content: center; gap: 4px; min-width: 26px; height: 26px; padding: 0 5px; margin: 0; border: 0; border-radius: var(--wao-radius-checkbox); background: transparent; color: var(--wao-text); font: inherit; font-weight: 400; cursor: pointer; list-style: none; white-space: nowrap; transition: background .12s, color .12s; }
.md-body :deep(.image-toolbar-btn::-webkit-details-marker) { display: none; }
.md-body :deep(.image-toolbar-btn i) { font-size: var(--wao-font-body); line-height: 1; }
.md-body :deep(.image-toolbar-btn .image-toolbar-caret) { font-size: var(--wao-font-caption); color: var(--wao-text-3); margin-left: -2px; }
.md-body :deep(.image-toolbar-btn.image-toolbar-labeled) { padding: 0 6px; }
.md-body :deep(.image-toolbar-btn.image-toolbar-dropdown-trigger) { gap: 2px; padding: 0 5px; }
.md-body :deep(.image-toolbar-ratio) { font-family: var(--wao-font-mono); font-size: var(--wao-font-caption); font-weight: 600; line-height: 1; }
.md-body :deep(.image-toolbar-btn:hover) { background: var(--wao-bg-hover); color: var(--wao-text); }
.md-body :deep(.image-toolbar-btn.active) { background: var(--wao-primary-soft); color: var(--wao-primary-text); }
.md-body :deep(.image-toolbar-btn:focus-visible), .md-body :deep(.image-inline-toolbar select:focus-visible) { outline: 2px solid var(--wao-primary); outline-offset: 1px; }
.md-body :deep(.image-toolbar-sep) { width: 1px; height: 14px; margin: 0 3px; background: var(--wao-line); flex: none; }
.md-body :deep(.image-toolbar-dropdown) { position: relative; display: inline-flex; align-items: center; margin: 0; padding: 0; border: 0; border-radius: 0; }
.md-body :deep(.image-toolbar-popover) { display: none; position: absolute; left: 50%; top: calc(100% + 6px); transform: translateX(-50%); z-index: 9; padding: 6px; border: 1px solid var(--wao-line); border-radius: var(--wao-radius-control); background: var(--wao-bg-card); box-shadow: var(--wao-shadow-pop); white-space: nowrap; }
.md-body :deep(.image-toolbar-dropdown[open] .image-toolbar-popover) { display: flex; }
.md-body :deep(.image-align-popover) { flex-direction: column; gap: 2px; min-width: 104px; padding: 4px; }
.md-body :deep(.image-popover-item) { justify-content: flex-start; width: 100%; padding: 0 8px; gap: 6px; }
.md-body :deep(.image-border-fields) { align-items: center; gap: 8px; padding: 8px 10px; }
.md-body :deep(.image-border-fields label) { display: inline-flex; align-items: center; gap: 4px; color: var(--wao-text-3); font-size: var(--wao-font-caption); }
.md-body :deep(.image-border-fields select) { height: 28px; padding: 0 6px; border: 1px solid var(--wao-line-control); border-radius: var(--wao-radius-checkbox); background: var(--wao-bg-sub); color: var(--wao-text); font: inherit; cursor: pointer; }
@media (pointer: coarse) {
  .md-body :deep(.image-toolbar-btn) { min-width: 44px; height: 44px; }
  .md-body :deep(.image-border-fields select) { min-height: 44px; }
  .md-body :deep(.upload-badge-action) { min-height: 36px; padding: 4px 10px; }
}
.md-body :deep(.ProseMirror-selectednode .image-resize-controls:not([hidden])) { display: contents; }
.md-body :deep(.image-resize-handle) { position: absolute; width: 18px; height: 18px; padding: 0; border: 0; background: transparent; touch-action: none; z-index: 3; }
.md-body :deep(.image-resize-handle::after) { content: ''; position: absolute; inset: 50% auto auto 50%; width: 9px; height: 9px; transform: translate(-50%, -50%); border: 1.5px solid var(--wao-bg-card); border-radius: 50%; background: var(--wao-primary); transition: opacity .12s, transform .12s; }
.md-body :deep(.image-resize-handle:focus-visible) { outline: 2px solid var(--wao-primary); outline-offset: 1px; }
.md-body :deep(.image-resize-handle:hover::after),
.md-body :deep(.image-resize-handle:active::after) { transform: translate(-50%, -50%) scale(1.18); }
.md-body :deep(.image-resize-n) { top: -9px; left: calc(50% - 9px); cursor: ns-resize; }
.md-body :deep(.image-resize-s) { bottom: -9px; left: calc(50% - 9px); cursor: ns-resize; }
.md-body :deep(.image-resize-e) { right: -9px; top: calc(50% - 9px); cursor: ew-resize; }
.md-body :deep(.image-resize-w) { left: -9px; top: calc(50% - 9px); cursor: ew-resize; }
.md-body :deep(.image-resize-ne) { top: -9px; right: -9px; cursor: nesw-resize; }
.md-body :deep(.image-resize-nw) { top: -9px; left: -9px; cursor: nwse-resize; }
.md-body :deep(.image-resize-se) { bottom: -9px; right: -9px; cursor: nwse-resize; }
.md-body :deep(.image-resize-sw) { bottom: -9px; left: -9px; cursor: nesw-resize; }
@media (pointer: fine) {
  /* 边手柄保持完整拖拽热区，静止时隐藏视觉圆点以贴合语雀四角蓝点样式，悬停或聚焦时浮现细条。 */
  .md-body :deep(.image-resize-n), .md-body :deep(.image-resize-s) {
    left: 50%; transform: translateX(-50%); width: max(20px, 100% - 24px); height: 12px;
  }
  .md-body :deep(.image-resize-e), .md-body :deep(.image-resize-w) {
    top: 50%; transform: translateY(-50%); height: max(20px, 100% - 24px); width: 12px;
  }
  .md-body :deep(.image-resize-n) { top: -6px; }
  .md-body :deep(.image-resize-s) { bottom: -6px; }
  .md-body :deep(.image-resize-e) { right: -6px; }
  .md-body :deep(.image-resize-w) { left: -6px; }
  .md-body :deep(.image-resize-n::after), .md-body :deep(.image-resize-s::after) {
    width: 24px; height: 4px; border-radius: var(--wao-radius-pill); opacity: 0;
  }
  .md-body :deep(.image-resize-e::after), .md-body :deep(.image-resize-w::after) {
    width: 4px; height: 24px; border-radius: var(--wao-radius-pill); opacity: 0;
  }
  .md-body :deep(.image-resize-n:hover::after), .md-body :deep(.image-resize-s:hover::after),
  .md-body :deep(.image-resize-e:hover::after), .md-body :deep(.image-resize-w:hover::after),
  .md-body :deep(.image-resize-n:focus-visible::after), .md-body :deep(.image-resize-s:focus-visible::after),
  .md-body :deep(.image-resize-e:focus-visible::after), .md-body :deep(.image-resize-w:focus-visible::after),
  .md-body :deep(.image-resizing .image-resize-handle::after) { opacity: 1; }
}
.md-body :deep(.image-resize-size) { display: none; position: absolute; left: 0; bottom: calc(100% + 6px); background: var(--wao-media-overlay-bg); color: var(--wao-media-overlay-fg); border: 0; border-radius: var(--wao-radius-control); padding: 3px 8px; font-size: var(--wao-font-caption); line-height: 1.4; white-space: nowrap; z-index: 6; }
.md-body :deep(.image-resizing .image-resize-size), .md-body :deep(.image-resize-controls:focus-within .image-resize-size) { display: block; }
@media (pointer: coarse) {
  .md-body :deep(.image-resize-handle) { width: 44px; height: 44px; transform: translate(0, 0); }
  .md-body :deep(.image-resize-n), .md-body :deep(.image-resize-ne), .md-body :deep(.image-resize-nw) { top: -8px; }
  .md-body :deep(.image-resize-s), .md-body :deep(.image-resize-se), .md-body :deep(.image-resize-sw) { bottom: -8px; }
  .md-body :deep(.image-resize-e), .md-body :deep(.image-resize-ne), .md-body :deep(.image-resize-se) { right: -8px; }
  .md-body :deep(.image-resize-w), .md-body :deep(.image-resize-nw), .md-body :deep(.image-resize-sw) { left: -8px; }
  .md-body :deep(.image-resize-n), .md-body :deep(.image-resize-s) { left: calc(50% - 22px); }
  .md-body :deep(.image-resize-e), .md-body :deep(.image-resize-w) { top: calc(50% - 22px); }
}
.md-body :deep(.note-image-overlay-actions) { position: absolute; right: 10px; top: 10px; opacity: 0; visibility: hidden; pointer-events: none; display: inline-flex; align-items: center; padding: 2px; border-radius: var(--wao-radius-control); background: var(--wao-media-overlay-bg); color: var(--wao-media-overlay-fg); transition: opacity .14s; z-index: 4; }
.md-body :deep(.note-image-fullscreen), .md-body :deep(.note-image-more) { display: inline-grid; place-items: center; width: 28px; height: 28px; padding: 0; border: 0; border-radius: var(--wao-radius-checkbox); background: transparent; color: var(--wao-media-overlay-fg); font-size: var(--wao-font-body); line-height: 1; cursor: pointer; transition: background .12s; }
.md-body :deep(.note-image-fullscreen:hover), .md-body :deep(.note-image-more:hover) { background: color-mix(in srgb, var(--wao-media-overlay-fg) 16%, transparent); }
.md-body :deep(.note-image-fullscreen:focus-visible), .md-body :deep(.note-image-more:focus-visible) { outline: 2px solid var(--wao-primary); outline-offset: 1px; }
.md-body :deep(.note-image-overlay-sep) { width: 1px; height: 14px; margin: 0 2px; background: color-mix(in srgb, var(--wao-media-overlay-fg) 22%, transparent); flex: none; }
.md-body :deep(.note-image-node:hover .note-image-overlay-actions), .md-body :deep(.note-image-node:focus-within .note-image-overlay-actions) { opacity: 1; visibility: visible; pointer-events: auto; }
.md-body :deep(.image-resizing .note-image-overlay-actions) { opacity: 0; pointer-events: none; }
.note-image-menu { width: 232px; max-width: calc(100vw - 34px); color: var(--wao-text); font: inherit; }
.note-image-menu header { display: flex; justify-content: space-between; align-items: center; font-size: 14px; margin: 3px 3px 6px; }
.note-image-menu button { border: 0; border-radius: var(--wao-radius-control); background: transparent; color: inherit; font: inherit; padding: 6px 5px; cursor: pointer; }
.note-image-menu button:hover { background: var(--wao-bg-sub); }
.note-image-menu .image-menu-row { display: flex; align-items: center; gap: 6px; width: 100%; text-align: left; }
.image-menu-section { border-top: 1px solid var(--wao-line-control); padding-top: 6px; margin-top: 6px; }
.image-menu-section summary { cursor: pointer; padding: 5px; color: var(--wao-text-weak); }
.image-name-label { display: block; margin: 4px 3px 8px; color: var(--wao-text-weak); }
.image-name-field { display: flex; gap: 4px; margin-top: 4px; }
.image-name-field input { width: 100%; min-width: 0; padding: 6px 8px; border: 1px solid var(--wao-line-control); border-radius: var(--wao-radius-control); background: var(--wao-bg-card); color: var(--wao-text); font: inherit; }
.image-name-field input:focus-visible { outline: 2px solid var(--wao-primary); outline-offset: 1px; }
.image-name-field button { flex: none; padding: 6px 8px; color: var(--wao-primary-text); background: var(--wao-primary-soft); }
.image-name-error, .image-name-saved { margin: 4px 3px; font-size: 12px; }
.image-name-error { color: var(--wao-danger); }
.image-name-saved { color: var(--wao-text-weak); }
.image-row-options { display: grid; grid-template-columns: 1fr 1fr; margin-top: 6px; }
.note-image-menu .image-row-options button { gap: 4px; padding: 6px 4px; white-space: nowrap; }
.image-menu-section > span { color: var(--wao-text-weak); }
.note-image-menu .image-scale-options { margin-top: 8px; }
.note-image-menu .image-scale-options button { flex: 1; border: 1px solid var(--wao-line-control); background: var(--wao-bg-card); color: var(--wao-text-1); font-size: 12px; padding: 6px 4px; }
.note-image-menu .image-scale-options button.active { background: var(--wao-primary-soft); color: var(--wao-primary); border-color: var(--wao-primary); }
.note-image-pixels { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin: 10px 0; }
.note-image-pixels label { min-width: 0; color: var(--wao-text-weak); }
.note-image-pixels input { box-sizing: border-box; width: 100%; min-width: 0; border: 1px solid var(--wao-line-control); border-radius: 7px; padding: 5px 7px; margin-top: 4px; background: var(--wao-bg-card); color: var(--wao-text-1); }
.image-all-scope { display: flex; align-items: center; gap: 6px; margin: 8px 0; }
.note-image-menu .image-menu-apply { display: flex; justify-content: space-between; width: 100%; margin: 8px 0 4px; padding: 7px 9px; background: var(--wao-primary-soft); color: var(--wao-primary-text); }
.image-size-scope { display: flex; gap: 3px; padding: 3px; margin-top: 6px; border-radius: 8px; background: var(--wao-bg-sub); }
.note-image-menu .image-size-scope button { flex: 1; font-size: 12px; }
.note-image-menu .image-size-scope button[aria-pressed="true"] { color: var(--wao-primary-text); background: var(--wao-bg-card); box-shadow: 0 1px 4px color-mix(in srgb, var(--wao-text-1) 10%, transparent); }
.image-menu-caption { display: flex; justify-content: space-between; margin-top: 11px; color: var(--wao-text-weak); }
.image-menu-caption > span + span { color: var(--wao-primary-text); }
.image-uniform-value { margin-left: auto; color: var(--wao-text-weak); }
.image-menu-footnote { margin: 10px 0 0; padding-top: 8px; border-top: 1px solid var(--wao-line-control); color: var(--wao-text-weak); font-size: 12px; }
@media (pointer: coarse) { .md-body :deep(.note-image-overlay-actions) { opacity: 1; } .md-body :deep(.note-image-fullscreen), .md-body :deep(.note-image-more) { min-width: 40px; min-height: 40px; } .note-image-menu button { min-height: 44px; } .image-name-field input { font-size: var(--wao-font-card-title); } }
.character-count { position:sticky; bottom:0; z-index:1; flex-shrink:0; width:fit-content; max-width:100%; margin-left:auto; padding:4px 8px; border-radius:4px; background:var(--wao-bg-card,#fff); color:var(--wao-text-weak,#646a73); font-size:12px; line-height:20px; font-variant-numeric:tabular-nums; }
.character-count.docked { position:static; padding:3px 16px; }
.polish-resume {
  position: sticky;
  bottom: 12px;
  z-index: 5;
  display: block;
  margin: 12px 0 0 auto;
  max-width: 100%;
  border: 1px solid var(--wao-primary-line);
  border-radius: 10px;
  padding: 10px 14px;
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  cursor: pointer;
}
.table-context-menu { position:fixed; z-index:1000; width:236px; max-width:calc(100vw - 16px); max-height:calc(100vh - 16px); overflow-y:auto; padding:6px; border:1px solid var(--wao-line-control); border-radius:var(--wao-radius-card); background:var(--wao-bg-card); box-shadow:var(--wao-shadow-pop); font-family:var(--wao-font); }
.table-menu-style-section { display:flex; flex-direction:column; gap:6px; padding:4px 4px 6px; }
.table-menu-section-label { font-size:var(--wao-font-caption); font-weight:var(--wao-weight-heading); color:var(--wao-text-3); line-height:1.3; user-select:none; }
.table-menu-swatch-grid { display:grid; grid-template-columns:repeat(6, minmax(0, 1fr)); gap:5px; }
.table-menu-swatch { display:inline-grid; place-items:center; width:100%; height:28px; padding:0; border:1px solid var(--wao-line-control); border-radius:var(--wao-radius-control-inner); background:var(--wao-bg-card); color:var(--wao-text); font-family:var(--wao-font); font-size:var(--wao-font-caption); font-weight:var(--wao-weight-heading); cursor:pointer; transition:border-color .12s ease, transform .12s ease; }
.table-menu-swatch.is-none { color:var(--wao-text-3); }
.table-menu-swatch:hover { border-color:var(--wao-line-strong); transform:translateY(-1px); }
.table-menu-swatch.active, .table-menu-swatch:focus-visible { border-color:var(--wao-primary); box-shadow:var(--wao-focus-ring); outline:none; }
.table-menu-align-row { display:grid; grid-template-columns:repeat(3, minmax(0, 1fr)); gap:4px; }
.table-menu-align-btn { display:inline-flex; align-items:center; justify-content:center; gap:4px; height:28px; padding:0 6px; border:1px solid var(--wao-line-control); border-radius:var(--wao-radius-control-inner); background:var(--wao-bg-sub); color:var(--wao-text-2); font-family:var(--wao-font); font-size:var(--wao-font-caption); cursor:pointer; transition:background-color .12s ease, border-color .12s ease, color .12s ease; }
.table-menu-align-btn:hover { background:var(--wao-bg-hover); color:var(--wao-text); }
.table-menu-align-btn.active { background:var(--wao-primary-soft); border-color:var(--wao-primary-line); color:var(--wao-primary-text); font-weight:var(--wao-weight-heading); }
.table-menu-align-btn:focus-visible { outline:none; box-shadow:var(--wao-focus-ring); }
.table-menu-divider { height:1px; margin:4px 2px 6px; background:var(--wao-line); }
.table-context-menu button.table-menu-action { display:flex; align-items:center; gap:10px; width:100%; border:0; border-radius:var(--wao-radius-control-inner); padding:7px 10px; background:transparent; color:var(--wao-text); font-family:var(--wao-font); font-size:var(--wao-font-help); text-align:left; cursor:pointer; }
.table-context-menu button.table-menu-action:hover,.table-context-menu button.table-menu-action:focus-visible { background:var(--wao-bg-hover); outline:2px solid var(--wao-line-control); outline-offset:-2px; }
.table-context-menu button.table-menu-action:disabled { opacity:.35; cursor:default; }
.table-context-menu button.table-menu-action.danger { color:var(--wao-danger); }
.md-body :deep(td),.md-body :deep(th) { position:relative; }
.md-body :deep(:is(td, th)[data-cell-bg='gray']) { background-color: var(--wao-table-cell-neutral); }
.md-body :deep(:is(td, th)[data-cell-bg='blue']) { background-color: var(--wao-table-cell-info); }
.md-body :deep(:is(td, th)[data-cell-bg='green']) { background-color: var(--wao-table-cell-success); }
.md-body :deep(:is(td, th)[data-cell-bg='yellow']) { background-color: var(--wao-table-cell-warning); }
.md-body :deep(:is(td, th)[data-cell-bg='red']) { background-color: var(--wao-table-cell-danger); }
.md-body :deep(:is(td, th)[data-cell-align='left']) { text-align: left; }
.md-body :deep(:is(td, th)[data-cell-align='center']) { text-align: center; }
.md-body :deep(:is(td, th)[data-cell-align='right']) { text-align: right; }
.md-body :deep(.ProseMirror-hideselection::selection),
.md-body :deep(.ProseMirror-hideselection *::selection),
.md-body :deep(.selectedCell::selection),
.md-body :deep(.selectedCell *::selection) { background: transparent; color: var(--wao-text); }
.md-body :deep(.selectedCell:not([data-cell-bg]))::after { content:''; position:absolute; inset:0; background:var(--wao-table-selected-overlay); pointer-events:none; }
.md-body :deep(.selectedCell[data-cell-bg])::after { content:''; position:absolute; inset:0; box-shadow:var(--wao-table-selected-ring); pointer-events:none; }
.md-body :deep(.column-resize-handle) { position:absolute; right:-2px; top:0; bottom:0; width:4px; background:var(--wao-primary); pointer-events:none; }
.md-body :deep(.resize-cursor) { cursor:col-resize; }
.md {
  width: 100%;
  position: relative;
}
.editor-tools {
  position: sticky;
  top: 0;
  z-index: 8;
  margin-bottom: 6px;
}
.editor-tools:not(.docked) .advanced-toolbar {
  position: absolute; top: 100%; right: 0;
  width: min(100%, 640px); max-height: 46dvh; overflow: auto; overscroll-behavior: contain;
  box-shadow: var(--wao-shadow-pop);
}
.editor-tools.docked { position: relative; margin: 0; max-width: 100%; min-width: 0; }
.docked .advanced-toolbar { position: relative; flex-wrap: nowrap; max-width: 100%; min-width: 0; box-sizing: border-box; margin: 0; border: 0; border-bottom: 1px solid var(--wao-divider); border-radius: 0; box-shadow: none; padding: 5px 12px; }
.docked .advanced-toolbar.is-compact-wrap { flex-wrap: wrap; }
.docked .advanced-toolbar.is-compact-wrap .toolbar-core { flex-wrap: wrap; max-width: 100%; }
.toolbar-core { display: inline-flex; align-items: center; gap: 2px; flex: 0 0 auto; }
.editor-tools:not(.docked) .toolbar-core { display: contents; }
.toolbar-overflow { position: relative; display: inline-flex; align-items: center; flex: 0 0 auto; margin-left: auto; }
.toolbar-overflow-panel { position: absolute; top: calc(100% + 6px); right: 0; z-index: 30; display: flex; flex-wrap: wrap; align-items: center; gap: 2px; width: max-content; max-width: min(320px, calc(100vw - 24px)); padding: 4px 6px; border: 1px solid var(--wao-line-control); border-radius: var(--wao-radius-control); background: var(--wao-bg-card); box-shadow: var(--wao-shadow-pop); }
.toolbar-toggle {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-left: auto;
  padding: 4px 8px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font-size: var(--wao-font-help);
  cursor: pointer;
}
.toolbar-toggle:hover,
.toolbar-toggle[aria-expanded="true"] {
  color: var(--wao-primary-text);
  background: var(--wao-primary-soft);
}
.advanced-toolbar {
  margin-top: 6px;
  min-height: 42px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px;
  padding: 5px 6px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  font: var(--wao-font-body) / 1.5 var(--wao-font);
}
.advanced-toolbar button,
.advanced-toolbar select,
.tool-palette summary {
  flex: 0 0 auto;
  height: 32px;
  min-width: 32px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-2);
  font: inherit;
  cursor: pointer;
}
.advanced-toolbar button:hover,
.advanced-toolbar button.active,
.tool-palette summary:hover {
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}
.advanced-toolbar button:disabled { opacity: .35; cursor: default; }
.advanced-toolbar :focus-visible { outline: 2px solid var(--wao-primary); outline-offset: -2px; }
.advanced-toolbar select { min-width: 76px; padding: 0 7px; }
.advanced-toolbar :deep(.toolbar-block-select .wao-select-trigger) { min-width: 88px; border-color: transparent; background: transparent; padding: 0 6px 0 8px; }
.advanced-toolbar :deep(.toolbar-block-select .wao-select-trigger:hover) { background: var(--wao-bg-hover); border-color: transparent; }
.tool-sep { width: 1px; height: 20px; margin: 0 3px; background: var(--wao-divider); }
.tool-palette { position: relative; }
.tool-palette summary { display: grid; place-items: center; list-style: none; }
.tool-palette summary::-webkit-details-marker { display: none; }
.tool-palette > div {
  position: fixed;
  z-index: var(--wao-z-popover);
  display: grid;
  grid-template-columns: repeat(7, 28px);
  gap: 6px;
  width: max-content;
  max-width: calc(100vw - 24px);
  padding: 8px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
  box-shadow: var(--wao-shadow-pop);
}
.tool-palette > div button.tool-swatch {
  display: inline-grid;
  place-items: center;
  width: 28px;
  min-width: 28px;
  height: 28px;
  padding: 0;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control-inner);
  background: var(--wao-bg-sub);
  color: var(--wao-text);
  font-size: var(--wao-font-help);
  font-weight: 600;
  line-height: 1;
  box-shadow: none;
}
.tool-palette > div button.tool-swatch:hover {
  border-color: var(--wao-line-strong);
  background: var(--wao-bg-sub);
  color: inherit;
}
.tool-palette > div button.tool-swatch-hl { color: var(--wao-text); font-weight: 500; }
.tool-palette > div button.tool-swatch-hl.is-none { background: var(--wao-bg-card); color: var(--wao-text-3); }
.tool-palette > div button.tool-swatch.active {
  border-color: var(--wao-primary);
  box-shadow: var(--wao-focus-ring);
}
:deep(.content-search-match) { background: var(--wao-warning-bg); color: var(--wao-warning-strong); }
:deep(.content-search-hit) { background: var(--wao-primary-soft); color: var(--wao-primary-text); outline: 1px solid var(--wao-primary); }
.find-anchor {
  position: sticky;
  top: 0;
  z-index: 9;
  height: 0;
  flex: none;
}
.find-panel {
  width: min(100%, 520px);
  max-height: 46dvh;
  overflow: auto;
  overscroll-behavior: contain;
  margin-inline-start: auto;
  box-shadow: var(--wao-shadow-pop);
  display: grid;
  gap: var(--wao-space-1);
  padding: var(--wao-space-1);
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font: var(--wao-font-body) / 1.5 var(--wao-font);
}
.find-row { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; min-width: 0; }
.find-field { display: flex; flex: 1 1 170px; align-items: center; gap: var(--wao-space-1); min-width: 0; padding-inline: var(--wao-space-1); border: 1px solid var(--wao-line-control); border-radius: var(--wao-radius-control); color: var(--wao-text-3); }
.find-field:focus-within { border-color: var(--wao-primary); outline: 1px solid var(--wao-primary); }
.find-field input { width: 100%; min-width: 0; height: 32px; border: 0; outline: 0; padding: 0; background: transparent; color: var(--wao-text); font: inherit; }
.find-panel .find-icon { display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; min-width: 32px; min-height: 32px; border: 0; border-radius: var(--wao-radius-control); padding: 4px; background: transparent; color: var(--wao-text-2); font: inherit; cursor: pointer; }
.find-panel .find-icon:hover:not(:disabled), .find-panel .find-icon[aria-pressed='true'] { background: var(--wao-primary-soft); color: var(--wao-primary-text); }
.find-panel button:disabled { opacity: .45; cursor: default; }
.find-panel button:focus-visible { outline: 2px solid var(--wao-primary); outline-offset: 1px; }
.find-panel :deep(.wao-button) { min-height: 32px; padding: 4px var(--wao-space-1); white-space: nowrap; }
.find-status, .find-notice { color: var(--wao-text-3); font-size: var(--wao-font-help); }
.find-status { min-width: 3ch; padding-inline: 4px; font-variant-numeric: tabular-nums; }
.find-notice { flex-basis: 100%; }
@media (pointer: coarse) { .find-field input, .find-panel .find-icon, .find-panel :deep(.wao-button) { min-height: 44px; } }
.selection-menu { display: flex; flex-wrap: wrap; align-items: center; gap: 2px; width: max-content; max-width: min(560px, calc(100vw - 24px)); overflow-x: hidden; padding: 4px; border: 1px solid var(--wao-line-control); border-radius: var(--wao-radius-control); background: var(--wao-bg-card); color: var(--wao-text); box-shadow: var(--wao-shadow-pop); font: var(--wao-font-body) / 1.5 var(--wao-font); }
.selection-menu button,.selection-language { display: inline-flex; align-items: center; justify-content: center; flex: 0 0 30px; width: 30px; height: 32px; padding: 0; border: 0; border-radius: var(--wao-radius-control); background: transparent; color: inherit; font: inherit; cursor: pointer; }
.selection-menu button:hover,.selection-language:hover,.selection-menu button[aria-pressed="true"] { background: var(--wao-bg-hover-2); color: var(--wao-text); }
.selection-menu button[aria-expanded="true"] { background: var(--wao-primary-soft); color: var(--wao-primary-text); box-shadow: var(--wao-selection-trigger-ring); }
.selection-menu button[aria-expanded="true"] i { color: var(--wao-primary-text); }
.selection-menu button.selection-generate { flex-basis: auto; width: auto; gap: 4px; padding: 0 var(--wao-space-1); font-size: var(--wao-font-help); }
.selection-menu button.selection-block-trigger,
.selection-menu button.selection-color-trigger,
.selection-menu button.selection-table-bg-trigger { flex-basis: auto; width: auto; gap: 2px; padding: 0 5px; font-size: var(--wao-font-help); font-weight: 500; white-space: nowrap; }
.selection-menu button.selection-block-trigger i,
.selection-menu button.selection-color-trigger i,
.selection-menu button.selection-table-bg-trigger i { font-size: var(--wao-font-body); color: var(--wao-text-3); }
.selection-table-bg-dot { display: inline-grid; place-items: center; width: 18px; height: 18px; border: 1px solid var(--wao-line-control); border-radius: var(--wao-radius-checkbox); background: var(--wao-bg-sub); }
.selection-table-bg-dot.is-none { background: var(--wao-bg-card); }
.selection-table-bg-dot i { font-size: var(--wao-font-caption); color: var(--wao-text-2); }
.selection-color-glyph { display: inline-grid; place-items: center; min-width: 20px; height: 20px; padding: 0 3px; border-radius: var(--wao-radius-checkbox); font-weight: 700; line-height: 1; }
.selection-menu.is-narrow-wrap .selection-divider { display: none; }
.selection-menu :focus-visible { outline: 2px solid var(--wao-primary); outline-offset: -2px; }
.selection-divider { flex: 0 0 1px; width: 1px; height: 16px; background: var(--wao-line-control); margin: 0 2px; }
.selection-language { position: relative; }
.selection-language select { position: absolute; inset: 0; width: 100%; opacity: 0; cursor: pointer; }
.context-toolbar { display:flex; gap:3px; padding:5px; border-radius:9px; background:#292b35; box-shadow:0 8px 24px rgba(0,0,0,.24); }
.context-toolbar button,.context-toolbar select { height:30px; border:0; border-radius:6px; padding:0 8px; background:rgba(255,255,255,.08); color:#fff; cursor:pointer; font-size:11px; }.context-toolbar button:hover { background:rgba(255,255,255,.17); }.context-toolbar button.danger { color:#ffb7b7; }.context-toolbar select option { background:var(--wao-bg-card); color:var(--wao-text); }
.slash-menu {
  position: fixed;
  box-sizing: border-box;
  width: min(340px, calc(100vw - 24px));
  max-height: 360px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 6px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  box-shadow: var(--wao-shadow-pop);
  font: var(--wao-font-body) / 1.5 var(--wao-font);
}
.slash-menu.is-compact { max-height: 248px; }
.slash-options-wrap { position: relative; display: flex; flex-direction: column; min-height: 0; flex: 1; }
.slash-options-wrap.has-more-below::after {
  content: '';
  position: absolute;
  left: 0;
  right: 8px;
  bottom: 0;
  height: 20px;
  pointer-events: none;
  background: linear-gradient(to bottom, transparent, var(--wao-bg-card));
}
.slash-options { overflow-y: auto; overscroll-behavior: contain; min-height: 0; scrollbar-width: thin; scrollbar-color: var(--wao-line-strong) transparent; }
.slash-option { width: 100%; display: flex; align-items: center; gap: 10px; min-height: 44px; padding: 5px var(--wao-space-1); border: 0; border-radius: var(--wao-radius-control); background: transparent; color: var(--wao-text); font: inherit; text-align: left; cursor: pointer; }
.slash-option:hover,.slash-option.active { background: var(--wao-bg-hover); color: var(--wao-text); }
.slash-option > i { flex-shrink: 0; width: 30px; height: 30px; display: grid; place-items: center; border: 1px solid var(--wao-line); border-radius: var(--wao-radius-control); background: var(--wao-bg-card); font-size: var(--wao-font-section); }
.slash-option .slash-copy { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.slash-option b { flex: none; font-size: var(--wao-font-body); font-weight: 500; line-height: 1.35; }
.slash-option small,.slash-empty { color: var(--wao-text-3); font-size: var(--wao-font-caption); line-height: 1.35; }
.slash-shortcut { flex: none; font-family: var(--wao-font-mono); font-size: var(--wao-font-caption); color: var(--wao-text-weak); }
.slash-empty { padding: var(--wao-space-2); text-align: center; }
.slash-search { display: flex; flex-shrink: 0; align-items: center; gap: var(--wao-space-1); padding: 4px var(--wao-space-1); margin-bottom: 4px; border-bottom: 1px solid var(--wao-line); color: var(--wao-text-3); }
.slash-search input { flex: 1; width: 100%; min-width: 0; min-height: 32px; border: 0; outline: 0; background: transparent; color: var(--wao-text); font: inherit; }
.slash-heading,.slash-footer { display: flex; flex-shrink: 0; align-items: center; gap: var(--wao-space-1); padding: 6px var(--wao-space-1); color: var(--wao-text-3); font-size: var(--wao-font-caption); }
.slash-heading { justify-content: space-between; }
.slash-footer { border-top: 1px solid var(--wao-line); }
@media (pointer: coarse) { .advanced-toolbar button, .advanced-toolbar select, .tool-palette summary, .selection-menu button, .selection-language { min-height: 44px; min-width: 44px; } }
.upload-queue { margin:8px 0; display:grid; gap:6px; }.upload-queue > div { display:flex; align-items:center; gap:8px; padding:8px 10px; border:1px solid var(--wao-line); border-radius:8px; background:var(--wao-bg-sub); }.upload-queue > div.failed { border-color:color-mix(in srgb,var(--wao-danger-strong) 35%,var(--wao-line)); }.upload-queue span { min-width:0; flex:1; display:flex; flex-direction:column; }.upload-queue b { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:11px; }.upload-queue small { color:var(--wao-text-weak); font-size:10px; }.upload-queue button { border:0; background:transparent; color:var(--wao-primary-text); font-size:11px; cursor:pointer; }
.drawing-picker { padding: var(--wao-space-2); }
.drawing-search { display: flex; align-items: center; gap: var(--wao-space-1); padding: 0 var(--wao-space-1); border: 1px solid var(--wao-line-control); border-radius: var(--wao-radius-control); color: var(--wao-text-3); }
.drawing-search:focus-within { border-color: var(--wao-primary); }
.drawing-search input { flex: 1; min-width: 0; min-height: 38px; border: 0; outline: 0; background: transparent; color: var(--wao-text); font: inherit; }
.drawing-list-heading { margin: var(--wao-space-2) 0 var(--wao-space-1); color: var(--wao-text-3); font-size: var(--wao-font-help); }
.drawing-state { margin: 0; padding: var(--wao-space-3) var(--wao-space-1); text-align: center; color: var(--wao-text-3); }
.drawing-state.error, .drawing-action-error { color: var(--wao-danger-strong); }
.drawing-list { display: grid; gap: 2px; }
.drawing-list > button { display: flex; align-items: center; gap: var(--wao-space-1); width: 100%; min-height: 34px; padding: 4px var(--wao-space-1); border: 0; border-radius: var(--wao-radius-control); background: transparent; color: var(--wao-text); font: inherit; text-align: left; cursor: pointer; }
.drawing-list > button:hover, .drawing-list > button:focus-visible { background: var(--wao-primary-soft); color: var(--wao-primary-text); }
.drawing-list > button:focus-visible { outline: 2px solid var(--wao-primary); outline-offset: -2px; }
.drawing-list > button:disabled { opacity: .6; cursor: wait; }
.drawing-list span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.drawing-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: var(--wao-space-1); }
.drawing-action-error { flex: 1; font-size: var(--wao-font-help); }
@media (pointer: coarse) { .drawing-list > button, .drawing-search input { min-height: 44px; } }
.shortcut-dialog { max-width: 620px; }
.shortcut-grid { margin-top: 16px; display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:8px; }
.shortcut-grid span { min-width:0; display:flex; align-items:center; justify-content:space-between; gap:12px; padding:10px 11px; border:1px solid var(--wao-line); border-radius:9px; background:var(--wao-bg-sub); }
.shortcut-grid b { color:var(--wao-text-2); font:600 11px ui-monospace,SFMono-Regular,Menlo,monospace; }.shortcut-grid small { color:var(--wao-text-weak); font-size:10.5px; text-align:right; }
.image-picker {
  display: none;
}
.image-lightbox {
  position: fixed;
  inset: 0;
  z-index: 1200;
  display: grid;
  place-items: center;
  padding: 32px;
  background: rgba(15, 18, 28, 0.82);
  cursor: zoom-out;
}
.image-lightbox img {
  max-width: min(96vw, 1600px);
  max-height: 90vh;
  object-fit: contain;
  border-radius: 8px;
  box-shadow: 0 18px 56px rgba(0, 0, 0, 0.38);
  cursor: default;
}
.image-lightbox-close {
  position: fixed;
  top: 16px;
  right: 18px;
  width: 36px;
  height: 36px;
  border: 0;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.16);
  color: #fff;
  font-size: 20px;
  cursor: pointer;
}
.image-lightbox-close:hover {
  background: rgba(255, 255, 255, 0.28);
}
.link-toolbar,
.image-size-toolbar {
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 10px;
  background: #292b35;
  box-shadow: 0 9px 28px rgba(18, 20, 28, 0.28);
  color: #fff;
}
.link-toolbar {
  min-height: 36px;
  padding: 4px;
  display: flex;
  align-items: center;
  gap: 2px;
}
.link-toolbar button {
  min-width: 30px;
  height: 30px;
  padding: 0 8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: #fff;
  font-size: 11px;
  cursor: pointer;
}
.link-toolbar button:hover,
.image-size-toolbar button:hover,
.image-size-toolbar button.active {
  background: rgba(255, 255, 255, 0.14);
}
.image-size-toolbar {
  width: min(390px, calc(100vw - 20px));
  padding: 9px;
  animation: image-toolbar-in .14s ease-out;
  transform-origin: top center;
}
.image-toolbar-heading { display:flex; align-items:center; justify-content:space-between; gap:12px; margin:0 0 6px; }
.image-toolbar-heading span { display:grid; gap:2px; }
.image-toolbar-heading b { font-size:11px; font-weight:650; }
.image-toolbar-heading small { color:rgba(255,255,255,.62); font-size:9px; }
.image-toolbar-heading button { display:grid; place-items:center; width:24px; height:24px; padding:0; border:0; border-radius:6px; background:rgba(255,255,255,.08); color:#fff; cursor:pointer; }
.image-toolbar-heading button:hover { background:rgba(255,255,255,.16); }
@keyframes image-toolbar-in { from { opacity:0; transform:translateY(-3px) scale(.985); } to { opacity:1; transform:translateY(0) scale(1); } }
@media (prefers-reduced-motion: reduce) { .image-size-toolbar { animation: none; } }
.image-scale-options,
.image-pixel-fields,
.image-size-actions {
  display: flex;
  align-items: center;
  gap: 5px;
}
.image-description-fields { margin-top:7px; display:grid; grid-template-columns:1fr 1fr auto; gap:5px; align-items:end; }
.image-description-fields label { display:flex; flex-direction:column; gap:3px; color:rgba(255,255,255,.7); font-size:9.5px; }
.image-description-fields input { min-width:0; height:28px; border:1px solid rgba(255,255,255,.18); border-radius:6px; padding:0 6px; background:rgba(255,255,255,.08); color:#fff; font:inherit; }
.image-description-fields button,.image-align-actions button { height:28px; border:0; border-radius:6px; padding:0 8px; background:rgba(255,255,255,.09); color:#fff; cursor:pointer; }
.image-align-actions { margin-top:7px; display:flex; align-items:center; justify-content:flex-end; gap:5px; font-size:9.5px; color:rgba(255,255,255,.7); }
.image-scale-options button,
.image-size-actions button,
.image-pixel-fields > button {
  min-height: 28px;
  border: 0;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.07);
  color: #fff;
  font-size: 10.5px;
  cursor: pointer;
}
.image-scale-options button {
  flex: 1;
}
.image-pixel-fields {
  margin-top: 7px;
}
.image-pixel-fields label {
  min-width: 0;
  flex: 1;
  display: flex;
  align-items: center;
  gap: 4px;
  color: rgba(255, 255, 255, 0.7);
  font-size: 10px;
}
.image-pixel-fields input {
  width: 100%;
  min-width: 0;
  height: 28px;
  border: 1px solid rgba(255, 255, 255, 0.18);
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.08);
  color: #fff;
  padding: 0 6px;
  font: inherit;
}
.image-pixel-fields > span {
  color: rgba(255, 255, 255, 0.5);
}
.image-pixel-fields > button {
  padding: 0 9px;
  background: #65558f;
  font-weight: 650;
}
.image-size-error {
  margin-top: 6px;
  color: #ffb7b7;
  font-size: 9.5px;
}
.image-size-actions {
  justify-content: flex-end;
  margin-top: 7px;
}
.image-size-actions button {
  padding: 0 8px;
}
.link-dialog-mask {
  position: fixed;
  inset: 0;
  z-index: 1300;
  display: grid;
  place-items: center;
  padding: 20px;
  background: rgba(24, 25, 32, 0.46);
}
.link-dialog {
  width: min(500px, 100%);
  padding: 20px;
  border: 1px solid var(--wao-line);
  border-radius: 16px;
  background: var(--wao-bg-card);
  box-shadow: 0 24px 72px rgba(16, 18, 28, 0.28);
}
.link-dialog header,
.link-dialog footer {
  display: flex;
  align-items: center;
}
.link-dialog header {
  justify-content: space-between;
  gap: 12px;
}
.link-dialog header small {
  color: var(--wao-area-finance);
  font-size: 10px;
  font-weight: 750;
  letter-spacing: 1px;
}
.link-dialog h2 {
  margin: 3px 0 0;
  color: var(--wao-text);
  font-size: 18px;
}
.link-dialog header > button {
  width: 34px;
  height: 34px;
  border: 0;
  border-radius: 50%;
  background: var(--wao-bg-sub);
  color: var(--wao-text-weak);
  cursor: pointer;
}
.link-dialog label {
  margin-top: 14px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  color: var(--wao-text-2);
  font-size: 11px;
  font-weight: 650;
}
.link-dialog label input {
  width: 100%;
  height: 38px;
  border: 1px solid var(--wao-line-control);
  border-radius: 8px;
  background: var(--wao-bg-card);
  color: var(--wao-text);
  padding: 0 10px;
  font: inherit;
  font-weight: 400;
}
.link-dialog-error {
  margin-top: 10px;
  color: var(--wao-danger-strong);
  font-size: 10.5px;
}
.link-dialog footer {
  justify-content: flex-end;
  gap: 7px;
  margin-top: 16px;
}
.link-dialog footer button {
  min-height: 34px;
  padding: 0 12px;
  border-radius: 8px;
  font-size: 11px;
  cursor: pointer;
}
.link-cancel,
.link-remove {
  border: 1px solid var(--wao-line-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
}
.link-remove {
  margin-right: auto;
  color: var(--wao-danger-strong);
}
.link-save {
  border: 0;
  background: #65558f;
  color: #fff;
  font-weight: 700;
}
.polish-trigger {
  min-height: 34px;
  padding: 0 13px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: 0;
  border-radius: 9px;
  background: #292b35;
  box-shadow: 0 7px 22px rgba(18, 20, 28, 0.24);
  color: #fff;
  font-size: 12px;
  font-weight: 650;
  cursor: pointer;
}
.polish-trigger:hover {
  background: #65558f;
}
.polish-mask {
  position: fixed;
  inset: 0;
  z-index: 1300;
  display: grid;
  place-items: center;
  padding: 20px;
  background: rgba(24, 25, 32, 0.46);
}
.polish-dialog {
  width: min(760px, 100%);
  max-height: min(720px, calc(100vh - 40px));
  overflow: auto;
  padding: 20px;
  border: 1px solid var(--wao-line);
  border-radius: 16px;
  background: var(--wao-bg-card);
  box-shadow: 0 24px 72px rgba(16, 18, 28, 0.28);
}
.polish-dialog > header,
.polish-dialog > footer,
.polish-card-title,
.polish-error {
  display: flex;
  align-items: center;
}
.polish-dialog > header {
  justify-content: space-between;
  gap: 16px;
}
.polish-dialog header small {
  color: var(--wao-area-finance);
  font-size: 10px;
  font-weight: 750;
  letter-spacing: 1px;
}
.polish-dialog header h2 {
  margin: 3px 0 0;
  color: var(--wao-text);
  font-size: 18px;
}
.polish-close {
  width: 34px;
  height: 34px;
  border: 0;
  border-radius: 50%;
  background: var(--wao-bg-sub);
  color: var(--wao-text-weak);
  cursor: pointer;
}
.polish-compare {
  margin-top: 18px;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
.polish-compare article {
  min-width: 0;
  border: 1px solid var(--wao-line);
  border-radius: 12px;
  overflow: hidden;
}
.polish-card-title {
  min-height: 42px;
  padding: 0 13px;
  justify-content: space-between;
  gap: 8px;
  background: var(--wao-bg-sub);
}
.polish-card-title span {
  color: var(--wao-text-2);
  font-size: 12px;
  font-weight: 700;
}
.polish-card-title em {
  color: var(--wao-text-faint);
  font-size: 9px;
  font-style: normal;
}
.polish-compare pre {
  min-height: 180px;
  max-height: 320px;
  margin: 0;
  padding: 14px;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
  font: inherit;
  font-size: 12.5px;
  line-height: 1.75;
}
.polish-state {
  min-height: 180px;
  padding: 20px;
  display: grid;
  place-items: center;
  align-content: center;
  gap: 8px;
  color: var(--wao-text-weak);
  font-size: 11px;
}
.polish-state i {
  color: var(--wao-area-finance);
  font-size: 22px;
}
.polish-state .ri-loader-4-line {
  animation: polishSpin 0.9s linear infinite;
}
.polish-error {
  margin-top: 12px;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 9px;
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
  font-size: 11px;
}
.polish-error span {
  flex: 1;
}
.polish-error button {
  border: 0;
  background: transparent;
  color: inherit;
  font-weight: 700;
  cursor: pointer;
}
.polish-dialog > footer {
  margin-top: 16px;
  justify-content: flex-end;
  gap: 8px;
}
.polish-dialog > footer button {
  min-height: 36px;
  padding: 0 14px;
  border-radius: 9px;
  font-size: 11.5px;
  cursor: pointer;
}
.polish-dialog > footer button:disabled {
  opacity: 0.45;
  cursor: default;
}
.polish-keep,
.polish-retry {
  border: 1px solid var(--wao-line-control);
  background: var(--wao-bg-card);
  color: var(--wao-text-2);
}
.polish-apply {
  border: 0;
  background: #65558f;
  color: #fff;
  font-weight: 700;
}
@keyframes polishSpin {
  to {
    transform: rotate(360deg);
  }
}
@media (max-width: 680px) {
  .polish-mask {
    padding: 10px;
    align-items: end;
  }
  .polish-dialog {
    max-height: calc(100vh - 20px);
    padding: 16px;
    border-radius: 16px 16px 10px 10px;
  }
  .polish-compare {
    grid-template-columns: 1fr;
  }
  .polish-compare pre,
  .polish-state {
    min-height: 110px;
    max-height: 190px;
  }
  .polish-card-title em {
    display: none;
  }
  .polish-dialog > footer {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
  }
  .polish-apply {
    grid-column: 1 / -1;
    grid-row: 1;
  }
}
.md-editor-wrap {
  position: relative;
}
/* 协作轨道占住左侧一条窄边，正文相应右移，头像不会压到字上 */
.md.collab {
  padding-left: 26px;
}
.peer-track {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 26px;
  pointer-events: none;
}
.peer-av {
  position: absolute;
  width: 17px;
  height: 17px;
  border-radius: 50%;
  color: #fff;
  font-size: 9px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1.5px solid #fff;
  transition: top 0.14s ease;
  pointer-events: auto;
}
.peer-av.typing {
  animation: waoPulse 1.6s infinite;
}
/* 正在被别人输入的那一行，左侧压一道他的颜色 */
.peer-line {
  position: absolute;
  left: 22px;
  width: 2px;
  height: 1.7em;
  border-radius: 2px;
  opacity: 0.55;
  transition: top 0.14s ease;
}
.md-body {
  border: 1px solid transparent;
  border-radius: 9px;
  transition: border-color 0.12s;
}
.article-footer {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 12px;
  flex-shrink: 0;
  min-width: 0;
  padding: 8px 0 0;
}
.article-footer-left,
.article-image-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}
.article-footer-left {
  flex: 1 1 auto;
}
.article-count {
  position: static;
  margin-left: auto;
  padding-right: 0;
  white-space: nowrap;
}
.image-actions {
  position: absolute;
  right: 8px;
  bottom: 7px;
  z-index: 1;
  display: flex;
  align-items: center;
  gap: 5px;
}
.image-upload {
  height: 26px;
  padding: 0 8px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 1px solid var(--wao-divider);
  border-radius: 6px;
  background: color-mix(in srgb, var(--wao-bg-card) 94%, transparent);
  color: var(--wao-text-weak);
  font-size: 11px;
  cursor: pointer;
}
.image-upload:hover {
  border-color: var(--wao-primary);
  color: var(--wao-primary-text);
}
.image-upload i {
  font-size: 13px;
}
.md.bare .image-actions {
  right: 0;
}
.md:not(.ro) .md-body:hover {
  border-color: var(--wao-divider);
}
.md:not(.ro) .md-body:focus-within {
  border-color: var(--wao-line-control);
  background: var(--wao-bg-card);
}
.md.bare .md-body,
.md.bare:not(.ro) .md-body:hover,
.md.bare:not(.ro) .md-body:focus-within {
  border-color: transparent;
  background: transparent;
}
.md.bare .md-body :deep(.tiptap) {
  padding-left: 0;
  padding-right: 0;
}

/* ProseMirror 的可编辑区在 :deep 里 —— 正文排版与预览态保持一致 */
.md-body :deep(.tiptap) {
  outline: none;
  padding: 7px 9px;
  font-family: var(--wao-font);
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-body);
  line-height: var(--wao-line-body);
  color: var(--wao-text);
  caret-color: var(--wao-text);
  overflow-wrap: anywhere;
  min-height: inherit;
}
.md-body :deep(strong),
.md-body :deep(b) {
  font-weight: var(--wao-weight-heading);
}
.md.ro .md-body :deep(.tiptap) {
  padding: 0;
}
.md-body :deep(.tiptap > *:first-child) {
  margin-top: 0;
}
.md-body :deep(.tiptap > *:last-child) {
  margin-bottom: 0;
}
.md-body :deep(p) {
  margin: 0 0 .45em;
}
/* Tiptap decorates just the active block. Hints never enter the document. */
.md-body :deep(p.is-editor-empty:first-child::before),
.writing .md-body :deep(.tiptap.ProseMirror-focused > :is(p,h1,h2,h3,h4).is-empty::before) {
  content: attr(data-placeholder);
  float: left;
  height: 0;
  pointer-events: none;
  color: var(--wao-text-3);
  font-weight: 400;
  max-width: 100%;
  white-space: nowrap;
  clip-path: inset(0 0 -2em);
}
.md-body :deep(h2),
.md-body :deep(h1),
.md-body :deep(h3),
.md-body :deep(h4) {
  margin: 1.2em 0 .4em;
  letter-spacing: -.015em;
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
  line-height: var(--wao-line-heading);
}
.md-body :deep(h1) {
  font-size: 1.5em;
}
.md-body :deep(h2) {
  font-size: 1.25em;
}
.md-body :deep(h3) {
  font-size: 1.125em;
}
.md-body :deep(h4) {
  font-size: 1em;
}
.md-body :deep(ul),
.md-body :deep(ol) {
  margin: 0 0 8px;
  padding-left: 20px;
}
/*
 * 嵌套有序列表不能继续全用 1、2、3：子级的 1 会夹在父级 1、2 之间，
 * 看起来像父级顺序被打乱。按层级循环数字、字母、罗马数字，结构和 Markdown
 * 存储都不变，只让层级关系一眼可辨。
 */
.md-body :deep(ol) {
  list-style-type: decimal;
}
.md-body :deep(ol ol) {
  list-style-type: lower-alpha;
}
.md-body :deep(ol ol ol) {
  list-style-type: lower-roman;
}
.md-body :deep(ol ol ol ol) {
  list-style-type: decimal;
}
.md-body :deep(ol ol ol ol ol) {
  list-style-type: lower-alpha;
}
.md-body :deep(ol ol ol ol ol ol) {
  list-style-type: lower-roman;
}
.md-body :deep(li) {
  margin: 2px 0;
}
.md-body :deep(li p) {
  margin: 0;
}
.md-body :deep(ul[data-type='taskList']) {
  list-style: none;
  padding-left: 2px;
}
.md-body :deep(li[data-checked]) {
  display: flex;
  align-items: flex-start;
  gap: 7px;
}
.md-body :deep(li[data-checked] > label) {
  display: inline-flex;
  align-items: center;
  flex: 0 0 auto;
  height: 1.7em;
}
.md-body :deep(li[data-checked] > label input[type='checkbox']) {
  margin: 0;
  width: 1em;
  height: 1em;
  accent-color: var(--wao-text);
  font: inherit;
}
.md-body :deep(li[data-checked] > div) { min-width: 0; flex: 1; }
/* Strike only this item's paragraphs, not unfinished nested tasks. */
.md-body :deep(li[data-checked][data-checked='true'] > div > p) {
  text-decoration: line-through;
  color: var(--wao-text-3);
}
.md-body :deep(code) {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: .9em;
  background: var(--wao-bg-hover);
  border-radius: var(--wao-radius-control);
  padding: 1px 5px;
}
.md-body :deep(pre:not(.code-block-pre)) {
  margin: 0 0 8px;
  background: var(--wao-bg-sub);
  border: 1px solid var(--wao-divider);
  border-radius: 8px;
  padding: 10px 12px;
  overflow-x: auto;
}
.md-body :deep(pre:not(.code-block-pre) code) {
  background: none;
  padding: 0;
  font-size: 12px;
  line-height: 1.7;
}
.md-body :deep(blockquote) {
  margin: .9em 0;
  padding: .15em 0 .15em 1em;
  border-left: 3px solid var(--wao-text);
  color: var(--wao-text);
}
.md-body :deep(blockquote > :last-child) { margin-bottom: 0; }
.md-body :deep(a) {
  color: var(--wao-link);
  text-decoration: none;
  border-radius: var(--wao-radius-checkbox);
  padding: 1px 2px;
  margin: 0 -2px;
  cursor: pointer;
  transition: background-color 0.12s ease;
}
.md-body :deep(a:hover) {
  background: var(--wao-link-hover-bg);
  text-decoration: none;
}
.md-body :deep(mark) {
  padding: 1px 3px;
  border-radius: var(--wao-radius-checkbox);
}
.md-body :deep(img) {
  max-width: 100%;
  border-radius: 8px;
  display: block;
  margin: 8px 0;
}
.md-body :deep(img.ProseMirror-selectednode) {
  outline: 2px solid var(--wao-primary);
}
.md-body :deep(hr) {
  border: none;
  border-top: 1px solid var(--wao-line);
  margin: 1.5em 0;
}
.md-body :deep(aside[data-callout]:not(.wao-callout)) { margin: 12px 0; padding: 10px 14px; border-left: 4px solid var(--wao-doc-callout-info-accent); border-radius: var(--wao-radius-control); background: var(--wao-doc-callout-info-bg); color: var(--wao-text); }
.md-body :deep(aside[data-callout]:not(.wao-callout) > :first-child) { margin-top: 0; }
.md-body :deep(aside[data-callout]:not(.wao-callout) > :last-child) { margin-bottom: 0; }
.md-body :deep(aside[data-callout='success']:not(.wao-callout)) { border-color:var(--wao-doc-callout-success-accent); background:var(--wao-doc-callout-success-bg); }.md-body :deep(aside[data-callout='warning']:not(.wao-callout)) { border-color:var(--wao-doc-callout-warning-accent); background:var(--wao-doc-callout-warning-bg); }.md-body :deep(aside[data-callout='danger']:not(.wao-callout)) { border-color:var(--wao-doc-callout-danger-accent); background:var(--wao-doc-callout-danger-bg); }
.md-body :deep(div[data-columns]:not(.editor-columns)) { display:grid; grid-template-columns:repeat(var(--columns, 2),minmax(0,1fr)); gap:14px; margin:12px 0; }
.md-body :deep(div[data-columns='2']:not(.editor-columns)) { grid-template-columns:repeat(2,minmax(0,1fr)); }.md-body :deep(div[data-columns='3']:not(.editor-columns)) { grid-template-columns:repeat(3,minmax(0,1fr)); }
.md-body :deep(div[data-columns='4']:not(.editor-columns)) { grid-template-columns:repeat(4,minmax(0,1fr)); }
.md-body :deep(div[data-columns='5']:not(.editor-columns)) { grid-template-columns:repeat(5,minmax(0,1fr)); }
.md-body :deep(div[data-columns]:not(.editor-columns) > section[data-column]) { min-width:0; padding:10px 12px; border:1px solid var(--wao-line); border-radius:var(--wao-radius-control); }
.md-body :deep(.tableWrapper) { overflow-x:auto; margin:12px 0; }.md-body :deep(table) { border-collapse:collapse; width:100%; min-width:440px; }.md-body :deep(th),.md-body :deep(td) { min-width:90px; padding:7px 9px; border:1px solid var(--wao-line-control); vertical-align:top; }.md-body :deep(th) { background:var(--wao-bg-sub); }
.md-body :deep(details:not(.image-toolbar-dropdown)) { margin:12px 0; padding:8px 11px; border:1px solid var(--wao-line-control); border-radius:9px; }.md-body :deep(summary:not(.image-toolbar-btn)) { cursor:pointer; font-weight:650; }
@media (max-width: 680px) {
  .advanced-toolbar { top: 0; border-radius: 8px; }
  .find-panel span { white-space: normal; overflow-wrap: anywhere; }
  .md-body :deep(div[data-columns]:not(.editor-columns)) { grid-template-columns:1fr !important; }
  .shortcut-grid { grid-template-columns:1fr; }
}
</style>

<style scoped>
.md-body :deep(.image-reference-caret){display:inline-grid;place-items:center;width:20px;min-height:30px;padding:0;border:0;background:transparent;color:var(--wao-text-faint);opacity:.35;cursor:text;vertical-align:middle}.md-body :deep(.reading-image-node:hover .image-reference-caret),.md-body :deep(.image-reference-caret:focus-visible){opacity:1;color:var(--wao-primary-text)}.md-body :deep(.reading-image-node.ProseMirror-selectednode){outline:2px solid var(--wao-primary);outline-offset:2px;border-radius:7px}.image-lightbox img{max-height:calc(100dvh - 150px)}
</style>

<style scoped>
.link-editor-popover { position:fixed; width:min(368px,calc(100vw - 16px)); }
.link-editor-popover .link-dialog { width:100%; box-sizing:border-box; padding:var(--wao-space-2); border:1px solid var(--wao-line-control); border-radius:var(--wao-radius-control); box-shadow:var(--wao-shadow-pop); }
.link-editor-popover .link-dialog h2 { font-size:var(--wao-font-section); }
.selection-menu.link-actions { background:var(--wao-bg-card); color:var(--wao-text); border:1px solid var(--wao-line-control); box-shadow:var(--wao-shadow-pop); border-radius:var(--wao-radius-control); }
.selection-menu.link-actions button:hover { background:var(--wao-bg-hover); }
.link-hover-toolbar {
  position: fixed;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 4px 6px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  box-shadow: var(--wao-shadow-pop);
}
.link-hover-toolbar::before {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  bottom: 100%;
  height: 10px;
}
.link-hover-toolbar button {
  display: inline-grid;
  place-items: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: var(--wao-radius-checkbox);
  background: transparent;
  color: var(--wao-text-2);
  font-size: var(--wao-font-section);
  cursor: pointer;
  transition: background-color 0.12s ease, color 0.12s ease;
}
.link-hover-toolbar button:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-text);
}
.link-hover-toolbar .ri-check-line {
  color: var(--wao-note-save);
}
.link-hover-sep {
  width: 1px;
  height: 14px;
  margin: 0 3px;
  background: var(--wao-line);
  flex: none;
}
.table-quick-line {
  position: fixed;
  pointer-events: none;
  background: var(--wao-link);
  border-radius: var(--wao-radius-pill);
}
.table-quick-add {
  position: fixed;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-bg-card);
  color: var(--wao-link);
  box-shadow: var(--wao-shadow-card-hover);
  display: inline-grid;
  place-items: center;
  font-size: var(--wao-font-body);
  line-height: 1;
  cursor: pointer;
  transition: background-color 0.12s ease, color 0.12s ease, border-color 0.12s ease;
}
.table-quick-add:hover,
.table-quick-add:focus-visible {
  background: var(--wao-link);
  border-color: var(--wao-link);
  color: var(--wao-on-primary);
}
.md-body :deep(table) { color:var(--wao-text); }
.md-body :deep(td),.md-body :deep(th) { position:relative; padding:var(--wao-space-1); border-color:var(--wao-line); }
.md-body :deep(td p),.md-body :deep(th p) { margin:0; min-height:1.5em; }
.md-body :deep(.selectedCell:not([data-cell-bg])) { background:var(--wao-primary-soft); }
.md-body :deep(.column-resize-handle) { background:var(--wao-primary); }
</style>

<style scoped>
/* Keep the handle inside the scrolling body. Use the host's existing margin
   where possible, so a change of focus never moves the text. */
.md-editor-wrap.block-controls { margin-inline-start: calc(-1 * var(--editor-outset, 0px)); }
.block-controls .md-body { position: relative; padding-inline-start: 44px; }
.block-drag-handle { position: relative; display: flex; align-items: center; height: 24px; padding-right: 2px; color: var(--wao-text-3); cursor: grab; }
.block-drag-handle[data-heading-level='1'] { margin-top: 7px; }
.block-drag-handle[data-heading-level='2'] { margin-top: 5px; }
.block-drag-handle[data-heading-level='3'] { margin-top: 2px; }
.block-heading-badge {
  position: absolute;
  right: calc(100% + 4px);
  top: 0;
  height: 24px;
  display: inline-flex;
  align-items: center;
  font-family: var(--wao-font);
  font-size: var(--wao-font-caption);
  font-weight: 500;
  line-height: 1;
  color: var(--wao-text-faint);
  pointer-events: none;
  user-select: none;
  white-space: nowrap;
}
.md-editor-wrap:not(.block-controls) .md-body :deep(:is(h1, h2, h3, h4)) {
  position: relative;
}
.md-editor-wrap:not(.block-controls) .md-body :deep(:is(h1, h2, h3, h4)::before) {
  position: absolute;
  right: calc(100% + 8px);
  top: 50%;
  transform: translateY(-50%);
  font-family: var(--wao-font);
  font-size: var(--wao-font-caption);
  font-weight: 500;
  line-height: 1;
  color: var(--wao-text-faint);
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.14s ease;
}
.md-editor-wrap:not(.block-controls) .md-body :deep(h1::before) { content: 'H1'; }
.md-editor-wrap:not(.block-controls) .md-body :deep(h2::before) { content: 'H2'; }
.md-editor-wrap:not(.block-controls) .md-body :deep(h3::before) { content: 'H3'; }
.md-editor-wrap:not(.block-controls) .md-body :deep(h4::before) { content: 'H4'; }
.md-editor-wrap:not(.block-controls) .md-body :deep(:is(h1, h2, h3, h4):hover::before) {
  opacity: 1;
}
.block-drag-handle button, .block-grip {
  display: grid;
  place-items: center;
  width: 21px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: inherit;
  font-size: var(--wao-font-section);
}
.block-drag-handle button { cursor: pointer; }
.block-grip { pointer-events: auto; cursor: grab; border: 1px solid transparent; box-sizing: border-box; }
.block-grip:focus-visible { outline: none; box-shadow: var(--wao-focus-ring); }
.block-drag-handle button:hover, .block-drag-handle:hover .block-grip { color: var(--wao-text); background: var(--wao-bg-hover); }
.block-grip[aria-expanded='true'] { color: var(--wao-primary-text); background: var(--wao-primary-soft); border-color: var(--wao-primary-line); }
.block-drag-handle:active, .block-grip:active { cursor: grabbing; }
.smart-paste-toast {
  position: sticky;
  bottom: 12px;
  z-index: 20;
  width: max-content;
  max-width: calc(100% - 24px);
  margin: 8px auto 0;
  padding: 6px 14px;
  display: flex;
  align-items: center;
  gap: 8px;
  border: 1px solid var(--wao-doc-toast-border);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-doc-toast-bg);
  color: var(--wao-doc-toast-text);
  box-shadow: var(--wao-doc-toast-shadow);
  font-family: var(--wao-font);
  font-size: var(--wao-font-caption);
  line-height: 1.4;
}
.smart-paste-dot { opacity: 0.6; }
.smart-paste-revert {
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--wao-doc-toast-action);
  font: inherit;
  font-weight: 600;
  text-decoration: underline;
  text-underline-offset: 2px;
  cursor: pointer;
}
.smart-paste-revert:hover,
.smart-paste-revert:focus-visible {
  color: var(--wao-doc-toast-action-hover);
  outline: none;
}
.smart-paste-revert:focus-visible {
  box-shadow: var(--wao-focus-ring);
  border-radius: var(--wao-radius-checkbox);
}
.writing .image-upload { border: 0; background: transparent; color: var(--wao-text-3); font-size: var(--wao-font-help); }
.writing .image-upload:hover { color: var(--wao-text); background: var(--wao-bg-hover); }
@media (hover: none), (max-width: 600px) {
  .md-editor-wrap.block-controls { margin-inline-start: 0; }
  .block-controls .md-body { padding-inline-start: 0; }
  .block-drag-handle { display: none; }
  .writing .md-body :deep(.tiptap[contenteditable="true"]) { font-size: var(--wao-font-reading); }
}
.image-lightbox img { transform-origin: center; }
.md-body :deep(.ProseMirror a.wao-wikilink-pill),
.md-body :deep(.tiptap a.wao-wikilink-pill),
.md-body :deep(a.wao-wikilink-pill) {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 8px;
  margin-inline: 1px;
  border: 1px solid var(--wao-primary-line);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-size: 0.92em;
  font-weight: 500;
  line-height: 1.45;
  text-decoration: none;
  text-decoration-line: none;
  vertical-align: baseline;
  cursor: pointer;
}
.md-body :deep(.ProseMirror a.wao-wikilink-pill:hover),
.md-body :deep(.tiptap a.wao-wikilink-pill:hover),
.md-body :deep(a.wao-wikilink-pill:hover) {
  background: var(--wao-primary-soft-2);
  text-decoration: none;
  text-decoration-line: none;
}
.md-body :deep(a.wao-wikilink-pill[data-wao-link-type]::before) {
  content: '';
  display: inline-block;
  flex: none;
  width: 13px;
  height: 13px;
  background-color: currentColor;
  -webkit-mask-repeat: no-repeat;
  mask-repeat: no-repeat;
  -webkit-mask-position: center;
  mask-position: center;
  -webkit-mask-size: contain;
  mask-size: contain;
}
.md-body :deep(a.wao-wikilink-pill[data-wao-link-type='doc']::before) {
  -webkit-mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='%23000' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M4 2.5h5.5L12.5 5.5v8a1 1 0 0 1-1 1h-7.5a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1z'/%3E%3Cpath d='M9.5 2.5v3h3'/%3E%3Cpath d='M5.5 8.5h5M5.5 11h3.5'/%3E%3C/svg%3E");
  mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='%23000' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M4 2.5h5.5L12.5 5.5v8a1 1 0 0 1-1 1h-7.5a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1z'/%3E%3Cpath d='M9.5 2.5v3h3'/%3E%3Cpath d='M5.5 8.5h5M5.5 11h3.5'/%3E%3C/svg%3E");
}
.md-body :deep(a.wao-wikilink-pill[data-wao-link-type='note']::before) {
  -webkit-mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='%23000' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Crect x='2.5' y='2.5' width='11' height='11' rx='2'/%3E%3Cpath d='M5.5 6h5M5.5 8.5h5M5.5 11h3'/%3E%3C/svg%3E");
  mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='%23000' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Crect x='2.5' y='2.5' width='11' height='11' rx='2'/%3E%3Cpath d='M5.5 6h5M5.5 8.5h5M5.5 11h3'/%3E%3C/svg%3E");
}
.md-body :deep(a.wao-wikilink-pill[data-wao-link-type='task']::before) {
  -webkit-mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='%23000' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Crect x='2.5' y='2.5' width='11' height='11' rx='2.5'/%3E%3Cpath d='M5.3 8.2l1.9 1.9 3.5-3.7'/%3E%3C/svg%3E");
  mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='%23000' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Crect x='2.5' y='2.5' width='11' height='11' rx='2.5'/%3E%3Cpath d='M5.3 8.2l1.9 1.9 3.5-3.7'/%3E%3C/svg%3E");
}
</style>
