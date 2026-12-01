import { FONT_FAMILY } from '@excalidraw/excalidraw'
import type { AppState } from '@excalidraw/excalidraw/types'
import { ref, type Ref } from 'vue'

type Font = AppState['currentItemFontFamily']
const preferences = new Map<string, Ref<Font | undefined>>()

function isFont(value: unknown): value is Font {
  return Object.values(FONT_FAMILY).some(id => id === value)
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
