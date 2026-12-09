interface Rect {
  x: number
  y: number
  width: number
  height: number
}
export interface EmojiSource {
  image: string
  meta: {
    keyMap: Record<string, string>
    coords: Record<string, Rect>
    spriteWidth: number
    spriteHeight: number
  }
  labels: Record<string, Record<string, string>>
}
declare global {
  interface Window {
    waoInstalledChatEmoji?: () => Promise<EmojiSource | null>
  }
}
export interface ChatEmoji extends Rect {
  key: string
  label: string
}
export interface EmojiPack {
  image: string
  width: number
  height: number
  items: ChatEmoji[]
}
import { shallowRef } from 'vue'
export const nativeEmoji: Record<string, string> = {
  BLUSH: '😁',
  SMILE: '😊',
  JOYFUL: '😄',
  LAUGH: '😆',
  LOL: '😂',
  THUMBSUP: '👍',
  OK: '👌',
  CHUCKLE: '🤭',
  FACEPALM: '🤦',
  TEARS: '😭',
  HEART: '❤️',
  APPLAUSE: '👏',
  FINGERHEART: '🫰',
  FISTBUMP: '🤜',
  PRAISE: '👍',
  PARTY: '🎉',
  THINKING: '🤔',
  ROSE: '🌹',
  KISS: '😘',
  CLAP: '🙌',
  HIGHFIVE: '🖐️',
  SHY: '☺️',
  HUG: '🤗',
  ANGRY: '😠',
  SICK: '😷',
  DROWSY: '😴',
  LOVE: '🥰',
  SHOWOFF: '😎',
  SHAKE: '🤝',
  CAKE: '🎂',
  SALUTE: '🫡',
  HEARTBROKEN: '💔',
  SHHH: '🤫',
  BEER: '🍺',
}
export const activeEmojiPack = shallowRef<EmojiPack | null>(null)
export function emojiPack({ image, meta, labels }: EmojiSource): EmojiPack {
  const items: ChatEmoji[] = []
  for (const [key, file] of Object.entries(meta.keyMap)) {
    const r = meta.coords[file]
    if (
      !/^[\w-]{1,64}$/.test(key) ||
      !r ||
      ![r.x, r.y, r.width, r.height].every(Number.isInteger) ||
      r.x < 0 ||
      r.y < 0 ||
      r.width <= 0 ||
      r.height <= 0 ||
      r.x + r.width > meta.spriteWidth ||
      r.y + r.height > meta.spriteHeight
    )
      continue
    items.push({ ...r, key, label: labels[key]?.['zh-CN'] || key })
  }
  if (!items.length || !image.startsWith('data:image/png;base64,'))
    throw Error('无法读取默认表情图集')
  const first = [
    'OK',
    'THUMBSUP',
    'SALUTE',
    'MUSCLE',
    'FINGERHEART',
    'APPLAUSE',
    'FISTBUMP',
    'JIAYI',
    'DONE',
    'SMILE',
    'JOYFUL',
    'LAUGH',
    'BLUSH',
    'CHUCKLE',
    'LOL',
    'TEARS',
    'HEART',
  ]
  const rank = (key: string) => {
    const i = first.indexOf(key)
    return i < 0 ? first.length : i
  }
  items.sort((a, b) => rank(a.key) - rank(b.key))
  return { image, width: meta.spriteWidth, height: meta.spriteHeight, items }
}

const cacheName = 'wao-chat-emoji-v1'
const cacheKey = '/__wao_local_emoji'
let installed: Promise<EmojiPack | null> | undefined
async function activate(source: EmojiSource, persist = false) {
  const pack = emojiPack(source)
  const bytes = Uint8Array.from(atob(pack.image.slice('data:image/png;base64,'.length)), (c) =>
    c.charCodeAt(0),
  )
  pack.image = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }))
  const image = new Image()
  image.src = pack.image
  await image.decode()
  if (persist && window.caches) {
    try {
      const cache = await caches.open(cacheName)
      await cache.put(cacheKey, new Response(JSON.stringify(source)))
    } catch { /* 私密浏览或配额不足时仍可在当前页面使用图集。 */ }
  }
  let sheet = document.querySelector<HTMLStyleElement>('#wao-inline-emoji')
  if (!sheet) {
    sheet = document.createElement('style')
    sheet.id = 'wao-inline-emoji'
    document.head.appendChild(sheet)
  }
  sheet.textContent = pack.items
    .map((item) => {
      const style = spriteStyle(pack, item, 22)
      return (
        '[data-chat-emoji="' +
        item.key +
        '"]{display:inline-block;vertical-align:text-bottom;font-size:0;width:' +
        style.width +
        ';height:' +
        style.height +
        ';background:url("' +
        pack.image +
        '") ' +
        style.backgroundPosition +
        '/' +
        style.backgroundSize +
        ' no-repeat}'
      )
    })
    .join('\n')
  if (activeEmojiPack.value) URL.revokeObjectURL(activeEmojiPack.value.image)
  activeEmojiPack.value = pack
  return pack
}
export function installedEmoji() {
  return (installed ??= (async () => {
    let source = await window.waoInstalledChatEmoji?.()
    if (!source && window.caches) {
      const response = await (await caches.open(cacheName)).match(cacheKey)
      if (response) source = await response.json()
    }
    return source ? activate(source) : null
  })().catch(() => null))
}
export async function importEmoji(files: FileList) {
  const selected = Array.from(files)
  const file = (name: string, limit: number) => {
    const f = selected.find((item) => item.name === name)
    if (!f || f.size > limit) throw Error('请选择飞书 assets/emoji 目录里的图集和两个 JSON 文件')
    return f
  }
  const image = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(Error('无法读取表情图片'))
    reader.readAsDataURL(file('sprite-min.png', 8 * 1024 * 1024))
  })
  const source = {
    image,
    meta: JSON.parse(await file('sprite-meta.json', 1024 * 1024).text()),
    labels: JSON.parse(await file('emojiKeyToI18n.json', 2 * 1024 * 1024).text()),
  }
  const pack = await activate(source, true)
  installed = Promise.resolve(pack)
  return pack
}
export const isChatEmoji = (name?: string | null) =>
  !!name?.startsWith('WAO-Emoji-') && name.endsWith('.png')
export const emojiLabel = (name: string) => name.slice('WAO-Emoji-'.length, -4)

export function spriteStyle(pack: EmojiPack, emoji: ChatEmoji, size: number) {
  const scale = size / Math.max(emoji.width, emoji.height)
  return {
    display: 'inline-block',
    width: emoji.width * scale + 'px',
    height: emoji.height * scale + 'px',
    backgroundImage: 'url(' + pack.image + ')',
    backgroundRepeat: 'no-repeat',
    backgroundSize: pack.width * scale + 'px ' + pack.height * scale + 'px',
    backgroundPosition: -emoji.x * scale + 'px ' + -emoji.y * scale + 'px',
  }
}
