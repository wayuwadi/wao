import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { useDataStore } from '@/stores/data'
import { subtaskState } from '@/utils/subtaskTree'
import type { SubtaskState, TaskStatus } from '@/types'
import { fetchTaskTime } from '@/api/taskTime'
import { toast } from '@/composables/toast'

/** 撤回条默认停留时长；悬停或键盘聚焦时暂停。 */
export const UNDO_BAR_MS = 7000
/** 批量操作 / 一键顺延撤回条停留时长（4 秒）。 */
export const BATCH_UNDO_BAR_MS = 4000

/** 完成任务时连带变成已完成的子任务（仅记录本次操作前未完成的）。 */
export interface UndoCascade { subId: string; state: SubtaskState }

export interface UndoBatchItem {
  taskId: string
  subId?: string
  title: string
  prevStatus?: TaskStatus
  prevState?: SubtaskState
  prevDue?: string
  afterDue?: string
  expectedVersion?: string
  cascaded?: UndoCascade[]
}

export type UndoBatchAction = 'complete' | 'reschedule'

export interface UndoEntry {
  key: number
  kind: 'task' | 'sub' | 'batch'
  taskId: string
  subId?: string
  title: string
  /** 任务：完成前的状态（待办 / 进行中 …）。 */
  prevStatus?: TaskStatus
  /** 子任务：完成前的状态。 */
  prevState?: SubtaskState
  cascaded: UndoCascade[]
  /** 批量撤回类型与快照。 */
  batchAction?: UndoBatchAction
  batchItems?: UndoBatchItem[]
  durationMs?: number
}

export type UndoRecord = Omit<UndoEntry, 'key' | 'cascaded' | 'batchAction' | 'batchItems' | 'durationMs'> & {
  kind: 'task' | 'sub'
  cascaded?: UndoCascade[]
}

export interface UndoBatchRecord {
  batchAction: UndoBatchAction
  title: string
  items: UndoBatchItem[]
  durationMs?: number
}

/**
 * TODO 完成动作的会话内撤回栈（LIFO）。
 *
 * <p>由 data store 的公共完成入口（patchTask / setSubState / toggleStep）写入，所以四象限、列表、
 * 今日回顾、子任务和任务详情都走同一条路径。栈项随撤回条一起收起：条消失即清空，
 * 因此 ⌘Z / Ctrl+Z 只会撤回用户眼前能看到的那条。
 */
export const useTodoUndoStore = defineStore('todoUndo', () => {
  const entries = ref<UndoEntry[]>([])
  const busy = ref(false)
  let seq = 0
  let muted = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let remaining = UNDO_BAR_MS
  let startedAt = 0
  const pauses = new Set<string>()

  const top = computed(() => entries.value[entries.value.length - 1] ?? null)

  function setMuted(value: boolean) { muted = value }

  function stopTimer() { if (timer !== undefined) { clearTimeout(timer); timer = undefined } }
  function arm(ms = UNDO_BAR_MS) {
    stopTimer()
    remaining = ms
    if (!entries.value.length || pauses.size) return
    startedAt = Date.now()
    timer = setTimeout(clear, remaining)
  }
  /** 悬停 / 聚焦在撤回条上时暂停倒计时，移出后按剩余时间恢复。 */
  function pause(reason: 'pointer' | 'focus', paused: boolean) {
    if (paused) {
      if (!pauses.size && timer !== undefined) {
        stopTimer()
        remaining = Math.max(1, remaining - (Date.now() - startedAt))
      }
      pauses.add(reason)
      return
    }
    pauses.delete(reason)
    if (!pauses.size && entries.value.length && timer === undefined) {
      startedAt = Date.now()
      timer = setTimeout(clear, remaining)
    }
  }
  function clear() { stopTimer(); pauses.clear(); entries.value = []; remaining = UNDO_BAR_MS }
  function dismiss() { clear() }

  /** 记录一次「刚刚完成」；同一目标只保留最新一条。 */
  function record(item: UndoRecord) {
    if (muted) return
    entries.value = entries.value.filter(entry => !(entry.taskId === item.taskId && entry.subId === item.subId && entry.kind === item.kind))
    entries.value.push({ ...item, cascaded: item.cascaded ?? [], key: ++seq, durationMs: UNDO_BAR_MS })
    arm(UNDO_BAR_MS)
  }

  /** 记录一次批量完成或批量改期/顺延，默认 4 秒可一键撤回。 */
  function recordBatch(item: UndoBatchRecord) {
    if (!item.items.length) return
    const durationMs = item.durationMs ?? BATCH_UNDO_BAR_MS
    entries.value.push({
      key: ++seq,
      kind: 'batch',
      taskId: '',
      title: item.title,
      cascaded: [],
      batchAction: item.batchAction,
      batchItems: item.items,
      durationMs,
    })
    arm(durationMs)
  }

  function fail(entry: UndoEntry, message: string) {
    entries.value = entries.value.filter(item => item.key !== entry.key)
    toast(message, 'ri-error-warning-line')
  }

  /** 撤回最近一次完成；与点击「撤回」按钮和快捷键共用。返回是否真的撤回成功。 */
  async function undo(): Promise<boolean> {
    const entry = top.value
    if (!entry || busy.value) return false
    busy.value = true
    stopTimer()
    const data = useDataStore()
    try {
      if (entry.kind === 'batch') {
        const items = entry.batchItems ?? []
        if (!items.length) {
          entries.value = entries.value.filter(item => item.key !== entry.key)
          return false
        }
        const affectedTaskIds = new Set<string>()
        let restored = 0
        let skippedRecurring = 0
        const prevMuted = muted
        muted = true
        try {
          if (entry.batchAction === 'reschedule') {
            for (const item of items) {
              const task = data.taskById(item.taskId)
              const sub = item.subId ? data.subById(item.taskId, item.subId) : undefined
              if (!task || (item.subId && !sub)) continue
              const currentDue = item.subId ? sub?.due || '' : task.due || ''
              const versionChanged =
                item.expectedVersion !== undefined && task.editVersion !== item.expectedVersion
              const dueChanged = item.afterDue !== undefined && currentDue !== item.afterDue
              if (
                versionChanged ||
                dueChanged ||
                (data.apiLive && ['saving', 'error'].includes(data.taskSaveState(item.taskId)))
              ) {
                fail(entry, '任务已有后续修改，请在详情中调整日期')
                return false
              }
            }
            for (const item of items) {
              const task = data.taskById(item.taskId)
              if (!task) continue
              if (item.subId) {
                const sub = data.subById(item.taskId, item.subId)
                if (!sub) continue
                data.updateSub(item.taskId, item.subId, { due: item.prevDue ?? '' })
              } else {
                data.patchTask(item.taskId, { due: item.prevDue ?? '' }, '撤回了批量改期')
              }
              affectedTaskIds.add(item.taskId)
              restored++
            }
          } else {
            for (const item of items) {
              const task = data.taskById(item.taskId)
              if (!task) continue
              if (item.subId) {
                const sub = data.subById(item.taskId, item.subId)
                if (!sub || subtaskState(sub) !== '已完成') continue
                data.setSubState(item.taskId, item.subId, item.prevState ?? '未开始')
                affectedTaskIds.add(item.taskId)
                restored++
              } else {
                if (task.status !== '已完成') continue
                if (data.apiLive) {
                  try {
                    const time = await fetchTaskTime(item.taskId)
                    if (time.nextTaskId) { skippedRecurring++; continue }
                  } catch {
                    skippedRecurring++
                    continue
                  }
                }
                data.patchTask(item.taskId, { status: item.prevStatus || '待办' }, '撤回了批量完成')
                for (const child of item.cascaded ?? []) data.setSubState(item.taskId, child.subId, child.state)
                affectedTaskIds.add(item.taskId)
                restored++
              }
            }
          }
        } finally {
          muted = prevMuted
        }
        if (!restored) {
          fail(entry, skippedRecurring ? '重复任务已生成下一次，无法撤回' : '没有可撤回的任务状态')
          return false
        }
        let failedSaves = 0
        if (data.apiLive) {
          for (const taskId of affectedTaskIds) {
            await data.flushTask(taskId)
            if (data.taskSaveState(taskId) !== 'saved') failedSaves++
          }
        }
        entries.value = entries.value.filter(item => item.key !== entry.key)
        if (failedSaves) {
          toast(`部分任务撤回保存失败（${failedSaves} 项），后台将继续重试`, 'ri-error-warning-line')
          return false
        }
        toast(
          entry.batchAction === 'reschedule'
            ? `已撤回改期，恢复 ${restored} 项原截止日期`
            : `已撤回批量完成，恢复 ${restored} 项任务`,
          'ri-arrow-go-back-line',
        )
        return true
      }
      const task = data.taskById(entry.taskId)
      if (!task) { fail(entry, `无法撤回「${entry.title}」：任务已被删除`); return false }
      if (entry.kind === 'sub') {
        const sub = data.subById(entry.taskId, entry.subId!)
        if (!sub) { fail(entry, `无法撤回「${entry.title}」：子任务已被删除`); return false }
        if (subtaskState(sub) !== '已完成') {
          entries.value = entries.value.filter(item => item.key !== entry.key)
          toast(`「${entry.title}」已不是完成状态，无需撤回`, 'ri-information-line')
          return false
        }
      } else if (task.status !== '已完成') {
        entries.value = entries.value.filter(item => item.key !== entry.key)
        toast(`「${entry.title}」已不是完成状态，无需撤回`, 'ri-information-line')
        return false
      }
      // 周期任务完成后服务端会生成下一次；撤回会留下重复任务，因此安全地拒绝。
      if (entry.kind === 'task' && data.apiLive) {
        let nextTaskId: string | null
        try { nextTaskId = (await fetchTaskTime(entry.taskId)).nextTaskId }
        catch { fail(entry, `无法确认「${entry.title}」是否为重复任务，已取消撤回，任务保持已完成`); return false }
        if (nextTaskId) { fail(entry, `「${entry.title}」是重复任务，已生成下一次，无法撤回；请在下一次任务上调整`); return false }
      }
      if (entry.kind === 'sub') data.setSubState(entry.taskId, entry.subId!, entry.prevState ?? '未开始')
      else {
        data.patchTask(entry.taskId, { status: entry.prevStatus || '待办' }, '撤回了完成')
        for (const child of entry.cascaded) data.setSubState(entry.taskId, child.subId, child.state)
      }
      if (data.apiLive) {
        await data.flushTask(entry.taskId)
        if (data.taskSaveState(entry.taskId) !== 'saved') {
          fail(entry, `撤回「${entry.title}」保存失败，后台将继续重试，请稍后核对状态`)
          return false
        }
      }
      entries.value = entries.value.filter(item => item.key !== entry.key)
      toast(`已撤回「${entry.title}」`, 'ri-arrow-go-back-line')
      return true
    } catch (error) {
      fail(entry, error instanceof Error && error.message ? `撤回失败：${error.message}` : `撤回「${entry.title}」失败，请重试`)
      return false
    } finally {
      busy.value = false
      // 还有更早的记录时，平滑展示上一条并重新计时。
      if (entries.value.length) arm(top.value?.durationMs ?? UNDO_BAR_MS)
      else clear()
    }
  }

  return { entries, top, busy, record, recordBatch, setMuted, undo, dismiss, pause, clear }
})
