import { apiCreateNoteTag, fetchNoteTags } from '@/api/board'
import type { NoteSubmission } from '@/api/dayWorkspace'
import { useDataStore } from '@/stores/data'
import { usePreferenceStore, type NoteAiDefaults } from '@/stores/preferences'
import { useSessionStore } from '@/stores/session'
import type { Doc, FileItem, Member } from '@/types'

type Context = { member: Member; accountId: string; defaults: NoteAiDefaults; theme?: string }
type Calls = {
  context: [null, Context]
  tags: [null, string[]]
  tag: [string, string]
  image: [File, { name: string; url: string } | null]
  file: [File, FileItem | null]
  save: [NoteSubmission, Doc]
}
type Request = { [K in keyof Calls]: { id: string; method: K; arg: Calls[K][0] } }[keyof Calls]
type Reply = { id: string; result?: unknown; error?: string }
const snapshot = <T>(value: T): T => JSON.parse(JSON.stringify(value))

// Only the unlocked workspace owns transport, upload credentials and the write queue.
export function serveQuickNote(token: string) {
  const session = useSessionStore()
  const owner = session.readOwner
  if (!owner) throw Error('请先解锁工作区')
  const data = useDataStore()
  const preferences = usePreferenceStore()
  const channel = new BroadcastChannel('wao-quick-note-' + token)
  let closed = false
  const active = () => !closed && owner === session.readOwner
  async function handle(request: Request) {
    if (!active() || !session.account) throw Error('工作区已切换')
    if (request.method === 'context') {
      const { id, name, initial, color, role } = session.currentUser
      return { member: { id, name, initial, color, role }, accountId: session.account.accountId,
        defaults: preferences.noteAiDefaults, theme: document.documentElement.dataset.theme }
    }
    if (!data.apiLive) throw Error('工作区尚未就绪，请稍后重试')
    switch (request.method) {
      case 'tags': return fetchNoteTags()
      case 'tag': return apiCreateNoteTag(request.arg)
      case 'image': return data.uploadImage(request.arg, '小记', { requirePersisted: true, throwOnError: true })
      case 'file': return data.uploadFile(request.arg, undefined, true, { throwOnError: true })
      case 'save': {
        const { docId, title, content, tags, autoPolishDisabled } = request.arg
        const id = await data.addNote(content.markdown, title, docId, content, tags, { autoPolishDisabled })
        const saved = id && data.docById(id)
        if (!saved) throw Error('未确认小记保存结果，请重试')
        return saved
      }
    }
  }
  channel.onmessage = async ({ data: request }: MessageEvent<Request>) => {
    try {
      const result = await handle(request)
      if (active()) channel.postMessage({ id: request.id, result: snapshot(result) })
    } catch (cause) {
      if (active()) channel.postMessage({ id: request.id, error: cause instanceof Error ? cause.message : '操作失败，请重试' })
    }
  }
  return () => { closed = true; channel.close() }
}

export function connectQuickNote(token: string) {
  const channel = new BroadcastChannel('wao-quick-note-' + token)
  const pending = new Map<string, (reply: Reply) => void>()
  channel.onmessage = ({ data }: MessageEvent<Reply>) => pending.get(data.id)?.(data)
  function call<K extends keyof Calls>(method: K, arg: Calls[K][0]): Promise<Calls[K][1]> {
    return new Promise((resolve, reject) => {
      const id = crypto.randomUUID()
      const timer = setTimeout(() => finish({ id, error: '工作区未响应，请重试' }), method === 'context' ? 6000 : 120000)
      function finish(reply: Reply) {
        clearTimeout(timer)
        pending.delete(id)
        if (reply.error) reject(Error(reply.error))
        else resolve(reply.result as Calls[K][1])
      }
      pending.set(id, finish)
      try { channel.postMessage({ id, method, arg }) }
      catch { finish({ id, error: '无法传递小记或附件，请重试' }) }
    })
  }
  return {
    context: () => call('context', null),
    tags: () => call('tags', null),
    createTag: (name: string) => call('tag', name),
    uploadImage: (file: File) => call('image', file),
    uploadFile: (file: File) => call('file', file),
    save: (request: NoteSubmission) => call('save', snapshot(request)),
    close() {
      channel.close()
      pending.forEach((finish, id) => finish({ id, error: '小记窗口已关闭' }))
    },
  }
}
export type QuickNoteBridge = ReturnType<typeof connectQuickNote>
