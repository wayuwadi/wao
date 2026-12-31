import type { WorkspaceCapability, WorkspaceMcpToken } from '@/api/workspaceMcp'

// ADR-322 规定旧连接固定原 20 项能力，不随 READ/WRITE 目录增长。
const legacyRead = [
  'list_projects',
  'get_project',
  'list_open_tasks',
  'get_task',
  'list_knowledge_bases',
  'get_knowledge_base',
  'list_documents',
  'get_document',
]
const legacyWrite = [
  'create_project',
  'update_project',
  'create_task',
  'update_task',
  'update_subtask_status',
  'create_knowledge_base',
  'update_knowledge_base',
  'create_folder',
  'rename_folder',
  'move_knowledge_node',
  'create_document',
  'update_document',
]

export function grantedPermissions(token: WorkspaceMcpToken, capabilities: WorkspaceCapability[]) {
  if (token.permissionMode === 'granular') return token.permissions ?? []
  return capabilities
    .filter(
      (capability) =>
        legacyRead.includes(capability.name) ||
        (token.canWrite && legacyWrite.includes(capability.name)) ||
        (token.canPublishHostedPage && capability.name === 'publish_html'),
    )
    .map((capability) => capability.name)
}

const actionAliases: Record<string, string> = {
  create_note: '发小记 写小记 记录小记',
  list_notes: '查小记 找小记',
  list_tasks: '查任务 找任务',
  create_task: '建任务 新任务',
  record_daily_note: '记录进展 每日进展',
  list_drawings: '查画板 画板列表 草图',
  get_drawing: '读画板 获取画板 草图',
  create_drawing: '建画板 新建画板 创建草图',
  update_drawing: '更新画板 保存画板 修改草图',
  share_drawing: '分享画板 公开画板',
}

export function matchesCapability(capability: WorkspaceCapability, query: string) {
  const text = [
    capability.title,
    capability.description,
    capability.name,
    capability.cli,
    capability.mcp,
    actionAliases[capability.name] ?? '',
  ]
    .join(' ')
    .toLowerCase()
  return query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word))
}

export function connectionState(token: WorkspaceMcpToken) {
  if (
    token.lastVerificationFailedAt &&
    (!token.lastVerifiedAt || token.lastVerificationFailedAt > token.lastVerifiedAt)
  )
    return '验证失败'
  return token.lastVerifiedAt ? '已验证' : '尚未验证'
}

export const grantPresets = [
  { id: 'memories', title: '仅 Agent 记忆', description: '读取本人的已确认记忆、提交待确认候选。' },
  { id: 'read', title: '只选读取', description: '查询当前可访问内容。' },
  { id: 'notes', title: '记录小记', description: '查询、创建小记与维护标签。' },
  { id: 'projects', title: '维护项目', description: '管理项目、任务与子任务。' },
  { id: 'drawings', title: 'WAO 画板', description: '查看、创建、更新和按需分享 Excalidraw 画板。' },
  { id: 'daily', title: '日常完整', description: '当前全部工作区操作，包含写入；不含 HTML 发布与画板公开分享。' },
  { id: 'devops', title: '仅星狮授权', description: '保存和复用本机的星狮 DevOps 设备授权。' },
  { id: 'mysql', title: '仅 MySQL 授权', description: '保存和复用本机的只读 MySQL 设备授权。' },
  { id: 'applet', title: '仅小程序 Auth 授权', description: '保存和复用本机已授权的小程序会话。' },
] as const

export const deviceGrantTypes = ['devops', 'mysql', 'applet']

export function presetPermissions(id: string, capabilities: WorkspaceCapability[]) {
  return capabilities
    .filter((capability) => {
      if (id === 'memories') return capability.group === 'memories'
      if (id === 'drawings') return capability.group === 'drawings'
      if (deviceGrantTypes.includes(id)) return capability.name === `vault_${id}`
      if (
        ['publish_html', 'report_agy_quota', 'share_drawing'].includes(capability.name) ||
        ['pets', 'vault', 'memories'].includes(capability.group)
      )
        return false
      if (id === 'read') return capability.readOnly
      if (id === 'notes')
        return [
          'list_notes',
          'list_note_tags',
          'get_document',
          'create_note',
          'update_note_tags',
        ].includes(capability.name)
      if (id === 'projects')
        return (
          ['projects', 'tasks'].includes(capability.group) &&
          ![
            'get_todo_day',
            'list_todo_days',
            'get_daily_operation',
            'schedule_task',
            'record_daily_note',
          ].includes(capability.name)
        )
      return id === 'daily'
    })
    .map((capability) => capability.name)
}
