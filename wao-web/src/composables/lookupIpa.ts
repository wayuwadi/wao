import { shallowRef } from 'vue'
import dictionaryUrl from '@/assets/en-US-ipa.txt.gz?url'

// 所有账号共用公开词典。只加载固定资源，查询文本始终留在当前页面。
const dictionary = shallowRef<ReadonlyMap<string, string>>()
let pending: Promise<void> | undefined

async function load() {
  const [response, { gunzipSync }] = await Promise.all([fetch(dictionaryUrl), import('fflate')])
  if (!response.ok) throw new Error('音标词典暂不可用')
  const bytes = new Uint8Array(await response.arrayBuffer())
  // 部分静态服务器会按 Content-Encoding 提前解压。
  const raw = bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes) : bytes
  const entries = new Map<string, string>()
  for (const line of new TextDecoder().decode(raw).split('\n')) {
    const tab = line.indexOf('\t')
    if (tab > 0) entries.set(line.slice(0, tab), line.slice(tab + 1))
  }
  if (!entries.size) throw new Error('音标词典格式无效')
  dictionary.value = entries
}

export function loadLookupIpa() {
  if (!dictionary.value) {
    pending ??= load().catch(() => {
      // 资源不可用时仍展示释义，下次打开词条再尝试。
      pending = undefined
    })
  }
  return pending
}

export function lookupIpa(term: string) {
  const dict = dictionary.value
  if (!dict) return
  const key = term.trim().toLowerCase().replace(/’/g, "'")
  const exact = dict.get(key)
  if (exact) return { readings: exact.split(', '), phrase: false }
  const parts = key.split(/\s+/)
  if (parts.length < 2) return
  const readings = parts.map((part) => dict.get(part))
  // 逐词标注不推断连读或多音词在短语中的读法。
  if (readings.every((ipa) => ipa && !ipa.includes(',')))
    return { readings: [readings.join(' ')], phrase: true }
}
