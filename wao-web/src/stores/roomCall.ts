import { defineStore } from 'pinia'
import { ref, shallowRef, watch } from 'vue'
import type { Participant } from '@/api/conversations'
import { useSessionStore } from './session'

export interface ActiveCall {
  id: string
  title: string
  video: boolean
  people: Participant[]
}

// The call belongs to this signed-in window, not the currently selected thread.
export const useRoomCall = defineStore('room-call', () => {
  const session = useSessionStore()
  const active = shallowRef<ActiveCall>()
  const mini = ref(false)
  function open(call: ActiveCall) {
    if (!session.readOwner) return
    if (!active.value) active.value = call
    mini.value = false
  }
  function close() {
    active.value = undefined
    mini.value = false
  }
  watch(() => session.readOwner, close, { flush: 'sync' })
  return { active, mini, open, close }
})
