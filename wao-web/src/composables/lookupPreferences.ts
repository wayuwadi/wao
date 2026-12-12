import { shortEnglish } from './lookup'

export type LookupOptions = { toolbar: boolean; words: boolean; phrases: boolean }
export function readLookupOptions(owner: string): LookupOptions {
  const defaults = { toolbar: true, words: true, phrases: true }
  try {
    const parsed = JSON.parse(localStorage.getItem('wao-lookup-options:' + owner) || '{}')
    return {
      toolbar: parsed.toolbar !== false,
      words: parsed.words !== false,
      phrases: parsed.phrases !== false,
    }
  } catch {
    return defaults
  }
}
export function autoCollect(text: string, owner: string) {
  const options = readLookupOptions(owner)
  return shortEnglish(text) && (/\s/.test(text) ? options.phrases : options.words)
}
