<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import * as im from '@/api/conversations'
import GroupAvatar from '@/components/chat/GroupAvatar.vue'
import ChatAvatarImage from '@/components/chat/ChatAvatarImage.vue'
import { useConversationOutbox } from '@/stores/conversationOutbox'
import { useConversations } from '@/stores/conversations'
import { useSessionStore } from '@/stores/session'
import ChatImage from '@/components/chat/ChatImage.vue'
import { chatImageAccept, chatImageType, prepareChatImages, takeChatFiles } from '@/utils/chatImage'

const ChatImageViewer = defineAsyncComponent(() => import('@/components/chat/ChatImageViewer.vue'))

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
const outbox = useConversationOutbox()
const session = useSessionStore()
const popoverRef = ref<HTMLElement | null>(null)
const position = ref({ top: 16, left: 76 })

const drafts = ref<Record<string, string>>({})
const images = ref<Record<string, File[]>>({})
const imageError = ref('')
const choosing = ref(false)
const preview = ref<File | string>()
const expandedRoomId = ref('')
const photos = computed(() => (images.value[expandedRoomId.value] ?? [])
  .map((source, idx) => ({ source, fileName: source.name, idx })))

function hasDraft(id: string) {
  return Boolean(drafts.value[id]?.trim() || images.value[id]?.length)
}
const inputFocused = ref(false)
const composing = ref(false)
const fetchingRooms = new Set<string>()

const currentScope = () => `${session.account?.accountId ?? ''}:${session.userId ?? ''}`

const unreadRooms = computed(() =>
  conversations.visibleRooms
    .filter((room) => !room.muted && ((room.unread ?? 0) > 0 || room.manualUnread))
    .slice()
    .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || '')),
)

// Keep the recipient and send semantics stable if an unread message arrives while typing.
const quickSend = ref(false)
const roomsToShow = computed(() => quickSend.value
  ? conversations.visibleRooms.slice().sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))
  : unreadRooms.value)

const hasActiveDraft = computed(() =>
  Object.keys(images.value).length > 0 || Object.keys(drafts.value).some(hasDraft),
)
const held = computed(
  () => choosing.value || inputFocused.value || composing.value || hasActiveDraft.value,
)

watch(held, (value) => emit('hold-change', value), { immediate: true })

// Drafts belong to the current membership, even if a rejoined room has the same ID.
watch(() => conversations.state.rooms, (rooms, previous) => {
  if (!hasActiveDraft.value) return
  for (const { id, joinedSeq } of previous) {
    if (!hasDraft(id) || rooms.some(room => room.id === id && room.joinedSeq === joinedSeq)) continue
    delete images.value[id]
    delete drafts.value[id]
    if (expandedRoomId.value === id) {
      preview.value = undefined
      imageError.value = ''
    }
  }
})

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
  const rooms = roomsToShow.value
  if (!rooms.length) {
    if (!hasActiveDraft.value) expandedRoomId.value = ''
    return
  }
  const current = expandedRoomId.value
  if (current && (rooms.some((room) => room.id === current) || hasDraft(current))) {
    return
  }
  expandedRoomId.value = (rooms.find(room => hasDraft(room.id)) ?? rooms[0]!).id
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

function selectRoom(roomId: string) {
  if (!quickSend.value) emit('open-room', roomId)
  else if (expandedRoomId.value === roomId) focusReplyInput(roomId)
  else toggleExpand(roomId)
}

function afterRoomAction(room: im.Room) {
  const remaining = roomsToShow.value.filter(item =>
    item.id !== room.id && (!quickSend.value || hasDraft(item.id)))
  if (!remaining.length && !hasActiveDraft.value) emit('close')
  else if (expandedRoomId.value === room.id && !hasDraft(room.id)) {
    expandedRoomId.value = remaining[0]?.id ?? ''
  }
}

function addImages(id: string, files: File[]) {
  if (!files.length || id !== expandedRoomId.value) return
  const current = images.value[id] ?? []
  const result = prepareChatImages(files, current.length, current.reduce((sum, file) => sum + file.size, 0))
  imageError.value = result.error ?? ''
  if (result.images) images.value[id] = current.concat(result.images)
  focusReplyInput(id)
  void nextTick(() => {
    updatePosition()
    popoverRef.value?.querySelector('.nav-chat-reply')?.scrollIntoView?.({ block: 'nearest' })
  })
}

function chooseImages(id: string, event: Event) {
  choosing.value = false
  const input = event.target as HTMLInputElement
  addImages(id, Array.from(input.files ?? []))
  input.value = ''
}

function removeImage(id: string, index: number) {
  const files = images.value[id]
  if (!files) return
  files.splice(index, 1)
  if (!files.length) delete images.value[id]
  imageError.value = ''
  focusReplyInput(id)
}

function sendReply(room: im.Room) {
  if (!hasDraft(room.id) || composing.value) return
  const body = drafts.value[room.id]?.trim() ?? ''
  outbox.enqueue(room, { nonce: crypto.randomUUID(), body }, images.value[room.id], quickSend.value ? 'send' : 'reply')
  delete images.value[room.id]
  delete drafts.value[room.id]
  inputFocused.value = false
  afterRoomAction(room)
}

function markRead(room: im.Room) {
  conversations.markRoomRead(room)
  afterRoomAction(room)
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
  if (!props.open || preview.value) return
  const target = event.target as Node | null
  if (!target) return
  if (popoverRef.value?.contains(target) || props.anchorEl?.contains(target)) return
  emit('close')
}

function onDocumentKeydown(event: KeyboardEvent) {
  if (props.open && !preview.value && event.key === 'Escape' && !event.isComposing && !composing.value) {
    emit('close')
  }
}

watch([expandedRoomId, () => props.open], () => {
  imageError.value = ''
  preview.value = undefined
  choosing.value = false
})

watch(() => props.open, (open) => {
  if (!open) return
  quickSend.value = !unreadRooms.value.length || conversations.visibleRooms.some(room =>
    hasDraft(room.id) && !unreadRooms.value.some(item => item.id === room.id))
  if (!hasActiveDraft.value) expandedRoomId.value = ''
}, { immediate: true })

watch(
  [() => props.open, () => props.open && roomsToShow.value.map(room => room.id).join(',')],
  async ([isOpen]) => {
    if (!isOpen) {
      inputFocused.value = false
      composing.value = false
      return
    }
    ensureExpandedRoom()
    await nextTick()
    updatePosition()
    if (!quickSend.value) void loadUnreadDetails()
  },
  { immediate: true },
)

watch(
  () => [session.account?.accountId ?? '', session.userId ?? ''],
  () => {
    images.value = {}
    drafts.value = {}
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
      v-if="open && roomsToShow.length"
      ref="popoverRef"
      class="nav-chat-popover"
      role="dialog"
      :aria-label="quickSend ? '最近会话与快捷发送' : '未读消息预览与快捷回复'"
      :style="{ top: `${position.top}px`, left: `${position.left}px` }"
      @mouseenter="emit('pointer-enter')"
      @mouseleave="emit('pointer-leave')"
    >
      <header class="nav-chat-header">
        <div class="nav-chat-heading">
          <span class="nav-chat-title">{{ quickSend ? '快捷发送' : '未读消息' }}</span>
          <span class="nav-chat-total">{{ quickSend ? '最近会话' : unreadRooms.length + ' 个会话' }}</span>
        </div>
        <button type="button" class="nav-chat-enter-all" @click="emit('open-room')">
          打开消息页 <i class="ri-arrow-right-s-line" aria-hidden="true" />
        </button>
      </header>

      <div class="nav-chat-list">
        <article
          v-for="room in roomsToShow"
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
              :title="`${quickSend ? '发送给' : '打开'} ${roomName(room)}`"
              @click="selectRoom(room.id)"
            >
              <span class="nav-chat-room-name">{{ roomName(room) }}</span>
              <span v-if="!quickSend" class="nav-chat-room-badge">{{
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
                {{ expandedRoomId === room.id ? '收起' : quickSend ? '写消息' : '快捷回复' }}
              </button>
              <button
                v-if="!quickSend"
                type="button"
                class="nav-chat-tool"
                @click="markRead(room)"
              >
                标为已读
              </button>
            </div>
          </div>

          <ul v-if="!quickSend" class="nav-chat-messages">
            <li v-for="item in previewItems(room)" :key="item.key" class="nav-chat-message">
              <strong v-if="item.author" class="nav-chat-author">{{ item.author }}：</strong>
              <span class="nav-chat-text">{{ item.text }}</span>
            </li>
          </ul>

          <div v-if="expandedRoomId === room.id" class="nav-chat-reply"
            @paste="addImages(room.id, takeChatFiles($event))"
            @dragover.prevent @drop.prevent.stop="addImages(room.id, takeChatFiles($event))">
            <textarea
              v-model="drafts[room.id]"
              :data-reply-input="room.id"
              class="nav-chat-input"
              rows="2"
              :aria-label="`${quickSend ? '快捷发送给' : '快捷回复'} ${roomName(room)}`"
              :placeholder="`${quickSend ? '发送给' : '回复'} ${roomName(room)}（Enter 发送，Shift+Enter 换行）`"
              @focus="inputFocused = true"
              @blur="onFocusOut"
              @compositionstart="composing = true"
              @compositionend="composing = false"
              @keydown="onTextareaKeydown(room, $event)"
            />
            <div v-if="photos.length" class="nav-chat-images" role="list" aria-label="待发送图片">
              <div v-for="photo in photos" :key="photo.idx" class="nav-chat-photo" role="listitem">
                <ChatImage :source="photo.source" :name="photo.fileName" @preview="preview = $event" />
                <button type="button" class="nav-chat-remove" :aria-label="'移除图片 ' + photo.fileName"
                  title="移除图片" @click="removeImage(room.id, photo.idx)">
                  <i class="ri-close-line" aria-hidden="true" />
                </button>
              </div>
            </div>
            <div v-if="imageError" class="nav-chat-error" role="alert">{{ imageError }}</div>
            <div class="nav-chat-reply-foot">
              <label class="nav-chat-attach" title="添加图片，也可粘贴或拖入">
                <i class="ri-image-line" aria-hidden="true" />
                <input type="file" :accept="chatImageAccept" multiple aria-label="添加图片"
                  @click="choosing = true" @cancel="choosing = false" @change="chooseImages(room.id, $event)" />
              </label>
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
                :disabled="!hasDraft(room.id) || composing"
                @click="sendReply(room)"
              >
                {{ quickSend ? '发送' : '发送并标已读' }}
              </button>
            </div>
          </div>

        </article>
      </div>
      <ChatImageViewer v-if="preview" :images="photos" :initial="preview" :older="false" :newer="false"
        :load-page="async () => false" @close="preview = undefined" />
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
.nav-chat-images {
  display: flex;
  gap: var(--wao-space-2);
  overflow-x: auto;
  padding: var(--wao-space-1);
}
.nav-chat-photo {
  position: relative;
  flex: none;
  width: 52px;
  height: 52px;
}
.nav-chat-photo :deep(.im-image-open),
.nav-chat-photo :deep(img) {
  display: block;
  width: 100%;
  height: 100%;
  padding: 0;
  border: 0;
  border-radius: var(--wao-radius-control);
  object-fit: cover;
  cursor: zoom-in;
}
.nav-chat-photo :deep(a) {
  display: block;
  font-size: var(--wao-font-caption);
  line-height: 1.3;
  color: var(--wao-text-3);
}
.nav-chat-remove {
  position: absolute;
  top: -4px;
  right: -4px;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-pill);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  cursor: pointer;
}
.nav-chat-remove:hover, .nav-chat-error { color: var(--wao-danger); }
.nav-chat-error { font-size: var(--wao-font-caption); }
.nav-chat-attach {
  position: relative;
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  color: var(--wao-text-2);
  border-radius: var(--wao-radius-control);
  font-size: var(--wao-font-section);
}
.nav-chat-attach input {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  cursor: pointer;
  opacity: 0;
}
.nav-chat-attach:hover, .nav-chat-attach:focus-within {
  color: var(--wao-primary-text);
  background: var(--wao-primary-soft);
}
.nav-chat-link {
  margin-right: auto;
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
@media (prefers-reduced-motion: reduce) {
  .nav-chat-popover {
    animation: none;
  }
}
</style>
