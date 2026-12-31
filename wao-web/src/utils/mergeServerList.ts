import { toRaw } from 'vue'

function unwrapRaw<T>(value: T): T {
  return value && typeof value === 'object' ? toRaw(value) : value
}

/** Compare JSON data without repeatedly allocating megabyte-sized strings for inline images. */
export function sameJson(a: unknown, b: unknown): boolean {
  const rawA = unwrapRaw(a)
  const rawB = unwrapRaw(b)
  if (rawA === rawB) return true
  if (!rawA || !rawB || typeof rawA !== 'object' || typeof rawB !== 'object') return false
  if (Array.isArray(rawA)) {
    return Array.isArray(rawB) && rawA.length === rawB.length && rawA.every((v, i) => sameJson(v, rawB[i]))
  }
  if (Array.isArray(rawB)) return false
  const keys = Object.keys(rawA)
  return keys.length === Object.keys(rawB).length && keys.every(k => Object.prototype.hasOwnProperty.call(rawB, k)
    && sameJson((rawA as Record<string, unknown>)[k], (rawB as Record<string, unknown>)[k]))
}

/** Fast O(1) equality check for server-versioned entities (such as Task) before recursive deep-diffing. */
function sameVersionedTaskSummary(a: object, b: object): boolean {
  const recA = a as Record<string, unknown>
  const recB = b as Record<string, unknown>
  if (!recA.editVersion || !recB.editVersion) return false
  if (
    recA.editVersion !== recB.editVersion ||
    recA.subtaskVersion !== recB.subtaskVersion ||
    recA.updatedAt !== recB.updatedAt ||
    recA.status !== recB.status ||
    recA.title !== recB.title ||
    recA.desc !== recB.desc
  ) {
    return false
  }
  const subsA = unwrapRaw(recA.subs)
  const subsB = unwrapRaw(recB.subs)
  if ((Array.isArray(subsA) ? subsA.length : 0) !== (Array.isArray(subsB) ? subsB.length : 0)) return false
  const commentsA = unwrapRaw(recA.comments)
  const commentsB = unwrapRaw(recB.comments)
  if ((Array.isArray(commentsA) ? commentsA.length : 0) !== (Array.isArray(commentsB) ? commentsB.length : 0)) return false
  return Object.keys(recA).length === Object.keys(recB).length
}

/** 仅用于 API 返回的 JSON 数据；保持未变化字段的引用，避免轮询触发无效的深层更新。 */
export function assignChangedFields<T extends object>(local: T, remote: T): void {
  const rawLocal = unwrapRaw(local)
  const rawRemote = unwrapRaw(remote)
  if (sameVersionedTaskSummary(rawLocal, rawRemote)) return
  for (const key of Object.keys(rawRemote) as (keyof T)[]) {
    const next = rawRemote[key]
    const previous = rawLocal[key]
    if (unwrapRaw(previous) === unwrapRaw(next)) continue
    if (previous !== null && next !== null
      && typeof previous === 'object' && typeof next === 'object'
      && sameJson(previous, next)) continue
    local[key] = next
  }
}

/** 按 id 线性匹配快照，保留本地顺序、未落库新建项和正在编辑的项目。 */
export function mergeServerList<T extends { id: string }>(
  local: T[],
  remote: T[],
  protectedIds: ReadonlySet<string> = new Set(),
  pendingIds: ReadonlySet<string> = new Set(),
  onProtectedMatch?: (existing: T, incoming: T) => void,
): void {
  const rawLocal = unwrapRaw(local)
  const indexById = new Map<string, number>()
  for (let i = 0; i < rawLocal.length; i++) {
    const entry = unwrapRaw(rawLocal[i]!)
    indexById.set(entry.id, i)
  }
  const remoteIds = new Set<string>()
  for (const item of remote) {
    const rawItem = unwrapRaw(item)
    remoteIds.add(rawItem.id)
    const idx = indexById.get(rawItem.id)
    if (idx !== undefined) {
      if (!protectedIds.has(rawItem.id)) {
        const rawExisting = unwrapRaw(rawLocal[idx]!)
        if (sameVersionedTaskSummary(rawExisting, rawItem)) continue
        let changed = false
        for (const key of Object.keys(rawItem) as (keyof T)[]) {
          const next = rawItem[key]
          const previous = rawExisting[key]
          if (unwrapRaw(previous) === unwrapRaw(next)) continue
          if (previous !== null && next !== null
            && typeof previous === 'object' && typeof next === 'object'
            && sameJson(previous, next)) continue
          changed = true
          break
        }
        // 仅当至少一个字段确有变更时才经由 Proxy 读取/写入，彻底避免未变任务轮询触发深层 Proxy 与 track()。
        if (changed) assignChangedFields(local[idx]!, rawItem)
      } else {
        onProtectedMatch?.(local[idx]!, item)
      }
    } else {
      local.push(item)
      indexById.set(rawItem.id, rawLocal.length - 1)
    }
  }
  let retained = 0
  const len = rawLocal.length
  for (let index = 0; index < len; index++) {
    const rawEntry = unwrapRaw(rawLocal[index]!)
    if (remoteIds.has(rawEntry.id) || protectedIds.has(rawEntry.id) || pendingIds.has(rawEntry.id)) {
      if (retained !== index) local[retained] = local[index]!
      retained++
    }
  }
  if (rawLocal.length !== retained) local.length = retained
}
