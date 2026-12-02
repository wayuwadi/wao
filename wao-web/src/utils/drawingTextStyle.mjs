// Shared by the WAO controls and the Excalidraw canvas/SVG renderers.
const hexColor = /^#[\da-f]{6}$/i
const isColor = (value) => typeof value === 'string' && hexColor.test(value)
const maxRuns = 256
export const textStyleKey = 'waoTextStyle'

export const textSource = (element) => (element.originalText ?? element.text).replace(/\r\n?/g, '\n')

export function contrastingText(color) {
  const channels = color.slice(1).match(/../g).map(hex => parseInt(hex, 16) / 255)
  const [r, g, b] = channels.map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > Math.sqrt(0.0525) - 0.05 ? '#000000' : '#ffffff'
}

export function safeTextHref(value) {
  if (typeof value !== 'string') return undefined
  const href = value.trim()
  if (!/^https?:\/\//i.test(href) || /[\u0000-\u0020\u007f\\]/.test(href)) return undefined
  try {
    const url = new URL(href)
    return url.hostname && !url.username && !url.password ? url.href : undefined
  } catch { return undefined }
}

export function textLinkRange(runs, start, end) {
  // A caret inside a link edits its full extent, including differently styled words.
  const linked = runs.filter(run => run.href)
  if (start === end) {
    let index = linked.findIndex(run => run.start <= start && start < run.end)
    if (index < 0) index = linked.findIndex(run => run.end === start)
    if (index < 0) return { start, end }
    const { href } = linked[index]
    let first = index, last = index
    while (first > 0 && linked[first - 1].end === linked[first].start && linked[first - 1].href === href) first--
    while (last + 1 < linked.length && linked[last].end === linked[last + 1].start && linked[last + 1].href === href) last++
    return { start: linked[first].start, end: linked[last].end, href }
  }
  const overlaps = linked.filter(run => run.start < end && run.end > start)
  const same = overlaps.length && overlaps[0].start <= start && overlaps.at(-1).end >= end &&
    overlaps.every((r, i) => r.href === overlaps[0].href && (!i || r.start === overlaps[i - 1].end))
  return { start, end, href: same ? overlaps[0].href : undefined }
}

function attributes(run) {
  const style = {}
  const href = safeTextHref(run.href)
  if (href) style.href = href
  if (isColor(run.color)) style.color = run.color
  if (run.bold === true) style.bold = true
  if (run.italic === true) style.italic = true
  if (Number.isInteger(run.fontSize) && run.fontSize >= 8 && run.fontSize <= 256) style.fontSize = run.fontSize
  return style
}

export function formatTextRange(runs, start, end, patch) {
  if (start >= end) return runs
  const points = [...new Set([start, end, ...runs.flatMap(run => [run.start, run.end])])].sort((a, b) => a - b)
  const result = []
  let index = 0
  for (let i = 1; i < points.length; i++) {
    const from = points[i - 1], to = points[i]
    while (index < runs.length && runs[index].end <= from) index++
    const run = runs[index]
    const old = run && run.start <= from ? run : {}
    const style = from >= start && to <= end ? attributes(patch ? { ...old, ...patch } : {}) : attributes(old)
    if (!Object.keys(style).length) continue
    const last = result.at(-1)
    if (last?.end === from && ['color', 'bold', 'italic', 'fontSize', 'href'].every(key => last[key] === style[key])) last.end = to
    else result.push({ start: from, end: to, ...style })
  }
  return result
}

export function setTextRange(runs, start, end, color) {
  return formatTextRange(runs, start, end, { color })
}

export function readTextStyle(element) {
  const source = textSource(element)
  const stored = element.customData?.[textStyleKey]
  const background = isColor(stored?.background) ? stored.background : undefined
  const display = background && stored.keepTextColor === true ? { background, keepTextColor: true } : { background }
  const previous = typeof stored?.source === 'string' ? stored.source : ''
  const runs = Array.isArray(stored?.runs) ? stored.runs : []
  if (runs.length === 0 || runs.length > maxRuns || !previous) return { source, ...display, runs: [] }
  // Native edits leave unchanged prefix/suffix highlights in place. A replaced span
  // takes the element's default color. Native undo also restores the original mapping.
  let prefix = 0
  let suffix = 0
  if (previous === source) prefix = source.length
  else {
    while (prefix < previous.length && prefix < source.length && previous[prefix] === source[prefix]) prefix++
    while (suffix < previous.length - prefix && suffix < source.length - prefix &&
      previous[previous.length - 1 - suffix] === source[source.length - 1 - suffix]) suffix++
    // The shared boundary can occur between the two code units of an emoji.
    if (prefix && /[\uDC00-\uDFFF]/.test(previous[prefix] ?? '')) prefix--
    if (suffix && /[\uDC00-\uDFFF]/.test(previous[previous.length - suffix] ?? '')) suffix--
  }
  const normalized = []
  const previousTail = previous.length - suffix
  const shift = source.length - previous.length
  let lastEnd = 0
  for (const run of runs) {
    if (!run || !Number.isInteger(run.start) || !Number.isInteger(run.end) || run.start < lastEnd ||
        run.end <= run.start || run.end > previous.length) continue
    const accepted = attributes(run)
    if (!Object.keys(accepted).length) continue
    lastEnd = run.end
    if (run.start < prefix) normalized.push({ ...accepted, start: run.start, end: Math.min(run.end, prefix) })
    if (run.end > previousTail) normalized.push({ ...accepted, start: Math.max(run.start, previousTail) + shift, end: run.end + shift })
  }
  return { source, ...display, runs: normalized }
}

export function textForeground(strokeColor, style) {
  return style.background && !style.keepTextColor ? contrastingText(style.background) : strokeColor
}

export function rebaseTextStyle(element, source) {
  if (!element.customData?.[textStyleKey] || source === textSource(element)) return {}
  const style = readTextStyle({ ...element, originalText: source })
  return { customData: { ...element.customData, [textStyleKey]: style } }
}

export function textSegments(text, runs, offset = 0) {
  const segments = []
  let cursor = 0
  for (const run of runs) {
    const start = Math.max(0, run.start - offset)
    const end = Math.min(text.length, run.end - offset)
    if (end <= start) continue
    if (start > cursor) segments.push({ start: cursor, end: start, text: text.slice(cursor, start) })
    segments.push({ start, end, text: text.slice(start, end), ...attributes(run) })
    cursor = end
  }
  if (cursor < text.length) segments.push({ start: cursor, end: text.length, text: text.slice(cursor) })
  return segments
}

function styledLines(style, lines) {
  let cursor = 0
  return lines.map(line => {
    if (style.source[cursor] === '\n') cursor++
    const offset = style.source.indexOf(line, cursor)
    if (offset < 0) return []
    cursor = offset + line.length
    return textSegments(line, style.runs, offset).map(part => ({ ...part, lineOffset: offset }))
  })
}

const typography = run => run?.bold || run?.italic || run?.fontSize
function richFont(base, part) {
  const font = part.fontSize ? base.replace(/[\d.]+px/, part.fontSize + 'px') : base
  return (part.italic ? 'italic ' : '') + (part.bold ? 'bold ' : '') + font
}

let measuringContext
let wordSegmenter
let graphemeSegmenter
// Excalidraw stores wrapped text alongside the original. Produce the wrapped text
// and bounds together so picking, export cropping and bound shapes use the same lines.
export function richTextMetrics(element, font, maxWidth, source = textSource(element)) {
  const stored = element.customData?.[textStyleKey]?.runs
  if (!Array.isArray(stored) || stored.length > maxRuns || !stored.some(typography)) return null
  const style = readTextStyle({ ...element, originalText: source })
  if (!style.runs.some(typography)) return null
  measuringContext ??= document.createElement('canvas').getContext('2d')
  const ctx = measuringContext
  const rows = []
  let width = 0, height = 0, offset = 0
  function measure(text, at) {
    const parts = textSegments(text, style.runs, at)
    let length = 0
    let size = element.fontSize
    for (const part of parts) {
      ctx.font = richFont(font, part)
      length += ctx.measureText(part.text).width
      size = Math.max(size, part.fontSize ?? element.fontSize)
    }
    return { width: length, size }
  }
  function addRow(text, at) {
    const metrics = measure(text, at)
    width = Math.max(width, metrics.width)
    height += metrics.size * element.lineHeight
    rows.push(text)
  }
  for (const paragraph of source.split('\n')) {
    if (!Number.isFinite(maxWidth) || measure(paragraph, offset).width <= maxWidth) {
      addRow(paragraph, offset)
    } else {
      wordSegmenter ??= new Intl.Segmenter(undefined, { granularity: 'word' })
      graphemeSegmenter ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' })
      let row = '', start = offset, rowWidth = 0
      function append(token) {
        const tokenWidth = measure(token, start + row.length).width
        if (row && rowWidth + tokenWidth > maxWidth) {
          addRow(row, start)
          start += row.length
          row = ''
          rowWidth = 0
        }
        row += token
        rowWidth += tokenWidth
      }
      for (const { segment, index } of wordSegmenter.segment(paragraph)) {
        if (measure(segment, offset + index).width <= maxWidth) append(segment)
        else for (const glyph of graphemeSegmenter.segment(segment)) append(glyph.segment)
      }
      addRow(row, start)
    }
    offset += paragraph.length + 1
  }
  return { text: rows.join('\n'), width: Math.max(1, Math.ceil(width)), height }
}

function rowScale(parts, element) {
  return parts.length ? Math.max(element.fontSize, ...parts.map(part => part.fontSize ?? element.fontSize)) / element.fontSize : 1
}

function backgroundBox(element) {
  const pad = Math.min(6, element.fontSize / 5)
  return { x: -pad, y: -pad / 2, width: element.width + 2 * pad, height: element.height + pad }
}

const paintedLinks = new WeakMap()
const linkBlue = '#1971c2'

// Use the same measured rectangles for underlines and hit testing at any canvas zoom.
export function pickTextLink(app, down, bounds) {
  const hit = down.hit.element
  if (!hit || down.drag.hasOccurred || down.boxSelection.hasOccurred || down.resize.handleType) return
  const map = app.scene.getNonDeletedElementsMap()
  const text = hit.type === 'text' ? hit : map.get(hit.boundElements?.find(b => b.type === 'text')?.id)
  const boxes = text && paintedLinks.get(text.customData?.[textStyleKey])
  if (!boxes?.length) return
  const [x, y] = bounds(text, map)
  const dx = down.origin.x - x - text.width / 2, dy = down.origin.y - y - text.height / 2
  const angle = text.angle, cos = Math.cos(angle), sin = Math.sin(angle)
  const px = dx * cos + dy * sin + text.width / 2, py = dy * cos - dx * sin + text.height / 2
  const box = boxes.find(b => px >= b.left && px < b.right && py >= b.top && py < b.bottom)
  if (box) return { id: text.id, offset: box.offset, href: box.href }
}

export function paintStyledText(ctx, element, lines, x, lineHeight, baseline, rtl) {
  if (!element.customData?.[textStyleKey]) return false
  const style = readTextStyle(element)
  if (!style.background && !style.runs.length) {
    paintedLinks.delete(element.customData[textStyleKey])
    return false
  }
  const base = textForeground(element.strokeColor, style)
  if (style.background) {
    const box = backgroundBox(element)
    ctx.fillStyle = style.background
    ctx.fillRect(box.x, box.y, box.width, box.height)
  }
  const segments = styledLines(style, lines)
  const linkBoxes = []
  const baseFont = ctx.font
  let top = 0
  lines.forEach((line, index) => {
    const runs = segments[index]
    const scale = rowScale(runs, element)
    const y = top + scale * baseline
    top += scale * lineHeight
    if (runs.some(part => typography(part) || part.href)) {
      ctx.save()
      const widths = runs.map(part => {
        ctx.font = richFont(baseFont, part)
        return ctx.measureText(part.text).width
      })
      const width = widths.reduce((total, w) => total + w, 0)
      const left = x - (element.textAlign === 'center' ? width / 2 : element.textAlign === 'right' ? width : 0)
      let cursor = rtl ? left + width : left
      ctx.textAlign = rtl ? 'right' : 'left'
      runs.forEach((part, i) => {
        ctx.font = richFont(baseFont, part)
        ctx.fillStyle = part.color ?? (part.href ? linkBlue : base)
        ctx.fillText(part.text, cursor, y)
        if (part.href) {
          const left = rtl ? cursor - widths[i] : cursor
          ctx.fillRect(left, y + 1, widths[i], Math.max(1, (part.fontSize ?? element.fontSize) / 16))
          linkBoxes.push({ left, right: left + widths[i], top: top - scale * lineHeight, bottom: top,
            href: part.href, offset: part.start + part.lineOffset })
        }
        cursor += rtl ? -widths[i] : widths[i]
      })
      ctx.restore()
      return
    }
    if (!runs.some(run => run.color && run.color !== base)) {
      ctx.fillStyle = base
      ctx.fillText(line, x, y)
      return
    }
    const width = ctx.measureText(line).width
    const left = x - (element.textAlign === 'center' ? width / 2 : element.textAlign === 'right' ? width : 0)
    for (const run of runs) {
      const start = ctx.measureText(line.slice(0, run.start)).width
      const end = ctx.measureText(line.slice(0, run.end)).width
      const from = rtl ? width - end : start
      const to = rtl ? width - start : end
      const margin = element.fontSize / 2
      const clipStart = from === 0 ? -margin : from
      const clipEnd = to === width ? width + margin : to
      // Repaint the complete shaped line in each range to keep ligatures and kerning.
      ctx.save()
      ctx.beginPath()
      ctx.rect(left + clipStart, y - lineHeight, Math.max(0, clipEnd - clipStart), lineHeight * 2)
      ctx.clip()
      ctx.fillStyle = run.color ?? base
      ctx.fillText(line, x, y)
      ctx.restore()
    }
  })
  if (linkBoxes.length) paintedLinks.set(element.customData[textStyleKey], linkBoxes)
  else paintedLinks.delete(element.customData[textStyleKey])
  return true
}

export function styleSvgText(node, element, lines) {
  if (!element.customData?.[textStyleKey]) return
  const style = readTextStyle(element)
  if (!style.background && !style.runs.length) return
  const make = (name) => node.ownerDocument.createElementNS(node.namespaceURI, name)
  if (style.background) {
    const rectangle = make('rect')
    for (const [key, value] of Object.entries(backgroundBox(element))) rectangle.setAttribute(key, String(value))
    rectangle.setAttribute('fill', style.background)
    node.prepend(rectangle)
  }
  const segments = styledLines(style, lines)
  let top = 0
  const baseline = Number(node.querySelector('text')?.getAttribute('y'))
  ;[...node.querySelectorAll('text')].forEach((line, index) => {
    if (style.background && !style.keepTextColor) line.setAttribute('fill', contrastingText(style.background))
    const runs = segments[index]
    if (style.runs.some(typography)) {
      const scale = rowScale(runs, element)
      line.setAttribute('y', String(top + baseline * scale))
      top += element.fontSize * element.lineHeight * scale
    }
    if (!runs.some(run => run.color || run.href || typography(run))) return
    line.replaceChildren(...runs.map(run => {
      if (!run.color && !run.href && !typography(run)) return node.ownerDocument.createTextNode(run.text)
      const span = make('tspan')
      if (run.color) span.setAttribute('fill', run.color)
      if (run.bold) span.setAttribute('font-weight', 'bold')
      if (run.italic) span.setAttribute('font-style', 'italic')
      if (run.fontSize) span.setAttribute('font-size', run.fontSize + 'px')
      span.textContent = run.text
      if (run.href) {
        span.setAttribute('text-decoration', 'underline')
        span.setAttribute('fill', run.color ?? linkBlue)
        const anchor = make('a')
        anchor.setAttribute('href', run.href)
        anchor.setAttribute('target', '_blank')
        anchor.setAttribute('rel', 'noopener noreferrer')
        anchor.append(span)
        return anchor
      }
      return span
    }))
  })
}
