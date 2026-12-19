type Bounds = Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>

// Coordinates are relative to the bubble, but both edges must fit the visible
// stream (which may be much narrower than the window when a panel is open).
export function chatToolPlacement(
  stream: Bounds, bubble: Bounds, tools: Pick<DOMRect, 'width' | 'height'>,
  own: boolean, receipt: boolean, card: boolean, sideBadgeWidth = 0,
) {
  const left = stream.left + 4, right = stream.right - tools.width - 4
  const top = stream.top + 4, bottom = stream.bottom - tools.height - 4
  const badgeGap = sideBadgeWidth > 0 ? sideBadgeWidth + 6 : 0
  const compactWithBadge = sideBadgeWidth > 0 && bubble.bottom - bubble.top < 56
  const side = own
    ? bubble.left - tools.width - (receipt ? 26 : 6) - badgeGap
    : bubble.right + 6 + badgeGap
  const beside = !card && !compactWithBadge && side >= left && side <= right
  const x = beside ? side : own || card ? bubble.right - tools.width : bubble.left
  const above = bubble.top - tools.height - 4
  const below = bubble.bottom + 4
  const y = beside ? bubble.top : above >= top ? above : below <= bottom ? below : top
  return {
    left: Math.max(left, Math.min(right, x)) - bubble.left,
    top: Math.max(top, Math.min(bottom, y)) - bubble.top,
    beside,
  }
}
