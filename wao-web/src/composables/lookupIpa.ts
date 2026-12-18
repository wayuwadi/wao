import { shallowRef } from 'vue'
import dictionaryUrl from '@/assets/en-US-ipa.txt.gz?url'

export interface LookupIpaMatch {
  readings: string[]
  phrase: boolean
  inferred: boolean
}

const COMMON_PREFIXES = [
  'counter',
  'pseudo',
  'super',
  'inter',
  'multi',
  'micro',
  'macro',
  'hyper',
  'cyber',
  'ultra',
  'under',
  'trans',
  'anti',
  'auto',
  'over',
  'post',
  'semi',
  'tele',
  'meta',
  'mega',
  'mini',
  'omni',
  'sub',
  'pre',
  'pro',
  'non',
  'mis',
  'dis',
  'out',
  'co',
  'de',
  're',
  'un',
] as const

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

function stripSlashes(ipa: string): string {
  return ipa.trim().replace(/^[/[\]]+|[/[\]]+$/g, '')
}

function firstReading(raw: string): string {
  return raw.split(', ')[0]?.trim() ?? ''
}

function lookupWordIpa(
  dict: ReadonlyMap<string, string>,
  word: string,
): { readings: string[]; inferred: boolean } | undefined {
  const exact = dict.get(word)
  if (exact) return { readings: exact.split(', '), inferred: false }
  if (!/^[a-z]{5,}$/.test(word)) return undefined

  for (const prefix of COMMON_PREFIXES) {
    if (!word.startsWith(prefix) || word.length - prefix.length < 3) continue
    const prefixIpa = dict.get(prefix)
    const stemIpa = dict.get(word.slice(prefix.length))
    if (prefixIpa && stemIpa) {
      return {
        readings: [`/${stripSlashes(firstReading(prefixIpa))}${stripSlashes(firstReading(stemIpa))}/`],
        inferred: true,
      }
    }
  }

  if (word.length >= 6) {
    const mid = Math.floor(word.length / 2)
    for (let offset = 0; offset <= word.length; offset++) {
      const candidates = offset === 0 ? [mid] : [mid - offset, mid + offset]
      for (const split of candidates) {
        if (split < 3 || word.length - split < 3) continue
        const leftIpa = dict.get(word.slice(0, split))
        const rightIpa = dict.get(word.slice(split))
        if (leftIpa && rightIpa) {
          return {
            readings: [`/${stripSlashes(firstReading(leftIpa))}${stripSlashes(firstReading(rightIpa))}/`],
            inferred: true,
          }
        }
      }
    }
  }

  return undefined
}

export function normalizeIpa(raw?: string | null): string {
  if (typeof raw !== 'string') return ''
  const inner = raw.trim().replace(/^[/[\]]+|[/[\]]+$/g, '').trim()
  if (!inner || !/[a-zɑ-ʒˈˌːɪʊəɛæʌɔʃθðŋɹɫɝɚ]/i.test(inner)) return ''
  return `/${inner}/`
}

export function lookupIpa(term: string): LookupIpaMatch | undefined {
  const dict = dictionary.value
  if (!dict) return undefined
  const key = term.trim().toLowerCase().replace(/’/g, "'")
  if (!key) return undefined

  const single = lookupWordIpa(dict, key)
  if (single) return { ...single, phrase: false }

  const parts = key.split(/[\s-]+/).filter(Boolean)
  if (parts.length < 2) return undefined

  const resolved = parts.map((part) => lookupWordIpa(dict, part))
  if (resolved.some((item) => !item)) return undefined

  const readings = resolved.map((item) => item!.readings[0]!).join(' ')
  const inferred = resolved.some((item) => item!.inferred || item!.readings.length > 1)
  return { readings: [readings], phrase: true, inferred }
}
