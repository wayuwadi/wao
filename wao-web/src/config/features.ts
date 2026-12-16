import { TASK_MENU_STATUSES } from '@/utils/projectStatusPresentation'
import type { TaskStatus } from '@/types'

/** 项目和任务的 AI Run 已永久下线；历史状态继续可读，不提供新的执行入口。 */
export const AI_RUN_ENABLED = false

// 主任务和子事项使用相同的进度选项，完成在快捷菜单中有独立入口。
export const SELECTABLE_TASK_STATUSES: readonly TaskStatus[] = [...TASK_MENU_STATUSES.map(item => item.status), '已完成']
