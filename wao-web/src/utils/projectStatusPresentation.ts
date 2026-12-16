import type { TaskStatus, Priority } from '@/types'
export const PROJECT_STATUS_COLORS: Record<TaskStatus, string> = {
  已放弃: 'var(--wao-text-3)',
  待办: '#338fe5', 收集中: '#d172a8', 进行中: '#f08c00', 'AI 进行中': '#8a5cd6', 待验证: '#d9a13b', 已完成: '#3fb96f',
}
export const TASK_MENU_STATUSES = [
  { status: '待办', label: '未开始', icon: 'ri-checkbox-blank-circle-line' },
  { status: '收集中', label: '收集', icon: 'ri-inbox-archive-line' },
  { status: '进行中', label: '进行中', icon: 'ri-progress-4-line' },
  { status: '待验证', label: '待验证', icon: 'ri-search-eye-line' },
] as const

export const projectStatusLabel = (status: TaskStatus) => status === '待办' ? '未开始' : status

export const PROJECT_PRIORITY_COLORS: Record<Priority, string> = { P0: '#e5484d', P1: '#f08c00', P2: '#338fe5', P3: '#9aa0ab' }
export const PROJECT_PRIORITY_LABELS: Record<Priority, string> = { P0: '最高优先级', P1: '高优先级', P2: '中优先级', P3: '低优先级' }
