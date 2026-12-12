import type { Doc } from '@/types'
import { documentSearchText } from './contentSearch'

// 普通聊天附件。文件名只提供定位线索，不授予文档权限。
const namePattern = /^wao-note-v1-([a-zA-Z0-9_-]{1,128})\.txt$/
const prefix = '[小记] '

export function noteSnapshot(doc: Doc) {
  const title = doc.title.replace(/\s+/g, ' ').trim() || '未命名小记'
  const text = documentSearchText(doc).trim()
  const name = `wao-note-v1-${doc.id}.txt`
  if (!namePattern.test(name) || doc.bodyLoaded === false) throw new Error('请先保存小记并同步后重试')
  if (!text) throw new Error('这篇小记没有可分享的文字正文')
  const file = new File([title, '\n\n', text], name, { type: 'text/plain' })
  if (file.size > 20 * 1024 * 1024) throw new Error('正文超过聊天附件的 20 MiB 限制')
  const excerpt = Array.from(text.replace(/\s+/g, ' ').slice(0, 192)).slice(0, 96).join('')
  const body = prefix + Array.from(title).slice(0, 160).join('') + '\n' + excerpt
  return { title, text, file, body }
}

export function chatNote(body: string, fileName: string) {
  if (!body.startsWith(prefix)) return
  const id = namePattern.exec(fileName)?.[1]
  const [title, excerpt, extra] = body.slice(prefix.length).split('\n')
  if (id && title && excerpt && extra === undefined) return { id, title, excerpt }
}

export type ChatNote = NonNullable<ReturnType<typeof chatNote>>
