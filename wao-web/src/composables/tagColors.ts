import { reactive } from 'vue'
import { getActivePinia } from 'pinia'
import { fetchPreference, savePreference } from '@/api/favorites'
import { useSessionStore } from '@/stores/session'

export const TAG_COLOR_OPTIONS = [
  { id: 'success', label: '翠绿', token: 'var(--wao-success)' },
  { id: 'primary', label: '靛蓝', token: 'var(--wao-primary)' },
  { id: 'area-finance', label: '紫罗兰', token: 'var(--wao-area-finance)' },
  { id: 'area-growth', label: '柔粉', token: 'var(--wao-area-growth)' },
  { id: 'danger', label: '珊瑚红', token: 'var(--wao-danger)' },
  { id: 'warning', label: '琥珀黄', token: 'var(--wao-warning)' },
  { id: 'text-weak', label: '中性灰', token: 'var(--wao-text-weak)' },
] as const

export type TagColorId = typeof TAG_COLOR_OPTIONS[number]['id']

const PREFERENCE_KEY = 'note-tag-colors-v1'
const validIds = new Set<string>(TAG_COLOR_OPTIONS.map(option => option.id))
const colorsByMember = reactive<Record<string, Record<string, TagColorId>>>({})
const loadedMembers = new Set<string>()
let loadRequest = 0

function currentMemberId() {
  if (!getActivePinia()) return ''
  try { return useSessionStore().currentUser.id || '' }
  catch { return '' }
}

function cacheKey(member: string) {
  return `wao-tag-colors-v1:${member}`
}

function parseColorMap(raw: string | null | undefined): Record<string, TagColorId> {
  if (!raw) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const next: Record<string, TagColorId> = {}
    for (const [tag, value] of Object.entries(parsed)) {
      if (typeof tag === 'string' && tag && typeof value === 'string' && validIds.has(value)) {
        next[tag] = value as TagColorId
      }
    }
    return next
  } catch { return {} }
}

function ensureLocalLoaded(member: string) {
  if (!member || colorsByMember[member]) return
  try { colorsByMember[member] = parseColorMap(localStorage.getItem(cacheKey(member))) }
  catch { colorsByMember[member] = {} }
}

function persistLocal(member: string, map: Record<string, TagColorId>) {
  try { localStorage.setItem(cacheKey(member), JSON.stringify(map)) }
  catch { /* 浏览器存储不可用时仍保留当前内存状态。 */ }
}

export function defaultTagColorId(tag: string): TagColorId {
  let hash = 0
  for (const char of tag) hash = (hash * 31 + char.codePointAt(0)!) >>> 0
  return TAG_COLOR_OPTIONS[hash % TAG_COLOR_OPTIONS.length]!.id
}

export function tagColorToken(id: TagColorId): string {
  return `var(--wao-${id})`
}

export function customTagColorId(tag: string): TagColorId | null {
  const member = currentMemberId()
  if (!member) return null
  ensureLocalLoaded(member)
  return colorsByMember[member]?.[tag] ?? null
}

export function resolvedTagColorId(tag: string): TagColorId {
  return customTagColorId(tag) ?? defaultTagColorId(tag)
}

export function resolvedTagTone(tag: string): string {
  return tagColorToken(resolvedTagColorId(tag))
}

export async function loadTagColors(force = false) {
  const member = currentMemberId()
  if (!member) return
  ensureLocalLoaded(member)
  if (!force && loadedMembers.has(member)) return
  const request = ++loadRequest
  try {
    const remote = parseColorMap(await fetchPreference(PREFERENCE_KEY))
    if (request !== loadRequest || currentMemberId() !== member) return
    colorsByMember[member] = remote
    loadedMembers.add(member)
    persistLocal(member, remote)
  } catch { /* 读取失败时继续使用本地缓存或默认配色。 */ }
}

export async function saveTagColor(tag: string, color: TagColorId | null) {
  const member = currentMemberId()
  if (!member) return
  ensureLocalLoaded(member)
  const next = { ...(colorsByMember[member] ?? {}) }
  if (color === null) delete next[tag]
  else next[tag] = color
  await savePreference(PREFERENCE_KEY, JSON.stringify(next))
  if (currentMemberId() !== member) return
  colorsByMember[member] = next
  loadedMembers.add(member)
  persistLocal(member, next)
}

export async function syncTagColorOnChange(source: string, target: string | null, explicitColor?: TagColorId | null) {
  const member = currentMemberId()
  if (!member) return
  ensureLocalLoaded(member)
  const current = colorsByMember[member] ?? {}
  const previousColor = current[source]
  const next = { ...current }
  delete next[source]
  if (target !== null) {
    const resolved = explicitColor !== undefined ? explicitColor : previousColor ?? null
    if (resolved !== null) next[target] = resolved
    else delete next[target]
  }
  if (JSON.stringify(next) === JSON.stringify(current)) return
  await savePreference(PREFERENCE_KEY, JSON.stringify(next))
  if (currentMemberId() !== member) return
  colorsByMember[member] = next
  loadedMembers.add(member)
  persistLocal(member, next)
}

export function resetTagColorsForTests() {
  for (const key of Object.keys(colorsByMember)) delete colorsByMember[key]
  loadedMembers.clear()
  loadRequest++
}
