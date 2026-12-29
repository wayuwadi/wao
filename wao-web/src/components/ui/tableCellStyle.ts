export type TableCellBgKey = 'gray' | 'blue' | 'green' | 'yellow' | 'red'
export type TableCellAlign = 'left' | 'center' | 'right'

export interface TableCellBgOption {
  key: TableCellBgKey | null
  label: string
  token: string | null
}

export interface TableCellAlignOption {
  value: TableCellAlign
  label: string
  shortLabel: string
  icon: string
}

/** 表格单元格 6 档三主题柔色底纹（无 / 灰 / 蓝 / 绿 / 黄 / 红），三主题文字对比度均 ≥ 4.5:1。 */
export const TABLE_CELL_BG_OPTIONS: readonly TableCellBgOption[] = [
  { key: null, label: '无底纹', token: null },
  { key: 'gray', label: '柔和灰', token: '--wao-table-cell-neutral' },
  { key: 'blue', label: '浅海蓝', token: '--wao-table-cell-info' },
  { key: 'green', label: '薄荷绿', token: '--wao-table-cell-success' },
  { key: 'yellow', label: '暖阳黄', token: '--wao-table-cell-warning' },
  { key: 'red', label: '柔雾红', token: '--wao-table-cell-danger' },
]

export function tableCellBgToken(key: TableCellBgKey | null | undefined): string | null {
  return TABLE_CELL_BG_OPTIONS.find((item) => item.key === key)?.token ?? null
}

export const TABLE_CELL_ALIGN_OPTIONS: readonly TableCellAlignOption[] = [
  { value: 'left', label: '左对齐', shortLabel: '左', icon: 'ri-align-left' },
  { value: 'center', label: '居中对齐', shortLabel: '中', icon: 'ri-align-center' },
  { value: 'right', label: '右对齐', shortLabel: '右', icon: 'ri-align-right' },
]

const VALID_BG_KEYS = new Set<TableCellBgKey>(['gray', 'blue', 'green', 'yellow', 'red'])

const LEGACY_COLOR_TO_BG: Record<string, TableCellBgKey> = {
  '#f1f3f6': 'gray',
  '#f2f4f7': 'gray',
  '#eff0f1': 'gray',
  '#2e3138': 'gray',
  '#1b2540': 'gray',
  '#e8f1ff': 'blue',
  '#eaf2ff': 'blue',
  '#dbeafe': 'blue',
  '#1d2d4a': 'blue',
  '#112d54': 'blue',
  '#e6f6ec': 'green',
  '#e7f7ed': 'green',
  '#d9f5d6': 'green',
  '#193427': 'green',
  '#0e3430': 'green',
  '#fef5db': 'yellow',
  '#fef5df': 'yellow',
  '#feead2': 'yellow',
  '#3b2f16': 'yellow',
  '#362a12': 'yellow',
  '#fdebe9': 'red',
  '#feeceb': 'red',
  '#fde2e2': 'red',
  '#402024': 'red',
  '#3a182c': 'red',
}

export function normalizeTableCellBg(raw: unknown): TableCellBgKey | null {
  if (typeof raw !== 'string') return null
  const normalized = raw.trim().toLowerCase()
  if (!normalized || normalized === 'none' || normalized === 'transparent') return null
  if (VALID_BG_KEYS.has(normalized as TableCellBgKey)) return normalized as TableCellBgKey
  const varMatch = /^var\(--wao-table-cell-(gray|blue|green|yellow|red|neutral|info|success|warning|danger)(?:,[^)]+)?\)$/.exec(normalized)
  if (varMatch) {
    const tokenKey = varMatch[1]!
    if (tokenKey === 'neutral') return 'gray'
    if (tokenKey === 'info') return 'blue'
    if (tokenKey === 'success') return 'green'
    if (tokenKey === 'warning') return 'yellow'
    if (tokenKey === 'danger') return 'red'
    return tokenKey as TableCellBgKey
  }
  return LEGACY_COLOR_TO_BG[normalized] ?? null
}

export function normalizeTableCellAlign(raw: unknown): TableCellAlign | null {
  if (typeof raw !== 'string') return null
  const normalized = raw.trim().toLowerCase()
  if (normalized === 'left' || normalized === 'center' || normalized === 'right') return normalized
  return null
}

export const DRAWING_CARD_HEIGHT_MIN = 180
export const DRAWING_CARD_HEIGHT_MAX = 960
export const DRAWING_CARD_HEIGHT_DEFAULT = 260

export function parseDrawingCardHeight(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null
  const parsed = typeof raw === 'number' ? raw : Number.parseInt(String(raw).trim(), 10)
  if (!Number.isFinite(parsed) || parsed <= 0) return null
  return Math.max(DRAWING_CARD_HEIGHT_MIN, Math.min(DRAWING_CARD_HEIGHT_MAX, Math.round(parsed)))
}
