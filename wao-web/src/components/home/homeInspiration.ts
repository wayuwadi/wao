import { toRaw } from 'vue'
import type { Doc, KnowledgeBase } from '@/types'
import { documentSearchText } from '@/utils/contentSearch'

export const inspirationQuestions = [
  '最近有什么小事，让你觉得生活变好了一点？',
  '如果今天只把一件事变简单，你会选什么？',
  '你曾经很想做、后来暂时放下的事是什么？',
  '有什么想法，现在只需要先写下第一句话？',
  '今天有没有一个瞬间，值得留给以后的自己？',
]
/** 只回看当前成员真实的小记；不把共享文档当作“你的回忆”。 */
export function inspirationNotes(docs: Doc[], kbs: KnowledgeBase[], member: string) {
  const ids = new Set(toRaw(kbs).filter(kb => toRaw(kb).notes).map(kb => toRaw(kb).id))
  return toRaw(docs).filter(doc => {
    const raw = toRaw(doc)
    return member && raw.author === member && ids.has(raw.kbId ?? '') && documentSearchText(raw).trim()
  }).sort((a, b) => (Date.parse(toRaw(b).updated) || 0) - (Date.parse(toRaw(a).updated) || 0) || toRaw(a).id.localeCompare(toRaw(b).id))
}
export function inspirationExcerpt(note: Doc) {
  return documentSearchText(toRaw(note)).replace(/\s+/g, ' ').trim().slice(0, 220)
}
