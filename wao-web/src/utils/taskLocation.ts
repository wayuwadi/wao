import type { LocationQuery } from 'vue-router'

/** 任务链接只定位一次。没有任务时保留其他页面同名的参数。 */
export function withoutTaskLocation(query: LocationQuery) {
  if (!query.task) return query
  const next = { ...query }
  delete next.task
  delete next.sub
  delete next.comment
  delete next.run
  return next
}
