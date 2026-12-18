import { http, type ApiResponse } from './http'

export type Language = 'EN' | 'ZH'
export interface Word {
  id: string
  term: string
  meaning: string
  hits: number
  revision: number
  mastered: boolean
  firstSeen: string
  lastSeen: string
}
export interface LookupResult {
  answer: string
  word: Word | null
  pending: boolean
  ipa?: string | null
}
export interface LookupQuery {
  requestId: string
  target: Language
  text: string
  translateOnly: boolean
  question?: string
  context?: string
  refresh?: boolean
}
export async function lookup(query: LookupQuery) {
  const response = await http.post<ApiResponse<LookupResult>>('/api/lookup', query, {
    timeout: 60000,
  })
  const result = response.data?.data
  if (!result?.answer) throw new Error('查词服务暂不可用，请稍后重试')
  return result
}
export async function bookmarkWord(requestId: string, text: string, answer: string) {
  const response = await http.post<ApiResponse<Word>>('/api/lookup/bookmark', {
    requestId,
    text,
    answer,
  })
  const word = response.data?.data
  if (!word?.id) throw new Error('收录失败，请稍后重试')
  return word
}
export async function retryWord(requestId: string) {
  return (await http.post<ApiResponse<LookupResult>>('/api/lookup/' + requestId + '/retry')).data
    .data
}
export async function searchWords(filter: {
  search: string
  frequent: boolean
  mastered?: boolean
  page: number
}) {
  const result = (await http.post<ApiResponse<Word[]>>('/api/wordbook/search', filter)).data?.data
  if (!Array.isArray(result)) throw new Error('单词本暂不可用，请稍后刷新')
  return result
}
export async function updateWord(word: Word, mastered?: boolean) {
  const path = '/api/wordbook/' + encodeURIComponent(word.id)
  if (mastered === undefined) await http.delete(path, { params: { revision: word.revision } })
  else await http.patch(path, { revision: word.revision, mastered })
}
