import { createElement as h, Fragment, useLayoutEffect, useRef, useState } from 'react'
import { textForeground, readTextStyle, formatTextRange, textSegments, textStyleKey } from './wao-drawing-text-style.mjs'

// The editor keeps its model selection while a properties control has focus.
function selectedTextAction(nativeAction, updateElement, capture, redraw, sizing = false) {
  return (elements, state, value, app) => {
    const color = value?.currentItemStrokeColor
    const fontSize = typeof value === 'number' ? value : value?.preview
    const command = value?.format
    const fallback = () => {
      if (command) return false
      if (!sizing) return nativeAction(elements, state, value, app)
      // A whole-text size change replaces local size overrides while preserving emphasis and color.
      const selected = new Set(app.scene?.getSelectedElements({ selectedElementIds: state.selectedElementIds, includeBoundTextElement: true }).map(item => item.id))
      selected.add(state.editingTextElement?.id)
      const items = elements.map(item => {
        if (item.type !== 'text' || !selected.has(item.id) || !item.customData?.[textStyleKey]) return item
        const style = readTextStyle(item)
        if (!style.runs.some(run => run.fontSize)) return item
        style.runs = formatTextRange(style.runs, 0, style.source.length, { fontSize: undefined })
        return updateElement(item, { customData: { ...item.customData, [textStyleKey]: style } })
      })
      const result = nativeAction(items, state, fontSize, app)
      return typeof value === 'number' ? result : { ...result, captureUpdate: capture.EVENTUALLY }
    }
    const editingId = state.editingTextElement?.id
    const editor = (color || sizing) && editingId && app.excalidrawContainerRef.current?.querySelector('.excalidraw-wysiwyg')
    if (!editor || editor.selectionStart === editor.selectionEnd) return fallback()

    const element = elements.find(item => item.id === editingId && !item.isDeleted && item.type === 'text')
    if (!element) return false
    const style = readTextStyle(element)
    if (style.source !== editor.value) return false
    const { selectionStart: start, selectionEnd: end } = editor
    let patch
    if (color) {
      if (start === 0 && end === style.source.length && !style.background && !style.runs.length) return fallback()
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
      const base = textForeground(element.strokeColor, style)
      patch = { color: hex === base ? undefined : hex }
    } else if (command === 'bold' || command === 'italic') {
      const parts = textSegments(style.source.slice(start, end), style.runs, start)
      patch = { [command]: !parts.every(part => part[command]) }
    } else if (Number.isInteger(fontSize)) {
      if (start === 0 && end === style.source.length && !style.runs.some(run => run.fontSize)) return fallback()
      patch = { fontSize: fontSize === element.fontSize ? undefined : fontSize }
    } else if (command === 'clear') patch = { color: undefined, bold: undefined, italic: undefined, fontSize: undefined }
    else return false
    const runs = formatTextRange(style.runs, start, end, patch)
    if (runs.length > 256) {
      app.setToast({ message: '此文本的格式分段已达上限。请清除部分选区格式后继续。' })
      return false
    }
    const customData = { ...element.customData }
    if (runs.length || style.background) customData[textStyleKey] = { ...style, runs }
    else delete customData[textStyleKey]
    const updated = updateElement(element, { customData })
    if (sizing && redraw) redraw(updated, app.scene.getContainerElement(element), app.scene.getNonDeletedElementsMap())
    return {
      elements: elements.map(item => item === element ? updated : item),
      appState: state,
      captureUpdate: value?.preview != null ? capture.EVENTUALLY : capture.IMMEDIATELY,
    }
  }
}

export function StrokePicker({ Picker, ...props }) {
  const host = useRef(null)
  const [selectionColor, setSelectionColor] = useState(null)
  const editingId = props.appState.editingTextElement?.id
  useLayoutEffect(() => {
    const editor = editingId && host.current.closest('.excalidraw')?.querySelector('.excalidraw-wysiwyg')
    const element = editor && props.elements.find(item => item.id === editingId)
    if (!element) {
      setSelectionColor(null)
      return
    }
    function updateSelection() {
      const style = readTextStyle(element)
      const { source, runs } = style
      const { selectionStart: start, selectionEnd: end } = editor
      const base = textForeground(element.strokeColor, style)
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

export function FontSizeControls({ Presets, label, app, ...props }) {
  const [selection, setSelection] = useState(null)
  const element = app.state.editingTextElement
  const send = useRef(props.onChange)
  send.current = props.onChange
  useLayoutEffect(() => {
    const input = element && app.excalidrawContainerRef.current?.querySelector('.excalidraw-wysiwyg')
    if (!input) {
      setSelection(null)
      return
    }
    function sync() {
      const { selectionStart: start, selectionEnd: end } = input
      const live = app.scene.getElement(element.id)
      if (!live || start === end) return setSelection(null)
      const style = readTextStyle(live)
      const parts = textSegments(style.source.slice(start, end), style.runs, start)
      const sizes = new Set(parts.map(part => part.fontSize ?? live.fontSize))
      setSelection({ size: sizes.size === 1 ? [...sizes][0] : null,
        bold: parts.every(part => part.bold), italic: parts.every(part => part.italic) })
    }
    function shortcut(event) {
      const key = event.key.toLowerCase()
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.isComposing ||
          input.selectionStart === input.selectionEnd || (key !== 'b' && key !== 'i')) return
      event.preventDefault()
      event.stopPropagation()
      send.current({ format: key === 'b' ? 'bold' : 'italic' })
    }
    sync()
    input.addEventListener('select', sync)
    input.addEventListener('keydown', shortcut, true)
    return () => {
      input.removeEventListener('select', sync)
      input.removeEventListener('keydown', shortcut, true)
    }
  }, [app, element])
  const dragging = useRef(false)
  const pending = useRef(null)
  const size = selection ? selection.size : props.value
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
  const formats = [['bold', '加粗', 'B'], ['italic', '斜体', 'I'], ['clear', '清除选区格式', '清除格式']]
  return h(Fragment, null, h(Presets, { ...props, value: size }),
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
      h('span', { className: 'zero-label' }, size == null ? '—' : size + ' px')),
    element && h('div', { className: 'buttonList' }, formats.map(([key, title, text]) =>
      h('button', { key, type: 'button', title, 'aria-label': title, 'aria-pressed': key === 'clear' ? undefined : !!selection?.[key],
        disabled: !selection, className: selection?.[key] ? 'active' : undefined, onMouseDown: event => event.preventDefault(),
        onClick: () => props.onChange({ format: key }) }, key === 'clear' ? '清除' : h(key === 'bold' ? 'strong' : 'em', null, text))),
      h('button', { type: 'button', title: '编辑文字链接（Ctrl / ⌘ + K）', 'aria-label': '文字链接',
        onMouseDown: event => event.preventDefault(),
        onClick: event => event.currentTarget.dispatchEvent(new CustomEvent('wao-edit-text-link', { bubbles: true })),
      }, '链接')))
}

export function installTextActions(strokeAction, sizeAction, updateElement, capture, redraw) {
  strokeAction.perform = selectedTextAction(strokeAction.perform, updateElement, capture)
  sizeAction.perform = selectedTextAction(sizeAction.perform, updateElement, capture, redraw, true)
}

export { removeTextPreview, syncTextPreview } from './wao-rich-input.mjs'
