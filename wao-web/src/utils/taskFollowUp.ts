import type { Task } from '@/types'
import { parseTimestamp } from '@/utils/time'

const dayMs = 86_400_000
const shanghaiOffset = 8 * 3_600_000

function tracksFollowUp(task: Task) {
  return task.workItemType !== 'note' && task.status !== '已完成' && task.status !== '已放弃'
}

// Historical business timestamps without an offset use Shanghai local time.
function businessTime(value?: string | null) {
  if (!value) return undefined
  const local = /^\d{4}-\d{2}-\d{2}$/.test(value) ? value + 'T00:00:00' : value
  return parseTimestamp(/Z$|[+-]\d{2}:?\d{2}$/i.test(local) ? local : local + '+08:00')?.getTime()
}

function latestCommentTime(task: Task) {
  let latest: number | undefined
  for (const comment of task.comments ?? []) {
    const time = businessTime(comment.time)
    if (time !== undefined && (latest === undefined || time > latest)) latest = time
  }
  return latest
}

export function taskFollowUpLabel(task: Task, today: string) {
  if (!tracksFollowUp(task) || !task.comments?.length) return ''
  const start = Date.parse(today + 'T00:00:00Z') - shanghaiOffset
  const hasCommentToday = task.comments.some(comment => {
    const time = businessTime(comment.time)
    return time !== undefined && time >= start && time < start + dayMs
  })
  return hasCommentToday ? '今天有评论' : '有评论'
}

export function sortByOldestFollowUp(tasks: Task[]) {
  // A task starts waiting for its first follow-up when it is created.
  const key = (task: Task) => {
    if (!tracksFollowUp(task)) return { group: 2, time: 0 }
    const time = task.comments?.length ? latestCommentTime(task) : businessTime(task.createdAt)
    return time === undefined ? { group: 1, time: 0 } : { group: 0, time }
  }
  return tasks.map(task => ({ task, ...key(task) }))
    .sort((a, b) => a.group - b.group || a.time - b.time)
    .map(row => row.task)
}
