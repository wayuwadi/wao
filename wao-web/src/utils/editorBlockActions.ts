import type { Editor, JSONContent } from '@tiptap/core'
import { Fragment, Node as ProseMirrorNode } from '@tiptap/pm/model'
import { NodeSelection, Selection, TextSelection, type EditorState } from '@tiptap/pm/state'
import { closeHistory } from '@tiptap/pm/history'

export const BLOCK_GRIP_DRAG_THRESHOLD = 5

export interface PointerPoint {
  x: number
  y: number
}

/** 根据按下与抬起位移判断左缘 6 点手柄是「单击」还是「拖拽」。 */
export function isBlockGripClick(
  down: PointerPoint | null,
  up: PointerPoint,
  threshold = BLOCK_GRIP_DRAG_THRESHOLD,
): boolean {
  if (!down) return true
  return Math.hypot(up.x - down.x, up.y - down.y) <= threshold
}

export type BlockConvertType =
  | 'paragraph'
  | 'h1'
  | 'h2'
  | 'h3'
  | 'bulletList'
  | 'orderedList'
  | 'taskList'
  | 'blockquote'
  | 'callout'
  | 'codeBlock'

export interface ResolvedBlockTarget {
  /** 目标块在文档中的起始位置（节点外侧 before pos）。 */
  pos: number
  /** 目标块节点。 */
  node: ProseMirrorNode
  /** 父容器节点（doc 或 list 节点）。 */
  parent: ProseMirrorNode
  /** 父容器深度（0 表示 doc，>0 表示列表容器）。 */
  parentDepth: number
  /** 目标块在父容器中的子节点索引。 */
  index: number
}

export interface BlockMenuState {
  pos: number
  currentType: BlockConvertType | null
  canConvert: boolean
  canMoveUp: boolean
  canMoveDown: boolean
  canDuplicate: boolean
  canDelete: boolean
}

const LIST_ITEM_TYPES = new Set(['listItem', 'taskItem'])
const CONVERTIBLE_TYPES = new Set([
  'paragraph',
  'heading',
  'bulletList',
  'orderedList',
  'taskList',
  'blockquote',
  'callout',
  'codeBlock',
])

/**
 * 解析当前可操作的目标块：
 * - 传入 `explicitPos`（来自左缘手柄）时锁定该位置的顶层块；
 * - 键盘快捷键触发时：若光标在列表项内，则锁定当前层级的 `listItem` / `taskItem`，
 *   否则锁定顶层块（depth === 1）。
 */
export function resolveBlockTarget(state: EditorState, explicitPos?: number): ResolvedBlockTarget | null {
  const { doc } = state
  if (typeof explicitPos === 'number' && explicitPos >= 0 && explicitPos < doc.content.size) {
    const direct = doc.nodeAt(explicitPos)
    if (direct) {
      let cursor = 0
      for (let i = 0; i < doc.childCount; i++) {
        const child = doc.child(i)
        if (cursor === explicitPos) {
          return { pos: cursor, node: child, parent: doc, parentDepth: 0, index: i }
        }
        if (explicitPos > cursor && explicitPos < cursor + child.nodeSize) {
          return { pos: cursor, node: child, parent: doc, parentDepth: 0, index: i }
        }
        cursor += child.nodeSize
      }
    }
    try {
      const $resolved = doc.resolve(explicitPos)
      if ($resolved.depth >= 1) {
        const index = $resolved.index(0)
        return {
          pos: $resolved.before(1),
          node: doc.child(index),
          parent: doc,
          parentDepth: 0,
          index,
        }
      }
    } catch {
      return null
    }
  }

  const { selection } = state
  if (selection instanceof NodeSelection && selection.$from.depth === 0) {
    const index = selection.$from.index(0)
    if (index >= 0 && index < doc.childCount) {
      return {
        pos: selection.from,
        node: selection.node,
        parent: doc,
        parentDepth: 0,
        index,
      }
    }
  }

  const { $from } = selection
  // 键盘操作在列表项内优先针对当前层级列表项，避免破坏父子嵌套。
  for (let depth = $from.depth; depth >= 1; depth--) {
    const node = $from.node(depth)
    if (LIST_ITEM_TYPES.has(node.type.name)) {
      const parentDepth = depth - 1
      return {
        pos: $from.before(depth),
        node,
        parent: $from.node(parentDepth),
        parentDepth,
        index: $from.index(parentDepth),
      }
    }
  }

  if ($from.depth >= 1) {
    const index = $from.index(0)
    return {
      pos: $from.before(1),
      node: doc.child(index),
      parent: doc,
      parentDepth: 0,
      index,
    }
  }

  return null
}

function detectCurrentType(node: ProseMirrorNode): BlockConvertType | null {
  switch (node.type.name) {
    case 'paragraph':
      return 'paragraph'
    case 'heading': {
      const level = Number(node.attrs?.level)
      if (level === 1) return 'h1'
      if (level === 2) return 'h2'
      if (level === 3) return 'h3'
      return null
    }
    case 'bulletList':
      return 'bulletList'
    case 'orderedList':
      return 'orderedList'
    case 'taskList':
      return 'taskList'
    case 'blockquote':
      return 'blockquote'
    case 'callout':
      return 'callout'
    case 'codeBlock':
      return 'codeBlock'
    default:
      return null
  }
}

export function getBlockMenuState(editor: Editor, explicitPos?: number): BlockMenuState | null {
  const target = resolveBlockTarget(editor.state, explicitPos)
  if (!target) return null
  return {
    pos: target.pos,
    currentType: detectCurrentType(target.node),
    canConvert: CONVERTIBLE_TYPES.has(target.node.type.name),
    canMoveUp: target.index > 0,
    canMoveDown: target.index < target.parent.childCount - 1,
    canDuplicate: true,
    canDelete: true,
  }
}

/** 递归移除复制副本中的 uid，交给 UniqueID 生成新标识。 */
function stripUid(json: JSONContent): JSONContent {
  const next: JSONContent = { ...json }
  if (next.attrs && 'uid' in next.attrs) {
    const rest = { ...next.attrs }
    delete rest.uid
    next.attrs = rest
  }
  if (Array.isArray(next.content)) {
    next.content = next.content.map(stripUid)
  }
  return next
}

function selectInsideNode(
  doc: ProseMirrorNode,
  pos: number,
  node: ProseMirrorNode,
): Selection {
  if (node.isAtom || !node.isBlock) {
    return NodeSelection.create(doc, pos)
  }
  const innerPos = Math.min(pos + 1, doc.content.size)
  try {
    return TextSelection.near(doc.resolve(innerPos), 1)
  } catch {
    return NodeSelection.create(doc, pos)
  }
}

/**
 * 上移（-1）或下移（1）当前顶层块或同级列表项。
 * 单步事务 + closeHistory 保证 Cmd/Ctrl+Z 完整撤销，并保持选区与光标跟随。
 */
export function moveBlock(editor: Editor, direction: -1 | 1, explicitPos?: number): boolean {
  if (!editor.isEditable) return false
  const { state, view } = editor
  const target = resolveBlockTarget(state, explicitPos)
  if (!target) return false

  const siblingIndex = target.index + direction
  if (siblingIndex < 0 || siblingIndex >= target.parent.childCount) return false

  const siblingNode = target.parent.child(siblingIndex)
  const firstPos = direction === -1 ? target.pos - siblingNode.nodeSize : target.pos
  const firstNode = direction === -1 ? siblingNode : target.node
  const secondNode = direction === -1 ? target.node : siblingNode
  const rangeEnd = firstPos + firstNode.nodeSize + secondNode.nodeSize

  const newTargetPos = direction === -1 ? firstPos : firstPos + siblingNode.nodeSize
  const delta = newTargetPos - target.pos

  const prevSel = state.selection
  const selInsideTarget =
    prevSel.from >= target.pos && prevSel.to <= target.pos + target.node.nodeSize

  view.dispatch(closeHistory(state.tr))
  const tr = editor.state.tr.replaceWith(
    firstPos,
    rangeEnd,
    Fragment.from([secondNode, firstNode]),
  )

  if (prevSel instanceof NodeSelection && prevSel.from === target.pos) {
    tr.setSelection(NodeSelection.create(tr.doc, newTargetPos))
  } else if (selInsideTarget) {
    const nextAnchor = Math.max(0, Math.min(tr.doc.content.size, prevSel.anchor + delta))
    const nextHead = Math.max(0, Math.min(tr.doc.content.size, prevSel.head + delta))
    try {
      tr.setSelection(TextSelection.create(tr.doc, nextAnchor, nextHead))
    } catch {
      tr.setSelection(selectInsideNode(tr.doc, newTargetPos, target.node))
    }
  } else {
    tr.setSelection(selectInsideNode(tr.doc, newTargetPos, target.node))
  }

  tr.scrollIntoView()
  view.dispatch(tr)
  view.dispatch(closeHistory(editor.state.tr))
  return true
}

/**
 * 在当前块（或当前列表项）下方复制一份副本并聚焦过去。
 * 单步可撤销，且自动清理副本的 uid。
 */
export function duplicateBlock(editor: Editor, explicitPos?: number): boolean {
  if (!editor.isEditable) return false
  const { state, view } = editor
  const target = resolveBlockTarget(state, explicitPos)
  if (!target) return false

  let copy: ProseMirrorNode
  try {
    copy = ProseMirrorNode.fromJSON(state.schema, stripUid(target.node.toJSON() as JSONContent))
  } catch {
    return false
  }

  const insertPos = target.pos + target.node.nodeSize
  view.dispatch(closeHistory(state.tr))
  const tr = editor.state.tr.insert(insertPos, copy)
  tr.setSelection(selectInsideNode(tr.doc, insertPos, copy))
  tr.scrollIntoView()
  view.dispatch(tr)
  view.dispatch(closeHistory(editor.state.tr))
  return true
}

/**
 * 删除指定位置（或当前）块，单步可撤销。
 */
export function deleteBlock(editor: Editor, explicitPos?: number): boolean {
  if (!editor.isEditable) return false
  const { state, view } = editor
  const target = resolveBlockTarget(state, explicitPos)
  if (!target) return false

  const endPos = target.pos + target.node.nodeSize
  view.dispatch(closeHistory(state.tr))
  const tr = editor.state.tr
  if (target.parentDepth === 0 && state.doc.childCount === 1) {
    const emptyParagraph = state.schema.nodes.paragraph?.createAndFill()
    if (!emptyParagraph) return false
    tr.replaceWith(target.pos, endPos, emptyParagraph)
    tr.setSelection(TextSelection.near(tr.doc.resolve(1)))
  } else {
    tr.delete(target.pos, endPos)
    const fallbackPos = Math.min(target.pos, tr.doc.content.size)
    try {
      tr.setSelection(TextSelection.near(tr.doc.resolve(fallbackPos)))
    } catch {
      /* keep ProseMirror default selection */
    }
  }
  tr.scrollIntoView()
  view.dispatch(tr)
  view.dispatch(closeHistory(editor.state.tr))
  return true
}

/**
 * 将当前块或指定位置的块转换为目标块类型，单步可撤销。
 */
export function convertBlockType(
  editor: Editor,
  type: BlockConvertType,
  explicitPos?: number,
): boolean {
  if (!editor.isEditable) return false
  const { state, view } = editor
  const target = resolveBlockTarget(state, explicitPos)
  if (!target || !CONVERTIBLE_TYPES.has(target.node.type.name)) return false

  const currentType = detectCurrentType(target.node)
  if (currentType === type) return true

  view.dispatch(closeHistory(state.tr))

  // 先把选区落到目标块内部（若由外部手柄触发），但把整次转换压入同一个撤销边界。
  const runChain = () => {
    // 特殊情况 1：转为 callout（把块包裹进提示块，或从引用直接替换为提示块保留全部子内容）
    if (type === 'callout') {
      const calloutType = editor.state.schema.nodes.callout
      if (!calloutType) return false
      const freshTarget = resolveBlockTarget(editor.state, explicitPos)
      if (!freshTarget) return false
      if (freshTarget.node.type.name === 'callout') return true
      const children =
        freshTarget.node.type.name === 'blockquote'
          ? freshTarget.node.content
          : Fragment.from(freshTarget.node)
      const calloutNode = calloutType.create({ kind: 'info' }, children)
      const tr = editor.state.tr.replaceWith(
        freshTarget.pos,
        freshTarget.pos + freshTarget.node.nodeSize,
        calloutNode,
      )
      tr.setSelection(selectInsideNode(tr.doc, freshTarget.pos, calloutNode))
      tr.scrollIntoView()
      editor.view.dispatch(tr)
      return true
    }

    // 特殊情况 2：从 callout 转换为其他类型，先原位拆壳再应用目标块类型
    if (target.node.type.name === 'callout') {
      const calloutContent = target.node.content
      if (type === 'blockquote') {
        const quoteType = editor.state.schema.nodes.blockquote
        if (!quoteType) return false
        const quoteNode = quoteType.create(null, calloutContent)
        const tr = editor.state.tr.replaceWith(
          target.pos,
          target.pos + target.node.nodeSize,
          quoteNode,
        )
        tr.setSelection(selectInsideNode(tr.doc, target.pos, quoteNode))
        editor.view.dispatch(tr)
        return true
      }
      // 拆掉 callout 外壳后再通过 chain 转换为正文/标题/列表/代码块
      const unwrappedTr = editor.state.tr.replaceWith(
        target.pos,
        target.pos + target.node.nodeSize,
        calloutContent,
      )
      unwrappedTr.setSelection(TextSelection.near(unwrappedTr.doc.resolve(Math.min(target.pos + 1, unwrappedTr.doc.content.size))))
      editor.view.dispatch(unwrappedTr)
    } else if (typeof explicitPos === 'number') {
      // 将选区覆盖整个目标块文本（如多行列表项都能整块转换）
      const fromPos = Math.min(target.pos + 1, editor.state.doc.content.size)
      const toPos = Math.max(fromPos, Math.min(target.pos + target.node.nodeSize - 1, editor.state.doc.content.size))
      const selFrom = TextSelection.near(editor.state.doc.resolve(fromPos), 1).from
      const selTo = TextSelection.near(editor.state.doc.resolve(toPos), -1).to
      const tr = editor.state.tr.setSelection(
        TextSelection.create(editor.state.doc, Math.min(selFrom, selTo), Math.max(selFrom, selTo)),
      )
      tr.setMeta('addToHistory', false)
      editor.view.dispatch(tr)
    }

    const chain = editor.chain().focus()
    switch (type) {
      case 'paragraph':
        return chain.clearNodes().setParagraph().run()
      case 'h1':
        return chain.clearNodes().setHeading({ level: 1 }).run()
      case 'h2':
        return chain.clearNodes().setHeading({ level: 2 }).run()
      case 'h3':
        return chain.clearNodes().setHeading({ level: 3 }).run()
      case 'bulletList':
        return chain.clearNodes().toggleBulletList().run()
      case 'orderedList':
        return chain.clearNodes().toggleOrderedList().run()
      case 'taskList':
        return chain.clearNodes().toggleTaskList().run()
      case 'blockquote':
        return chain.clearNodes().setBlockquote().run()
      case 'codeBlock':
        return chain.clearNodes().setCodeBlock().run()
      default:
        return false
    }
  }

  const ok = runChain()
  view.dispatch(closeHistory(editor.state.tr))
  return ok
}
