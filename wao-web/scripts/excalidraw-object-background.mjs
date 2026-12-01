import { readTextStyle, textStyleKey } from './wao-drawing-text-style.mjs'

export const backgroundPicks = ['transparent', '#fff3bf', '#d3f9d8', '#d0ebff', '#ffffff']
const frameType = type => type === 'frame' || type === 'magicframe'
export const extraBackground = type => type === 'text' || frameType(type)
const hexColor = /^#[\da-f]{6}$/i

export function displayedBackground(element) {
  // Older native text can contain the last drawing tool's fill, which was never displayed.
  return element.type === 'text' ? readTextStyle(element).background ?? 'transparent' : element.backgroundColor
}

function portableColor(color) {
  if (hexColor.test(color) || color === 'transparent') return color
  const ctx = document.createElement('canvas').getContext('2d')
  if (!ctx || !CSS.supports('color', color)) return null
  ctx.fillStyle = color
  return hexColor.test(ctx.fillStyle) ? ctx.fillStyle : null
}

export function installObjectBackground(action, updateElement, hasNativeBackground, capture) {
  const native = action.perform
  action.perform = (elements, state, form, app) => {
    const color = form.currentItemBackgroundColor
    if (!color) return native(elements, state, form, app)
    const editing = state.editingTextElement
    const ids = editing ? { [editing.id]: true } : state.selectedElementIds
    if (!Object.values(ids).some(Boolean)) return native(elements, state, form, app)
    const targets = elements.filter(el => ids[el.id] && !el.isDeleted && !el.locked &&
      (extraBackground(el.type) || hasNativeBackground(el.type)) &&
      !ids[el.frameId] && !ids[el.containerId])
    if (!targets.length) return false
    const normalized = targets.some(el => extraBackground(el.type)) ? portableColor(color) : color
    if (!normalized) {
      app.setToast({ message: '文字和画框可选不透明背景色，或选择透明清除底色。' })
      return false
    }
    const selected = new Set(targets.map(el => el.id))
    return {
      elements: elements.map(el => {
        if (!selected.has(el.id)) return el
        if (el.type !== 'text') return updateElement(el, { backgroundColor: normalized })
        const style = readTextStyle(el)
        const customData = { ...el.customData }
        if (normalized === 'transparent') {
          delete style.background
          delete style.keepTextColor
        } else {
          style.background = normalized
          style.keepTextColor = true
        }
        if (style.background || style.runs.length) customData[textStyleKey] = style
        else delete customData[textStyleKey]
        return updateElement(el, { customData })
      }),
      appState: targets.some(el => hasNativeBackground(el.type)) ? { ...state, ...form } : state,
      captureUpdate: capture.IMMEDIATELY,
    }
  }
}

// Frame outlines are drawn after their children. Paint the fill at the first
// frame member's z-position, once per frame and per render, including exports.
export function frameBackdrop(element, elements, painted) {
  const frame = frameType(element.type) ? element : elements.get(element.frameId)
  if (!frame || frame.isDeleted || !frameType(frame.type) || !hexColor.test(frame.backgroundColor) || painted.has(frame.id)) return null
  painted.add(frame.id)
  return frame
}

export function paintFrameBackdrop(ctx, frame, state, opacity, radius) {
  ctx.save()
  ctx.globalAlpha = opacity
  ctx.fillStyle = frame.backgroundColor
  ctx.translate(frame.x + state.scrollX + frame.width / 2, frame.y + state.scrollY + frame.height / 2)
  ctx.rotate(frame.angle)
  ctx.beginPath()
  ctx.roundRect(-frame.width / 2, -frame.height / 2, frame.width, frame.height, radius / state.zoom.value)
  ctx.fill()
  ctx.restore()
}

export function svgFrameBackdrop(root, frame, config, radius) {
  const node = root.ownerDocument.createElementNS(root.namespaceURI, 'rect')
  const x = frame.x + config.offsetX, y = frame.y + config.offsetY
  const attrs = { x, y, width: frame.width, height: frame.height, rx: radius, fill: frame.backgroundColor, opacity: frame.opacity / 100 }
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value))
  if (frame.angle) node.setAttribute('transform', `rotate(${frame.angle * 180 / Math.PI} ${x + frame.width / 2} ${y + frame.height / 2})`)
  root.appendChild(node)
}
