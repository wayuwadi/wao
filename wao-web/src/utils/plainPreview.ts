/**
 * 把可能含 Markdown / HTML 的消息摘要整理成适合在弹层、列表里直接展示的纯文本。
 *
 * 只做「预览」用途：保留语义文字、折叠空白，不尝试还原排版。
 * 对被截断的 Markdown（未闭合的链接、行内代码、加粗、HTML 标签）同样清洗，避免露出 `[文字](it` 之类的半截语法。
 * 原则上不误伤正常文本：单个星号、`[图片]` 这类方括号标记、`#123` 编号、`a*b` 都原样保留。
 */

const ESCAPE_MARK = '\uE000'
const ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&nbsp;': ' ',
}

function cleanLine(source: string): string {
  let line = source
  // 水平分隔线（整行）
  if (/^\s*([-*_=])(?:\s*\1){2,}\s*$/.test(line)) return ''
  // 表格分隔行 |---|---|
  if (/^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line) && line.includes('|')) return ''
  line = line
    // 围栏代码标记
    .replace(/^\s*(```|~~~)[\w+-]*\s*$/, '')
    // 标题、引用、列表、任务列表
    .replace(/^\s{0,3}#{1,6}\s+/, '')
    .replace(/^\s{0,3}>+\s?/, '')
    .replace(/^\s*[-*+]\s+\[[ xX]\]\s+/, '')
    .replace(/^\s*[-*+]\s+/, '')
  // 表格行：去掉管道符
  if (/^\s*\|.*\|\s*$/.test(line)) line = line.replace(/\|/g, ' ')
  return line
}

/** 清洗单个行内片段（已按行拆分、拼接后的整段文本）。 */
function cleanInline(text: string): string {
  let result = text
    // 先保护反斜杠转义，最后还原，避免 \*字面星号\* 被当成斜体
    .replace(/\\([\\`*_{}[\]()#+\-.!>~|])/g, (_m, char: string) => ESCAPE_MARK + char.charCodeAt(0).toString(16).padStart(2, '0'))
    // HTML 标签（含被截断的末尾标签）
    .replace(/<\/?[a-zA-Z][^<>]*>/g, ' ')
    .replace(/<\/?[a-zA-Z][^<>]*$/, '')
    // 图片：保留 alt，缺省为 [图片]
    .replace(/!\[([^\]\n]*)\]\([^)\n]*(?:\)|$)/g, (_m, alt: string) => alt.trim() || '[图片]')
    // 链接 [文字](url)，包含被截断未闭合的 [文字](it
    .replace(/\[([^\]\n]+)\]\([^)\n]*(?:\)|$)/g, '$1')
    // 引用式链接 [文字][ref]
    .replace(/\[([^\]\n]+)\]\[[^\]\n]*\]/g, '$1')
    // 末尾被截断的 [文字 （没有右括号）
    .replace(/\[([^\]\n]*)$/, '$1')
    // 行内代码：保留代码文字，去掉所有反引号
    .replace(/`+/g, '')
    // 加粗 / 删除线 / 下划线加粗
    .replace(/\*\*([^*\n]+?)\*\*/g, '$1')
    .replace(/(^|[^\w])__([^_\n]+?)__(?=[^\w]|$)/g, '$1$2')
    .replace(/~~([^~\n]+?)~~/g, '$1')
    // 斜体：仅在两侧不是词字符且内部不以空白开头结尾时处理，避免误伤 a*b、5 * 3
    .replace(/(^|[^\w*])\*(?=\S)([^*\n]*?\S)\*(?=[^\w*]|$)/g, '$1$2')
    .replace(/(^|[^\w])_(?=\S)([^_\n]*?\S)_(?=[^\w]|$)/g, '$1$2')
    // 被截断或不成对的 ** 起止标记；2**3、a ** b 这类两侧都是词字符或空白的保持原样
    .replace(/(^|\W)\*\*(?=[^\s*])/g, '$1')
    .replace(/([^\s*])\*\*(?=\W|$)/g, '$1')
    // 行内的分隔线、多级标题标记（折叠换行后残留的 --- ### ）
    .replace(/(^|\s)(?:-{3,}|\*{3,}|_{3,}|={3,})(?=\s|$)/g, ' ')
    .replace(/(^|\s)#{2,6}\s+(?=\S)/g, '$1')
    // 反斜杠转义
    .replace(/\\([\\`*_{}[\]()#+\-.!>~|])/g, '$1')
  result = result.replace(/\uE000([0-9a-f]{2})/g, (_m, code: string) => String.fromCharCode(parseInt(code, 16)))
  result = result.replace(/&(?:amp|lt|gt|quot|nbsp|#39);/g, entity => ENTITIES[entity] ?? entity)
  return result
}

function truncate(text: string, maxLength: number): string {
  const chars = Array.from(text)
  if (chars.length <= maxLength) return text
  return `${chars.slice(0, maxLength).join('').trimEnd()}…`
}

/**
 * 返回单行纯文本预览。`maxLength` 以字符计，超出追加省略号；
 * 不传则只清洗不截断（交给 CSS line-clamp 处理多行省略）。
 */
export function plainPreview(input: string | null | undefined, maxLength?: number): string {
  if (!input) return ''
  const lines = String(input)
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(cleanLine)
    .filter(line => line.trim())
  const text = cleanInline(lines.join('\n'))
    .replace(/\s+/g, ' ')
    // 收紧因剥离反引号/链接语法而残留在中文括号/引号与汉字之间的孤立空格
    .replace(/([\u4e00-\u9fffA-Za-z0-9）】」』》”’])\s+([（【「『《“‘])/g, '$1$2')
    .replace(/([）】」』》”’])\s+([\u4e00-\u9fff])/g, '$1$2')
    .trim()
  return maxLength && maxLength > 0 ? truncate(text, maxLength) : text
}
