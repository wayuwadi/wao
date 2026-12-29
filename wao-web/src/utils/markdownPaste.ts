/**
 * 纯文本粘贴的 Markdown 结构识别与“选词贴链”网址判断。
 * 只在出现明确结构特征时才接管，普通短句、单个网址和聊天里的零散符号保持原样。
 */

const HEADING = /^ {0,3}#{1,6}[ \t]+\S/
const TASK = /^ {0,6}[-*+][ \t]+\[[ xX]\][ \t]+\S/
const BULLET = /^ {0,6}[-*+][ \t]+\S/
const ORDERED = /^ {0,6}\d{1,3}[.)][ \t]+\S/
const QUOTE = /^ {0,3}>[ \t]?\S/
const FENCE = /^ {0,3}(`{3,}|~{3,})/
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/
const TABLE_ROW = /^ {0,3}\|?.*\S.*\|.*$/
const TABLE_SEPARATOR = /^ {0,3}\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)*\|?[ \t]*$/
const BOLD = /(?:^|[^*\w])\*\*(?=\S)[^*\n]{1,200}?\S\*\*(?!\*)/
const LINK = /\[[^\]\n]{1,200}\]\((?:https?:\/\/|\/)[^)\s]{1,2000}\)/

/** 文本是否带有足够明确的 Markdown 结构，可按富文本块插入。 */
export function looksLikeMarkdown(text: string): boolean {
  const source = text.replace(/\r\n?/g, '\n').trim()
  if (!source || singleHttpUrl(source)) return false
  const lines = source.split('\n')
  let strong = 0
  let bullets = 0
  let ordered = 0
  let rules = 0
  let fences = 0
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!
    if (FENCE.test(line)) { fences++; continue }
    if (HEADING.test(line) || TASK.test(line) || QUOTE.test(line)) { strong++; continue }
    if (RULE.test(line)) { rules++; continue }
    if (BULLET.test(line)) { bullets++; continue }
    if (ORDERED.test(line)) { ordered++; continue }
    if (TABLE_ROW.test(line) && TABLE_SEPARATOR.test(lines[index + 1] ?? '')) strong++
  }
  if (fences >= 2) strong++
  // 单行“- 好的”“1. 先这样”在聊天里很常见；至少两行列表才视为列表结构。
  if (bullets >= 2 || ordered >= 2 || bullets + ordered >= 3) strong++
  if (BOLD.test(source) || LINK.test(source)) strong++
  // 段落之间的独立分隔线（至少三行文本）属于清晰结构；单独一行 --- 不误判。
  if (rules > 0 && lines.length >= 3) strong++
  // 分隔线和单个列表项只在已有其他结构时起作用。
  if (strong && (rules || bullets || ordered)) strong++
  return strong > 0
}

/** 单行合法 http(s) 网址；其余返回 null。 */
export function singleHttpUrl(text: string): string | null {
  const value = text.trim()
  if (!value || /\s/.test(value) || value.length > 2048 || !/^https?:\/\//i.test(value)) return null
  try {
    const url = new URL(value)
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname) return null
    return value
  } catch {
    return null
  }
}
