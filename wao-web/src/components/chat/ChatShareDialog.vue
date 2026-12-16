<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import { contacts, createRoom, inbox, send } from '@/api/conversations'
import { useSessionStore } from '@/stores/session'
import { loadChatSnapshot, type ChatSnapshot, type ShareSource } from '@/utils/chatSnapshot'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'

const props = defineProps<{ source: ShareSource; roomTitle?: string }>()
const emit = defineEmits<{ close: []; confirm: [value: ChatSnapshot | 'link'] }>()
const session = useSessionStore()
const router = useRouter()
const owner = session.currentUser.id
const account = session.account?.accountId
type Target = { room?: string; member?: string; name: string; kind: string; detail: string }
const targets = ref<Target[]>([])
const selected = ref<Target>()
const snapshot = shallowRef<ChatSnapshot>()
const previewUrl = ref('')
watch(snapshot, (copy, _, onCleanup) => {
  if (copy?.kind !== 'drawing') return
  const url = URL.createObjectURL(copy.file)
  previewUrl.value = url
  onCleanup(() => URL.revokeObjectURL(url))
})
const query = ref('')
const loading = ref(false)
const sending = ref(false)
const error = ref('')
const sent = ref<{ room: string; seq: number }>()
const attempted = ref(false)
const nonce = crypto.randomUUID()
let active = true
const visible = computed(() => {
  const term = query.value.trim().toLowerCase()
  return targets.value.filter(t => (t.name + ' ' + t.detail).toLowerCase().includes(term))
})
watch(visible, list => {
  if (!attempted.value && selected.value && !list.includes(selected.value)) selected.value = undefined
})
watch(() => [session.currentUser.id, session.account?.accountId], () => {
  if (owner !== session.currentUser.id || account !== session.account?.accountId) {
    active = false
    emit('close')
  }
}, { flush: 'sync' })
onBeforeUnmount(() => { active = false })

async function load() {
  loading.value = true
  error.value = ''
  try {
    const value = await loadChatSnapshot(props.source, owner)
    if (!active) return
    snapshot.value = value
    if (props.roomTitle !== undefined) return
    const [{ rooms, people }, members] = await Promise.all([inbox(), contacts()])
    if (!active) return
    const direct = new Set<string>()
    const choices: Target[] = []
    for (const room of rooms) {
      const participants = people.filter(p => p.roomId === room.id && p.memberId !== owner)
      if (room.direct) {
        const other = participants[0]
        if (!other) continue
        direct.add(other.memberId)
        choices.push({ room: room.id, name: other.name, kind: '私聊', detail: '' })
      } else {
        choices.push({ room: room.id, name: room.title, kind: '群聊', detail: participants.map(p => p.name).join('、') })
      }
    }
    for (const member of members) {
      if (member.id !== owner && !direct.has(member.id)) {
        choices.push({ member: member.id, name: member.name, kind: '新私聊', detail: '' })
      }
    }
    targets.value = choices
  } catch (cause) {
    snapshot.value = undefined
    error.value = cause instanceof Error ? cause.message : '无法读取已保存的内容或会话，请检查网络和访问权限'
  } finally {
    loading.value = false
  }
}
onMounted(load)

async function share() {
  const target = selected.value
  const copy = snapshot.value
  if (!active || sending.value || sent.value || !target || !copy) return
  sending.value = true
  error.value = ''
  attempted.value = true
  try {
    const room = target.room ?? await createRoom([target.member!], '', nonce)
    if (!active) return
    target.room = room
    const seq = await send(room, { nonce, body: copy.body }, copy.file)
    if (active) sent.value = { room, seq }
  } catch {
    error.value = '未能确认发送结果。可重试同一条消息，或到聊天中核对。'
  } finally {
    sending.value = false
  }
}
async function locate() {
  if (!sent.value) return
  const { room, seq } = sent.value
  const failure = await router.push({ path: '/communication', query: { room, message: String(seq) } })
  if (!failure) emit('close')
}
</script>

<template>
  <SettingsDialogShell title="分享到聊天" icon="ri-chat-forward-line" width="540px"
    height="min(600px, calc(100dvh - 48px))" :close-disabled="sending" @close="emit('close')">
    <div class="note-chat">
      <p v-if="loading" role="status">正在读取已保存的内容…</p>
      <template v-else-if="sent">
        <p role="status"><i class="ri-checkbox-circle-line" /> 已发送到{{ selected?.kind }}「{{ selected?.name }}」</p>
        <strong>{{ snapshot?.title }}</strong>
      </template>
      <template v-else-if="snapshot">
        <template v-if="snapshot.kind === 'drawing'">
          <strong>{{ snapshot.title }}</strong>
          <img class="drawing-preview" :src="previewUrl" :alt="snapshot.title">
          <p>发送已保存画布的 PNG 图片。会话成员可以查看和下载图片，无法通过图片访问原画布。</p>
        </template>
        <template v-else>
          <details :open="roomTitle !== undefined">
            <summary><i :class="snapshot.kind === 'task' ? 'ri-checkbox-circle-line' : snapshot.kind === 'document' ? 'ri-file-text-line' : 'ri-sticky-note-line'" /> {{ snapshot.title }} · 预览正文</summary>
            <p class="snapshot">{{ snapshot.text }}</p>
          </details>
          <p><template v-if="roomTitle !== undefined">发送到「{{ roomTitle }}」。</template>会话成员可直接阅读和下载这份文字副本。副本不含草稿、图片和附件，也不会同步后续修改。</p>
        </template>
        <template v-if="!attempted && roomTitle === undefined">
          <input v-model="query" type="search" placeholder="搜索联系人或群聊" aria-label="搜索联系人或群聊">
          <div class="targets" role="group" aria-label="选择一个会话">
            <button v-for="t in visible" :key="t.room || 'member-' + t.member" type="button" :aria-pressed="selected === t"
              @click="selected = t">
              <i :class="t.kind === '群聊' ? 'ri-group-line' : 'ri-user-line'" aria-hidden="true" />
              <span><span class="name" :title="t.name">{{ t.name }}</span><small v-if="t.detail">{{ t.detail }}</small></span>
              <small>{{ t.kind }}</small>
              <i v-if="selected === t" class="ri-check-line" aria-hidden="true" />
            </button>
            <p v-if="!visible.length">{{ targets.length ? '没有匹配的联系人或群聊' : '暂无可分享的会话或联系人' }}</p>
          </div>
        </template>
      </template>
      <p v-if="error" role="alert">{{ error }}</p>
    </div>
    <template #footer>
      <div class="actions">
        <span v-if="selected && !sent" class="recipient" :title="selected.name">{{ selected.kind }} · {{ selected.name }}</span>
        <WaoButton :disabled="sending" @click="emit('close')">{{ sent ? '完成' : '关闭' }}</WaoButton>
        <template v-if="roomTitle !== undefined">
          <WaoButton @click="emit('confirm', 'link')">只发链接</WaoButton>
          <WaoButton v-if="snapshot" variant="primary" @click="emit('confirm', snapshot)">发送副本</WaoButton>
          <WaoButton v-else-if="error" @click="load">重新加载</WaoButton>
        </template>
        <WaoButton v-else-if="sent" variant="primary" @click="locate">定位到消息</WaoButton>
        <WaoButton v-else-if="snapshot" variant="primary" :disabled="!selected" :loading="sending" @click="share">
          {{ sending ? '发送中' : attempted ? '重试发送' : '发送' }}
        </WaoButton>
        <WaoButton v-else-if="error" @click="load">重新加载</WaoButton>
      </div>
    </template>
  </SettingsDialogShell>
</template>

<style scoped>
.note-chat, .targets { display: grid; gap: var(--wao-space-2); min-width: 0; }
.note-chat { padding: var(--wao-space-3); color: var(--wao-text); overflow-wrap: anywhere; }
p { margin: 0; line-height: 1.65; color: var(--wao-text-2); }
p[role=alert] { color: var(--wao-danger-strong); }
summary { cursor: pointer; font-weight: 600; }
.drawing-preview { width:100%; max-height:min(22dvh, 168px); object-fit:contain; }
.snapshot { white-space: pre-wrap; max-height: 30vh; overflow: auto; }
input, details, .targets button { font: inherit; color: inherit; min-height: var(--wao-control-height); background: var(--wao-bg-card); border: 1px solid var(--wao-line-control); border-radius: var(--wao-radius-control); padding: var(--wao-space-2); min-width: 0; }
.targets button { display: flex; align-items: center; text-align: start; gap: var(--wao-space-2); border-color: transparent; cursor: pointer; }
.targets button:hover, .targets button[aria-pressed=true] { border-color: var(--wao-primary); }
.targets button[aria-pressed=true] { background: var(--wao-primary-soft); }
.targets button[aria-pressed=true], summary i { color: var(--wao-primary-text); }
.targets span { flex: 1; min-width: 0; }
.name { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
small { display: block; font-size: var(--wao-font-body); color: var(--wao-text-3); }
small, .recipient { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.recipient { min-width: 0; flex: 1; }
.actions { display: flex; align-items: center; justify-content: flex-end; gap: var(--wao-space-2); width: 100%; min-width: 0; }
:focus-visible { outline: 2px solid var(--wao-primary); outline-offset: 2px; }
</style>
