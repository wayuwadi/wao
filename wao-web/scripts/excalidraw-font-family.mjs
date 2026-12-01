import { createElement as h, Fragment } from 'react'

function editingExisting(state) {
  return !!state.editingTextElement || Object.values(state.selectedElementIds).some(Boolean)
}

function configuredHost(app) {
  return app.excalidrawContainerRef.current?.closest('[data-wao-font-preference]')
}

function requestDefault(host, family) {
  host.dispatchEvent(new CustomEvent('wao-default-font', { bubbles: true, detail: family }))
}

// Keep the native searchable list, previews and layout/undo action.
export function DrawingFontPicker({ app, state, families, Popover, List, Presets, choices, ...picker }) {
  const { selectedFontFamily: family, isOpened, onSelect, onPopupChange } = picker
  const name = Object.keys(families).find(key => families[key] === family)
  const host = configuredHost(app)
  const existing = editingExisting(state)
  const title = host && !existing ? '新文字默认字体' : '文字字体'
  function select(value) {
    if (!value) return
    onSelect(value)
    if (host && !existing) requestDefault(host, value)
  }
  return h(Fragment, null,
    h(Presets, { type: 'button', options: choices, value: family, onClick: select }),
    h(Popover.Root, { open: isOpened, onOpenChange: onPopupChange },
      h(Popover.Trigger, { type: 'button', className: 'wao-font-picker', 'aria-label': title + '，' + (name ?? '多种字体') },
        (host && !existing ? '默认 · ' : '') + (name ?? '多种字体'), h('span', { 'aria-hidden': true }, '▾')),
      isOpened && h(List, { ...picker,
        onSelect: select,
        onOpen: () => onPopupChange(true), onClose: () => onPopupChange(false),
      })),
    host && existing && name && h('button', {
      type: 'button', className: 'wao-font-default',
      onClick: () => { requestDefault(host, family); app.setToast({ message: '新文字默认使用 ' + name }) },
    }, '设为新文字默认字体'))
}

export function installDrawingFontAction(action) {
  const perform = action.perform
  action.perform = (elements, state, value, app) => {
    const result = perform(elements, state, value, app)
    if (value.currentItemFontFamily && result.appState && editingExisting(state) && configuredHost(app)) {
      result.appState.currentItemFontFamily = state.currentItemFontFamily
    }
    return result
  }
}
