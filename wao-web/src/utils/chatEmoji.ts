interface Rect { x: number; y: number; width: number; height: number }
export interface EmojiSource {
  image: string
  meta: { keyMap: Record<string, string>; coords: Record<string, Rect>; spriteWidth: number; spriteHeight: number }
  labels: Record<string, Record<string, string>>
}
declare global {
  interface Window { waoInstalledChatEmoji?: () => Promise<EmojiSource | null> }
}
export interface ChatEmoji extends Rect { key: string; label: string }
export interface EmojiPack { image: string; width: number; height: number; items: ChatEmoji[] }
export function emojiPack({ image, meta, labels }: EmojiSource): EmojiPack {
  const items: ChatEmoji[] = []
  for (const [key, file] of Object.entries(meta.keyMap)) {
    const r = meta.coords[file]
    if (!r || ![r.x, r.y, r.width, r.height].every(Number.isInteger) || r.x < 0 || r.y < 0 ||
        r.width <= 0 || r.height <= 0 || r.x + r.width > meta.spriteWidth || r.y + r.height > meta.spriteHeight) continue
    items.push({ ...r, key, label: labels[key]?.['zh-CN'] || key })
  }
  if (!items.length || !image.startsWith('data:image/png;base64,')) throw Error('无法读取默认表情图集')
  const first = ['SMILE', 'JOYFUL', 'LAUGH', 'LOL', 'CHUCKLE', 'BLUSH', 'THINKING', 'FACEPALM', 'TEARS', 'THUMBSUP', 'OK', 'HEART']
  const rank = (key: string) => { const i = first.indexOf(key); return i < 0 ? first.length : i }
  items.sort((a, b) => rank(a.key) - rank(b.key))
  return { image, width: meta.spriteWidth, height: meta.spriteHeight, items }
}

let installed: Promise<EmojiPack | null> | undefined
export function installedEmoji() {
  return installed ??= (window.waoInstalledChatEmoji?.() ?? Promise.resolve(null))
    .then(source => source && emojiPack(source)).catch(() => null)
}
export async function importEmoji(files: FileList) {
  const selected = Array.from(files)
  const file = (name: string, limit: number) => {
    const f = selected.find(item => item.name === name)
    if (!f || f.size > limit) throw Error('请选择飞书 assets/emoji 目录里的图集和两个 JSON 文件')
    return f
  }
  const image = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(Error('无法读取表情图片'))
    reader.readAsDataURL(file('sprite-min.png', 8 * 1024 * 1024))
  })
  const pack = emojiPack({ image, meta: JSON.parse(await file('sprite-meta.json', 1024 * 1024).text()),
    labels: JSON.parse(await file('emojiKeyToI18n.json', 2 * 1024 * 1024).text()) })
  installed = Promise.resolve(pack)
  return pack
}
export async function emojiFile(pack: EmojiPack, emoji: ChatEmoji) {
  const image = new Image()
  image.src = pack.image
  await image.decode()
  const canvas = document.createElement('canvas')
  canvas.width = emoji.width
  canvas.height = emoji.height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw Error('无法读取表情图片')
  ctx.drawImage(image, emoji.x, emoji.y, emoji.width, emoji.height, 0, 0, emoji.width, emoji.height)
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(
    value => value ? resolve(value) : reject(Error('无法生成表情图片')), 'image/png'))
  return new File([blob], 'WAO-Emoji-' + emoji.label.replace(/[\\/:*?"<>|]/g, '') + '.png', { type: 'image/png' })
}
export const isChatEmoji = (name?: string | null) => !!name?.startsWith('WAO-Emoji-') && name.endsWith('.png')
export const emojiLabel = (name: string) => name.slice('WAO-Emoji-'.length, -4)

export function spriteStyle(pack: EmojiPack, emoji: ChatEmoji, size: number) {
  const scale = size / Math.max(emoji.width,emoji.height)
  return { display:'inline-block', width:emoji.width*scale+'px', height:emoji.height*scale+'px',
    backgroundImage:'url('+pack.image+')', backgroundRepeat:'no-repeat',
    backgroundSize:pack.width*scale+'px '+pack.height*scale+'px',
    backgroundPosition:-emoji.x*scale+'px '+ -emoji.y*scale+'px' }
}
