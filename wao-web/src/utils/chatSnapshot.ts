import type { Doc, TaskStep } from '@/types'
import { apiGetTask, apiShareTask, fetchDoc } from '@/api/board'
import { documentSearchText } from './contentSearch'
import { chatCardLink } from './chatCard'

export type ShareSource = { kind: 'drawing'; id: string } | TextSource
type TextSource =
  | { kind: 'note' | 'document'; id: string }
  | { kind: 'task'; id: string; subId?: string; openOnly?: boolean }

const labels = { note: '小记', document: '文档', task: '任务' }
const validId = /^[a-zA-Z0-9_-]{1,128}$/
const namePattern = /^wao-(note|document|task)-v1-([a-zA-Z0-9_-]{1,128})\.txt$/

function snapshot(kind: TextSource['kind'], id: string, rawTitle: string, text: string) {
  const label = labels[kind]
  const title = rawTitle.replace(/\s+/g, ' ').trim() || '未命名' + label
  if (!validId.test(id)) throw new Error('请先保存并同步后重试')
  if (!text) throw new Error('这篇' + label + '没有可分享的文字正文')
  const file = new File([title, '\n\n', text], `wao-${kind}-v1-${id}.txt`, { type: 'text/plain' })
  if (file.size > 20 * 1024 * 1024) throw new Error('正文超过聊天附件的 20 MiB 限制')
  const excerpt = Array.from(text.replace(/\s+/g, ' ').slice(0, 192)).slice(0, 96).join('')
  const body = '[' + label + '] ' + Array.from(title).slice(0, 160).join('') + '\n' + excerpt
  return { kind, title, text, file, body }
}

export type ChatSnapshot = ReturnType<typeof snapshot> | {
  kind: 'drawing'; title: string; body: string; file: File; text?: never
}

export function documentSnapshot(doc: Doc) {
  if (doc.bodyLoaded === false || (doc.pageType && doc.pageType !== 'document')) throw new Error('仅支持已保存的文字文档')
  return snapshot(doc.kbId === 'kb-notes' ? 'note' : 'document', doc.id, doc.title, documentSearchText(doc).trim())
}

function description(markdown?: string) {
  return markdown ? documentSearchText({ blocks: [], content: { version: 1, document: null, markdown } }).trim() : ''
}

function stepText(step: TaskStep) {
  return [step.done ? '已完成' : step.status || '未完成', step.due, description(step.desc)].filter(Boolean).join('\n')
}

// 仅从发送人的已保存版本提取预览字段，不序列化整个任务、评论、附件或关联资源。
export async function loadChatSnapshot(source: ShareSource, member: string): Promise<ChatSnapshot> {
  if (!member || !validId.test(source.id)) throw new Error('请先登录并选择已保存的内容')
  if (source.kind === 'drawing') {
    const { fetchDrawing } = await import('@/api/drawings')
    const drawing = await fetchDrawing(source.id)
    if (drawing.id !== source.id || !(drawing.canShare ?? !drawing.docId)) throw new Error('没有分享此草图的权限')
    const { renderDrawingImage } = await import('./drawingImageExport')
    const image = await renderDrawingImage(drawing.sceneJson, 'png')
    if (image.size > 20 * 1024 * 1024) throw new Error('草图图片超过聊天附件的 20 MiB 限制')
    const title = drawing.title.replace(/\s+/g, ' ').trim() || '未命名草图'
    const file = new File([image], '草图.png', { type: 'image/png' })
    return { kind: 'drawing', title, body: '[草图] ' + title, file }
  }
  if (source.kind !== 'task') {
    const doc = await fetchDoc(source.id)
    if (doc.id !== source.id || (source.kind === 'note' && doc.kbId !== 'kb-notes')) throw new Error('找不到要分享的内容')
    if (doc.kbId === 'kb-notes' && doc.author !== member) throw new Error('只能分享自己已保存的小记')
    return documentSnapshot(doc)
  }
  const task = await apiGetTask(source.id)
  if (task.id !== source.id) throw new Error('找不到要分享的任务')
  if (source.subId) {
    const sub = task.subs.find((s, i) => (s.id || task.id + '#' + i) === source.subId)
    if (!sub) throw new Error('找不到要分享的子任务')
    return snapshot('task', task.id, sub.text, stepText(sub))
  }
  const saved = source.openOnly ? await apiShareTask(task.id, true) : task
  const steps = saved.subs.map(s => s.text + '\n' + stepText(s))
  const text = [saved.status, saved.due, description(saved.desc), ...steps].filter(Boolean).join('\n\n')
  return snapshot('task', task.id, saved.title, text)
}

// 只有单独发送的站内内容链接可选择附带文字副本。限时令牌链接保留原有有效期。
export function sourceForChatLink(body: string, safeHtml: string): ShareSource | undefined {
  const link = chatCardLink(body, safeHtml)
  if (!link) return
  const url = new URL(link.href)
  if (link.kind === 'task') return { kind: 'task', id: link.taskId, subId: link.subId, openOnly: url.searchParams.get('openOnly') === 'true' }
  if (link.kind === 'note') return { kind: 'note', id: url.searchParams.get('note')! }
  if (link.kind === 'document' && url.pathname.startsWith('/kb/')) return { kind: 'document', id: url.searchParams.get('doc')! }
}

// 与既有小记附件兼容。文件名只能识别卡片，读取一律走会话附件权限。
export function chatSnapshotCard(body: string, fileName: string) {
  const match = namePattern.exec(fileName)
  if (!match) return
  const kind = match[1] as TextSource['kind']
  const prefix = '[' + labels[kind] + '] '
  if (!body.startsWith(prefix)) return
  const [title, excerpt, extra] = body.slice(prefix.length).split('\n')
  if (title && excerpt && extra === undefined) return { kind, id: match[2]!, title, excerpt, label: labels[kind] }
}

export type SnapshotCard = NonNullable<ReturnType<typeof chatSnapshotCard>>
