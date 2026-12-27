import type { NavigateDirection } from './commands'

export type MindMapInteractionMode = 'canvas' | 'focus' | 'edit'

export const IME_ENTER_GUARD_MS = 80
export const SPACE_SHORT_PRESS_MS = 200

export interface ImeGuardState {
  composing: boolean
  lastCompositionEndAt: number
}

export interface SpacePressState {
  active: boolean
  downAt: number
  pointerMoved: boolean
}

export interface MindMapKeyInput {
  key: string
  keyCode?: number
  ctrlKey?: boolean
  metaKey?: boolean
  shiftKey?: boolean
  altKey?: boolean
  repeat?: boolean
  isComposing?: boolean
  now: number
}

export type MindMapKeyDecision =
  | { action: 'passthrough' }
  | { action: 'add-child' }
  | { action: 'add-sibling-after' }
  | { action: 'add-sibling-before' }
  | { action: 'add-parent' }
  | { action: 'navigate'; direction: NavigateDirection }
  | { action: 'reorder'; delta: -1 | 1 }
  | { action: 'delete-subtree' }
  | { action: 'delete-lift-children' }
  | { action: 'toggle-collapse' }
  | { action: 'toggle-collapse-all' }
  | { action: 'enter-edit'; initialChar?: string }
  | { action: 'exit-focus' }
  | { action: 'commit-edit' }
  | { action: 'commit-and-add-child' }
  | { action: 'insert-newline' }

export function createImeGuardState(): ImeGuardState {
  return { composing: false, lastCompositionEndAt: -Infinity }
}

export function markCompositionStart(state: ImeGuardState): void {
  state.composing = true
}

export function markCompositionEnd(state: ImeGuardState, now: number): void {
  state.lastCompositionEndAt = now
  state.composing = false
}

export function isImeProtected(event: Pick<MindMapKeyInput, 'key' | 'keyCode' | 'isComposing' | 'now'>, ime: ImeGuardState): boolean {
  if (event.isComposing || event.keyCode === 229 || event.key === 'Process' || ime.composing) {
    return true
  }
  if (event.key === 'Enter' && event.now - ime.lastCompositionEndAt < IME_ENTER_GUARD_MS) {
    return true
  }
  return false
}

export function createSpacePressState(): SpacePressState {
  return { active: false, downAt: 0, pointerMoved: false }
}

export function beginSpacePress(state: SpacePressState, now: number): void {
  state.active = true
  state.downAt = now
  state.pointerMoved = false
}

export function markSpacePointerMoved(state: SpacePressState): void {
  if (state.active) state.pointerMoved = true
}

/**
 * Resolves Space release in Mind Map focus mode:
 * - Short tap (< 200ms) with no pointer drag -> enter edit mode
 * - Long hold (>= 200ms) or pointer drag -> canvas pan was active, do NOT enter edit
 */
export function finishSpacePress(state: SpacePressState, now: number): boolean {
  if (!state.active) return false
  const shouldEdit = !state.pointerMoved && now - state.downAt < SPACE_SHORT_PRESS_MS
  state.active = false
  state.pointerMoved = false
  return shouldEdit
}

/**
 * Pure three-state keyboard resolver:
 * - 'canvas': 100% passthrough to Excalidraw
 * - 'focus': Xmind mind-flow keys + direct typing without swallowing first char
 * - 'edit': Enter commits, Tab commits + adds child, Shift/Cmd+Enter newline, Esc commits
 */
export function resolveMindMapKeyDown(
  mode: MindMapInteractionMode,
  event: MindMapKeyInput,
  ime: ImeGuardState,
): MindMapKeyDecision {
  if (mode === 'canvas') return { action: 'passthrough' }
  if (isImeProtected(event, ime)) return { action: 'passthrough' }

  const mod = Boolean(event.metaKey || event.ctrlKey)
  const shift = Boolean(event.shiftKey)
  const alt = Boolean(event.altKey)

  if (mode === 'edit') {
    if (event.key === 'Tab' && !mod && !alt) {
      return { action: 'commit-and-add-child' }
    }
    if (event.key === 'Enter') {
      if (shift || mod) return { action: 'insert-newline' }
      return { action: 'commit-edit' }
    }
    if (event.key === 'Escape') {
      return { action: 'commit-edit' }
    }
    return { action: 'passthrough' }
  }

  // mode === 'focus'
  if (event.key === 'Escape') {
    return { action: 'exit-focus' }
  }
  if (event.key === 'Tab' && !mod && !alt) {
    return { action: 'add-child' }
  }
  if (event.key === 'Enter') {
    if (mod && !alt) return { action: 'add-parent' }
    if (shift && !alt) return { action: 'add-sibling-before' }
    if (!alt) return { action: 'add-sibling-after' }
  }
  if (event.key === 'F2' && !mod && !alt && !shift) {
    return { action: 'enter-edit' }
  }
  if (event.key === 'Backspace' || event.key === 'Delete') {
    if (mod && !alt) return { action: 'delete-lift-children' }
    if (!mod && !alt) return { action: 'delete-subtree' }
  }
  if (mod && event.key === '/') {
    return alt ? { action: 'toggle-collapse-all' } : { action: 'toggle-collapse' }
  }
  if (alt && !mod && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
    return { action: 'reorder', delta: event.key === 'ArrowUp' ? -1 : 1 }
  }
  if (!mod && !alt && !shift) {
    if (event.key === 'ArrowUp') return { action: 'navigate', direction: 'up' }
    if (event.key === 'ArrowDown') return { action: 'navigate', direction: 'down' }
    if (event.key === 'ArrowLeft') return { action: 'navigate', direction: 'left' }
    if (event.key === 'ArrowRight') return { action: 'navigate', direction: 'right' }
  }
  if (!mod && !alt && event.key.length === 1 && event.key !== ' ') {
    return { action: 'enter-edit', initialChar: event.key }
  }
  return { action: 'passthrough' }
}
