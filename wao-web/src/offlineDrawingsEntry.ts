import { createApp } from 'vue'
import OfflineDrawings from './components/drawings/OfflineDrawings.vue'
import './styles/tokens.css'

Object.assign(window, { EXCALIDRAW_ASSET_PATH: import.meta.env.BASE_URL + 'assets/' })
createApp(OfflineDrawings, { requested: new URLSearchParams(location.search).get('drawing') }).mount('#app')
