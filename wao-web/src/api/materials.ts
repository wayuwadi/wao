import { http, type ApiResponse } from './http'

export interface ChatMaterial {
  room: string
  seq: number
  idx: number
  name: string
  contentType: string
  author: string
  title: string
  createdAt: string
}

const chat = '/api/materials/chat'
export async function fetchChatMaterials(signal: AbortSignal) {
  const response = await http.get<ApiResponse<ChatMaterial[]>>(chat, { signal })
  if (!Array.isArray(response.data.data)) throw new Error('资料服务暂不可用')
  return response.data.data
}
export function chatLocation(url: string) {
  const match = /^\/api\/conversations\/([\w-]+)\/files\/(\d+)(?:\/(\d+))?$/.exec(url)
  return match ? chat + '/' + match[1] + '/' + match[2] + '/' + (match[3] ?? '0') : ''
}
export async function toggleChatMaterial(url: string, save: boolean) {
  const location = chatLocation(url)
  if (!location) throw new Error('无效的会话附件')
  if (save) await http.put(location)
  else await http.delete(location)
  window.dispatchEvent(new Event('wao-materials-changed'))
}
