import type { Participant, TopicMetaDto } from '@/api/conversations'
import {
  aggregateOrcaBots,
  ORCA_NODE_STATE_LABELS,
  type OrcaNode,
  type OrcaNodeOnlineState,
} from '@/api/orcaRelay'
import type { OrcaBotInfo } from '@/utils/desktopHost'

export interface ChatMention {
  from: number
  to: number
  query: string
}

export interface TopicMentionCandidate {
  key: string
  kind: 'member' | 'orca_bot'
  name: string
  memberId?: string
  botId?: string
  nodeId?: string
  subtitle?: string
  onlineState?: OrcaNodeOnlineState | 'local'
  bound?: boolean
}

export function chatMentionAt(textBeforeCaret: string, caret: number): ChatMention | undefined {
  // Leave email addresses and repeated @ symbols alone.
  const token = /(?:^|[^a-z0-9._%+@＠-])[@＠]([^\s@＠，。；！？、,:;!?…\ufffc]*)$/iu.exec(textBeforeCaret)
  if (!token) return
  const query = token[1] ?? ''
  return { from: caret - query.length - 1, to: caret, query }
}

export function buildTopicMentionCandidates(options: {
  isTopic: boolean
  query: string | undefined
  recipients: Participant[]
  localBots?: OrcaBotInfo[]
  remoteNodes?: OrcaNode[]
  boundTopic?: TopicMetaDto | null
}): TopicMentionCandidate[] {
  if (options.query === undefined) return []
  const q = options.query.trim().toLowerCase()
  const memberItems: TopicMentionCandidate[] = options.recipients
    .filter((person) => person.name.toLowerCase().includes(q))
    .map((person) => ({
      key: `member:${person.memberId}`,
      kind: 'member',
      name: person.name,
      memberId: person.memberId,
    }))

  if (!options.isTopic) return memberItems

  const botEntries: TopicMentionCandidate[] = []
  const byBotId = new Map<string, TopicMentionCandidate>()
  const byLowerName = new Map<string, TopicMentionCandidate>()

  const upsertBot = (incoming: TopicMentionCandidate) => {
    const cleanName = incoming.name.trim()
    if (!cleanName) return
    const lowerName = cleanName.toLowerCase()
    const cleanId = incoming.botId?.trim() || ''
    const existing = (cleanId && byBotId.get(cleanId)) || byLowerName.get(lowerName)
    if (existing) {
      if (!existing.botId && cleanId) {
        existing.botId = cleanId
        byBotId.set(cleanId, existing)
      }
      if (!existing.nodeId && incoming.nodeId) existing.nodeId = incoming.nodeId
      if (!existing.subtitle && incoming.subtitle) existing.subtitle = incoming.subtitle
      if (incoming.bound) existing.bound = true
      if (incoming.onlineState === 'local' || !existing.onlineState) {
        existing.onlineState = incoming.onlineState
      }
      return
    }
    const normalized: TopicMentionCandidate = {
      ...incoming,
      name: cleanName,
      botId: cleanId || undefined,
    }
    botEntries.push(normalized)
    if (cleanId) byBotId.set(cleanId, normalized)
    byLowerName.set(lowerName, normalized)
  }

  const boundName = options.boundTopic?.orcaBotName?.trim()
  const boundId = options.boundTopic?.orcaBotId?.trim()
  if (boundName) {
    upsertBot({
      key: `orca:${boundId || boundName}`,
      kind: 'orca_bot',
      name: boundName,
      botId: boundId || undefined,
      nodeId: options.boundTopic?.orcaNodeId?.trim() || undefined,
      subtitle: '当前话题已关联',
      bound: true,
    })
  }

  for (const bot of options.localBots ?? []) {
    if (!bot || bot.paused || !bot.name?.trim()) continue
    const specialty = bot.specialty?.trim()
    upsertBot({
      key: `orca:${bot.id || bot.name.trim()}`,
      kind: 'orca_bot',
      name: bot.name.trim(),
      botId: bot.id?.trim() || undefined,
      subtitle: specialty ? `本机 Orca · ${specialty}` : '本机 Orca',
      onlineState: 'local',
      bound: Boolean(boundId && bot.id === boundId),
    })
  }

  for (const entry of aggregateOrcaBots(options.remoteNodes ?? [])) {
    if (entry.bot.paused || !entry.bot.name?.trim()) continue
    const node = entry.preferredNode
    const stateLabel = ORCA_NODE_STATE_LABELS[node.onlineState] || node.onlineState
    upsertBot({
      key: `orca:${entry.bot.id}`,
      kind: 'orca_bot',
      name: entry.bot.name.trim(),
      botId: entry.bot.id,
      nodeId: node.deviceId,
      subtitle: `${node.deviceLabel} · ${stateLabel}`,
      onlineState: node.onlineState,
      bound: Boolean(boundId && entry.bot.id === boundId),
    })
  }

  const matchedBots = botEntries.filter(
    (bot) =>
      bot.name.toLowerCase().includes(q) ||
      (bot.botId ? bot.botId.toLowerCase().includes(q) : false),
  )

  return [...memberItems, ...matchedBots]
}
