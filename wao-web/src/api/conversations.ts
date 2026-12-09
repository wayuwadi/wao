import { http, type ApiResponse } from './http'

export interface Room {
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
  preview: string | null
  unread: number
  latestUnreadSeq?: number | null
  firstUnreadSeq?: number | null
}
export interface Participant {
  roomId: string
  memberId: string
  name: string
  joinedSeq: number
  readSeq: number
}
export interface Inbox {
  rooms: Room[]
  people: Participant[]
  calls: Ring[]
}
export interface Message {
  seq: number
  senderId: string
  author: string
  body: string
  replySeq: number | null
  quote: string | null
  fileName: string | null
  mediaType: string | null
  createdAt: string
  revision: number
  recalled: boolean
  nonce?: string | null
}
export interface Reaction {
  seq: number
  memberId: string
  emoji: string
}
export interface Page {
  messages: Message[]
  reactions: Reaction[]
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
  reply?: number
}
const path = '/api/conversations'
async function data<T>(request: Promise<{ data: ApiResponse<T> }>) {
  return (await request).data.data
}
export const contacts = () => data<import('@/types').Member[]>(http.get(path + '/contacts'))
export const inbox = () => data<Inbox>(http.get(path))
export const createRoom = (members: string[], title: string, nonce: string) =>
  data<string>(http.post(path, { members, title, nonce }))
export const configure = (id: string, input: Settings) =>
  data<void>(http.patch(path + '/' + id, input))
export const messages = (id: string, before?: number, query?: string) =>
  data<Page>(http.get(path + '/' + id + '/messages', { params: { before, query } }))
export const fileUrl = (id: string, seq: number) => path + '/' + id + '/files/' + seq
export const read = (id: string, seq: number) =>
  data<void>(http.put(path + '/' + id + '/read/' + seq))
export const change = (id: string, m: Message, body: string, recall = false) =>
  data<void>(
    http.patch(path + '/' + id + '/messages/' + m.seq, { body, recall, revision: m.revision }),
  )
export const react = (id: string, seq: number, emoji: string) =>
  data<void>(
    http.put(path + '/' + id + '/messages/' + seq + '/reaction', null, { params: { emoji } }),
  )
export const summarize = (id: string, sequences: number[]) =>
  data<string>(
    http.post(
      path + '/' + id + '/summary',
      { through: Math.max(...sequences), sequences },
      { timeout: 330000 },
    ),
  )
export function send(id: string, draft: Draft, file?: File) {
  if (!file) return data<number>(http.post(path + '/' + id + '/messages', draft))
  const form = new FormData()
  form.append('nonce', draft.nonce)
  form.append('body', draft.body)
  if (draft.reply) form.append('reply', String(draft.reply))
  form.append('file', file)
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
