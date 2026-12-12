import { parseDocument } from 'yaml'

export type Selection = { start: number; end: number; text: string }
export type Source = { local?: string; asset?: string; version?: string }
export type Anchor = { start: number; end: number; version?: string }
export interface Entry {
  id: string
  name: string
  dir: boolean
  relative?: string
  open?: boolean
  children?: Entry[]
}
export interface Disk {
  text: string
  version: string
  reason: string
  crlf: boolean
  bom: boolean
  draft?: { text: string; version: string }
}
declare global {
  interface Window {
    waoLocalFile?: <T>(args: Record<string, unknown>) => Promise<T>
  }
}

export function frontMatter(input: string) {
  const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(
    input.slice(0, 16385),
  )
  if (match && match[0].length <= 16384) {
    try {
      const doc = parseDocument(match[1]!, { schema: 'failsafe', logLevel: 'silent' })
      if (!doc.errors.length) {
        const obj = doc.toJS({ mapAsMap: true, maxAliasCount: 0 })
        if (
          obj instanceof Map &&
          obj.size &&
          Array.from(obj.keys()).every((k) => typeof k === 'string')
        ) {
          const fields = Array.from(
            obj,
            ([k, v]) =>
              [
                String(k),
                typeof v === 'string'
                  ? v
                  : JSON.stringify(v, (_, x) => (x instanceof Map ? Object.fromEntries(x) : x)),
              ] as const,
          )
          return { fields, body: input.slice(match[0].length) }
        }
      }
    } catch {
      /* Keep malformed or recursive YAML visible as ordinary text. */
    }
  }
  return { fields: [], body: input }
}

// Keep large IDs, duplicate keys and escape sequences byte-for-byte in the formatted view.
export function prettyJson(input: string) {
  try {
    JSON.parse(input)
    const tokens = input.match(/"(?:[^"\\]|\\.)*"|[{}[\],:]|[^\s{}[\],:"]+/g) ?? []
    let depth = 0,
      output = '',
      previous = ''
    const newline = () => '\n' + '  '.repeat(depth)
    for (const t of tokens) {
      if (t === '}' || t === ']') {
        depth--
        if (previous !== '{' && previous !== '[') output += newline()
      } else if (previous === ',' || previous === '{' || previous === '[') output += newline()
      output += t === ':' ? ': ' : t
      if (t === '{' || t === '[') depth++
      if (depth > 100 || output.length > 4000000) return null
      previous = t
    }
    return output
  } catch {
    return null
  }
}

export function quoteText(name: string, range: Selection, url = '') {
  const label =
    name.replace(/[\r\n]/g, ' ').replace(/[\\[\]*_<>!]/g, '\\$&') +
    ' · L' +
    range.start +
    (range.start === range.end ? '' : '–' + range.end)
  const fence = '~'.repeat(
    (range.text.match(/^ {0,3}~+/gm) ?? []).reduce((max, s) => Math.max(max, s.length), 2) + 1,
  )
  const language = /\.([a-z0-9]+)$/i.exec(name)?.[1] ?? ''
  return (
    (url ? '[' + label + '](' + url + ')' : label) +
    '\n\n' +
    fence +
    language +
    '\n' +
    range.text +
    '\n' +
    fence
  )
}

export function packageTree(files: { path: string }[]) {
  const roots: Entry[] = []
  for (const file of files) {
    const parts = file.path.split('/')
    let nodes = roots
    let path = ''
    for (const name of parts.slice(0, -1)) {
      path += name + '/'
      let folder = nodes.find((n) => n.id === path)
      if (!folder) {
        folder = { id: path, name, dir: true, open: true, children: [] }
        nodes.push(folder)
      }
      nodes = folder.children!
    }
    nodes.push({ id: file.path, name: parts[parts.length - 1]!, dir: false })
  }
  return roots
}
