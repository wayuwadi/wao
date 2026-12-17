import dailyUrl from '@/assets/chat-emoji/daily.svg'
import atlasUrl from '@/assets/chat-emoji/default-emoji.png'
import manifest from '@/assets/chat-emoji/index.json'

interface Rect {
  x: number
  y: number
  width: number
  height: number
}
export interface ChatEmoji extends Rect {
  daily?: boolean
  key: string
  label: string
}
export interface EmojiPack {
  image: string
  width: number
  height: number
  items: ChatEmoji[]
}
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
export const chatEmojiPack: EmojiPack = { ...manifest, image: atlasUrl }
const daily = chatEmojiPack.items.filter(item => item.daily)
const dailyAtlas = {
  image: dailyUrl,
  width: Math.max(...daily.map(item => item.x + item.width)),
  height: Math.max(...daily.map(item => item.y + item.height)),
}

let preparation: Promise<void> | undefined
export function prepareChatEmoji() {
  return (preparation ??= installInlineStyles().catch(() => {
    preparation = undefined
  }))
}

async function installInlineStyles() {
  const pack = chatEmojiPack
  const image = new Image()
  image.src = pack.image
  await image.decode()
  const sheet = document.createElement('style')
  sheet.id = 'wao-inline-emoji'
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
        ';background:' +
        style.backgroundImage +
        ' ' +
        style.backgroundPosition +
        '/' +
        style.backgroundSize +
        ' no-repeat}'
      )
    })
    .join('\n')
  document.head.appendChild(sheet)
}

export const isChatEmoji = (name?: string | null) =>
  !!name?.startsWith('WAO-Emoji-') && name.endsWith('.png')
export const emojiLabel = (name: string) => name.slice('WAO-Emoji-'.length, -4)

export function spriteStyle(pack: EmojiPack, emoji: ChatEmoji, size: number) {
  const atlas = emoji.daily ? dailyAtlas : pack
  const scale = size / Math.max(emoji.width, emoji.height)
  return {
    display: 'inline-block',
    width: emoji.width * scale + 'px',
    height: emoji.height * scale + 'px',
    backgroundImage: 'url("' + atlas.image + '")',
    backgroundRepeat: 'no-repeat',
    backgroundSize: atlas.width * scale + 'px ' + atlas.height * scale + 'px',
    backgroundPosition: -emoji.x * scale + 'px ' + -emoji.y * scale + 'px',
  }
}
