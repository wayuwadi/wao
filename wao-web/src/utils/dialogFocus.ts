import { nextTick, type ObjectDirective } from 'vue'

const typingField = [
  'input:not([type])', 'input[type="text"]', 'input[type="search"]', 'input[type="email"]',
  'input[type="url"]', 'input[type="tel"]', 'textarea', '[contenteditable="true"]',
].join(',')

export function availableInDialog(item: HTMLElement, root: HTMLElement) {
  if (item.matches(':disabled, input[type="hidden"]') || item.closest('[hidden], [inert], [aria-hidden="true"]')) return false
  for (let node: HTMLElement | null = item; node && node !== root; node = node.parentElement) {
    if (node.matches('details:not([open]) > :not(summary)')) return false
    const style = getComputedStyle(node)
    if (style.display === 'none' || style.visibility === 'hidden') return false
  }
  return true
}

function initialField(root: HTMLElement) {
  const boundary = 'dialog, [role="dialog"], [role="alertdialog"]'
  for (const selector of ['[autofocus]', typingField]) {
    for (const item of root.querySelectorAll<HTMLElement>(selector)) {
      if (item.closest(boundary) !== root.closest(boundary)) continue
      if (item.matches('[readonly], [aria-readonly="true"], [aria-disabled="true"]')) continue
      if (item.tabIndex < 0 && !item.matches('[contenteditable="true"], [autofocus]')) continue
      if (availableInDialog(item, root)) return item
    }
  }
}

function focusField(field: HTMLElement) {
  field.focus()
  // 续写草稿时不全选，避免输入第一个字就替换已有内容。
  if (field instanceof HTMLInputElement && field.value && ['text', 'search', 'url', 'tel'].includes(field.type)) {
    field.setSelectionRange(field.value.length, field.value.length)
  }
}

/** 打开时只交接一次焦点。等待加载中的表单时，用户已开始操作就停止等待。 */
export function focusDialog(root: HTMLElement, topmost = () => true) {
  if (!root.isConnected || !topmost() || root.contains(document.activeElement)) return
  const field = initialField(root)
  if (field) {
    focusField(field)
    return
  }
  root.focus({ preventScroll: true })
  if (document.activeElement !== root || (!root.matches('[aria-busy="true"]') &&
      !root.querySelector('[aria-busy="true"], [autofocus], input:disabled, textarea:disabled, fieldset:disabled'))) return
  const events = ['blur', 'keydown', 'pointerdown', 'wheel']
  function stop() {
    observer.disconnect()
    for (const event of events) root.removeEventListener(event, stop, true)
  }
  const observer = new MutationObserver(() => {
    if (!topmost() || document.activeElement !== root) return stop()
    const ready = initialField(root)
    if (ready) {
      stop()
      focusField(ready)
    }
  })
  observer.observe(root, {
    subtree: true, childList: true, attributes: true,
    attributeFilter: ['disabled', 'inert', 'hidden', 'aria-busy', 'readonly'],
  })
  for (const event of events) root.addEventListener(event, stop, true)
  return stop
}

const cleanup = new WeakMap<HTMLElement, () => void>()
/** 独立表单未使用 SettingsDialogShell 时，按同一规则选择输入框。 */
export const vDialogFocus: ObjectDirective<HTMLElement> = {
  mounted(root) {
    const previous = document.activeElement
    void nextTick(() => {
      if (!root.isConnected) return
      if (document.activeElement !== previous && document.activeElement !== document.body) return
      const stop = focusDialog(root)
      cleanup.set(root, () => {
        stop?.()
        if (previous instanceof HTMLElement && previous.isConnected && root.contains(document.activeElement)) {
          previous.focus({ preventScroll: true })
        }
      })
    })
  },
  beforeUnmount(root) {
    cleanup.get(root)?.()
    cleanup.delete(root)
  },
}
