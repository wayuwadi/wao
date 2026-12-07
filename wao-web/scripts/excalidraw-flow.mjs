// Use the shape's unrotated coordinates so transparent corners outside diamonds
// and ellipses keep their normal free text behavior.
export function insideFlowShape(shape, x, y) {
  if (!shape.width || !shape.height || shape.type === 'arrow') return false
  const dx = x - shape.x - shape.width / 2
  const dy = y - shape.y - shape.height / 2
  const cos = Math.cos(shape.angle), sin = Math.sin(shape.angle)
  const u = Math.abs(dx * cos + dy * sin) * 2 / shape.width
  const v = Math.abs(dy * cos - dx * sin) * 2 / shape.height
  if (shape.type === 'diamond') return u + v <= 1
  if (shape.type === 'ellipse') return u * u + v * v <= 1
  return shape.type === 'rectangle' && u <= 1 && v <= 1
}

// The native container continues to own its text, resize handles and arrow bindings.
export function databasePath({ width: w, height: h }) {
  const r = Math.min(w / 7, h / 8)
  const arc = 4 * r / 3
  return `M 0 ${r} C 0 ${r - arc} ${w} ${r - arc} ${w} ${r}
    L ${w} ${h - r} C ${w} ${h - r + arc} 0 ${h - r + arc} 0 ${h - r} Z
    M 0 ${r} C 0 ${r + arc} ${w} ${r + arc} ${w} ${r} C ${w} ${r + arc} 0 ${r + arc} 0 ${r}`
}
