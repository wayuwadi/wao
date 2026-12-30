import type { AppState } from '@excalidraw/excalidraw/types'
import { ref, type Ref } from 'vue'

type Font = AppState['currentItemFontFamily']

// 内联 @excalidraw/excalidraw FONT_FAMILY 数值枚举，避免非画板路径静态拉起 Excalidraw 主包。
const DRAWING_FONT_FAMILY_IDS = new Set<number>([1, 2, 3, 5, 6, 7, 8, 9])
const preferences = new Map<string, Ref<Font | undefined>>()

function isFont(value: unknown): value is Font {
  return typeof value === 'number' && DRAWING_FONT_FAMILY_IDS.has(value)
}

export function drawingFontPreference(scope: string) {
  const key = `wao:drawing-font:${scope}`
  let preference = preferences.get(key)
  if (!preference) {
    preference = ref<Font>()
    try {
      const saved = Number(localStorage.getItem(key))
      if (isFont(saved)) preference.value = saved
    } catch { /* The preference remains available in this session. */ }
    preferences.set(key, preference)
  }
  const font = preference
  return {
    font,
    set(value: unknown) {
      if (!isFont(value)) return
      font.value = value
      try { localStorage.setItem(key, String(value)) } catch { /* Session-only storage. */ }
    },
  }
}
