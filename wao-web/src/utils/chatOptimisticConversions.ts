import type { MessageConversion } from '@/api/conversations'

export type OptimisticConversionKind = 'todo' | 'note' | 'orca'

export interface OptimisticConversionRecord {
  roomId: string
  joinedSeq: number
  seq: number
  kind: OptimisticConversionKind
  targetId: string
  creatorId: string
  creatorName: string
  status: string
  targetTitle?: string | null
  targetStatus?: string | null
  targetRoute?: string | null
  meta?: Record<string, string> | null
  createdAt: string
  pendingSync: boolean
}

const STORAGE_KEY_PREFIX = 'wao.im.optimisticConversions.v1.'
const MIGRATED_KEY_PREFIX = 'wao.im.optimisticConversions.migrated.v1.'
const MAX_RECORDS = 200
const VALID_KINDS = new Set<string>(['todo', 'note', 'orca'])

export function optimisticConversionsStorageKey(scope: string): string {
  return STORAGE_KEY_PREFIX + scope
}

function migratedKey(scope: string): string {
  return MIGRATED_KEY_PREFIX + scope
}

export function hasMigratedOptimisticBridge(scope: string): boolean {
  if (!scope || typeof localStorage === 'undefined') return false
  try {
    return localStorage.getItem(migratedKey(scope)) === '1'
  } catch {
    return false
  }
}

export function markMigratedOptimisticBridge(scope: string): void {
  if (!scope || typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(migratedKey(scope), '1')
  } catch {
    /* 忽略迁移标记写入失败。 */
  }
}

export function clearMigratedOptimisticBridge(scope: string): void {
  if (!scope || typeof localStorage === 'undefined') return
  try {
    localStorage.removeItem(migratedKey(scope))
  } catch {
    /* 忽略迁移标记清理失败。 */
  }
}

function storageKey(scope: string): string {
  return optimisticConversionsStorageKey(scope)
}

function isValidRecord(value: unknown): value is OptimisticConversionRecord {
  if (!value || typeof value !== 'object') return false
  const rec = value as Record<string, unknown>
  return (
    typeof rec.roomId === 'string' &&
    rec.roomId.length > 0 &&
    typeof rec.joinedSeq === 'number' &&
    Number.isFinite(rec.joinedSeq) &&
    typeof rec.seq === 'number' &&
    Number.isInteger(rec.seq) &&
    rec.seq > 0 &&
    typeof rec.kind === 'string' &&
    VALID_KINDS.has(rec.kind) &&
    typeof rec.targetId === 'string' &&
    rec.targetId.length > 0 &&
    typeof rec.creatorId === 'string' &&
    typeof rec.creatorName === 'string' &&
    typeof rec.status === 'string' &&
    typeof rec.createdAt === 'string' &&
    typeof rec.pendingSync === 'boolean'
  )
}

function trimRecords(records: OptimisticConversionRecord[]): OptimisticConversionRecord[] {
  if (records.length <= MAX_RECORDS) return records
  return records
    .slice()
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .slice(records.length - MAX_RECORDS)
}

export function parseOptimisticConversionRecords(raw: unknown): OptimisticConversionRecord[] {
  if (!Array.isArray(raw)) return []
  return trimRecords(raw.filter(isValidRecord))
}

export function loadOptimisticConversions(scope: string): OptimisticConversionRecord[] {
  if (!scope || typeof localStorage === 'undefined') return []
  try {
    const raw = localStorage.getItem(storageKey(scope))
    if (!raw) return []
    return parseOptimisticConversionRecords(JSON.parse(raw))
  } catch {
    return []
  }
}

export function saveOptimisticConversions(scope: string, records: OptimisticConversionRecord[]): void {
  if (!scope || typeof localStorage === 'undefined') return
  try {
    const next = trimRecords(records)
    if (next.length) localStorage.setItem(storageKey(scope), JSON.stringify(next))
    else localStorage.removeItem(storageKey(scope))
  } catch {
    /* localStorage 不可用时仅保留当前会话内存态。 */
  }
}

export function clearOptimisticConversions(scope: string): void {
  if (!scope || typeof localStorage === 'undefined') return
  try {
    localStorage.removeItem(storageKey(scope))
  } catch {
    /* 忽略清理异常。 */
  }
  clearMigratedOptimisticBridge(scope)
}

export function recordIdentity(
  rec: Pick<OptimisticConversionRecord, 'roomId' | 'joinedSeq' | 'seq' | 'kind' | 'targetId'>,
): string {
  return JSON.stringify([rec.roomId, rec.joinedSeq, rec.seq, rec.kind, rec.targetId])
}

export function upsertOptimisticRecords(
  records: OptimisticConversionRecord[],
  incoming: OptimisticConversionRecord[],
): OptimisticConversionRecord[] {
  if (!incoming.length) return records
  const byKey = new Map<string, OptimisticConversionRecord>()
  for (const item of records) byKey.set(recordIdentity(item), item)
  for (const item of incoming) byKey.set(recordIdentity(item), item)
  return trimRecords([...byKey.values()])
}

export function removeOptimisticRecords(
  records: OptimisticConversionRecord[],
  matcher: {
    roomId: string
    joinedSeq?: number
    seqs?: number[]
    kind?: OptimisticConversionKind
    targetId?: string
  },
): OptimisticConversionRecord[] {
  if (!records.length) return records
  const seqSet = matcher.seqs ? new Set(matcher.seqs) : undefined
  return records.filter((rec) => {
    if (rec.roomId !== matcher.roomId) return true
    if (matcher.joinedSeq !== undefined && rec.joinedSeq !== matcher.joinedSeq) return true
    if (seqSet && !seqSet.has(rec.seq)) return true
    if (matcher.kind !== undefined && rec.kind !== matcher.kind) return true
    if (matcher.targetId !== undefined && rec.targetId !== matcher.targetId) return true
    return false
  })
}

function orcaLabelKey(seq: number, label?: string | null): string {
  return JSON.stringify([seq, (label ?? '').trim() || 'Orca'])
}

function buildServerCoverage(serverItems: MessageConversion[]) {
  const targetKeys = new Set<string>()
  const orcaCounts = new Map<string, number>()
  for (const item of serverItems) {
    if (item.status === 'revoked') continue
    if (item.targetId) {
      targetKeys.add(JSON.stringify([item.seq, item.targetId]))
    }
    if (item.kind === 'orca' && item.mine) {
      const key = orcaLabelKey(item.seq, item.meta?.label)
      orcaCounts.set(key, (orcaCounts.get(key) ?? 0) + 1)
    }
  }
  return { targetKeys, orcaCounts }
}

/**
 * 服务端返回已持久化记录后移除对应乐观项：
 * - todo/task/note 按 (seq, targetId) 精确匹配（兼容待办移入项目后 kind 由 todo 变为 task）；
 * - orca 服务端出于隐私隐藏 targetId，按本人的 (seq, meta.label) 1-to-1 扣减匹配。
 */
export function reconcileOptimisticRecords(
  records: OptimisticConversionRecord[],
  roomId: string,
  joinedSeq: number,
  serverItems: MessageConversion[],
): OptimisticConversionRecord[] {
  if (!records.length || !serverItems.length) return records
  const { targetKeys, orcaCounts } = buildServerCoverage(serverItems)
  if (!targetKeys.size && !orcaCounts.size) return records
  let changed = false
  const next: OptimisticConversionRecord[] = []
  for (const rec of records) {
    if (rec.roomId !== roomId || rec.joinedSeq !== joinedSeq) {
      next.push(rec)
      continue
    }
    if (rec.kind === 'orca') {
      const key = orcaLabelKey(rec.seq, rec.meta?.label)
      const remaining = orcaCounts.get(key) ?? 0
      if (remaining > 0) {
        orcaCounts.set(key, remaining - 1)
        changed = true
        continue
      }
    } else if (targetKeys.has(JSON.stringify([rec.seq, rec.targetId]))) {
      changed = true
      continue
    }
    next.push(rec)
  }
  return changed ? next : records
}

export function mergeConversionsWithOptimistic(
  roomId: string,
  joinedSeq: number,
  serverItems: MessageConversion[],
  optimisticRecords: OptimisticConversionRecord[],
): MessageConversion[] {
  const merged = serverItems.filter((item) => item.status !== 'revoked')
  const scoped = optimisticRecords.filter(
    (rec) => rec.roomId === roomId && rec.joinedSeq === joinedSeq,
  )
  if (!scoped.length) return merged
  const { targetKeys, orcaCounts } = buildServerCoverage(merged)
  for (const rec of scoped) {
    if (rec.kind === 'orca') {
      const key = orcaLabelKey(rec.seq, rec.meta?.label)
      const remaining = orcaCounts.get(key) ?? 0
      if (remaining > 0) {
        orcaCounts.set(key, remaining - 1)
        continue
      }
    } else if (targetKeys.has(JSON.stringify([rec.seq, rec.targetId]))) {
      continue
    }
    merged.push({
      id: `local-${rec.kind}-${rec.seq}-${rec.targetId}`,
      seq: rec.seq,
      kind: rec.kind,
      status: rec.status,
      creatorId: rec.creatorId,
      creatorName: rec.creatorName,
      mine: true,
      accessible: rec.kind !== 'orca',
      targetId: rec.kind === 'orca' ? null : rec.targetId,
      targetTitle: rec.kind === 'orca' ? null : (rec.targetTitle ?? null),
      targetStatus: rec.kind === 'orca' ? null : (rec.targetStatus ?? null),
      targetRoute: rec.kind === 'orca' ? null : (rec.targetRoute ?? null),
      meta: rec.meta ?? null,
      createdAt: rec.createdAt,
      updatedAt: rec.createdAt,
    })
  }
  return merged
}
