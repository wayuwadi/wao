import { StreamLanguage } from '@codemirror/language'
import type { Extension } from '@codemirror/state'

export async function languageFor(name: string): Promise<Extension> {
  const ext = name.toLowerCase().split('.').pop()
  switch (ext) {
    case 'md':
    case 'markdown':
      return (await import('@codemirror/lang-markdown')).markdown()
    case 'json':
    case 'jsonl':
    case 'jsonc':
      return (await import('@codemirror/lang-json')).json()
    case 'vue':
      return (await import('@codemirror/lang-vue')).vue()
    case 'ts':
    case 'tsx':
    case 'typescript':
    case 'js':
    case 'mjs':
    case 'cjs':
    case 'jsx':
    case 'javascript':
      return (await import('@codemirror/lang-javascript')).javascript({
        typescript: ext.startsWith('t'),
        jsx: ext.endsWith('x'),
      })
    case 'html':
    case 'htm':
      return (await import('@codemirror/lang-html')).html()
    case 'css':
    case 'scss':
      return (await import('@codemirror/lang-css')).css()
    case 'xml':
    case 'svg':
      return (await import('@codemirror/lang-xml')).xml()
    case 'yaml':
    case 'yml':
      return (await import('@codemirror/lang-yaml')).yaml()
    case 'java':
      return (await import('@codemirror/lang-java')).java()
    case 'py':
    case 'python':
      return (await import('@codemirror/lang-python')).python()
    case 'sql':
      return (await import('@codemirror/lang-sql')).sql()
    case 'go':
      return StreamLanguage.define((await import('@codemirror/legacy-modes/mode/go')).go)
    case 'toml':
      return StreamLanguage.define((await import('@codemirror/legacy-modes/mode/toml')).toml)
    case 'rs':
    case 'rust':
      return StreamLanguage.define((await import('@codemirror/legacy-modes/mode/rust')).rust)
    case 'diff':
    case 'patch':
      return StreamLanguage.define((await import('@codemirror/legacy-modes/mode/diff')).diff)
    case 'sh':
    case 'bash':
    case 'shell':
      return StreamLanguage.define((await import('@codemirror/legacy-modes/mode/shell')).shell)
    case 'cpp':
    case 'c':
    case 'h':
      return StreamLanguage.define((await import('@codemirror/legacy-modes/mode/clike')).cpp)
    default:
      return []
  }
}
