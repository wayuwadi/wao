import { ref, type ComputedRef } from 'vue'
import type { TaskNlSubmitPayload } from '@/api/taskNl'

export interface LocalCommand {
  payload: TaskNlSubmitPayload
  error: string
  accepted: boolean
}

// 每个请求单独存储，防止前一条回执删除随后输入的新草稿。重试沿用服务端幂等键。
export function taskNlOutbox(identity: ComputedRef<string>) {
  const entries = ref<Record<string, LocalCommand>>({})
  const prefix = () => 'wao-task-nl-outbox:' + identity.value + ':'

  function save(command: LocalCommand) {
    const id = 'tnl' + command.payload.requestId
    localStorage.setItem(prefix() + id, JSON.stringify(command))
    entries.value[id] = command
    return id
  }

  function remove(id: string) {
    localStorage.removeItem(prefix() + id)
    delete entries.value[id]
  }

  function restore() {
    const scope = prefix()
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(scope)) continue
      try {
        const item: LocalCommand = JSON.parse(localStorage.getItem(key)!)
        const id = key.slice(scope.length)
        if (!/^tnl[a-f0-9]{32}$/.test(id) || id !== 'tnl' + item.payload.requestId ||
            typeof item.payload.instruction !== 'string') continue
        if (!item.accepted && !item.error) item.error = '上次发送未确认，请核对后重试'
        entries.value[id] = item
      } catch { /* 单条损坏不影响其余指令 */ }
    }
  }
  return { entries, save, remove, restore }
}
