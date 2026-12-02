// Excalidraw owns text submission, geometry and scene history. The inline editor
// exposes its UTF-16 offsets while the browser lays out both glyphs and selection.
import { Schema } from '@tiptap/pm/model'
import { EditorState, TextSelection } from '@tiptap/pm/state'
import { Decoration, DecorationSet, EditorView } from '@tiptap/pm/view'
import { history, undo, redo } from '@tiptap/pm/history'
import { textForeground, readTextStyle } from './wao-drawing-text-style.mjs'

const schema = new Schema({ nodes: { doc: { content: 'text*', whitespace: 'pre' }, text: {} } })
const editors = new WeakMap()

export function createTextInput(element) {
  const initial = element.originalText
  const doc = schema.node('doc', null, initial ? [schema.text(initial)] : [])
  const session = { element, view: null, notifyInput: null }
  const view = new EditorView(null, {
    state: EditorState.create({ doc, plugins: [history()] }),
    decorations(state) {
      const style = readTextStyle({ ...session.element, originalText: state.doc.textContent })
      return DecorationSet.create(state.doc, style.runs.map(run => {
        const css = []
        if (run.href) css.push('text-decoration:underline', 'color:#1971c2')
        if (run.color) css.push('color:' + run.color)
        if (run.bold) css.push('font-weight:bold')
        if (run.italic) css.push('font-style:italic')
        if (run.fontSize) css.push('font-size:' + run.fontSize + 'px')
        return Decoration.inline(run.start, run.end, { style: css.join(';') })
      }))
    },
    handleDOMEvents: {
      beforeinput(view, event) {
        if (event.isComposing || !['insertParagraph', 'insertLineBreak'].includes(event.inputType)) return false
        event.preventDefault()
        view.dispatch(view.state.tr.insertText('\n'))
        return true
      },
    },
    handlePaste(view, event) {
      const text = event.clipboardData?.getData('text/plain')
      if (text == null) return false
      view.dispatch(view.state.tr.insertText(text.replace(/\r\n?/g, '\n')))
      return true
    },
    handleKeyDown(view, event) {
      if (event.isComposing) return false
      if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey) {
        view.dispatch(view.state.tr.insertText('\n'))
        return true
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        return (event.shiftKey ? redo : undo)(view.state, view.dispatch)
      }
      return false
    },
    dispatchTransaction(tr) {
      const previous = this.state.selection
      this.updateState(this.state.apply(tr))
      if (tr.docChanged) session.notifyInput?.()
      if (tr.docChanged || !previous.eq(this.state.selection)) this.dom.dispatchEvent(new Event('select'))
    },
  })
  session.view = view
  const input = view.dom
  editors.set(input, session)
  input.setAttribute('role', 'textbox')
  input.setAttribute('aria-multiline', 'true')
  input.setAttribute('aria-label', '画布文字')
  input.style.userSelect = 'text'
  function select(from, to) {
    const max = view.state.doc.content.size
    const limit = value => Math.max(0, Math.min(value, max))
    const selection = TextSelection.create(view.state.doc, limit(from), limit(to))
    if (!selection.eq(view.state.selection)) view.dispatch(view.state.tr.setSelection(selection))
  }
  Object.defineProperties(input, {
    value: {
      get: () => view.state.doc.textContent,
      set: text => {
        if (text !== view.state.doc.textContent) view.dispatch(view.state.tr.insertText(text, 0, view.state.doc.content.size))
      },
    },
    selectionStart: { get: () => view.state.selection.from, set: from => select(from, Math.max(from, view.state.selection.to)) },
    selectionEnd: { get: () => view.state.selection.to, set: to => select(Math.min(view.state.selection.from, to), to) },
    select: { value: () => select(0, view.state.doc.content.size) },
    oninput: { get: () => session.notifyInput, set: callback => { session.notifyInput = callback } },
  })
  return input
}

export function syncTextPreview(input, element) {
  const session = editors.get(input)
  if (!session) return
  const old = session.element
  session.element = element
  const style = readTextStyle(element)
  input.style.backgroundColor = style.background || 'transparent'
  input.style.color = textForeground(element.strokeColor, style)
  if (old.customData !== element.customData || old.originalText !== element.originalText) {
    session.view.updateState(session.view.state)
  }
}

export function removeTextPreview(input) {
  editors.get(input)?.view.destroy()
  editors.delete(input)
}
