export type MermaidThemeMode = 'light' | 'dark' | 'cyber'

export interface MermaidTemplate {
  id: 'flowchart' | 'sequence' | 'state'
  label: string
  description: string
  icon: string
  source: string
}

export const MERMAID_TEMPLATES: readonly MermaidTemplate[] = [
  {
    id: 'flowchart',
    label: '流程图',
    description: '节点流转、条件分支与验收闭环',
    icon: 'ri-flow-chart',
    source: [
      'flowchart LR',
      '  A[需求评审] --> B{是否高频痛点}',
      '  B -->|是| C[L3 旗舰精雕落地]',
      '  B -->|否| D[归入待评估池]',
      '  C --> E[三主题实拍过审]',
    ].join('\n'),
  },
  {
    id: 'sequence',
    label: '时序图',
    description: '多角色请求、异步响应与状态同步',
    icon: 'ri-git-branch-line',
    source: [
      'sequenceDiagram',
      '  participant U as 成员',
      '  participant W as WAO 编辑器',
      '  participant S as 云端文档',
      '  U->>W: 编辑并切换主题',
      '  W-->>U: 毫秒级实时预览',
      '  W->>S: 异步保存结构化快照',
      '  S-->>W: 返回最新版本号',
    ].join('\n'),
  },
  {
    id: 'state',
    label: '状态图',
    description: '任务或流程生命周期与流转条件',
    icon: 'ri-mind-map',
    source: [
      'stateDiagram-v2',
      '  [*] --> 草稿',
      '  草稿 --> 评审中: 提交视觉走查',
      '  评审中 --> 整改中: 发现阻断项',
      '  整改中 --> 评审中: 修复并复拍',
      '  评审中 --> 已就绪: 0 P0 / 0 P1',
      '  已就绪 --> [*]',
    ].join('\n'),
  },
]

export function detectMermaidThemeMode(host?: Element | null): MermaidThemeMode {
  if (typeof document === 'undefined') return 'light'
  const scoped = host?.closest?.('[data-wao-theme]')?.getAttribute('data-wao-theme')
  if (scoped === 'light') return 'light'
  const root = document.documentElement
  const isDark = scoped === 'dark' || root.dataset.theme === 'dark'
  if (!isDark) return 'light'
  if (root.dataset.waoTime === 'cyber') return 'cyber'
  return 'dark'
}

export function detectMermaidDiagramTitle(source: string): string {
  const firstLine = source
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line && !line.startsWith('%%'))
  if (!firstLine) return 'Mermaid 图表'
  if (/^(?:flowchart|graph)\b/i.test(firstLine)) return '流程图'
  if (/^sequenceDiagram\b/i.test(firstLine)) return '时序图'
  if (/^stateDiagram(?:-v2)?\b/i.test(firstLine)) return '状态图'
  if (/^mindmap\b/i.test(firstLine)) return '思维导图'
  if (/^classDiagram\b/i.test(firstLine)) return '类图'
  if (/^erDiagram\b/i.test(firstLine)) return 'ER 图'
  if (/^gantt\b/i.test(firstLine)) return '甘特图'
  if (/^pie\b/i.test(firstLine)) return '饼图'
  return 'Mermaid 图表'
}

export function getMermaidThemeConfig(mode: MermaidThemeMode) {
  if (mode === 'cyber') {
    return {
      theme: 'base' as const,
      darkMode: true,
      themeVariables: {
        darkMode: true,
        background: '#0d1428',
        fontFamily: 'PingFang SC, Microsoft YaHei, -apple-system, sans-serif',
        fontSize: '14px',
        primaryColor: '#13244a',
        primaryBorderColor: '#3ce6ff',
        primaryTextColor: '#edf4ff',
        secondaryColor: '#221c4a',
        secondaryBorderColor: '#a78bfa',
        secondaryTextColor: '#edf4ff',
        tertiaryColor: '#0e322e',
        tertiaryBorderColor: '#3be3a8',
        tertiaryTextColor: '#edf4ff',
        mainBkg: '#13244a',
        nodeBkg: '#13244a',
        nodeBorder: '#3ce6ff',
        nodeTextColor: '#edf4ff',
        lineColor: '#7fb8ff',
        textColor: '#edf4ff',
        clusterBkg: '#101a36',
        clusterBorder: '#34528a',
        edgeLabelBackground: '#0d1428',
        actorBkg: '#13244a',
        actorBorder: '#3ce6ff',
        actorTextColor: '#edf4ff',
        actorLineColor: '#5d82ba',
        signalColor: '#7cecff',
        signalTextColor: '#edf4ff',
        labelBoxBkgColor: '#142142',
        labelBoxBorderColor: '#3ce6ff',
        labelTextColor: '#edf4ff',
        noteBkgColor: '#2b2210',
        noteBorderColor: '#f6c453',
        noteTextColor: '#ffe4a3',
        transitionColor: '#7fb8ff',
        transitionLabelColor: '#edf4ff',
      },
    }
  }
  if (mode === 'dark') {
    return {
      theme: 'base' as const,
      darkMode: true,
      themeVariables: {
        darkMode: true,
        background: '#181b22',
        fontFamily: 'PingFang SC, Microsoft YaHei, -apple-system, sans-serif',
        fontSize: '14px',
        primaryColor: '#232c45',
        primaryBorderColor: '#7b92ff',
        primaryTextColor: '#edf1f8',
        secondaryColor: '#2d2445',
        secondaryBorderColor: '#a78bfa',
        secondaryTextColor: '#edf1f8',
        tertiaryColor: '#193427',
        tertiaryBorderColor: '#4caf7c',
        tertiaryTextColor: '#edf1f8',
        mainBkg: '#232c45',
        nodeBkg: '#232c45',
        nodeBorder: '#7b92ff',
        nodeTextColor: '#edf1f8',
        lineColor: '#98a6c4',
        textColor: '#edf1f8',
        clusterBkg: '#1e222c',
        clusterBorder: '#3e4860',
        edgeLabelBackground: '#181b22',
        actorBkg: '#232c45',
        actorBorder: '#7b92ff',
        actorTextColor: '#edf1f8',
        actorLineColor: '#6d7894',
        signalColor: '#a6b4d0',
        signalTextColor: '#edf1f8',
        labelBoxBkgColor: '#222734',
        labelBoxBorderColor: '#7b92ff',
        labelTextColor: '#edf1f8',
        noteBkgColor: '#362b16',
        noteBorderColor: '#e0ac52',
        noteTextColor: '#f5e7c4',
        transitionColor: '#98a6c4',
        transitionLabelColor: '#edf1f8',
      },
    }
  }
  return {
    theme: 'base' as const,
    darkMode: false,
    themeVariables: {
      darkMode: false,
      background: '#ffffff',
      fontFamily: 'PingFang SC, Microsoft YaHei, -apple-system, sans-serif',
      fontSize: '14px',
      primaryColor: '#eef2ff',
      primaryBorderColor: '#4358d6',
      primaryTextColor: '#1a1c23',
      secondaryColor: '#f3ecff',
      secondaryBorderColor: '#7a5cc6',
      secondaryTextColor: '#1a1c23',
      tertiaryColor: '#eef9f2',
      tertiaryBorderColor: '#2c8a5b',
      tertiaryTextColor: '#1a1c23',
      mainBkg: '#eef2ff',
      nodeBkg: '#eef2ff',
      nodeBorder: '#4358d6',
      nodeTextColor: '#1a1c23',
      lineColor: '#5a647a',
      textColor: '#1a1c23',
      clusterBkg: '#f7f8fc',
      clusterBorder: '#cbd5e1',
      edgeLabelBackground: '#ffffff',
      actorBkg: '#eef2ff',
      actorBorder: '#4358d6',
      actorTextColor: '#1a1c23',
      actorLineColor: '#94a3b8',
      signalColor: '#475569',
      signalTextColor: '#1a1c23',
      labelBoxBkgColor: '#f8fafc',
      labelBoxBorderColor: '#4358d6',
      labelTextColor: '#1a1c23',
      noteBkgColor: '#fdf6e7',
      noteBorderColor: '#d9a13b',
      noteTextColor: '#1a1c23',
      transitionColor: '#5a647a',
      transitionLabelColor: '#1a1c23',
    },
  }
}

export function formatMermaidError(cause: unknown): string {
  const raw = cause instanceof Error ? cause.message : String(cause ?? '')
  const cleaned = raw.replace(/\s+/g, ' ').trim()
  if (!cleaned) return '语法解析失败，请检查节点连接或缩进格式'
  return cleaned.length > 180 ? `${cleaned.slice(0, 180)}…` : cleaned
}
