import { createElement as h, Fragment, useLayoutEffect, useRef, useState } from 'react'
import { contrastingText, readTextStyle, setTextRange, textSegments, textStyleKey } from './wao-drawing-text-style.mjs'

// The native textarea retains selectionStart/End while the stroke picker has focus.
function selectedTextAction(nativeAction, updateElement, capture) {
  return (elements, state, value, app) => {
    const color = value.currentItemStrokeColor
    const editingId = state.editingTextElement?.id
    const editor = color && editingId && app.excalidrawContainerRef.current?.querySelector('textarea.excalidraw-wysiwyg')
    if (!editor || editor.selectionStart === editor.selectionEnd) return nativeAction(elements, state, value, app)

    const element = elements.find(item => item.id === editingId && !item.isDeleted && item.type === 'text')
    if (!element) return false
    const style = readTextStyle(element)
    if (style.source !== editor.value) return false
    const { selectionStart: start, selectionEnd: end } = editor
    if (start === 0 && end === style.source.length && !style.background && !style.runs.length) {
      return nativeAction(elements, state, value, app)
    }

    // Preserve the portable six-digit format used by the canvas, SVG and public shares.
    let hex = color.toLowerCase()
    if (!/^#[a-f0-9]{6}$/.test(hex)) {
      const ctx = editor.ownerDocument.createElement('canvas').getContext('2d')
      if (!ctx) return false
      ctx.fillStyle = hex
      hex = ctx.fillStyle
    }
    if (!/^#[a-f0-9]{6}$/i.test(hex)) {
      app.setToast({ message: '选中文字请使用不透明的文字颜色。' })
      return false
    }
    const base = style.background ? contrastingText(style.background) : element.strokeColor
    const runs = setTextRange(style.runs, start, end, hex === base ? undefined : hex)
    if (runs.length > 256) {
      app.setToast({ message: '此文本的颜色分段已达上限。请清除部分颜色后继续。' })
      return false
    }
    const customData = { ...element.customData }
    if (runs.length || style.background) customData[textStyleKey] = { ...style, runs }
    else delete customData[textStyleKey]
    return {
      elements: elements.map(item => item === element ? updateElement(element, { customData }) : item),
      appState: state,
      captureUpdate: capture.IMMEDIATELY,
    }
  }
}

export function StrokePicker({ Picker, ...props }) {
  const host = useRef(null)
  const [selectionColor, setSelectionColor] = useState(null)
  const editingId = props.appState.editingTextElement?.id
  useLayoutEffect(() => {
    const editor = editingId && host.current.closest('.excalidraw')?.querySelector('textarea.excalidraw-wysiwyg')
    const element = editor && props.elements.find(item => item.id === editingId)
    if (!element) {
      setSelectionColor(null)
      return
    }
    function updateSelection() {
      const { source, background, runs } = readTextStyle(element)
      const { selectionStart: start, selectionEnd: end } = editor
      const base = background ? contrastingText(background) : element.strokeColor
      const parts = textSegments(source.slice(start, end), runs, start)
      const colors = new Set(parts.map(part => part.color ?? base))
      setSelectionColor(colors.size === 1 ? colors.values().next().value : null)
    }
    updateSelection()
    editor.addEventListener('select', updateSelection)
    return () => editor.removeEventListener('select', updateSelection)
  }, [editingId, props.elements])
  return h('div', { ref: host }, h(Picker, { ...props, color: selectionColor ?? props.color }))
}

// Show styled glyphs over the native text input, which still owns caret, selection and IME.
const previews = new WeakMap()
export function removeTextPreview(editor) {
  previews.get(editor)?.node.remove()
  previews.delete(editor)
  editor.style.removeProperty('caret-color')
  editor.style.removeProperty('-webkit-text-fill-color')
  editor.style.backgroundColor = 'transparent'
}

export function syncTextPreview(editor, element) {
  if (!editor.parentElement) return
  const stored = element.customData?.[textStyleKey]
  let preview = previews.get(editor)
  if (!stored?.runs?.length && !stored?.background) {
    if (preview) removeTextPreview(editor)
    return
  }
  if (!preview) {
    const node = editor.ownerDocument.createElement('div')
    node.setAttribute('aria-hidden', 'true')
    node.dir = editor.dir
    editor.after(node)
    preview = { node }
    previews.set(editor, preview)
  }
  const { node } = preview
  if (preview.stored !== stored || preview.text !== editor.value) {
    const style = readTextStyle({ ...element, originalText: editor.value })
    node.replaceChildren(...textSegments(style.source, style.runs).map(part => {
      if (!part.color) return editor.ownerDocument.createTextNode(part.text)
      const span = editor.ownerDocument.createElement('span')
      span.style.color = part.color
      span.textContent = part.text
      return span
    }))
    preview.stored = stored
    preview.text = editor.value
    preview.background = style.background
  }
  const base = preview.background ? contrastingText(preview.background) : element.strokeColor
  node.style.cssText = editor.style.cssText
  Object.assign(node.style, {
    pointerEvents: 'none', userSelect: 'none', color: base, webkitTextFillColor: 'currentColor', background: 'transparent',
  })
  editor.style.webkitTextFillColor = 'transparent'
  editor.style.caretColor = base
  editor.style.backgroundColor = preview.background || 'transparent'
  node.scrollTop = editor.scrollTop
  node.scrollLeft = editor.scrollLeft
}

export function FontSizeControls({ Presets, label, ...props }) {
  const dragging = useRef(false)
  const pending = useRef(null)
  const size = props.value
  const min = Math.min(8, size ?? 8)
  const max = Math.max(256, size ?? 256)
  const position = (size ?? 20) - min
  const percent = position * 100 / (max - min)
  function finishDrag() {
    dragging.current = false
    if (pending.current !== null) {
      props.onChange(pending.current)
      pending.current = null
    }
  }
  return h(Fragment, null, h(Presets, props),
    h('div', { className: 'range-wrapper' },
      h('input', {
        type: 'range', className: 'range-input', min, max, step: 1, value: size ?? 20,
        'aria-label': label, 'aria-valuetext': size == null ? '多个字号' : size + ' px',
        style: { background: `linear-gradient(to right, var(--color-slider-track) ${percent}%, var(--button-bg) ${percent}%)` },
        onPointerDown: event => {
          dragging.current = true
          event.currentTarget.setPointerCapture(event.pointerId)
        },
        onChange: event => {
          const next = Number(event.target.value)
          if (dragging.current) pending.current = next
          props.onChange(dragging.current ? { preview: next } : next)
        },
        onLostPointerCapture: finishDrag,
      }),
      h('span', { className: 'zero-label' }, size == null ? '—' : size + ' px')))
}

export function installTextActions(strokeAction, sizeAction, updateElement, capture) {
  strokeAction.perform = selectedTextAction(strokeAction.perform, updateElement, capture)
  const changeSize = sizeAction.perform
  sizeAction.perform = (elements, state, value, app) => {
    if (typeof value === 'number') return changeSize(elements, state, value, app)
    const result = changeSize(elements, state, value.preview, app)
    return { ...result, captureUpdate: capture.EVENTUALLY }
  }
}
