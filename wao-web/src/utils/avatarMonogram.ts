/**
 * 文字头像（群头像文字、无图片的私聊头像）的统一取字规则，保证圆形头像里永不换行：
 * - 中文及其他非拉丁字符：取首个字符（按 Unicode 码点，不拆开 emoji 代理对）；
 * - 英文：多个单词取前两个单词首字母，单个单词取开头连续大写字母（最多 2 个），否则取首字母，统一转大写。
 * 开头的标点（【 ( “ 等）会被跳过。
 */
const LEADING_PUNCTUATION = /^[\s\p{P}]+/u
const LATIN_START = /^[A-Za-z0-9]/

function firstCharacter(text: string): string {
  const segmenter = (Intl as { Segmenter?: new (locale?: string, options?: { granularity: 'grapheme' }) => { segment(input: string): Iterable<{ segment: string }> } }).Segmenter
  if (segmenter) {
    for (const part of new segmenter(undefined, { granularity: 'grapheme' }).segment(text)) return part.segment
  }
  return Array.from(text)[0] ?? ''
}

export function avatarMonogram(text: string | null | undefined): string {
  const source = (text ?? '').replace(LEADING_PUNCTUATION, '')
  if (!source) return ''
  if (!LATIN_START.test(source)) return firstCharacter(source)
  const words = source.match(/[A-Za-z0-9]+/g) ?? []
  if (words.length >= 2) return (words[0]![0]! + words[1]![0]!).toUpperCase()
  const word = words[0] ?? ''
  const upperPrefix = /^[A-Z]{2}/.exec(word)?.[0]
  return upperPrefix ?? word.slice(0, 1).toUpperCase()
}
