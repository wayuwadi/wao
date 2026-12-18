// Stages reflect build events. Their durations vary and cached packages skip steps.
export const buildStages = {
  prepare: { label: '准备中', title: '正在启动后台升级' },
  sync: { label: '同步中', title: '正在同步最新代码' },
  waiting: { label: '等待中', title: '正在等待已有构建完成' },
  check: { label: '检查中', title: '正在检查依赖并运行测试' },
  package: { label: '打包中', title: '正在打包 Mac 应用' },
  verify: { label: '验签中', title: '正在验证更新包签名' },
} as const

export type BuildStage = keyof typeof buildStages

export interface UpdateChangeTime {
  short: string
  full: string
  iso: string
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

export function formatUpdateChangeTime(
  seconds?: number,
  now = new Date(),
): UpdateChangeTime | null {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) {
    return null
  }
  const date = new Date(seconds * 1000)
  if (Number.isNaN(date.getTime())) return null

  const year = date.getFullYear()
  const month = pad2(date.getMonth() + 1)
  const day = pad2(date.getDate())
  const hour = pad2(date.getHours())
  const minute = pad2(date.getMinutes())

  const full = `${year}-${month}-${day} ${hour}:${minute}`
  const short =
    year === now.getFullYear()
      ? `${month}-${day} ${hour}:${minute}`
      : `${String(year).slice(-2)}-${month}-${day}`

  return {
    short,
    full,
    iso: date.toISOString(),
  }
}

const AUTHOR_DISPLAY_MAP: Record<string, string> = {
  wage: '娃哥',
  wayu: '娃哥',
  大娃: '娃哥',
  wadi: '娃弟',
  二娃: '娃弟',
  娃弟: '娃弟',
}

export function formatUpdateChangeAuthor(author?: string): string {
  const trimmed = typeof author === 'string' ? author.trim() : ''
  if (!trimmed) return ''
  const mapped = AUTHOR_DISPLAY_MAP[trimmed.toLowerCase()]
  if (mapped) return mapped
  return trimmed.slice(0, 16)
}
