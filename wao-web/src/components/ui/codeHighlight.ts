import { common, createLowlight } from 'lowlight'

export const codeLowlight = createLowlight(common)
export const codeLanguages = ['plaintext', 'sql', 'python', 'javascript', 'typescript', 'java', 'json', 'yaml', 'bash', 'html', 'css', 'markdown', ...Object.keys(common)].filter((value, index, values) => values.indexOf(value) === index)

export interface CodeLanguageOption {
  value: string
  label: string
  aliases: readonly string[]
}

const LANGUAGE_META: Record<string, { label: string; aliases: readonly string[] }> = {
  '': { label: '自动识别', aliases: ['auto', '自动', 'zidong', 'default'] },
  plaintext: { label: '纯文本', aliases: ['txt', 'text', 'plain', 'plaintext', '纯文本'] },
  typescript: { label: 'TypeScript', aliases: ['ts', 'tsx', 'typescript'] },
  javascript: { label: 'JavaScript', aliases: ['js', 'jsx', 'mjs', 'cjs', 'javascript'] },
  sql: { label: 'SQL', aliases: ['sql', 'mysql', 'postgres', 'postgresql', 'sqlite'] },
  python: { label: 'Python', aliases: ['py', 'py3', 'python'] },
  java: { label: 'Java', aliases: ['java', 'jvm'] },
  json: { label: 'JSON', aliases: ['json', 'jsonc'] },
  yaml: { label: 'YAML', aliases: ['yml', 'yaml'] },
  bash: { label: 'Shell / Bash', aliases: ['sh', 'bash', 'zsh', 'shell', 'shellscript'] },
  shell: { label: 'Shell Session', aliases: ['sh', 'shell', 'console'] },
  html: { label: 'HTML', aliases: ['html', 'htm', 'vue'] },
  xml: { label: 'XML / HTML', aliases: ['xml', 'html', 'svg', 'vue'] },
  css: { label: 'CSS', aliases: ['css', 'style'] },
  scss: { label: 'SCSS', aliases: ['scss', 'sass'] },
  less: { label: 'Less', aliases: ['less'] },
  markdown: { label: 'Markdown', aliases: ['md', 'markdown'] },
  go: { label: 'Go', aliases: ['go', 'golang'] },
  rust: { label: 'Rust', aliases: ['rs', 'rust'] },
  cpp: { label: 'C++', aliases: ['cpp', 'c++', 'cc', 'cxx', 'hpp'] },
  c: { label: 'C', aliases: ['c', 'h'] },
  csharp: { label: 'C#', aliases: ['cs', 'csharp', 'c#', 'dotnet'] },
  kotlin: { label: 'Kotlin', aliases: ['kt', 'kts', 'kotlin'] },
  swift: { label: 'Swift', aliases: ['swift'] },
  php: { label: 'PHP', aliases: ['php'] },
  ruby: { label: 'Ruby', aliases: ['rb', 'ruby'] },
  dockerfile: { label: 'Dockerfile', aliases: ['docker', 'dockerfile'] },
  diff: { label: 'Diff', aliases: ['diff', 'patch'] },
  ini: { label: 'INI / TOML', aliases: ['ini', 'toml', 'conf', 'cfg'] },
  graphql: { label: 'GraphQL', aliases: ['gql', 'graphql'] },
}

export function codeLanguageLabel(value: string): string {
  const key = value.trim().toLowerCase()
  const meta = LANGUAGE_META[key]
  if (meta) return meta.label
  return value || '自动识别'
}

export function buildCodeLanguageOptions(currentLanguage = ''): CodeLanguageOption[] {
  const current = currentLanguage.trim()
  const list: CodeLanguageOption[] = [
    { value: '', label: '自动识别', aliases: LANGUAGE_META['']!.aliases },
  ]
  if (current && !codeLanguages.includes(current)) {
    list.push({ value: current, label: current, aliases: [current.toLowerCase()] })
  }
  for (const item of codeLanguages) {
    const meta = LANGUAGE_META[item]
    list.push({
      value: item,
      label: meta?.label ?? item,
      aliases: meta?.aliases ?? [item.toLowerCase()],
    })
  }
  return list
}

export function filterCodeLanguageOptions(options: readonly CodeLanguageOption[], query: string): CodeLanguageOption[] {
  const q = query.trim().toLowerCase()
  if (!q) return [...options]
  const allowSubstring = q.length > 2
  const scored: { option: CodeLanguageOption; score: number }[] = []
  for (const option of options) {
    const value = option.value.toLowerCase()
    const label = option.label.toLowerCase()
    const aliases = option.aliases
    let score = 0
    if (value === q || aliases.includes(q) || label === q) score = 100
    else if (aliases.some((alias) => alias.startsWith(q)) || value.startsWith(q) || label.startsWith(q)) score = 70
    else if (allowSubstring && (aliases.some((alias) => alias.includes(q)) || value.includes(q) || label.includes(q))) score = 40
    if (score > 0) scored.push({ option, score })
  }
  scored.sort((a, b) => b.score - a.score)
  return scored.map((item) => item.option)
}
