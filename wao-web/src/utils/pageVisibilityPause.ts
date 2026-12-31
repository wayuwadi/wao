/**
 * 统一管理后台隐藏（document.hidden）与窗口失焦（blur/focus）的根元素状态类名。
 *
 * - `wao-bg-paused`: 文档不可见时暂停全部 CSS 动画。
 * - `wao-window-inactive`: 文档不可见或窗口失焦时暂停全部 CSS 动画（应对 macOS WKWebView 窗口未完全遮挡时 document.hidden 仍为 false）。
 * - `wao-window-blurred`: 窗口失焦时供装饰背景（如首页光晕与天气动画）暂停合成。
 */
export function bindPageVisibilityPause(): () => void {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return () => {}
  }
  const root = document.documentElement
  let blurred = false
  const syncClasses = () => {
    const hidden = Boolean(document.hidden)
    root.classList.toggle('wao-bg-paused', hidden)
    root.classList.toggle('wao-window-blurred', blurred)
    root.classList.toggle('wao-window-inactive', hidden || blurred)
  }
  const onVisibilityChange = () => {
    if (!document.hidden && typeof document.hasFocus === 'function' && document.hasFocus()) {
      blurred = false
    }
    syncClasses()
  }
  const onBlur = () => {
    blurred = true
    syncClasses()
  }
  const onFocus = () => {
    blurred = false
    syncClasses()
  }
  syncClasses()
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('blur', onBlur)
  window.addEventListener('focus', onFocus)
  return () => {
    document.removeEventListener('visibilitychange', onVisibilityChange)
    window.removeEventListener('blur', onBlur)
    window.removeEventListener('focus', onFocus)
    root.classList.remove('wao-bg-paused', 'wao-window-blurred', 'wao-window-inactive')
  }
}
