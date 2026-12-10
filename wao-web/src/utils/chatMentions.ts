export interface ChatMention {
  from: number
  to: number
  query: string
}

export function chatMentionAt(textBeforeCaret: string, caret: number): ChatMention | undefined {
  // Leave email addresses and repeated @ symbols alone.
  const token = /(?:^|[^a-z0-9._%+@＠-])[@＠]([^\s@＠，。；！？、,:;!?…\ufffc]*)$/iu.exec(textBeforeCaret)
  if (!token) return
  const query = token[1] ?? ''
  return { from: caret - query.length - 1, to: caret, query }
}
