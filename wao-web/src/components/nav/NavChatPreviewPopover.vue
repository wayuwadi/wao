<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import * as im from '@/api/conversations'
import GroupAvatar from '@/components/chat/GroupAvatar.vue'
import ChatAvatarImage from '@/components/chat/ChatAvatarImage.vue'
import { toast } from '@/composables/toast'
import { useConversations } from '@/stores/conversations'
import { useSessionStore } from '@/stores/session'
import { chatImageType } from '@/utils/chatImage'

interface PreviewItem {
  key: string
  author: string
  text: string
}

const props = defineProps<{
  open: boolean
  anchorEl: HTMLElement | null
}>()

const emit = defineEmits<{
  'pointer-enter': []
  'pointer-leave': []
  close: []
  'open-room': [roomId?: string]
  'hold-change': [held: boolean]
}>()

const conversations = useConversations()
const session = useSessionStore()
const popoverRef = ref<HTMLElement | null>(null)
const position = ref({ top: 16, left: 76 })

const drafts = ref<Record<string, string>>({})
const nonces = ref<Record<string, string>>({})
const errors = ref<Record<string, string>>({})
const busyRooms = ref<Record<string, boolean>>({})
const expandedRoomId = ref('')
const inputFocused = ref(false)
const composing = ref(false)
const fetchingRooms = new Set<string>()

const currentScope = () => `${session.account?.accountId ?? ''}:${session.userId ?? ''}`
const reporting = (e: unknown) =>
  e instanceof Error && e.message.trim() ? e.message : '发送失败，请稍后重试'

const unreadRooms = computed(() =>
  (conversations.state.rooms ?? [])
    .filter((room) => !room.muted && ((room.unread ?? 0) > 0 || room.manualUnread))
    .slice()
    .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || '')),
)

const hasActiveDraft = computed(() =>
  Object.values(drafts.value).some((value) => Boolean(value.trim())),
)
const hasBusyRoom = computed(() => Object.values(busyRooms.value).some(Boolean))
const held = computed(
  () => inputFocused.value || composing.value || hasActiveDraft.value || hasBusyRoom.value,
)

watch(held, (value) => emit('hold-change', value), { immediate: true })

function roomPeople(roomId: string) {
  return (conversations.state.people ?? []).filter((person) => person.roomId === roomId)
}

function roomName(room: im.Room) {
  if (room.direct) {
    const peer = roomPeople(room.id).find((person) => person.memberId !== session.userId)
    return peer?.name || room.title || '私聊'
  }
  return room.title || '群聊'
}

function directAvatar(room: im.Room) {
  if (!room.direct) return undefined
  const peer = roomPeople(room.id).find((person) => person.memberId !== session.userId)
  return peer?.avatarVersion
    ? conversations.resolveAvatar(im.avatarUrl(peer.memberId, peer.avatarVersion))
    : undefined
}

function formatMessageText(message: im.Message): string {
  const body = message.body?.trim() || ''
  if (message.fileName) {
    if (chatImageType(message.fileName, message.mediaType)) {
      return body ? `${body} [图片]` : '[图片]'
    }
    return body ? `${body} [文件] ${message.fileName}` : `[文件] ${message.fileName}`
  }
  return body || '新消息'
}

function previewItems(room: im.Room): PreviewItem[] {
  const cached = (conversations.recentPage(room)?.page.messages ?? []).filter(
    (message) => !message.recalled,
  )
  const readSeq = room.readSeq ?? 0
  const unreadMessages =
    (room.unread ?? 0) > 0 ? cached.filter((message) => message.seq > readSeq) : []
  const picked = (unreadMessages.length ? unreadMessages : cached).slice(-3)
  if (picked.length) {
    return picked.map((message) => ({
      key: `${room.id}:${message.seq}`,
      author: room.direct ? '' : message.author || '',
      text: formatMessageText(message),
    }))
  }
  const fallback = conversations.roomPreview(room)?.trim()
  return [{ key: `${room.id}:preview`, author: '', text: fallback || '新消息' }]
}

function ensureExpandedRoom() {
  const rooms = unreadRooms.value
  if (!rooms.length) {
    if (!hasActiveDraft.value) expandedRoomId.value = ''
    return
  }
  const current = expandedRoomId.value
  if (current && (rooms.some((room) => room.id === current) || drafts.value[current]?.trim())) {
    return
  }
  expandedRoomId.value = rooms[0]!.id
}

async function loadUnreadDetails() {
  const scope = currentScope()
  const targets = unreadRooms.value
    .slice(0, 3)
    .filter((room) => !conversations.recentPage(room) && !fetchingRooms.has(room.id))
  if (!targets.length) return
  await Promise.allSettled(
    targets.map(async (room) => {
      fetchingRooms.add(room.id)
      try {
        const page = await im.messages(room.id)
        if (scope === currentScope()) {
          conversations.rememberPage(room, page)
        }
      } catch {
        /* 预览明细拉取失败时保留 inbox 摘要并允许快捷回复 */
      } finally {
        fetchingRooms.delete(room.id)
      }
    }),
  )
}

function updatePosition() {
  if (!props.open || !props.anchorEl) return
  const rect = props.anchorEl.getBoundingClientRect()
  const panelHeight = popoverRef.value?.offsetHeight || 320
  const panelWidth = popoverRef.value?.offsetWidth || 368
  const maxTop = Math.max(12, window.innerHeight - panelHeight - 12)
  const top = Math.min(Math.max(12, rect.top - 8), maxTop)
  const left = Math.min(rect.right + 10, Math.max(12, window.innerWidth - panelWidth - 12))
  position.value = { top: Math.round(top), left: Math.round(left) }
}

function focusReplyInput(roomId: string) {
  void nextTick(() => {
    const input = popoverRef.value?.querySelector<HTMLTextAreaElement>(
      `[data-reply-input="${roomId}"]`,
    )
    input?.focus({ preventScroll: true })
  })
}

function toggleExpand(roomId: string) {
  const next = expandedRoomId.value === roomId ? '' : roomId
  expandedRoomId.value = next
  void nextTick(() => {
    updatePosition()
    if (next) focusReplyInput(next)
  })
}

async function markRoomRead(room: im.Room, fromSeq = 0) {
  const targetSeq = Math.max(fromSeq, room.lastSeq || 0)
  if (targetSeq > (room.readSeq ?? 0)) {
    await im.read(room.id, targetSeq).catch(() => {})
  }
  if (room.manualUnread) {
    await im.organizeRoom(room.id, { unread: false }).catch(() => {})
  }
}

async function sendReply(room: im.Room) {
  const body = (drafts.value[room.id] ?? '').trim()
  if (!body || busyRooms.value[room.id]) return
  const scope = currentScope()
  const nonce = nonces.value[room.id] || (nonces.value[room.id] = crypto.randomUUID())
  busyRooms.value = { ...busyRooms.value, [room.id]: true }
  errors.value = { ...errors.value, [room.id]: '' }
  try {
    const seq = await im.send(room.id, { nonce, body })
    if (scope !== currentScope()) return
    const nextDrafts = { ...drafts.value }
    delete nextDrafts[room.id]
    drafts.value = nextDrafts
    const nextNonces = { ...nonces.value }
    delete nextNonces[room.id]
    nonces.value = nextNonces
    await markRoomRead(room, typeof seq === 'number' ? seq : 0)
    if (scope !== currentScope()) return
    conversations.receiptConfirmed()
    toast(`已回复 ${roomName(room)}`, 'ri-check-line')
    inputFocused.value = false
    const remaining = unreadRooms.value.filter((item) => item.id !== room.id)
    if (!remaining.length) emit('close')
    else if (expandedRoomId.value === room.id) expandedRoomId.value = remaining[0]!.id
  } catch (error) {
    if (scope === currentScope()) {
      errors.value = { ...errors.value, [room.id]: reporting(error) }
    }
  } finally {
    if (scope === currentScope()) {
      busyRooms.value = { ...busyRooms.value, [room.id]: false }
    }
  }
}

async function markRead(room: im.Room) {
  if (busyRooms.value[room.id]) return
  const scope = currentScope()
  busyRooms.value = { ...busyRooms.value, [room.id]: true }
  errors.value = { ...errors.value, [room.id]: '' }
  try {
    if ((room.lastSeq || 0) > (room.readSeq ?? 0)) {
      await im.read(room.id, room.lastSeq)
    }
    if (room.manualUnread) {
      await im.organizeRoom(room.id, { unread: false })
    }
    if (scope !== currentScope()) return
    conversations.receiptConfirmed()
    const remaining = unreadRooms.value.filter((item) => item.id !== room.id)
    if (!remaining.length && !hasActiveDraft.value) emit('close')
  } catch (error) {
    if (scope === currentScope()) {
      errors.value = { ...errors.value, [room.id]: reporting(error) }
    }
  } finally {
    if (scope === currentScope()) {
      busyRooms.value = { ...busyRooms.value, [room.id]: false }
    }
  }
}

function onTextareaKeydown(room: im.Room, event: KeyboardEvent) {
  if (event.key === 'Escape') {
    if (!event.isComposing && !composing.value) {
      event.preventDefault()
      event.stopPropagation()
      emit('close')
    }
    return
  }
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && !composing.value) {
    event.preventDefault()
    void sendReply(room)
  }
}

function onFocusOut(event: FocusEvent) {
  const next = event.relatedTarget as Node | null
  if (next && popoverRef.value?.contains(next)) return
  inputFocused.value = false
  composing.value = false
}

function onDocumentPointerDown(event: PointerEvent) {
  if (!props.open) return
  const target = event.target as Node | null
  if (!target) return
  if (popoverRef.value?.contains(target) || props.anchorEl?.contains(target)) return
  emit('close')
}

function onDocumentKeydown(event: KeyboardEvent) {
  if (props.open && event.key === 'Escape' && !event.isComposing && !composing.value) {
    emit('close')
  }
}

watch(
  () => [props.open, unreadRooms.value.map((room) => room.id).join(',')],
  async ([isOpen]) => {
    if (!isOpen) {
      inputFocused.value = false
      composing.value = false
      return
    }
    ensureExpandedRoom()
    await nextTick()
    updatePosition()
    void loadUnreadDetails()
  },
  { immediate: true },
)

watch(
  () => [session.account?.accountId ?? '', session.userId ?? ''],
  () => {
    drafts.value = {}
    nonces.value = {}
    errors.value = {}
    busyRooms.value = {}
    expandedRoomId.value = ''
    inputFocused.value = false
    composing.value = false
    fetchingRooms.clear()
    emit('close')
  },
)

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      window.addEventListener('resize', updatePosition)
      document.addEventListener('pointerdown', onDocumentPointerDown)
      document.addEventListener('keydown', onDocumentKeydown)
    } else {
      window.removeEventListener('resize', updatePosition)
      document.removeEventListener('pointerdown', onDocumentPointerDown)
      document.removeEventListener('keydown', onDocumentKeydown)
    }
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  window.removeEventListener('resize', updatePosition)
  document.removeEventListener('pointerdown', onDocumentPointerDown)
  document.removeEventListener('keydown', onDocumentKeydown)
})
</script>

<template>
  <Teleport to="body">
    <section
      v-if="open && unreadRooms.length"
      ref="popoverRef"
      class="nav-chat-popover"
      role="dialog"
      aria-label="未读消息预览与快捷回复"
      :style="{ top: `${position.top}px`, left: `${position.left}px` }"
      @mouseenter="emit('pointer-enter')"
      @mouseleave="emit('pointer-leave')"
    >
      <header class="nav-chat-header">
        <div class="nav-chat-heading">
          <span class="nav-chat-title">未读消息</span>
          <span class="nav-chat-total">{{ unreadRooms.length }} 个会话</span>
        </div>
        <button type="button" class="nav-chat-enter-all" @click="emit('open-room')">
          打开消息页 <i class="ri-arrow-right-s-line" aria-hidden="true" />
        </button>
      </header>

      <div class="nav-chat-list">
        <article
          v-for="room in unreadRooms"
          :key="room.id"
          class="nav-chat-room"
          :class="{ expanded: expandedRoomId === room.id }"
        >
          <div class="nav-chat-room-head">
            <GroupAvatar v-if="!room.direct" :room="room" class="nav-chat-avatar" />
            <span v-else class="nav-chat-avatar" aria-hidden="true">
              <ChatAvatarImage :src="directAvatar(room)">{{ roomName(room).slice(0, 1) }}</ChatAvatarImage>
            </span>

            <button
              type="button"
              class="nav-chat-room-trigger"
              :title="`打开 ${roomName(room)}`"
              @click="emit('open-room', room.id)"
            >
              <span class="nav-chat-room-name">{{ roomName(room) }}</span>
              <span class="nav-chat-room-badge">{{
                (room.unread ?? 0) > 99 ? '99+' : room.unread || '未读'
              }}</span>
            </button>

            <div class="nav-chat-room-tools">
              <button
                type="button"
                class="nav-chat-tool"
                :aria-expanded="expandedRoomId === room.id"
                @click="toggleExpand(room.id)"
              >
                {{ expandedRoomId === room.id ? '收起' : '快捷回复' }}
              </button>
              <button
                type="button"
                class="nav-chat-tool"
                :disabled="busyRooms[room.id]"
                @click="markRead(room)"
              >
                标为已读
              </button>
            </div>
          </div>

          <ul class="nav-chat-messages">
            <li v-for="item in previewItems(room)" :key="item.key" class="nav-chat-message">
              <strong v-if="item.author" class="nav-chat-author">{{ item.author }}：</strong>
              <span class="nav-chat-text">{{ item.text }}</span>
            </li>
          </ul>

          <div v-if="expandedRoomId === room.id" class="nav-chat-reply">
            <textarea
              v-model="drafts[room.id]"
              :data-reply-input="room.id"
              class="nav-chat-input"
              rows="2"
              :aria-label="`快捷回复 ${roomName(room)}`"
              :placeholder="`回复 ${roomName(room)}（Enter 发送，Shift+Enter 换行）`"
              :disabled="busyRooms[room.id]"
              @focus="inputFocused = true"
              @blur="onFocusOut"
              @compositionstart="composing = true"
              @compositionend="composing = false"
              @keydown="onTextareaKeydown(room, $event)"
            />
            <div class="nav-chat-reply-foot">
              <button
                type="button"
                class="nav-chat-link"
                @click="emit('open-room', room.id)"
              >
                进入会话
              </button>
              <button
                type="button"
                class="nav-chat-send"
                :disabled="busyRooms[room.id] || !(drafts[room.id] ?? '').trim()"
                @click="sendReply(room)"
              >
                {{ busyRooms[room.id] ? '发送中…' : '发送并标已读' }}
              </button>
            </div>
          </div>

          <p v-if="errors[room.id]" class="nav-chat-error" role="alert">{{ errors[room.id] }}</p>
        </article>
      </div>
    </section>
  </Teleport>
</template>

<style scoped>
.nav-chat-popover {
  position: fixed;
  z-index: 1200;
  width: min(376px, calc(100vw - 92px));
  max-height: min(480px, calc(100dvh - 24px));
  display: flex;
  flex-direction: column;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-card);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  box-shadow: var(--wao-shadow-pop-2);
  font-family: var(--wao-font);
  font-size: var(--wao-font-body);
  line-height: var(--wao-line-body);
  animation: waoPop 0.16s ease-out;
}
.nav-chat-popover::before {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  left: -14px;
  width: 14px;
}
.nav-chat-header {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  padding: 10px 14px;
  border-bottom: 1px solid var(--wao-divider);
}
.nav-chat-heading {
  display: flex;
  align-items: baseline;
  gap: var(--wao-space-1);
}
.nav-chat-title {
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
  color: var(--wao-text);
}
.nav-chat-total {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}
.nav-chat-enter-all {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  border: 0;
  background: transparent;
  padding: 3px 6px;
  border-radius: var(--wao-radius-control);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  font-weight: 500;
  cursor: pointer;
}
.nav-chat-enter-all:hover {
  background: var(--wao-primary-soft);
}
.nav-chat-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-1);
}
.nav-chat-room {
  padding: 10px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-1);
}
.nav-chat-room.expanded {
  background: var(--wao-bg-card);
  border-color: var(--wao-primary-line);
}
.nav-chat-room-head {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
  min-width: 0;
}
.nav-chat-avatar,
:deep(.im-avatar.nav-chat-avatar) {
  width: 26px;
  height: 26px;
  border-radius: 50%;
  flex-shrink: 0;
  overflow: hidden;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid transparent;
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  font-weight: 600;
}
.nav-chat-avatar img,
:deep(.im-avatar.nav-chat-avatar img) {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.nav-chat-room-trigger {
  flex: 1;
  min-width: 0;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: 0;
  padding: 2px 4px;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text);
  cursor: pointer;
  text-align: left;
}
.nav-chat-room-trigger:hover {
  background: var(--wao-bg-hover);
}
.nav-chat-room-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--wao-font-help);
  font-weight: 600;
}
.nav-chat-room-badge {
  flex-shrink: 0;
  padding: 0 5px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-danger);
  color: var(--wao-on-primary);
  font-size: var(--wao-font-caption);
  line-height: 1.5;
  font-weight: 600;
}
.nav-chat-room-tools {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
.nav-chat-tool {
  border: 0;
  background: transparent;
  padding: 3px 6px;
  border-radius: var(--wao-radius-control);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  cursor: pointer;
}
.nav-chat-tool:hover:not(:disabled) {
  background: var(--wao-bg-hover-2);
  color: var(--wao-primary-text);
}
.nav-chat-tool:disabled {
  opacity: 0.5;
  cursor: default;
}
.nav-chat-messages {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.nav-chat-message {
  font-size: var(--wao-font-help);
  line-height: 1.45;
  color: var(--wao-text-2);
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
  overflow-wrap: anywhere;
}
.nav-chat-author {
  font-weight: 600;
  color: var(--wao-text);
}
.nav-chat-reply {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 4px;
}
.nav-chat-input {
  width: 100%;
  min-height: 54px;
  max-height: 120px;
  resize: vertical;
  padding: 6px 9px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-page);
  color: var(--wao-text);
  font-family: inherit;
  font-size: var(--wao-font-help);
  line-height: 1.5;
  outline: none;
}
.nav-chat-input:focus {
  border-color: var(--wao-primary);
  outline: 2px solid var(--wao-primary-soft);
  outline-offset: 0;
}
.nav-chat-input::placeholder {
  color: var(--wao-text-faint);
}
.nav-chat-reply-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
}
.nav-chat-link {
  border: 0;
  background: transparent;
  padding: 3px 6px;
  border-radius: var(--wao-radius-control);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  cursor: pointer;
}
.nav-chat-link:hover {
  background: var(--wao-bg-hover);
  color: var(--wao-primary-text);
}
.nav-chat-send {
  border: 0;
  border-radius: var(--wao-radius-control);
  background: var(--wao-primary);
  color: var(--wao-on-primary);
  padding: 5px 12px;
  font-size: var(--wao-font-caption);
  font-weight: 600;
  cursor: pointer;
}
.nav-chat-send:hover:not(:disabled) {
  background: var(--wao-primary-hover);
}
.nav-chat-send:disabled {
  opacity: 0.5;
  cursor: default;
}
.nav-chat-error {
  margin: 0;
  padding: 5px 8px;
  border: 1px solid var(--wao-danger-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
  font-size: var(--wao-font-caption);
}
@media (prefers-reduced-motion: reduce) {
  .nav-chat-popover {
    animation: none;
  }
}
</style>
