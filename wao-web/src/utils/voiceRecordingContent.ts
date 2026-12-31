export const VOICE_ANALYSIS_PREF_KEY = 'voice-analysis-templates-v1'
export const MAX_VOICE_TEMPLATES = 8
export const MAX_VOICE_PREF_CHARS = 4000
export const SANDBOX_MIN_HEIGHT = 240
export const SANDBOX_MAX_HEIGHT = 12000

export const VOICE_SANDBOX_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:;"

export interface VoiceAnalysisTemplate {
  id: string
  name: string
  prompt: string
  builtin?: boolean
}

export interface VoiceAnalysisKeypointItem {
  id: string
  text: string
}

export interface VoiceAnalysisStepItem {
  id: string
  label: string
  detail: string
}

export interface VoiceAnalysisColumnItem {
  id: string
  name: string
  tag: string
  desc: string
}

export interface VoiceAnalysisMetricItem {
  id: string
  label: string
  value: string
  pct: number
}

export interface VoiceAnalysisActionItem {
  id: string
  text: string
  done: boolean
  todoTaskId?: string | null
}

export type VoiceAnalysisSectionType = 'keypoints' | 'steps' | 'columns' | 'metrics' | 'actions'

export interface VoiceAnalysisSection {
  id: string
  type: VoiceAnalysisSectionType
  title: string
  items?: VoiceAnalysisKeypointItem[]
  steps?: VoiceAnalysisStepItem[]
  columns?: VoiceAnalysisColumnItem[]
  metrics?: VoiceAnalysisMetricItem[]
  actions?: VoiceAnalysisActionItem[]
}

export interface VoiceAnalysisData {
  category: string
  summary: string
  sections: VoiceAnalysisSection[]
}

export const BUILTIN_VOICE_TEMPLATES: readonly VoiceAnalysisTemplate[] = [
  {
    id: 'review',
    name: '需求评审与架构梳理',
    prompt:
      '按「需求评审与架构梳理」视角提炼：梳理核心业务流转步骤（steps）、核心结论与边界（keypoints）、系统或角色分工（columns）以及可执行行动项（actions）。',
    builtin: true,
  },
  {
    id: 'retro',
    name: '复盘与问题诊断',
    prompt:
      '按「复盘与问题诊断」视角提炼：拆解关键卡点步骤（steps）、根因与核心结论（keypoints）、量化效率或指标对比（metrics）以及后续改进待办（actions）。',
    builtin: true,
  },
  {
    id: 'idea',
    name: '个人灵感与口述整理',
    prompt:
      '按「个人灵感与口述整理」视角提炼：整理落地三步法（steps）、核心灵感要点（keypoints）以及立即执行的小行动项（actions）。',
    builtin: true,
  },
]

const RESIZE_BRIDGE_SCRIPT = `<script>(function(){var last=0,grow=0,t0=Date.now(),raf=0,initT=0,clickT=0,ro=null,cleaned=false;var send=function(){raf=0;if(cleaned)return;try{var b=document.body;if(!b||!window.parent||document.readyState!=='complete')return;var h=Math.ceil(b.getBoundingClientRect().height);if(!(h>0)||Math.abs(h-last)<2)return;if(h>last){if(Date.now()-t0>3000){t0=Date.now();grow=0}grow++;if(grow>40)return}last=h;window.parent.postMessage({type:'voice-recorder:resize',height:h},'*')}catch(e){}};var queue=function(){if(cleaned||raf)return;raf=setTimeout(send,16)};var onClick=function(){if(cleaned)return;if(clickT)clearTimeout(clickT);clickT=setTimeout(queue,60)};var cleanup=function(){if(cleaned)return;cleaned=true;if(raf){clearTimeout(raf);raf=0}if(initT){clearTimeout(initT);initT=0}if(clickT){clearTimeout(clickT);clickT=0}if(ro){try{ro.disconnect()}catch(e){}ro=null}window.removeEventListener('load',queue);window.removeEventListener('resize',queue);document.removeEventListener('click',onClick);window.removeEventListener('pagehide',cleanup);window.removeEventListener('unload',cleanup)};if(typeof ResizeObserver!=='undefined'){try{ro=new ResizeObserver(queue);if(document.body)ro.observe(document.body)}catch(e){}}window.addEventListener('load',queue);window.addEventListener('resize',queue);document.addEventListener('click',onClick);window.addEventListener('pagehide',cleanup);window.addEventListener('unload',cleanup);initT=setTimeout(queue,240)})();</script>`

/**
 * 为微信输入法原版 HTML 注入严格离线 CSP（阻断外网脚本/图片/fetch）与安全自适应高度广播脚本。
 * 配合 <iframe sandbox="allow-scripts" referrerpolicy="no-referrer">（严禁 allow-same-origin）使用。
 */
export function buildSandboxedRecapHtml(rawHtml: string | null | undefined): string {
  const source = (rawHtml ?? '').trim()
  if (!source) return ''
  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="${VOICE_SANDBOX_CSP}">`
  const baseStyle = `<style>html,body{margin:0;height:auto!important;min-height:0!important;overflow-x:hidden;}.min-h-screen,.h-screen{min-height:0!important;height:auto!important;}</style>`
  const headInject = `${cspMeta}${baseStyle}`

  let html = source
  // Remove any pre-existing CSP meta tags that might conflict
  html = html.replace(/<meta[^>]+http-equiv=["']?Content-Security-Policy["']?[^>]*>/gi, '')

  if (/<head[\s>]/i.test(html)) {
    html = html.replace(/<head([^>]*)>/i, `<head$1>${headInject}`)
  } else if (/<html[\s>]/i.test(html)) {
    html = html.replace(/<html([^>]*)>/i, `<html$1><head>${headInject}</head>`)
  } else {
    html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8">${headInject}</head><body>${html}</body></html>`
  }

  if (!html.includes('voice-recorder:resize')) {
    if (/<\/body>/i.test(html)) {
      html = html.replace(/<\/body>/i, `${RESIZE_BRIDGE_SCRIPT}</body>`)
    } else {
      html += RESIZE_BRIDGE_SCRIPT
    }
  }
  return html
}

/** 校验来自无同源沙箱 iframe 的自适应高度广播，拦截异常源与极端数值。 */
export function parseResizeMessageHeight(
  event: Pick<MessageEvent, 'source' | 'data'>,
  iframeEl: HTMLIFrameElement | null,
): number | null {
  if (!iframeEl || !iframeEl.contentWindow || event.source !== iframeEl.contentWindow) {
    return null
  }
  const payload = event.data as { type?: unknown; height?: unknown } | null | undefined
  if (!payload || typeof payload !== 'object' || payload.type !== 'voice-recorder:resize') {
    return null
  }
  const raw = typeof payload.height === 'number' ? payload.height : Number(payload.height)
  if (!Number.isFinite(raw) || raw <= 0) return null
  return Math.max(SANDBOX_MIN_HEIGHT, Math.min(SANDBOX_MAX_HEIGHT, Math.ceil(raw)))
}

/**
 * 将原版 HTML 安全转换为清爽可编辑 Markdown（彻底剥离 script/style/iframe/事件属性与原始标签）。
 */
export function htmlToCleanMarkdown(rawHtml: string | null | undefined): string {
  const source = (rawHtml ?? '').trim()
  if (!source) return ''

  if (typeof DOMParser !== 'undefined') {
    const parser = new DOMParser()
    const doc = parser.parseFromString(source, 'text/html')
    const stripSelectors = 'script, style, noscript, iframe, object, embed, link, meta, template'
    doc.querySelectorAll(stripSelectors).forEach((el) => el.remove())

    const lines: string[] = []
    const walk = (node: Node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        const text = (node.textContent ?? '').replace(/\s+/g, ' ').trim()
        if (text) lines.push(text)
        return
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return
      const el = node as Element
      const tag = el.tagName.toLowerCase()
      if (tag === 'svg') return

      if (/^h[1-6]$/.test(tag)) {
        const level = Number(tag.slice(1))
        const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim()
        if (text) lines.push(`\n${'#'.repeat(Math.min(level, 4))} ${text}\n`)
        return
      }
      if (tag === 'li') {
        const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim()
        if (text) lines.push(`- ${text}`)
        return
      }
      if (tag === 'blockquote') {
        const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim()
        if (text) lines.push(`\n> ${text}\n`)
        return
      }
      if (tag === 'p' || tag === 'tr') {
        const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim()
        if (text) lines.push(`\n${text}\n`)
        return
      }
      if (tag === 'br') {
        lines.push('\n')
        return
      }
      for (const child of Array.from(el.childNodes)) {
        walk(child)
      }
    }

    if (doc.body) {
      walk(doc.body)
    }
    return lines
      .join('\n')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  }

  return source
    .replace(/<(script|style|noscript|iframe)[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<[^>]+>/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function parseVoiceAnalysisJson(raw: string | null | undefined): VoiceAnalysisData | null {
  if (!raw || !raw.trim()) return null
  try {
    const parsed = JSON.parse(raw) as Partial<VoiceAnalysisData>
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.sections)) return null
    return {
      category: typeof parsed.category === 'string' && parsed.category.trim() ? parsed.category.trim() : 'WAO 定制分析',
      summary: typeof parsed.summary === 'string' ? parsed.summary.trim() : '',
      sections: parsed.sections.filter(
        (s): s is VoiceAnalysisSection =>
          Boolean(s) &&
          typeof s === 'object' &&
          typeof s.type === 'string' &&
          ['keypoints', 'steps', 'columns', 'metrics', 'actions'].includes(s.type),
      ),
    }
  } catch {
    return null
  }
}

export function analysisToMarkdown(title: string, analysis: VoiceAnalysisData): string {
  const parts: string[] = [`# ${title}`]
  if (analysis.summary) parts.push(`> ${analysis.summary}`)
  analysis.sections.forEach((sec, idx) => {
    parts.push(`## ${idx + 1}. ${sec.title}`)
    if (sec.type === 'keypoints' && sec.items?.length) {
      parts.push(sec.items.map((item, i) => `${i + 1}. ${item.text}`).join('\n'))
    } else if (sec.type === 'steps' && sec.steps?.length) {
      parts.push(sec.steps.map((st) => `- **${st.label}**：${st.detail}`).join('\n'))
    } else if (sec.type === 'columns' && sec.columns?.length) {
      parts.push(
        sec.columns
          .map((col) => `- **${col.name}**${col.tag ? `（${col.tag}）` : ''}：${col.desc}`)
          .join('\n'),
      )
    } else if (sec.type === 'metrics' && sec.metrics?.length) {
      parts.push(sec.metrics.map((m) => `- ${m.label}：**${m.value}**`).join('\n'))
    } else if (sec.type === 'actions' && sec.actions?.length) {
      parts.push(sec.actions.map((a) => `- [${a.done ? 'x' : ' '}] ${a.text}`).join('\n'))
    }
  })
  return parts.join('\n\n').trim()
}

export interface ParsedWetypeJson {
  title: string
  transcriptText: string
  rawHtml: string | null
  shareToken: string | null
  externalVoiceId: string | null
  externalVersion: number
  recordedAt: number
  durationMs: number
}

/** 解析单个 WeType AI 录音笔导出的 JSON 文件。 */
export function parseWetypeJsonImport(rawText: string): ParsedWetypeJson {
  const parsed = JSON.parse(rawText) as Record<string, unknown>
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('JSON 格式无效')
  }
  const transcriptText = String(
    parsed.asrText ?? parsed.transcriptText ?? parsed.transcript ?? parsed.text ?? '',
  ).trim()
  if (!transcriptText) {
    throw new Error('JSON 中未找到转写原文（asrText / transcriptText）')
  }
  const rawHtmlVal = parsed.html ?? parsed.rawHtml
  const rawHtml = typeof rawHtmlVal === 'string' && rawHtmlVal.trim() ? rawHtmlVal : null
  const shareTokenVal = parsed.shareToken ?? parsed.share_token
  const shareToken = typeof shareTokenVal === 'string' && shareTokenVal.trim() ? shareTokenVal.trim() : null
  const voiceIdVal = parsed.voiceID ?? parsed.voiceId ?? parsed.externalVoiceId
  const externalVoiceId = typeof voiceIdVal === 'string' && voiceIdVal.trim() ? voiceIdVal.trim() : null
  const versionNum = Number(parsed.version ?? parsed.externalVersion ?? 1)
  const externalVersion = Number.isFinite(versionNum) && versionNum >= 1 ? Math.floor(versionNum) : 1

  const rawTime = Number(parsed.recordedAt ?? parsed.createTime ?? parsed.timestamp ?? Date.now())
  const recordedAt =
    Number.isFinite(rawTime) && rawTime > 0
      ? rawTime < 1e12
        ? rawTime * 1000
        : rawTime
      : Date.now()
  const rawDur = Number(parsed.durationMs ?? parsed.duration ?? 0)
  const durationMs = Number.isFinite(rawDur) && rawDur >= 0 ? rawDur : 0

  const titleCandidate = String(parsed.title ?? parsed.sessionTitle ?? '').trim()
  const title = titleCandidate || transcriptText.slice(0, 28)

  return {
    title,
    transcriptText,
    rawHtml,
    shareToken,
    externalVoiceId,
    externalVersion,
    recordedAt,
    durationMs,
  }
}

export interface HighlightSegment {
  text: string
  match: boolean
  matchIndex: number
}

/** 安全切分关键词高亮片段（供 Vue 模板直接渲染 <mark>，零 v-html 风险）。 */
export function splitHighlightSegments(
  text: string,
  query: string,
  startIndex = 0,
): { segments: HighlightSegment[]; nextIndex: number } {
  const q = query.trim()
  if (!q) return { segments: [{ text, match: false, matchIndex: -1 }], nextIndex: startIndex }
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const regex = new RegExp(escaped, 'gi')
  const segments: HighlightSegment[] = []
  let lastIdx = 0
  let matchIdx = startIndex
  let m: RegExpExecArray | null
  while ((m = regex.exec(text)) !== null) {
    if (m.index > lastIdx) {
      segments.push({ text: text.slice(lastIdx, m.index), match: false, matchIndex: -1 })
    }
    segments.push({ text: m[0], match: true, matchIndex: matchIdx++ })
    lastIdx = m.index + m[0].length
    if (m[0].length === 0) regex.lastIndex++
  }
  if (lastIdx < text.length) {
    segments.push({ text: text.slice(lastIdx), match: false, matchIndex: -1 })
  }
  return { segments, nextIndex: matchIdx }
}

export function validateTemplatesPayload(
  templates: VoiceAnalysisTemplate[],
): { ok: true; serialized: string } | { ok: false; error: string } {
  if (templates.length > MAX_VOICE_TEMPLATES) {
    return { ok: false, error: `自定义模板最多保存 ${MAX_VOICE_TEMPLATES} 套` }
  }
  const clean = templates.map((t) => ({
    id: t.id.trim(),
    name: t.name.trim(),
    prompt: t.prompt.trim(),
  }))
  if (clean.some((t) => !t.id || !t.name || !t.prompt)) {
    return { ok: false, error: '模板名称与提示词均不能为空' }
  }
  const serialized = JSON.stringify(clean)
  if (serialized.length > MAX_VOICE_PREF_CHARS) {
    return {
      ok: false,
      error: `全部自定义模板总长度（${serialized.length} 字符）超过 ${MAX_VOICE_PREF_CHARS} 字符上限，请精简后再保存`,
    }
  }
  return { ok: true, serialized }
}

export function formatDurationMs(durationMs: number): string {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return '不足 1 分钟'
  const totalSec = Math.round(durationMs / 1000)
  const mins = Math.floor(totalSec / 60)
  const secs = totalSec % 60
  if (mins === 0) return `${secs} 秒`
  if (mins < 60) return secs > 0 ? `${mins} 分 ${secs} 秒` : `${mins} 分钟`
  const hours = Math.floor(mins / 60)
  const remMins = mins % 60
  return remMins > 0 ? `${hours} 小时 ${remMins} 分` : `${hours} 小时`
}

export function formatRecordedTime(recordedAt: number): string {
  if (!Number.isFinite(recordedAt) || recordedAt <= 0) return ''
  const date = new Date(recordedAt)
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  const hm = `${pad(date.getHours())}:${pad(date.getMinutes())}`
  const isToday =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  if (isToday) return `今天 ${hm}`
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  const isYesterday =
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate()
  if (isYesterday) return `昨天 ${hm}`
  const md = `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  return date.getFullYear() === now.getFullYear() ? `${md} ${hm}` : `${date.getFullYear()}-${md} ${hm}`
}
