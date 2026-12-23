import { onTestFinished } from 'vitest'
import { watch } from 'vue'
import { activeConfirm, cancelAllConfirms, finishConfirm, type ConfirmAction } from '@/composables/confirmAction'

/**
 * 全站确认已从浏览器原生 confirm 迁到 ConfirmActionDialog。测试里按同一队列自动回答，
 * 并记录弹出的请求，以便断言标题、描述与确认次数。
 */
export function autoConfirm(answer: boolean) {
  const requests: ConfirmAction[] = []
  const stop = watch(
    activeConfirm,
    (current) => {
      if (!current) return
      requests.push(current.action)
      queueMicrotask(() => {
        if (answer) void current.action.run()
        finishConfirm()
      })
    },
    { flush: 'sync' },
  )
  const handle = {
    requests,
    get count() {
      return requests.length
    },
    includes(text: string) {
      return requests.some((request) => request.description.includes(text) || request.title.includes(text))
    },
    restore() {
      stop()
      cancelAllConfirms()
    },
  }
  onTestFinished(() => handle.restore())
  return handle
}
