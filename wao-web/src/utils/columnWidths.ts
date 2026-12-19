export const MIN_COLUMN_WIDTH_PCT = 12

export function parseColumnWidths(raw: string | null | undefined): number[] | null {
  if (!raw) return null
  const values = raw
    .split(',')
    .map(part => Number(part.trim()))
    .filter(value => Number.isFinite(value) && value > 0)
  return values.length >= 2 && values.length <= 5 ? values : null
}

export function normalizeColumnWidths(raw: unknown, expectedCount: number | null): number[] | null {
  if (!Array.isArray(raw)) return null
  const values = raw.map(Number).filter(value => Number.isFinite(value) && value > 0)
  if (values.length < 2 || values.length > 5) return null
  if (expectedCount !== null && values.length !== expectedCount) return null
  const sum = values.reduce((acc, value) => acc + value, 0)
  if (!sum) return null
  const normalized = values.map(value => Math.round((value / sum) * 1000) / 10)
  // Fix rounding drift on the last column so totals always equal 100.
  const drift = Math.round((100 - normalized.reduce((acc, value) => acc + value, 0)) * 10) / 10
  normalized[normalized.length - 1] = Math.round((normalized[normalized.length - 1]! + drift) * 10) / 10
  const equal = 100 / normalized.length
  if (normalized.every(value => Math.abs(value - equal) < 0.6)) return null
  return normalized
}

export function equalColumnWidths(count: number): number[] {
  const safeCount = Math.max(2, Math.min(5, Math.floor(count) || 2))
  return Array.from({ length: safeCount }, () => 100 / safeCount)
}

export function serializeColumnWidths(widths: unknown, expectedCount: number): string {
  const normalized = normalizeColumnWidths(widths, expectedCount)
  return normalized ? normalized.map(value => String(Math.round(value * 10) / 10)).join(',') : ''
}
