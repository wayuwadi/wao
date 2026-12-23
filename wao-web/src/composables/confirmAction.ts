import { shallowRef, watch } from 'vue'
import { useSessionStore } from '@/stores/session'

export interface ConfirmAction {
  title: string
  description: string
  confirmLabel?: string
  danger?: boolean
  confirmVariant?: 'primary' | 'danger' | 'success'
  minimal?: boolean
  run: () => void | Promise<void>
}

/** 确认前不执行操作；切换账号即丢弃原账号的确认请求。 */
export function useConfirmAction() {
  const session = useSessionStore()
  const confirmation = shallowRef<ConfirmAction | null>(null)
  watch(() => [session.account?.accountId, session.userId], () => { confirmation.value = null }, { flush: 'sync' })
  function confirmAction(action: ConfirmAction) {
    if (!confirmation.value) confirmation.value = action
  }
  function dismissConfirmation() { confirmation.value = null }
  return { confirmation, confirmAction, dismissConfirmation }
}

export interface ConfirmRequest {
  title?: string
  description: string
  confirmLabel?: string
  /** 默认按破坏性操作处理；离开/放弃草稿类确认传 false 使用主按钮样式。 */
  danger?: boolean
  confirmVariant?: ConfirmAction['confirmVariant']
  minimal?: boolean
}

interface PendingConfirm {
  action: ConfirmAction
  settle: (confirmed: boolean) => void
}

/** 全站共用的承诺式确认：ConfirmActionHost 渲染 ConfirmActionDialog，替代浏览器原生 confirm。 */
const queue = shallowRef<PendingConfirm[]>([])
export const activeConfirm = shallowRef<PendingConfirm | null>(null)

function pump() {
  if (activeConfirm.value || !queue.value.length) return
  const [next, ...rest] = queue.value
  queue.value = rest
  activeConfirm.value = next!
}

export function confirmDialog(request: ConfirmRequest): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let settled = false
    const settle = (confirmed: boolean) => {
      if (settled) return
      settled = true
      resolve(confirmed)
    }
    const action: ConfirmAction = {
      title: request.title ?? '请确认',
      description: request.description,
      confirmLabel: request.confirmLabel,
      danger: request.danger,
      confirmVariant: request.confirmVariant,
      minimal: request.minimal ?? request.danger === false,
      run: () => settle(true),
    }
    queue.value = [...queue.value, { action, settle }]
    pump()
  })
}

/** 放弃未保存修改 / 离开页面类确认：主按钮样式，不按破坏性操作渲染。 */
export function confirmDiscard(description: string, confirmLabel = '放弃并离开'): Promise<boolean> {
  return confirmDialog({ title: '放弃未保存的修改？', description, confirmLabel, danger: false })
}

/** 宿主关闭对话框（取消、遮罩、Esc、切换账号）时调用；未确认即视为取消。 */
export function finishConfirm() {
  const current = activeConfirm.value
  activeConfirm.value = null
  current?.settle(false)
  pump()
}

/** 切换账号时丢弃全部待确认请求，避免把旧账号的操作授权带到新账号。 */
export function cancelAllConfirms() {
  const pending = [activeConfirm.value, ...queue.value]
  activeConfirm.value = null
  queue.value = []
  for (const item of pending) item?.settle(false)
}