// Minimal true cubic Bézier + smooth tapered branch renderer hook for Excalidraw Canvas & SVG export.
// Keeps the exact same drawable shape for both interactive canvas and exportToSvg.
function evalCubic(t, p0, p1, p2, p3) {
  const mt = 1 - t
  return mt * mt * mt * p0 + 3 * mt * mt * t * p1 + 3 * mt * t * t * p2 + t * t * t * p3
}

function evalCubicDeriv(t, p0, p1, p2, p3) {
  const mt = 1 - t
  return 3 * mt * mt * (p1 - p0) + 6 * mt * t * (p2 - p1) + 3 * t * t * (p3 - p2)
}

function buildTaperedBezierPath(cx1, cy1, cx2, cy2, x2, y2, startWidth, endWidth) {
  const steps = 16
  const upper = []
  const lower = []
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    const x = evalCubic(t, 0, cx1, cx2, x2)
    const y = evalCubic(t, 0, cy1, cy2, y2)
    let dx = evalCubicDeriv(t, 0, cx1, cx2, x2)
    let dy = evalCubicDeriv(t, 0, cy1, cy2, y2)
    let len = Math.hypot(dx, dy)
    if (len < 0.001) {
      dx = x2
      dy = y2
      len = Math.hypot(dx, dy) || 1
    }
    const nx = -dy / len
    const ny = dx / len
    const halfW = (startWidth + (endWidth - startWidth) * t) / 2
    upper.push([x + nx * halfW, y + ny * halfW])
    lower.push([x - nx * halfW, y - ny * halfW])
  }
  const fmt = (pt) => `${pt[0].toFixed(2)} ${pt[1].toFixed(2)}`
  const parts = [`M ${fmt(upper[0])}`]
  for (let i = 1; i < upper.length; i++) parts.push(`L ${fmt(upper[i])}`)
  for (let i = lower.length - 1; i >= 0; i--) parts.push(`L ${fmt(lower[i])}`)
  parts.push('Z')
  return parts.join(' ')
}

export function mindMapEdgeShapes(element, generator, generateRoughOptions) {
  const meta = element?.customData?.waoMindMap
  if (!meta || meta.role !== 'edge' || !Array.isArray(meta.bezier) || meta.bezier.length !== 6) {
    return null
  }
  const [cx1, cy1, cx2, cy2, x2, y2] = meta.bezier
  if (![cx1, cy1, cx2, cy2, x2, y2].every(Number.isFinite)) return null

  const baseOpts = generateRoughOptions(element, true)
  const taper = Array.isArray(meta.taper) && meta.taper.length === 2 ? meta.taper : null
  if (taper && Number.isFinite(taper[0]) && Number.isFinite(taper[1]) && Math.abs(taper[0] - taper[1]) > 0.12) {
    const ribbon = buildTaperedBezierPath(cx1, cy1, cx2, cy2, x2, y2, taper[0], taper[1])
    return [
      generator.path(ribbon, {
        ...baseOpts,
        roughness: 0,
        disableMultiStroke: true,
        fill: element.strokeColor,
        fillStyle: 'solid',
        stroke: element.strokeColor,
        strokeWidth: 0.35,
      }),
    ]
  }

  const curve = `M 0 0 C ${cx1.toFixed(2)} ${cy1.toFixed(2)} ${cx2.toFixed(2)} ${cy2.toFixed(2)} ${x2.toFixed(2)} ${y2.toFixed(2)}`
  return [
    generator.path(curve, {
      ...baseOpts,
      roughness: 0,
      disableMultiStroke: true,
      fill: undefined,
    }),
  ]
}
