import type { TaskStatus, SubtaskState, Priority } from '@/types'
export const PROJECT_STATUS_COLORS: Record<TaskStatus, string> = {
  已放弃: 'var(--wao-text-3)',
  待办: '#338fe5', 收集中: '#d172a8', 进行中: '#f08c00', 'AI 进行中': '#8a5cd6', 待验证: '#d9a13b', 已完成: '#3fb96f',
}
// 仅归并界面上的历史状态，不在读取、过滤或拖动同列任务时改写记录。
export function taskProgressStatus(status: TaskStatus | SubtaskState) {
  if (status === '收集中' || status === '未开始') return '待办'
  return status === 'AI 进行中' ? '进行中' : status
}

export const TASK_PROGRESS = {
  待办: { label: '未开始', icon: 'ri-checkbox-blank-circle-line' },
  进行中: { label: '进行中', icon: 'ri-progress-4-line' },
  待验证: { label: '待验证', icon: 'ri-progress-6-line' },
  已完成: { label: '已完成', icon: 'ri-checkbox-circle-fill' },
  已放弃: { label: '已放弃', icon: 'ri-close-circle-line' },
} as const
export const TASK_MENU_STATUSES = (['待办', '进行中', '待验证'] as const)
  .map(status => ({ status, ...TASK_PROGRESS[status] }))
export const projectStatusLabel = (status: TaskStatus) => TASK_PROGRESS[taskProgressStatus(status)].label

export const PROJECT_PRIORITY_COLORS: Record<Priority, string> = { P0: '#e5484d', P1: '#f08c00', P2: '#338fe5', P3: '#9aa0ab' }
export const PROJECT_PRIORITY_LABELS: Record<Priority, string> = { P0: '最高优先级', P1: '高优先级', P2: '中优先级', P3: '低优先级' }
