import { createApp } from 'vue'
import ShareDrawingView from './views/ShareDrawingView.vue'
import { useTheme } from './composables/theme'
import './styles/tokens.css'

Object.assign(window, { EXCALIDRAW_ASSET_PATH: import.meta.env.DEV
  ? '/node_modules/@excalidraw/excalidraw/dist/prod/' : import.meta.env.BASE_URL + 'assets/' })
export function mountDrawing() {
  document.body.style.margin = '0'
  useTheme()
  createApp(ShareDrawingView, { standalone: true }).mount('#app')
}
