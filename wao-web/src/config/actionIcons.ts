import type { NavigationIconArtwork } from './navigationIcons'
import { personalNavigationIcon } from './navigationIcons'

const defaults = import.meta.glob<string>('../assets/action-icons/*.svg', {
  eager: true,
  query: '?url',
  import: 'default',
})

export function actionIconArtwork(name: string, personal = name): NavigationIconArtwork | undefined {
  const artwork = personalNavigationIcon(personal)
  const asset = defaults[`../assets/action-icons/${name}.svg`]
  return artwork ?? (asset ? { asset } : undefined)
}

const privateActionGlyphs = [
  'add', 'add-circle', 'book', 'check', 'close', 'copy', 'delete', 'document',
  'document-add', 'document-template', 'download', 'drawing', 'edit', 'external',
  'folder', 'folder-add', 'folder-open', 'image', 'link', 'lock', 'more', 'pin',
  'search', 'settings', 'sheet', 'upload',
] as const

export function applyPersonalActionIcons(style: CSSStyleDeclaration) {
  for (const name of privateActionGlyphs) {
    const artwork = personalNavigationIcon(name === 'search' ? 'action-search' : name)
    if (artwork) style.setProperty(`--wao-icon-${name}`, `url(${JSON.stringify(artwork.asset)})`)
  }
}
