import type { Point, Rect, SnapElementNode, SnapElementRect, SnapHierarchyNode, SnapTarget, SnapWindowRect } from './types'

const NOISE_ROLES = new Set([
  'AXStaticText',
  'AXSplitter',
  'AXScrollBar',
  'AXValueIndicator',
  'AXDisclosureTriangle',
  'AXBusyIndicator',
  'AXRelevanceIndicator',
  'AXCheckBox',
  'AXRadioButton',
  'AXIncrementor',
  'AXLink',
])

const LANDMARK_LABELS: Record<string, string> = {
  AXLandmarkNavigation: '导航区',
  AXLandmarkMain: '主内容区',
  AXLandmarkComplementary: '侧栏',
  AXDocumentArticle: '正文块',
}

const ROLE_LABELS: Record<string, string> = {
  AXGroup: '区块',
  AXScrollArea: '滚动区',
  AXSplitGroup: '分栏区',
  AXTabGroup: '标签页',
  AXToolbar: '工具栏',
  AXTable: '列表区',
  AXList: '列表区',
  AXOutline: '列表区',
  AXRow: '列表项',
  AXCell: '列表项',
  AXWebArea: '网页区',
  AXTextArea: '文本区',
  AXTextField: '文本区',
  AXImage: '图片',
  AXSheet: '浮层',
  AXPopover: '浮层',
  AXDialog: '浮层',
  AXButton: '按钮',
  AXPopUpButton: '按钮',
  AXMenuButton: '按钮',
  AXWindow: '窗口',
  AXStaticText: '文本',
  AXLink: '文本',
}

const HIGH_SEMANTIC_ROLES = new Set([
  'AXSplitGroup',
  'AXScrollArea',
  'AXToolbar',
  'AXTabGroup',
  'AXTable',
  'AXList',
  'AXOutline',
  'AXWebArea',
])

const MID_SEMANTIC_ROLES = new Set([
  'AXRow',
  'AXCell',
  'AXTextArea',
  'AXTextField',
  'AXImage',
  'AXButton',
  'AXPopUpButton',
  'AXMenuButton',
  'AXSheet',
  'AXPopover',
  'AXDialog',
])

export function axRoleLabel(role?: string, subrole?: string): string {
  if (subrole && LANDMARK_LABELS[subrole]) return LANDMARK_LABELS[subrole]!
  if (role && ROLE_LABELS[role]) return ROLE_LABELS[role]!
  return '区块'
}

function semanticPriority(node: Pick<SnapHierarchyNode, 'kind' | 'role' | 'subrole'>): number {
  if (node.kind === 'screen') return 5
  if (node.kind === 'window' || node.role === 'AXWindow') return 4
  if (node.subrole && LANDMARK_LABELS[node.subrole]) return 3
  if (node.role && HIGH_SEMANTIC_ROLES.has(node.role)) return 3
  if (node.role && MID_SEMANTIC_ROLES.has(node.role)) return 2
  if (node.role === 'AXGroup') return 1
  return 0
}

export function rectArea(r: Rect): number {
  return Math.max(0, r.width) * Math.max(0, r.height)
}

export function rectIntersectionArea(a: Rect, b: Rect): number {
  const left = Math.max(a.x, b.x)
  const top = Math.max(a.y, b.y)
  const right = Math.min(a.x + a.width, b.x + b.width)
  const bottom = Math.min(a.y + a.height, b.y + b.height)
  if (right <= left || bottom <= top) return 0
  return (right - left) * (bottom - top)
}

export function rectIoU(a: Rect, b: Rect): number {
  const inter = rectIntersectionArea(a, b)
  if (inter <= 0) return 0
  const union = rectArea(a) + rectArea(b) - inter
  return union > 0 ? inter / union : 0
}

export function rectUnion(a: Rect, b: Rect): Rect {
  const x = Math.min(a.x, b.x)
  const y = Math.min(a.y, b.y)
  const right = Math.max(a.x + a.width, b.x + b.width)
  const bottom = Math.max(a.y + a.height, b.y + b.height)
  return { x, y, width: right - x, height: bottom - y }
}

export function rectContains(outer: Rect, inner: Rect, tolerance = 0): boolean {
  return (
    outer.x <= inner.x + tolerance &&
    outer.y <= inner.y + tolerance &&
    outer.x + outer.width >= inner.x + inner.width - tolerance &&
    outer.y + outer.height >= inner.y + inner.height - tolerance
  )
}

function pointInside(pt: Point, rect: Rect, tolerance = 0): boolean {
  return (
    pt.x >= rect.x - tolerance &&
    pt.x <= rect.x + rect.width + tolerance &&
    pt.y >= rect.y - tolerance &&
    pt.y <= rect.y + rect.height + tolerance
  )
}

export function distanceToRect(pt: Point, rect: Rect): number {
  const dx = pt.x < rect.x ? rect.x - pt.x : pt.x > rect.x + rect.width ? pt.x - (rect.x + rect.width) : 0
  const dy = pt.y < rect.y ? rect.y - pt.y : pt.y > rect.y + rect.height ? pt.y - (rect.y + rect.height) : 0
  return Math.hypot(dx, dy)
}

function clipToBounds(rect: Rect, bounds: Rect): Rect | null {
  const x = Math.max(bounds.x, rect.x)
  const y = Math.max(bounds.y, rect.y)
  const right = Math.min(bounds.x + bounds.width, rect.x + rect.width)
  const bottom = Math.min(bounds.y + bounds.height, rect.y + rect.height)
  const width = right - x
  const height = bottom - y
  if (width < 4 || height < 4) return null
  return { x, y, width, height }
}

function sameWindow(a: Rect | null, b: Rect | null): boolean {
  if (!a && !b) return true
  if (!a || !b) return false
  return Math.abs(a.x - b.x) <= 2 && Math.abs(a.y - b.y) <= 2 &&
    Math.abs(a.width - b.width) <= 2 && Math.abs(a.height - b.height) <= 2
}

export function isCoarseSemanticNode(
  node: SnapElementNode,
  windowRect?: Rect | null,
  mode: 'hover' | 'space-grab' = 'hover',
): boolean {
  const { width, height, role, subrole } = node
  if (width < 4 || height < 4) return false
  const hasLandmark = Boolean(subrole && LANDMARK_LABELS[subrole])
  if (role && NOISE_ROLES.has(role) && !hasLandmark) return false
  if (role === 'AXImage') return width >= 64 && height >= 64
  if (role === 'AXRow' || role === 'AXCell') return width >= 80 && height >= 24
  const area = width * height
  const minSide = Math.min(width, height)
  const maxSide = Math.max(width, height)
  if (windowRect && rectArea(windowRect) > 0 && role === 'AXWindow') return true
  if (mode === 'space-grab') {
    return minSide >= 28 && area >= 2400
  }
  return minSide >= 24 && maxSide >= 48 && area >= 1600
}

export interface CoarseTargetResult {
  target: SnapTarget
  fineLeaf: SnapElementNode | null
  matchedNode: SnapElementNode | null
}

function nodeToTarget(node: SnapElementNode): SnapTarget {
  return {
    x: node.x,
    y: node.y,
    width: node.width,
    height: node.height,
    kind: 'element',
    label: axRoleLabel(node.role, node.subrole),
    role: node.role,
    subrole: node.subrole,
  }
}

export function pickCoarseViewTarget(
  cursor: Point,
  viewport: Rect,
  windows: SnapWindowRect[],
  rawHit: SnapElementRect | null,
  preferWindow: boolean,
  mode: 'hover' | 'space-grab' = 'hover',
): CoarseTargetResult {
  const topWin = windows.find((w) => pointInside(cursor, w)) ?? null
  const topWinClipped = topWin ? clipToBounds(topWin, viewport) : null
  const winArea = topWinClipped ? rectArea(topWinClipped) : rectArea(viewport)
  const maxRatio = mode === 'space-grab' ? 0.85 : 0.75

  if (!preferWindow && rawHit) {
    const rawNodes: SnapElementNode[] = [rawHit, ...(rawHit.parents ?? [])]
    const candidates: SnapElementNode[] = []
    for (const node of rawNodes) {
      const clipped = clipToBounds(node, viewport)
      if (!clipped) continue
      if (!pointInside(cursor, clipped, 2)) continue
      if (topWinClipped && !rectContains(topWinClipped, clipped, 2)) continue
      candidates.push({ ...clipped, role: node.role, subrole: node.subrole })
    }

    if (candidates.length) {
      const first = candidates[0]!
      const findMatch = (targetMode: 'hover' | 'space-grab') => {
        for (let i = 0; i < candidates.length; i++) {
          const cand = candidates[i]!
          if (!isCoarseSemanticNode(cand, topWinClipped, targetMode)) continue
          const area = rectArea(cand)
          if (winArea > 0 && area > winArea * maxRatio) {
            // Avoid jumping from a tiny leaf straight to a near-full-window wrapper.
            let bestSub: SnapElementNode | null = null
            for (let j = i - 1; j >= 0; j--) {
              const sub = candidates[j]!
              const subArea = rectArea(sub)
              if (Math.min(sub.width, sub.height) >= 16 && subArea <= winArea * maxRatio) {
                if (!bestSub || subArea > rectArea(bestSub)) bestSub = sub
              }
            }
            return bestSub ?? cand
          }
          return cand
        }
        return null
      }

      const matched = findMatch(mode) ?? (mode === 'space-grab' ? findMatch('hover') : null)
      if (matched) {
        const isCoarser = rectArea(matched) > rectArea(first) * 1.12 && rectIoU(matched, first) < 0.88
        return {
          target: nodeToTarget(matched),
          fineLeaf: isCoarser ? first : null,
          matchedNode: matched,
        }
      }
      // If no coarse semantic container exists inside the window, prefer the window fallback
      // unless a reasonable non-tiny node is present.
      const fallbackEl = [...candidates].reverse().find(c => Math.min(c.width, c.height) >= 16 && rectArea(c) <= winArea * maxRatio)
      if (fallbackEl) {
        const isCoarser = rectArea(fallbackEl) > rectArea(first) * 1.12 && rectIoU(fallbackEl, first) < 0.88
        return {
          target: nodeToTarget(fallbackEl),
          fineLeaf: isCoarser ? first : null,
          matchedNode: fallbackEl,
        }
      }
    }
  }

  if (topWinClipped) {
    return {
      target: {
        ...topWinClipped,
        kind: 'window',
        label: topWin?.owner || topWin?.title || '应用窗口',
      },
      fineLeaf: null,
      matchedNode: null,
    }
  }
  return {
    target: {
      ...viewport,
      kind: 'screen',
      label: '全屏',
    },
    fineLeaf: null,
    matchedNode: null,
  }
}

export interface SelectionHierarchyResult {
  chain: SnapHierarchyNode[]
  fineDrillNode: SnapHierarchyNode | null
}

function effectiveStep(prev: SnapHierarchyNode, next: SnapHierarchyNode): boolean {
  const prevArea = Math.max(1, rectArea(prev))
  const nextArea = Math.max(1, rectArea(next))
  const areaDiff = nextArea - prevArea
  const areaRatio = nextArea / prevArea
  const maxAxisExpand = Math.max(
    prev.x - next.x,
    prev.y - next.y,
    (next.x + next.width) - (prev.x + prev.width),
    (next.y + next.height) - (prev.y + prev.height),
  )
  if (next.kind === 'screen') return areaRatio >= 1.02 || maxAxisExpand >= 4
  if (next.kind === 'window') return areaRatio >= 1.04 || maxAxisExpand >= 6
  return (areaRatio >= 1.15 && areaDiff >= 1200) || (maxAxisExpand >= 14 && areaRatio >= 1.08)
}

export function buildSelectionHierarchy(
  baseRect: Rect,
  rawHit: SnapElementRect | null,
  windows: SnapWindowRect[],
  viewport: Rect,
  options?: {
    baseKind?: 'element' | 'window' | 'screen'
    baseLabel?: string
    baseRole?: string
    baseSubrole?: string
    fineLeaf?: SnapElementNode | null
  },
): SelectionHierarchyResult {
  const clampedBase = clipToBounds(baseRect, viewport) ?? { ...viewport }
  const baseArea = Math.max(1, rectArea(clampedBase))

  const baseNode: SnapHierarchyNode = {
    ...clampedBase,
    kind: options?.baseKind ?? 'element',
    label: options?.baseLabel ?? (options?.baseRole ? axRoleLabel(options.baseRole, options.baseSubrole) : '选区'),
    role: options?.baseRole,
    subrole: options?.baseSubrole,
    semantic: true,
  }

  const rawCandidates: SnapHierarchyNode[] = []
  if (rawHit) {
    const nodes: SnapElementNode[] = [rawHit, ...(rawHit.parents ?? [])]
    for (const node of nodes) {
      const clipped = clipToBounds(node, viewport)
      if (!clipped) continue
      const area = rectArea(clipped)
      const inter = rectIntersectionArea(clipped, clampedBase)
      const contained = rectContains(clipped, clampedBase, 2)
      // Tolerate scroll viewports slightly smaller than baseRect on one edge if covering >=85% and larger.
      const scrollEnclosing = !contained && baseArea > 0 && inter / baseArea >= 0.85 && area >= baseArea * 1.15
      if (!contained && !scrollEnclosing) continue
      const normalized = scrollEnclosing ? rectUnion(clampedBase, clipped) : clipped
      rawCandidates.push({
        ...normalized,
        kind: node.role === 'AXWindow' ? 'window' : 'element',
        label: axRoleLabel(node.role, node.subrole),
        role: node.role,
        subrole: node.subrole,
        semantic: isCoarseSemanticNode(node, null, 'hover'),
      })
    }
  }

  rawCandidates.sort((a, b) => rectArea(a) - rectArea(b))

  // First CGWindow covering >= 85% of baseRect (skip single window if free-dragged across two windows).
  const enclosingWin = windows.find((w) => {
    const clipped = clipToBounds(w, viewport)
    if (!clipped) return false
    return rectIntersectionArea(clipped, clampedBase) / baseArea >= 0.85
  })
  const enclosingWinClipped = enclosingWin ? clipToBounds(enclosingWin, viewport) : null

  const candidates: SnapHierarchyNode[] = [...rawCandidates]
  if (enclosingWinClipped) {
    const winRect = rectUnion(clampedBase, enclosingWinClipped)
    // Skip any AX nodes larger than the enclosing window unless identical.
    candidates.push({
      ...winRect,
      kind: 'window',
      label: enclosingWin?.owner || enclosingWin?.title || '应用窗口',
      role: 'AXWindow',
      semantic: true,
    })
  }
  candidates.push({
    ...viewport,
    kind: 'screen',
    label: '全屏',
    semantic: true,
  })

  // Keep candidates strictly ordered by area; screen always stays last.
  candidates.sort((a, b) => {
    if (a.kind === 'screen' && b.kind !== 'screen') return 1
    if (b.kind === 'screen' && a.kind !== 'screen') return -1
    const diff = rectArea(a) - rectArea(b)
    if (Math.abs(diff) > 1) return diff
    return semanticPriority(a) - semanticPriority(b)
  })

  const chain: SnapHierarchyNode[] = [baseNode]
  for (const cand of candidates) {
    const prev = chain[chain.length - 1]!
    const monotonicRect = rectUnion(prev, cand)
    const next: SnapHierarchyNode = { ...cand, ...monotonicRect }

    // If baseNode is basically the same box as the enclosing window/screen, upgrade its label.
    if (chain.length === 1 && rectIoU(prev, next) >= 0.92) {
      if (semanticPriority(next) > semanticPriority(prev)) {
        chain[0] = {
          ...prev,
          kind: next.kind,
          label: next.label,
          role: next.role ?? prev.role,
          subrole: next.subrole ?? prev.subrole,
        }
      }
      continue
    }

    if (rectIoU(prev, next) >= 0.92) {
      if (semanticPriority(next) >= semanticPriority(prev)) {
        chain[chain.length - 1] = {
          ...prev,
          ...monotonicRect,
          kind: next.kind,
          label: next.label,
          role: next.role ?? prev.role,
          subrole: next.subrole ?? prev.subrole,
        }
      }
      continue
    }

    if (effectiveStep(prev, next)) {
      chain.push(next)
    }
  }

  let fineDrillNode: SnapHierarchyNode | null = null
  const leaf = options?.fineLeaf
  if (leaf) {
    const clippedLeaf = clipToBounds(leaf, viewport)
    if (
      clippedLeaf &&
      rectContains(clampedBase, clippedLeaf, 2) &&
      rectIoU(clampedBase, clippedLeaf) < 0.88 &&
      rectArea(clippedLeaf) < baseArea * 0.88
    ) {
      fineDrillNode = {
        ...clippedLeaf,
        kind: 'element',
        label: axRoleLabel(leaf.role, leaf.subrole),
        role: leaf.role,
        subrole: leaf.subrole,
        semantic: false,
      }
    }
  }

  return { chain, fineDrillNode }
}

export interface HoverStabilizerOptions {
  velocityWindowMs?: number
  highSpeedPxPerMs?: number
  midSpeedPxPerMs?: number
  stopDebounceMs?: number
  midThrottleMs?: number
  coldCommitMs?: number
  dwellCommitMs?: number
  gracePeriodMs?: number
  edgeDeadzonePt?: number
  graceEscapeDistPt?: number
  windowSwitchDistPt?: number
  iouStableThreshold?: number
  queryMoveThresholdPt?: number
  wheelLockDistPt?: number
}

export interface HoverEvalInput {
  cursor: Point
  nowMs: number
  candidate: SnapTarget | null
  windows: SnapWindowRect[]
  hitInFlight: boolean
  autoSnapEnabled: boolean
}

export interface HoverEvalOutput {
  target: SnapTarget | null
  changed: boolean
  recheckAfterMs: number | null
}

export class HoverStabilizer {
  readonly opts: Required<HoverStabilizerOptions>
  private samples: Array<{ x: number; y: number; t: number }> = []
  private committed: SnapTarget | null = null
  private committedWindow: Rect | null = null
  private pending: SnapTarget | null = null
  private pendingWindow: Rect | null = null
  private pendingSince = 0
  private graceSince: number | null = null

  constructor(options: HoverStabilizerOptions = {}) {
    this.opts = {
      velocityWindowMs: options.velocityWindowMs ?? 60,
      highSpeedPxPerMs: options.highSpeedPxPerMs ?? 0.65,
      midSpeedPxPerMs: options.midSpeedPxPerMs ?? 0.20,
      stopDebounceMs: options.stopDebounceMs ?? 55,
      midThrottleMs: options.midThrottleMs ?? 90,
      coldCommitMs: options.coldCommitMs ?? 60,
      dwellCommitMs: options.dwellCommitMs ?? 120,
      gracePeriodMs: options.gracePeriodMs ?? 160,
      edgeDeadzonePt: options.edgeDeadzonePt ?? 6,
      graceEscapeDistPt: options.graceEscapeDistPt ?? 24,
      windowSwitchDistPt: options.windowSwitchDistPt ?? 28,
      iouStableThreshold: options.iouStableThreshold ?? 0.88,
      queryMoveThresholdPt: options.queryMoveThresholdPt ?? 6,
      wheelLockDistPt: options.wheelLockDistPt ?? 12,
    }
  }

  reset() {
    this.samples = []
    this.committed = null
    this.committedWindow = null
    this.pending = null
    this.pendingWindow = null
    this.pendingSince = 0
    this.graceSince = null
  }

  getCommitted(): SnapTarget | null {
    return this.committed
  }

  recordPointer(pt: Point, nowMs: number) {
    this.samples.push({ x: pt.x, y: pt.y, t: nowMs })
    const cutoff = nowMs - this.opts.velocityWindowMs
    while (this.samples.length > 2 && this.samples[0]!.t < cutoff) {
      this.samples.shift()
    }
  }

  getVelocity(nowMs: number): number {
    const cutoff = nowMs - this.opts.velocityWindowMs
    while (this.samples.length > 2 && this.samples[0]!.t < cutoff) {
      this.samples.shift()
    }
    if (this.samples.length < 2) return 0
    const first = this.samples[0]!
    const last = this.samples[this.samples.length - 1]!
    const dt = last.t - first.t
    if (dt <= 0) return 0
    if (nowMs - last.t > this.opts.velocityWindowMs) return 0
    return Math.hypot(last.x - first.x, last.y - first.y) / dt
  }

  recommendedQueryDelay(pt: Point, lastQuery: Point, nowMs: number): number | null {
    if (Math.hypot(pt.x - lastQuery.x, pt.y - lastQuery.y) < this.opts.queryMoveThresholdPt) {
      return null
    }
    const v = this.getVelocity(nowMs)
    if (v > this.opts.highSpeedPxPerMs) return null
    if (v >= this.opts.midSpeedPxPerMs) return this.opts.midThrottleMs
    return this.opts.stopDebounceMs
  }

  shouldResetWheelLevel(cursor: Point, wheelLevel: number, wheelAnchor: Rect | null): boolean {
    if (wheelLevel <= 0 || !wheelAnchor) return true
    if (pointInside(cursor, wheelAnchor, 0)) return false
    return distanceToRect(cursor, wheelAnchor) >= this.opts.wheelLockDistPt
  }

  evaluateHover(input: HoverEvalInput): HoverEvalOutput {
    const { cursor, nowMs, candidate, windows, hitInFlight, autoSnapEnabled } = input
    if (!autoSnapEnabled) {
      const changed = this.committed !== null
      this.committed = null
      this.committedWindow = null
      this.pending = null
      this.graceSince = null
      return { target: null, changed, recheckAfterMs: null }
    }

    const activeWin = windows.find((w) => pointInside(cursor, w)) ?? null
    const winRect: Rect | null = activeWin ? { x: activeWin.x, y: activeWin.y, width: activeWin.width, height: activeWin.height } : null

    // Initial cold-start commit.
    if (!this.committed) {
      if (!candidate) return { target: null, changed: false, recheckAfterMs: null }
      if (!this.pending || rectIoU(this.pending, candidate) < this.opts.iouStableThreshold) {
        this.pending = candidate
        this.pendingWindow = winRect
        this.pendingSince = nowMs
      }
      const elapsed = nowMs - this.pendingSince
      if (elapsed >= this.opts.coldCommitMs) {
        this.committed = this.pending
        this.committedWindow = this.pendingWindow
        this.pending = null
        this.graceSince = null
        return { target: this.committed, changed: true, recheckAfterMs: null }
      }
      return { target: null, changed: false, recheckAfterMs: this.opts.coldCommitMs - elapsed }
    }

    // Keep committed element anchored if candidate is virtually identical.
    if (candidate && rectIoU(this.committed, candidate) >= this.opts.iouStableThreshold) {
      this.pending = null
      this.graceSince = null
      this.committedWindow = winRect
      return { target: this.committed, changed: false, recheckAfterMs: null }
    }

    const distFromCommitted = distanceToRect(cursor, this.committed)
    const crossWindow = !sameWindow(this.committedWindow, winRect)
    const insideCommitted = distFromCommitted === 0

    // Grace period prevents flashing element -> full window -> element while moving out or IPC is in flight.
    if (
      this.committed.kind === 'element' &&
      !insideCommitted &&
      (!candidate || candidate.kind !== 'element')
    ) {
      const escaped = distFromCommitted > this.opts.graceEscapeDistPt ||
        (crossWindow && distFromCommitted > this.opts.windowSwitchDistPt)
      if (!escaped) {
        if (this.graceSince === null) this.graceSince = nowMs
        const elapsedGrace = nowMs - this.graceSince
        if (elapsedGrace < this.opts.gracePeriodMs || (hitInFlight && elapsedGrace < this.opts.gracePeriodMs)) {
          return {
            target: this.committed,
            changed: false,
            recheckAfterMs: Math.max(16, this.opts.gracePeriodMs - elapsedGrace),
          }
        }
      }
      // Grace period expired or user decisively escaped to blank/another window.
      this.graceSince = null
      if (candidate) {
        this.committed = candidate
        this.committedWindow = winRect
        this.pending = null
        return { target: this.committed, changed: true, recheckAfterMs: null }
      }
      this.committed = null
      this.committedWindow = null
      this.pending = null
      return { target: null, changed: true, recheckAfterMs: null }
    }

    // Inside edge deadzone between committed element and a different same-window element.
    if (
      !crossWindow &&
      this.committed.kind === 'element' &&
      candidate?.kind === 'element' &&
      distFromCommitted > 0 &&
      distFromCommitted <= this.opts.edgeDeadzonePt
    ) {
      // Wait for dwell to finish without instantly flipping.
      const dwell = this.opts.dwellCommitMs
      if (!this.pending || rectIoU(this.pending, candidate) < this.opts.iouStableThreshold) {
        this.pending = candidate
        this.pendingWindow = winRect
        this.pendingSince = nowMs
      }
      const elapsed = nowMs - this.pendingSince
      if (elapsed < dwell) {
        return { target: this.committed, changed: false, recheckAfterMs: dwell - elapsed }
      }
    }

    if (!candidate) {
      this.pending = null
      return { target: this.committed, changed: false, recheckAfterMs: null }
    }

    this.graceSince = null
    if (!this.pending || rectIoU(this.pending, candidate) < this.opts.iouStableThreshold || this.pending.kind !== candidate.kind) {
      this.pending = candidate
      this.pendingWindow = winRect
      this.pendingSince = nowMs
    }

    const requiredDwell = crossWindow && distFromCommitted > this.opts.windowSwitchDistPt
      ? this.opts.coldCommitMs
      : this.opts.dwellCommitMs
    const elapsed = nowMs - this.pendingSince
    if (elapsed >= requiredDwell) {
      this.committed = this.pending
      this.committedWindow = this.pendingWindow
      this.pending = null
      return { target: this.committed, changed: true, recheckAfterMs: null }
    }

    return {
      target: this.committed,
      changed: false,
      recheckAfterMs: Math.max(16, requiredDwell - elapsed),
    }
  }
}
