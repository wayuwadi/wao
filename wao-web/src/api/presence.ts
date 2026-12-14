import { http, type ApiResponse } from './http'

export type Activity = 'WAO' | 'COMPUTER' | 'MOBILE' | 'IDLE' | 'AWAY' | 'ONLINE' | 'OFFLINE'
export type PresenceMode = 'FULL' | 'WAO' | 'ONLINE' | 'HIDDEN'
export interface PresencePolicy { mode: PresenceMode; revision: string }
const path = '/api/conversations/presence'
type Response = ApiResponse<PresencePolicy>

export async function readPresence() {
  return (await http.get<Response>(path)).data.data
}
export async function changePresence(member: string, mode: PresenceMode, revision: string) {
  return (await http.put<Response>(path, { member, mode, revision })).data.data
}
export async function reportPresence(member: string, window: string, state: Activity, revision: string) {
  return (await http.post<Response>(path, { member, window, state, revision })).data.data
}
