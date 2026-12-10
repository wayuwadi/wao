import { computed, nextTick, ref, type Ref } from 'vue'
import { useDataStore } from '@/stores/data'
import { useSessionStore } from '@/stores/session'

export function useCommentMentions(draft: Ref<string>, taskId: () => string) {
  const data = useDataStore()
  const session = useSessionStore()
  const compose = ref<HTMLTextAreaElement>()
  const mentionStart = ref(-1)
  const mentionEnd = ref(-1)
  const mentionQuery = ref('')
  const mentionPeople = computed(() => {
    if (mentionStart.value < 0) return []
    const task = data.taskById(taskId())
    const project = data.projects.find(p => p.id === task?.project)
    const ids = new Set(project ? [project.owner, ...project.members] : [session.userId])
    return session.members.filter(m => m.id !== session.userId && ids.has(m.id) && m.name.toLowerCase().includes(mentionQuery.value)).slice(0, 12)
  })
  function findMention() {
    const end = compose.value?.selectionStart ?? draft.value.length
    const match = draft.value.slice(0, end).match(/(?<![A-Za-z0-9_.+@-])@([^\s@]*)$/u)
    mentionStart.value = match ? end - match[0].length : -1
    mentionEnd.value = end
    mentionQuery.value = match?.[1]?.toLowerCase() ?? ''
  }
  async function chooseMention(name: string) {
    const start = mentionStart.value
    if (start < 0) return
    const value = '@' + name + ' '
    draft.value = draft.value.slice(0,start) + value + draft.value.slice(mentionEnd.value)
    mentionStart.value = -1
    await nextTick()
    compose.value?.focus()
    compose.value?.setSelectionRange(start + value.length, start + value.length)
  }
  function dismissMention() { mentionStart.value = -1 }
  return { compose, mentionPeople, chooseMention, findMention, dismissMention }
}
