import { http, type ApiResponse } from './http'

export interface Room {
  description?: string
  avatarText?: string
  avatarColor?: string
  avatarOutline?: boolean
  avatarVersion?: number
  id: string
  direct: boolean
  title: string
  ownerId: string
  lastSeq: number
  updatedAt: string
  joinedSeq: number
  readSeq: number
  pinned: boolean
  muted: boolean
  flagged?: boolean
  label?: string
  manualUnread?: boolean
  completed?: boolean
  preview: string | null
  unread: number
  latestUnreadSeq?: number | null
  firstUnreadSeq?: number | null
}
export interface Participant {
  groupAdmin?: boolean
  roomId: string
  memberId: string
  avatarVersion?: number | null
  name: string
  joinedSeq: number
  readSeq: number
  clientVersion?: string | null
  clientPlatform?: string | null
  clientOutdated?: boolean
  lastWaterAt?: number
}
export interface Inbox {
  onlineByMember?: Record<string, boolean>
  activityByMember?: Record<string, import('./presence').Activity>
  rooms: Room[]
  people: Participant[]
  calls: Ring[]
  latestClientVersion?: string | null
  urgent?: UrgentNotice[]
}
export interface UrgentNotice {
  roomId: string
  seq: number
  sender: string
  roomTitle: string
  preview: string
}
export interface Message {
  seq: number
  senderId: string
  author: string
  body: string
  richBody?: string | null
  replySeq: number | null
  quote: string | null
  quoteAuthor?: string | null
  quoteFileName?: string | null
  quoteMediaType?: string | null
  fileName: string | null
  mediaType: string | null
  createdAt: string
  revision: number
  recalled: boolean
  nonce?: string | null
  urgent?: boolean
  taskCommentMention?: boolean
}
export interface TaskCommentPreview {
  taskId: string
  subId?: string | null
  commentId: string
  title: string
  status: string
  text: string
}
export interface MessageAttachment {
  seq: number
  idx: number
  fileName: string
  mediaType: string
}
export interface Reaction {
  seq: number
  memberId: string
  emoji: string
}
export interface Page {
  messages: Message[]
  reactions: Reaction[]
  attachments?: MessageAttachment[]
}
export interface Settings {
  pinned?: boolean
  muted?: boolean
  title?: string
  invite?: string[]
  remove?: string
}
export interface Draft {
  nonce: string
  body: string
  richBody?: string | null
  reply?: number
  urgentRecipients?: string[]
}
const path = '/api/conversations'
async function data<T>(request: Promise<{ data: ApiResponse<T> }>) {
  return (await request).data.data
}
export const contacts = () => data<import('@/types').Member[]>(http.get(path + '/contacts'))
export const filteredRooms = (group: 'mentions' | 'documents' | 'discussions') =>
  data<string[]>(http.get(path + '/filters/' + group))
export const inbox = () => data<Inbox>(http.get(path))
export const recordWater = (id: string, member: string) =>
  data<number>(http.post(path + '/' + id + '/water', { member }))
export const createRoom = (members: string[], title: string, nonce: string, group = false) =>
  data<string>(http.post(path, { members, title, nonce, group }))
export const configure = (id: string, input: Settings) =>
  data<void>(http.patch(path + '/' + id, input))
export const organizeRoom = (
  id: string,
  input: { flagged?: boolean; label?: string; unread?: boolean; completed?: boolean },
) => data<void>(http.patch(path + '/' + id + '/organization', input))
export const dissolveRoom = (id: string) => data<void>(http.delete(path + '/' + id))
export interface GroupBot {
  description: string
  avatarColor: string
  avatarVersion: number
  id: string
  name: string
}
export const avatarVersion = () => data<number | null>(http.get(path + '/avatar'))
export const saveAvatar = (image: ArrayBuffer) =>
  data<number>(http.put(path + '/avatar', image, { headers: { 'Content-Type': 'image/png' } }))
export const avatarUrl = (member: string, version: number) =>
  path + '/avatars/' + encodeURIComponent(member) + '?v=' + version
export const groupBots = (id: string) => data<GroupBot[]>(http.get(path + '/' + id + '/bots'))
export interface GroupProfile {
  name: string
  description: string
  avatarColor: string
  avatarText?: string
  avatarOutline?: boolean
  avatarImage?: string
}
export const profileAvatar = (room: string, version: number, bot?: string) =>
  path + '/' + room + (bot ? '/bots/' + bot : '/profile') + '/avatar?v=' + version
export const saveProfile = (room: string, input: GroupProfile) =>
  data<void>(http.put(path + '/' + room + '/profile', input))
export const saveGroupBot = (room: string, bot: string, input: GroupProfile) =>
  data<GroupBot | null>(http.put(path + '/' + room + '/bots/' + bot, input))
export const setGroupAdmin = (room: string, member: string, enabled: boolean) =>
  data<void>(http.put(path + '/' + room + '/members/' + encodeURIComponent(member) + '/admin', null, { params: { enabled } }))
export const removeMembers = (room: string, members: string[]) =>
  data<void>(http.post(path + '/' + room + '/members/remove',members))
export const botDetail = (room: string, bot: string) =>
  data<{token: string | null}>(http.get(path + '/' + room + '/bots/' + bot))
export const resetBot = (room: string, bot: string) =>
  data<{token: string}>(http.post(path + '/' + room + '/bots/' + bot + '/reset'))
export const addGroupBot = (id: string, input: GroupProfile) =>
  data<{ id: string; token: string; profile?: GroupBot }>(http.post(path + '/' + id + '/bots', input))
export const removeGroupBot = (id: string, bot: string) =>
  data<void>(http.delete(path + '/' + id + '/bots/' + bot))
export const messages = (id: string, before?: number, query?: string) =>
  data<Page>(http.get(path + '/' + id + '/messages', { params: { before, query } }))
export const taskCommentPreview = (id: string, seq: number, signal: AbortSignal) =>
  data<TaskCommentPreview>(http.get(path + '/' + id + '/messages/' + seq + '/task-comment', { signal }))
export const fileUrl = (id: string, seq: number, idx = 0) =>
  idx > 0 ? path + '/' + id + '/files/' + seq + '/' + idx : path + '/' + id + '/files/' + seq
export const makeUrgent = (id: string, seq: number, recipients: string[]) =>
  data<void>(http.post(path + '/' + id + '/urgent/' + seq, recipients))
export const acknowledgeUrgent = (id: string, seq: number) =>
  data<void>(http.put(path + '/' + id + '/urgent/' + seq + '/ack'))
export async function readConversationFile(url: string, signal: AbortSignal): Promise<Blob> {
  if (!/^\/api\/conversations\/[A-Za-z0-9_-]+\/files\/\d+(?:\/\d+)?$/.test(url)) {
    throw new Error('附件地址无效')
  }
  try {
    const response = await http.get<Blob>(url, {
      responseType: 'blob', signal, timeout: 120_000, headers: { Accept: '*/*' },
    })
    if (response.status !== 200 || !response.data.size || !/^attachment(?:;|$)/i.test(response.headers['content-disposition'] || '')) {
      throw new Error('未取得附件原件，请检查登录后重试。')
    }
    return response.data
  } catch (error) {
    const failure = error as { status?: number; response?: { status?: number } }
    const status = failure.response?.status ?? failure.status
    if (status === 403 || status === 404) throw new Error('附件已撤回或你已无权访问。')
    if (status === 401) throw new Error('登录已过期，请重新登录后再试。')
    throw error
  }
}
export const read = (id: string, seq: number) =>
  data<void>(http.put(path + '/' + id + '/read/' + seq))
export function change(id: string, m: Message, body: string, recall = false, richBody?: string, images: File[] = []) {
  const url = path + '/' + id + '/messages/' + m.seq
  if (!images.length) return data<void>(http.patch(url, { body, richBody, recall, revision: m.revision }))
  const form = new FormData()
  form.append('revision', String(m.revision))
  form.append('body', body)
  form.append('richBody', richBody || '')
  images.forEach(file => form.append('file', file))
  return data<void>(http.post(url + '/images', form, { timeout: 120000 }))
}
export const react = (id: string, seq: number, emoji: string, active = true) =>
  data<void>(
    http.put(path + '/' + id + '/messages/' + seq + '/reaction', null, {
      params: active ? { emoji } : { emoji, active: false },
    }),
  )
export const summarize = (id: string, sequences: number[]) =>
  data<string>(
    http.post(
      path + '/' + id + '/summary',
      { through: Math.max(...sequences), sequences },
      { timeout: 330000 },
    ),
  )
export function send(
  id: string,
  draft: Draft,
  files?: File | File[],
) {
  const list = Array.isArray(files) ? files : files ? [files] : []
  if (!list.length) return data<number>(http.post(path + '/' + id + '/messages', draft))
  const form = new FormData()
  form.append('nonce', draft.nonce)
  form.append('body', draft.body)
  if (draft.richBody) form.append('richBody', draft.richBody)
  if (draft.reply) form.append('reply', String(draft.reply))
  draft.urgentRecipients?.forEach(member => form.append('urgentRecipients', member))
  list.forEach((file) => form.append('file', file))
  return data<number>(http.post(path + '/' + id + '/files', form, { timeout: 120000 }))
}

export interface Ring {
  roomId: string
  video: boolean
  count: number
}
export interface Peer {
  endpoint: string
  memberId: string
  video: boolean
  description: string | null
}
export const joinCall = (id: string, video: boolean) =>
  data<{ endpoint: string; servers: RTCIceServer[] }>(
    http.post(path + '/' + id + '/call', null, { params: { video } }),
  )
export const callState = (
  id: string,
  endpoint: string,
  signal?: { recipient: string; description: string },
) => data<Peer[]>(http.put(path + '/' + id + '/call/' + endpoint, signal))
export const endCall = (id: string, endpoint: string) =>
  data<void>(http.delete(path + '/' + id + '/call/' + endpoint))
export interface GroupLink {
  id: string
  title: string
  url: string
  document: boolean
}
export interface GroupEntry {
  seq: number
  author: string
  body: string
  fileName: string | null
  mediaType: string | null
}
export const groupInfo = (id: string) =>
  data<{ announcement: string | null; links: GroupLink[] }>(http.get(path + '/' + id + '/tabs'))
export const setAnnouncement = (id: string, text: string) =>
  data<void>(http.put(path + '/' + id + '/announcement', { text }))
export const addGroupLink = (id: string, link: Omit<GroupLink, 'id'>) =>
  data<void>(http.post(path + '/' + id + '/links', link))
export const removeGroupLink = (id: string, link: string) =>
  data<void>(http.delete(path + '/' + id + '/links/' + link))
export const groupEntries = (id: string, pins: boolean, before?: number) =>
  data<GroupEntry[]>(http.get(path + '/' + id + '/entries', { params: { pins, before } }))
export const pinMessage = (id: string, seq: number, pinned: boolean) =>
  data<void>(http.put(path + '/' + id + '/pins/' + seq, null, { params: { pinned } }))
