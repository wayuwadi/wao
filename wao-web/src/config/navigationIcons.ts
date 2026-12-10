import type { NavItemId } from '@/config/nav'

export interface NavigationIconArtwork {
  asset: string
  colorAsset?: string
}

const personalIcons = import.meta.glob<string>('../assets/navigation-icons/private/*.svg', {
  eager: true,
  query: '?url',
  import: 'default',
})

export function personalNavigationIcon(name: NavItemId): NavigationIconArtwork | undefined {
  const prefix = `../assets/navigation-icons/private/${name}`
  const colorAsset = personalIcons[`${prefix}-color.svg`]
  const asset = personalIcons[`${prefix}-filled.svg`] ?? colorAsset
  return asset ? { asset, colorAsset } : undefined
}
