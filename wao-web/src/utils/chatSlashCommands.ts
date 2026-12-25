export type ChatSlashCommandId = 'todo' | 'note' | 'code' | 'twin' | 'clear'

export interface ChatSlashTrigger {
  from: number
  to: number
  query: string
}

export interface ChatSlashCommandItem {
  id: ChatSlashCommandId
  command: string
  label: string
  description: string
  icon: string
  keywords: string[]
  badge?: string
  unavailable?: boolean
}

export interface ChatSlashContext {
  hasTwin: boolean
  twinCount: number
  primaryTwinName?: string
  isGroupRoom: boolean
  hideUnavailableTwin?: boolean
}

export interface DirectSlashInvocation {
  command: 'todo' | 'note'
  arg: string
}

export interface SlashTextEdit {
  nextValue: string
  nextCaret: number
}

export interface SlashCodeBlockEdit extends SlashTextEdit {
  insertText: string
  caretOffsetInInsert: number
}

const FENCE_LINE_RE = /^[ \t]*```/
const SLASH_TOKEN_RE = /(?:^|[\s])(\/([a-zA-Z0-9_-]*))$/
const DIRECT_SLASH_RE = /^\/(todo|note)[ \t]+([\s\S]+)$/i

/**
 * 判断光标前的文本是否处于 Markdown 围栏代码块（```）或行内代码（`...`）内部。
 */
export function isInsideCodeContext(textBeforeCaret: string): boolean {
  const lines = textBeforeCaret.split('\n')
  let inFence = false
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? ''
    if (FENCE_LINE_RE.test(line)) {
      // 当前行若仅输入了开围栏（例如 ```ts），光标在本行末尾也视为已在代码块语境中
      inFence = !inFence
    }
  }
  if (inFence) return true

  const currentLine = lines[lines.length - 1] ?? ''
  const withoutTriple = currentLine.replace(/```/g, '')
  let tickCount = 0
  for (let i = 0; i < withoutTriple.length; i++) {
    if (withoutTriple[i] === '`') tickCount++
  }
  return tickCount % 2 === 1
}

/**
 * 仅在行首或空白字符后输入 `/` 时触发命令解析。
 * URL（https://...）、路径（a/b、文档/计划）、双斜杠（//）以及代码块内绝不触发。
 */
export function chatSlashTriggerAt(fullText: string, caret: number): ChatSlashTrigger | undefined {
  if (caret < 0 || caret > fullText.length) return undefined
  const textBeforeCaret = fullText.slice(0, caret)
  if (isInsideCodeContext(textBeforeCaret)) return undefined

  const match = SLASH_TOKEN_RE.exec(textBeforeCaret)
  if (!match) return undefined

  const token = match[1] ?? ''
  const query = match[2] ?? ''
  return {
    from: caret - token.length,
    to: caret,
    query,
  }
}

/**
 * 构建一期 5 个真实高频命令清单（0 空壳假指令）。
 */
export function getChatSlashCommands(ctx: ChatSlashContext): ChatSlashCommandItem[] {
  const items: ChatSlashCommandItem[] = [
    {
      id: 'todo',
      command: '/todo',
      label: '速建待办',
      description: '存入我的收集箱，也支持直接输入 /todo 标题',
      icon: 'ri-checkbox-circle-line',
      keywords: ['todo', 'task', '待办', '任务', '收集箱'],
    },
    {
      id: 'note',
      command: '/note',
      label: '速记小记',
      description: '直接写入个人小记，支持 /note 内容',
      icon: 'ri-sticky-note-line',
      keywords: ['note', 'memo', '小记', '笔记', '随手记'],
    },
    {
      id: 'code',
      command: '/code',
      label: '插入代码块',
      description: '在光标处插入 Markdown 代码块并定位内部',
      icon: 'ri-code-box-line',
      keywords: ['code', 'snippet', '代码', '代码块', 'markdown'],
    },
  ]

  if (ctx.hasTwin) {
    items.push({
      id: 'twin',
      command: '/twin',
      label: '召唤数字分身',
      description:
        ctx.twinCount === 1 && ctx.primaryTwinName
          ? `快捷 @${ctx.primaryTwinName} 发起分身协作`
          : `快捷 @ 召唤本群 ${ctx.twinCount} 位数字分身`,
      icon: 'ri-sparkling-2-line',
      keywords: ['twin', 'bot', 'ai', 'orca', '分身', '数字分身', '机器人'],
      badge: ctx.twinCount === 1 && ctx.primaryTwinName ? `@${ctx.primaryTwinName}` : `${ctx.twinCount} 位可用`,
    })
  } else if (!ctx.hideUnavailableTwin) {
    items.push({
      id: 'twin',
      command: '/twin',
      label: '召唤数字分身',
      description: ctx.isGroupRoom
        ? '当前群尚未配置数字分身，回车打开分身配置'
        : '当前会话无可用分身，可在群聊设置中添加',
      icon: 'ri-sparkling-2-line',
      keywords: ['twin', 'bot', 'ai', 'orca', '分身', '数字分身', '机器人'],
      badge: ctx.isGroupRoom ? '去配置' : '群聊可用',
      unavailable: true,
    })
  }

  items.push({
    id: 'clear',
    command: '/clear',
    label: '清空草稿',
    description: '清空当前输入框正文、引用与待发送附件',
    icon: 'ri-eraser-line',
    keywords: ['clear', 'reset', 'clean', '清空', '清除', '草稿'],
  })

  return items
}

/**
 * 按前缀优先、关键词前缀/中文子串次之过滤斜杠命令。
 * 单字符英文输入（如 `/t`）只匹配命令名或英文关键词前缀，避免因无关词中包含字母 `t` 导致过滤失效。
 */
export function filterChatSlashCommands(
  query: string,
  ctx: ChatSlashContext,
): ChatSlashCommandItem[] {
  const list = getChatSlashCommands(ctx)
  const q = query.trim().toLowerCase()
  if (!q) return list

  const isAsciiQuery = /^[a-z0-9_-]+$/.test(q)
  const prefixMatches: ChatSlashCommandItem[] = []
  const otherMatches: ChatSlashCommandItem[] = []

  for (const item of list) {
    if (item.id.startsWith(q)) {
      prefixMatches.push(item)
      continue
    }
    if (isAsciiQuery) {
      const keywordStarts = item.keywords.some((kw) => kw.toLowerCase().startsWith(q))
      const idContains = q.length >= 2 && item.id.includes(q)
      if (keywordStarts || idContains) {
        otherMatches.push(item)
      }
      continue
    }
    const haystack = [item.id, item.command, item.label, item.description, ...item.keywords]
      .join(' ')
      .toLowerCase()
    if (haystack.includes(q)) {
      otherMatches.push(item)
    }
  }
  return [...prefixMatches, ...otherMatches]
}

/**
 * 解析直接提交的带参斜杠命令（如 `/todo 买牛奶`、`/note 灵感记录`）。
 */
export function parseDirectSlashInvocation(text: string): DirectSlashInvocation | null {
  const trimmed = text.trim()
  if (!trimmed.startsWith('/')) return null
  if (trimmed.startsWith('```')) return null

  const match = DIRECT_SLASH_RE.exec(trimmed)
  if (!match) return null
  const command = match[1]!.toLowerCase() as 'todo' | 'note'
  const arg = (match[2] ?? '').trim()
  if (!arg) return null
  return { command, arg }
}

/**
 * 将触发区间的 `/code` 替换为 Markdown 代码块，并计算代码块内部的光标落点。
 */
export function buildSlashCodeBlockEdit(
  value: string,
  range: { from: number; to: number },
): SlashCodeBlockEdit {
  const needsLeadingNewline = range.from > 0 && value[range.from - 1] !== '\n'
  const needsTrailingNewline = range.to < value.length && value[range.to] !== '\n'
  const leading = needsLeadingNewline ? '\n' : ''
  const trailing = needsTrailingNewline ? '\n' : ''
  const insertText = `${leading}\`\`\`\n\n\`\`\`${trailing}`
  const caretOffsetInInsert = leading.length + 4
  const nextValue = value.slice(0, range.from) + insertText + value.slice(range.to)
  const nextCaret = range.from + caretOffsetInInsert
  return {
    nextValue,
    nextCaret,
    insertText,
    caretOffsetInInsert,
  }
}

/**
 * 移除文本中的斜杠触发片段并保持光标合理落位。
 */
export function removeSlashRangeFromText(
  value: string,
  range: { from: number; to: number },
): SlashTextEdit {
  const before = value.slice(0, range.from)
  const after = value.slice(range.to)
  // 若前后各留一个空格，合并掉多余的一个空格
  if (before.endsWith(' ') && after.startsWith(' ')) {
    return {
      nextValue: before + after.slice(1),
      nextCaret: before.length,
    }
  }
  return {
    nextValue: before + after,
    nextCaret: before.length,
  }
}
