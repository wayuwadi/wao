import type {
  OrcaBotGroup,
  OrcaBotInfo,
  OrcaStatusAndBots,
  QueuedHandoffStatus,
  WaoOrcaBridge,
} from '@/utils/desktopHost'

const BOT_CACHE_KEY_PREFIX = 'wao.orca.bots.cache.v1.'
const BOT_CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000

interface StoredOrcaBotsCache {
  savedAt: number
  snapshot: OrcaStatusAndBots
}

const memoryCache = new Map<string, StoredOrcaBotsCache>()
let inFlightListBots: Promise<OrcaStatusAndBots> | null = null

function cleanText(value?: string | null): string {
  return (value ?? '').trim()
}

function inferBotIsLocal(bot: OrcaBotInfo): boolean {
  if (typeof bot.isLocal === 'boolean') return bot.isLocal
  const env = cleanText(bot.environment).toLowerCase()
  if (!env || env === 'local' || env === 'self' || env === 'localhost') {
    return !cleanText(bot.serverId)
  }
  return false
}

function compareGroups(a: OrcaBotGroup, b: OrcaBotGroup): number {
  if (a.isLocal !== b.isLocal) return a.isLocal ? -1 : 1
  if (a.reachable !== b.reachable) return a.reachable ? -1 : 1
  return a.hostName.localeCompare(b.hostName, 'zh-Hans-CN', { sensitivity: 'base' })
}

/**
 * 将桌面端返回的 `OrcaStatusAndBots` 归一化为按机器分组的有序列表：
 * - 优先使用后端/桌面端提供的 `groups`；
 * - 旧版桌面端仅返回扁平 `bots` 时，前端回退按 `isLocal` 优先 + `environment`/`hostName` 聚合；
 * - 本机永远排在最前，远程配对服务器随后（可达优先，其次按主机名排序）。
 */
export function groupOrcaBots(status: Pick<OrcaStatusAndBots, 'bots' | 'groups' | 'cachedAt' | 'stale'>): OrcaBotGroup[] {
  if (Array.isArray(status.groups) && status.groups.length > 0) {
    const normalized: OrcaBotGroup[] = status.groups
      .filter((group) => Array.isArray(group.bots) && group.bots.length > 0)
      .map((group) => {
        const isLocal = Boolean(group.isLocal)
        const env = cleanText(group.environment) || (isLocal ? 'local' : cleanText(group.serverId) || cleanText(group.hostName) || 'remote')
        const hostName = cleanText(group.hostName)
        const reachable = typeof group.reachable === 'boolean' ? group.reachable : true
        const stale = Boolean(group.stale ?? status.stale)
        const cachedAt = cleanText(group.cachedAt) || cleanText(status.cachedAt) || undefined
        return {
          environment: env,
          hostName,
          isLocal,
          serverId: cleanText(group.serverId) || undefined,
          reachable,
          cachedAt,
          stale,
          bots: group.bots.map((bot) => ({
            ...bot,
            environment: cleanText(bot.environment) || env,
            hostName: cleanText(bot.hostName) || hostName || undefined,
            isLocal: typeof bot.isLocal === 'boolean' ? bot.isLocal : isLocal,
            serverId: cleanText(bot.serverId) || cleanText(group.serverId) || undefined,
            reachable: typeof bot.reachable === 'boolean' ? bot.reachable : reachable,
            cachedAt: cleanText(bot.cachedAt) || cachedAt,
            stale: typeof bot.stale === 'boolean' ? bot.stale : stale,
          })),
        }
      })
    return normalized.sort(compareGroups)
  }

  const bots = Array.isArray(status.bots) ? status.bots : []
  if (!bots.length) return []

  const map = new Map<string, OrcaBotGroup>()
  for (const bot of bots) {
    const isLocal = inferBotIsLocal(bot)
    const env = cleanText(bot.environment) || (isLocal ? 'local' : cleanText(bot.serverId) || cleanText(bot.hostName) || 'remote')
    const hostName = cleanText(bot.hostName) || (isLocal ? '' : env)
    const serverId = cleanText(bot.serverId) || undefined
    const key = isLocal ? `local::${hostName}` : `remote::${serverId || env || hostName}`

    let group = map.get(key)
    if (!group) {
      group = {
        environment: env,
        hostName,
        isLocal,
        serverId,
        reachable: typeof bot.reachable === 'boolean' ? bot.reachable : true,
        cachedAt: cleanText(bot.cachedAt) || cleanText(status.cachedAt) || undefined,
        stale: Boolean(bot.stale ?? status.stale),
        bots: [],
      }
      map.set(key, group)
    }
    if (bot.reachable === false) group.reachable = false
    if (bot.stale) group.stale = true
    if (!group.cachedAt && bot.cachedAt) group.cachedAt = bot.cachedAt
    group.bots.push({
      ...bot,
      environment: cleanText(bot.environment) || group.environment,
      hostName: cleanText(bot.hostName) || group.hostName || undefined,
      isLocal,
      serverId: serverId ?? group.serverId,
      reachable: typeof bot.reachable === 'boolean' ? bot.reachable : group.reachable,
      cachedAt: cleanText(bot.cachedAt) || group.cachedAt,
      stale: typeof bot.stale === 'boolean' ? bot.stale : group.stale,
    })
  }

  return [...map.values()].sort(compareGroups)
}

/**
 * 扁平化分组后的全部 Bot，保持本机优先顺序。
 */
export function flattenOrcaBotGroups(groups: OrcaBotGroup[]): OrcaBotInfo[] {
  const result: OrcaBotInfo[] = []
  for (const group of groups) {
    for (const bot of group.bots) result.push(bot)
  }
  return result
}

/**
 * 是否需要渲染分组头标：
 * - 多台机器（>= 2 组）时必显；
 * - 单组但带有明确主机名、远程标识、离线或缓存态时显示；
 * - 纯旧版单机无主机名时保持极简，不增噪。
 */
export function shouldShowOrcaGroupHeaders(groups: OrcaBotGroup[]): boolean {
  if (groups.length > 1) return true
  const only = groups[0]
  if (!only) return false
  return Boolean(only.hostName || !only.isLocal || !only.reachable || only.stale)
}

/**
 * 生成简洁机器分组标题（如「本机 · Home-Win32G」「远程 · MacBook Pro」）。
 */
export function formatOrcaGroupLabel(group: Pick<OrcaBotGroup, 'isLocal' | 'hostName' | 'environment'>): string {
  const name = cleanText(group.hostName)
  if (group.isLocal) {
    return name ? `本机 · ${name}` : '本机'
  }
  const remoteName = name || cleanText(group.environment)
  return remoteName ? `远程 · ${remoteName}` : '远程节点'
}

/**
 * 离线或缓存态的温和浅灰微标文案（不弹红框、不暴露技术报错）。
 */
export function formatOrcaGroupHint(group: Pick<OrcaBotGroup, 'reachable' | 'stale'>): string {
  if (!group.reachable && group.stale) return '离线 · 缓存'
  if (!group.reachable) return '离线'
  if (group.stale) return '缓存'
  return ''
}

/**
 * 排队状态温和标签。
 */
export function formatQueuedHandoffStatus(status: QueuedHandoffStatus): string {
  if (status === 'sending') return '投递中'
  if (status === 'failed') return '待重试'
  return '排队中'
}

/**
 * 按关键词过滤分组机器人（匹配机器人名称、专长、主机名、环境及本机/远程标识）。
 */
export function filterOrcaBotGroups(groups: OrcaBotGroup[], rawQuery: string): OrcaBotGroup[] {
  const query = cleanText(rawQuery).toLowerCase()
  if (!query) return groups

  const filtered: OrcaBotGroup[] = []
  for (const group of groups) {
    const groupText = [
      group.isLocal ? '本机 local' : '远程 remote',
      group.hostName,
      group.environment,
    ]
      .join(' ')
      .toLowerCase()
    const groupMatches = groupText.includes(query)
    const matchedBots = groupMatches
      ? group.bots
      : group.bots.filter((bot) => {
          const botText = `${bot.name} ${bot.specialty || ''}`.toLowerCase()
          return botText.includes(query)
        })
    if (matchedBots.length > 0) {
      filtered.push({ ...group, bots: matchedBots })
    }
  }
  return filtered
}

export function findOrcaBotSelection(
  groups: OrcaBotGroup[],
  botId: string,
  environment?: string,
): { group: OrcaBotGroup; bot: OrcaBotInfo } | undefined {
  if (!botId) return undefined
  const env = cleanText(environment)
  if (env) {
    for (const group of groups) {
      if (group.environment !== env) continue
      const bot = group.bots.find((item) => item.id === botId)
      if (bot) return { group, bot }
    }
  }
  for (const group of groups) {
    const bot = group.bots.find((item) => item.id === botId)
    if (bot) return { group, bot }
  }
  return undefined
}

export function pickDefaultOrcaBot(
  groups: OrcaBotGroup[],
  preferredBotId?: string,
  preferredEnv?: string,
): { group: OrcaBotGroup; bot: OrcaBotInfo } | undefined {
  if (preferredBotId) {
    const matched = findOrcaBotSelection(groups, preferredBotId, preferredEnv)
    if (matched && !matched.bot.paused) return matched
  }
  for (const group of groups) {
    const active = group.bots.find((bot) => !bot.paused)
    if (active) return { group, bot: active }
  }
  const firstGroup = groups[0]
  const firstBot = firstGroup?.bots[0]
  return firstGroup && firstBot ? { group: firstGroup, bot: firstBot } : undefined
}

function cacheKey(memberId: string): string {
  return `${BOT_CACHE_KEY_PREFIX}${memberId || 'anon'}`
}

export function loadCachedOrcaBots(memberId: string): OrcaStatusAndBots | null {
  const key = cacheKey(memberId)
  const now = Date.now()
  try {
    const raw = localStorage.getItem(key)
    if (!raw) {
      memoryCache.delete(key)
      return null
    }
    const parsed = JSON.parse(raw) as StoredOrcaBotsCache
    if (!parsed || typeof parsed.savedAt !== 'number' || !parsed.snapshot) return null
    if (now - parsed.savedAt > BOT_CACHE_MAX_AGE_MS) {
      localStorage.removeItem(key)
      memoryCache.delete(key)
      return null
    }
    memoryCache.set(key, parsed)
    return parsed.snapshot
  } catch {
    const mem = memoryCache.get(key)
    if (mem && now - mem.savedAt <= BOT_CACHE_MAX_AGE_MS) {
      return mem.snapshot
    }
    return null
  }
}

export function saveCachedOrcaBots(memberId: string, snapshot: OrcaStatusAndBots): void {
  if (!snapshot.installed || !snapshot.running) return
  const hasBots = (snapshot.bots?.length ?? 0) > 0 || (snapshot.groups?.some((g) => g.bots.length > 0) ?? false)
  if (!hasBots) return
  const key = cacheKey(memberId)
  const entry: StoredOrcaBotsCache = {
    savedAt: Date.now(),
    snapshot: {
      ...snapshot,
      cachedAt: snapshot.cachedAt || new Date().toISOString(),
    },
  }
  memoryCache.set(key, entry)
  try {
    localStorage.setItem(key, JSON.stringify(entry))
  } catch {
    // 隐私模式或配额不足时静默降级为内存缓存
  }
}

export function clearCachedOrcaBots(memberId?: string): void {
  if (memberId !== undefined) {
    const key = cacheKey(memberId)
    memoryCache.delete(key)
    try {
      localStorage.removeItem(key)
    } catch {
      // ignore
    }
    return
  }
  memoryCache.clear()
  try {
    const keysToRemove: string[] = []
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i)
      if (k && k.startsWith(BOT_CACHE_KEY_PREFIX)) keysToRemove.push(k)
    }
    for (const k of keysToRemove) localStorage.removeItem(k)
  } catch {
    // ignore
  }
}

/**
 * 单飞静默刷新：并发打开/刷新时复用同一路 `bridge.listBots()`，避免重复请求，0 定时轮询。
 */
export function refreshOrcaBotsSingleFlight(bridge: Pick<WaoOrcaBridge, 'listBots'>): Promise<OrcaStatusAndBots> {
  if (inFlightListBots) return inFlightListBots
  let raw: Promise<OrcaStatusAndBots>
  try {
    raw = Promise.resolve(bridge.listBots())
  } catch (error) {
    return Promise.reject(error)
  }
  const promise = raw.finally(() => {
    if (inFlightListBots === promise) {
      inFlightListBots = null
    }
  })
  inFlightListBots = promise
  return promise
}

export function resetOrcaBotsSingleFlightForTest(): void {
  inFlightListBots = null
}
