<script setup lang="ts">
import { avatarMonogram } from '@/utils/avatarMonogram'
import { plainPreview } from '@/utils/plainPreview'
import { computed, defineAsyncComponent, nextTick, ref, watch } from 'vue'
import NavQuickPanel from './NavQuickPanel.vue'
import NavChatInput from './NavChatInput.vue'
import { useScreenshotCapture } from '@/composables/screenshotCapture'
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
  'busy-change': [busy: boolean]
  'hold-change': [held: boolean]
}>()

const conversations = useConversations()
const outbox = useConversationOutbox()
const session = useSessionStore()
const popoverRef = ref<HTMLElement | null>(null)
const inputs = ref<InstanceType<typeof NavChatInput>[]>([])
const richDrafts = ref<Record<string, string | undefined>>({})
const { captureForFile } = useScreenshotCapture()
const capturing = ref(false)
const reading = ref(false)
let recipientVersion = 0
const clipboardAvailable = typeof navigator.clipboard?.read === 'function'
const drafts = ref<Record<string, string>>({})
const images = ref<Record<string, File[]>>({})
const imageError = ref('')
const choosing = ref(false)
const preview = ref<File | string>()
const busy = computed(() => capturing.value || !!preview.value || choosing.value)
watch(busy, value => emit('busy-change', value))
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

const activeRooms = computed(() =>
  conversations.visibleRooms.filter((room) => !room.muted && !room.completed),
)

const unreadRooms = computed(() =>
  activeRooms.value
    .filter((room) => (room.unread ?? 0) > 0 || room.manualUnread)
    .slice()
    .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || '')),
)

// Keep the recipient and send semantics stable if an unread message arrives while typing.
const quickSend = ref(false)
const roomsToShow = computed(() => quickSend.value
  ? activeRooms.value.slice().sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))
  : unreadRooms.value)

const hasActiveDraft = computed(() =>
  Object.keys(images.value).length > 0 || Object.keys(drafts.value).some(hasDraft),
)
const held = computed(
  () => props.open && (busy.value || reading.value || inputFocused.value || composing.value || hasActiveDraft.value),
)

watch(held, (value) => emit('hold-change', value), { immediate: true })

// Drafts belong to the current membership, even if a rejoined room has the same ID.
watch(() => conversations.state.rooms, (rooms, previous) => {
  if (!hasActiveDraft.value) return
  for (const { id, joinedSeq } of previous) {
    if (!hasDraft(id) || rooms.some(room => room.id === id && room.joinedSeq === joinedSeq)) continue
    delete images.value[id]
    delete drafts.value[id]
    delete richDrafts.value[id]
    if (expandedRoomId.value === id) {
      preview.value = undefined
      imageError.value = ''
    }
  }
})

function roomPeople(roomId: string) {
  return (conversations.state.people ?? []).filter((person) => person.roomId === roomId)
}

function isSelfRoom(room: im.Room) {
  return Boolean(
    room.isSelfChat || (room.direct && !roomPeople(room.id).some((person) => person.memberId !== session.userId)),
  )
}

const selfDisplayName = computed(
  () =>
    (conversations.state.people ?? []).find((person) => person.memberId === session.userId)?.name ||
    session.account?.member?.name ||
    '我',
)

const selfAvatarUrl = computed(() => {
  const userId = session.userId
  const version = (conversations.state.people ?? []).find(
    (person) => person.memberId === userId && person.avatarVersion,
  )?.avatarVersion
  return version && userId ? conversations.resolveAvatar(im.avatarUrl(userId, version)) : undefined
})

function roomName(room: im.Room) {
  if (room.direct) {
    if (isSelfRoom(room)) {
      return roomPeople(room.id).find((person) => person.memberId === session.userId)?.name || selfDisplayName.value
    }
    const peer = roomPeople(room.id).find((person) => person.memberId !== session.userId)
    return peer?.name || room.title || '私聊'
  }
  return room.title || '群聊'
}

function directAvatar(room: im.Room) {
  if (!room.direct) return undefined
  if (isSelfRoom(room)) {
    const selfPerson = roomPeople(room.id).find((person) => person.memberId === session.userId)
    return selfPerson?.avatarVersion
      ? conversations.resolveAvatar(im.avatarUrl(selfPerson.memberId, selfPerson.avatarVersion))
      : selfAvatarUrl.value
  }
  const peer = roomPeople(room.id).find((person) => person.memberId !== session.userId)
  return peer?.avatarVersion
    ? conversations.resolveAvatar(im.avatarUrl(peer.memberId, peer.avatarVersion))
    : undefined
}

function formatMessageText(message: im.Message): string {
  const body = plainPreview(message.body)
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
  const fallback = plainPreview(conversations.roomPreview(room))
  if (fallback) {
    return [{ key: `${room.id}:preview`, author: '', text: fallback }]
  }
  if ((room.unread ?? 0) > 0) {
    return [{ key: `${room.id}:preview`, author: '', text: '新消息' }]
  }
  return []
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

function focusReplyInput(roomId: string) {
  void nextTick(() => {
    if (expandedRoomId.value === roomId) inputs.value[0]?.focus()
  })
}

function toggleExpand(roomId: string) {
  const next = expandedRoomId.value === roomId ? '' : roomId
  expandedRoomId.value = next
  if (next) focusReplyInput(next)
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
    popoverRef.value?.querySelector('.nav-chat-reply')?.scrollIntoView?.({ block: 'nearest' })
  })
}

// A late screenshot must never land in a different account or membership.
function currentRecipient(room: im.Room) {
  const scope = currentScope()
  const { id, joinedSeq } = room
  const version = recipientVersion
  return () => version === recipientVersion && props.open && scope === currentScope() && expandedRoomId.value === id &&
    roomsToShow.value.some(item => item.id === id && item.joinedSeq === joinedSeq)
}

async function capture(room: im.Room) {
  if (capturing.value) return
  const active = currentRecipient(room)
  capturing.value = true
  imageError.value = ''
  let attached = false
  function accept(file: File) {
    if (attached) return ''
    if (!active()) return '原会话已切换，请复制或另存为'
    addImages(room.id, [file])
    attached = !imageError.value
    return imageError.value
  }
  try {
    const file = await captureForFile(`聊天截图-${Date.now()}.png`, undefined, accept)
    if (file) accept(file)
  } catch (error) {
    if (!active() || (error instanceof DOMException && error.name === 'NotAllowedError')) return
    const message = error instanceof Error ? error.message : String(error)
    imageError.value = message.replace(/^SCREEN_PERMISSION_REQUIRED:/, '')
  } finally {
    capturing.value = false
  }
}

function paste(room: im.Room, event: ClipboardEvent) {
  const files = takeChatFiles(event)
  if (files.length) {
    if (clipboardAvailable && files.length === 1 && files[0]?.type === 'image/tiff') return void pasteScreenshot(room)
    return addImages(room.id, files)
  }
  const data = event.clipboardData
  if (data?.getData?.('text/plain') || data?.getData?.('text/html')) return
  event.preventDefault()
  event.stopPropagation()
  void pasteScreenshot(room)
}
async function pasteScreenshot(room: im.Room) {
  if (reading.value) return
  const active = currentRecipient(room)
  reading.value = true
  imageError.value = ''
  try {
    const files: File[] = []
    for (const item of await navigator.clipboard.read()) {
      const type = item.types.find(type => chatImageAccept.split(',').includes(type))
      if (!type) continue
      const blob = await item.getType(type)
      files.push(new File([blob], '截图.' + type.slice(6), { type }))
    }
    if (!active()) return
    if (files.length) addImages(room.id, files)
    else imageError.value = '剪贴板中没有可粘贴的图片'
  } catch {
    if (active()) imageError.value = '无法读取剪贴板，请允许粘贴或使用截图按钮'
  } finally {
    reading.value = false
  }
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
  if (!hasDraft(room.id) || composing.value || reading.value || capturing.value) return
  const body = drafts.value[room.id]?.trim() ?? ''
  const richBody = richDrafts.value[room.id]
  outbox.enqueue(room, { nonce: crypto.randomUUID(), body, ...(richBody && body ? { richBody } : {}) }, images.value[room.id], quickSend.value ? 'send' : 'reply')
  delete images.value[room.id]
  delete drafts.value[room.id]
  delete richDrafts.value[room.id]
  inputFocused.value = false
  afterRoomAction(room)
}

function markRead(room: im.Room) {
  conversations.markRoomRead(room)
  afterRoomAction(room)
}

watch([expandedRoomId, () => props.open], () => {
  recipientVersion++
  imageError.value = ''
  preview.value = undefined
  choosing.value = false
  composing.value = false
})

watch(() => props.open, (open) => {
  if (!open) return
  quickSend.value = !unreadRooms.value.length || activeRooms.value.some(room =>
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
    if (!quickSend.value) void loadUnreadDetails()
  },
  { immediate: true },
)

watch(
  () => [session.account?.accountId ?? '', session.userId ?? ''],
  () => {
    images.value = {}
    drafts.value = {}
    richDrafts.value = {}
    expandedRoomId.value = ''
    inputFocused.value = false
    composing.value = false
    fetchingRooms.clear()
    emit('close')
  },
)

</script>

<template>
  <NavQuickPanel v-if="open && roomsToShow.length" :open="open" :anchor-el="anchorEl"
    :label="quickSend ? '最近会话与快捷发送' : '未读消息预览与快捷回复'"
    :title="quickSend ? '快捷发送' : '未读消息'" :hint="quickSend ? '最近会话' : unreadRooms.length + ' 个会话'"
    page="消息" :busy="busy || composing"
    @pointer-enter="emit('pointer-enter')" @pointer-leave="emit('pointer-leave')"
    @focus-change="inputFocused = $event" @navigate="emit('open-room')" @close="emit('close')">
      <div ref="popoverRef" class="nav-chat-list">
        <article
          v-for="room in roomsToShow"
          :key="room.id"
          class="nav-chat-room"
          :class="{ expanded: expandedRoomId === room.id, 'is-unread': !quickSend }"
        >
          <div class="nav-chat-room-head">
            <GroupAvatar v-if="!room.direct" :room="room" class="nav-chat-avatar" />
            <span v-else class="nav-chat-avatar" aria-hidden="true">
              <ChatAvatarImage :src="directAvatar(room)">{{ avatarMonogram(roomName(room)) }}</ChatAvatarImage>
            </span>

            <button
              type="button"
              class="nav-chat-room-trigger"
              :title="`${quickSend ? '发送给' : '打开'} ${roomName(room)}${isSelfRoom(room) ? '（我）' : ''}`"
              @click="selectRoom(room.id)"
            >
              <span class="nav-chat-room-name">{{ roomName(room) }}</span>
              <span v-if="isSelfRoom(room)" class="nav-chat-self-badge">我</span>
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

          <ul v-if="!quickSend && previewItems(room).length" class="nav-chat-messages">
            <li v-for="item in previewItems(room)" :key="item.key" class="nav-chat-message">
              <strong v-if="item.author" class="nav-chat-author">{{ item.author }}：</strong>
              <span class="nav-chat-text">{{ item.text }}</span>
            </li>
          </ul>

          <div v-if="expandedRoomId === room.id" class="nav-chat-reply"
            @dragover.prevent @drop.prevent.stop="addImages(room.id, takeChatFiles($event))">
            <NavChatInput ref="inputs" v-model="drafts[room.id]" v-model:html="richDrafts[room.id]"
              :room-id="room.id" :history-scope="JSON.stringify([session.account?.accountId, session.userId])"
              :label="`${quickSend ? '快捷发送给' : '快捷回复'} ${roomName(room)}`"
              @send="sendReply(room)" @composing="composing = $event" @paste="paste(room, $event)"
              v-slot="{ toggle, pickerId, expanded }">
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
                <button type="button" class="nav-chat-attach" title="表情" aria-label="表情" :aria-controls="pickerId"
                  :aria-expanded="expanded" @mousedown.prevent @click="toggle">
                  <i class="ri-emotion-happy-line" aria-hidden="true" />
                </button>
                <label class="nav-chat-attach" title="添加图片，也可粘贴或拖入">
                  <i class="ri-image-line" aria-hidden="true" />
                  <input type="file" :accept="chatImageAccept" multiple aria-label="添加图片"
                    @click="choosing = true" @cancel="choosing = false" @change="chooseImages(room.id, $event)" />
                </label>
                <button type="button" class="nav-chat-attach" title="截图" aria-label="截图" :disabled="capturing" @click="capture(room)">
                  <i class="ri-scissors-cut-line" aria-hidden="true" />
                </button>
                <button v-if="clipboardAvailable" type="button" class="nav-chat-attach" title="从剪贴板粘贴图片" aria-label="粘贴图片"
                  :disabled="reading" @click="pasteScreenshot(room)">
                  <i class="ri-clipboard-line" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  class="nav-chat-link"
                  @click="emit('open-room', room.id)"
                >
                  进入会话<i class="ri-arrow-right-up-line" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  class="nav-chat-send"
                  :disabled="!hasDraft(room.id) || composing || capturing || reading"
                  @click="sendReply(room)"
                >
                  {{ quickSend ? '发送' : '发送并标已读' }}
                </button>
              </div>
            </NavChatInput>
          </div>
        </article>
      </div>
      <ChatImageViewer v-if="preview" :images="photos" :initial="preview" :older="false" :newer="false"
        :load-page="async () => false" @close="preview = undefined" />
  </NavQuickPanel>
</template>

<style scoped>
.nav-chat-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 10px 10px 12px;
  display: flex;
  flex-direction: column;
  gap: var(--wao-space-1);
  scrollbar-width: thin;
  scrollbar-color: var(--wao-line-strong) transparent;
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
  container-type: inline-size;
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.nav-chat-avatar,
:deep(.im-avatar.nav-chat-avatar) {
  width: 28px;
  height: 28px;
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
  line-height: 1;
  white-space: nowrap;
}
:deep(.nav-chat-avatar .im-group-monogram) {
  letter-spacing: -0.04em;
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
  min-height: 32px;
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
.nav-chat-self-badge {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0 6px;
  min-height: 18px;
  border-radius: var(--wao-radius-pill);
  background: var(--wao-primary-soft);
  border: 1px solid var(--wao-primary-line);
  color: var(--wao-primary-text);
  font-size: var(--wao-font-caption);
  font-weight: var(--wao-weight-heading);
  line-height: 1;
  white-space: nowrap;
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
  gap: 2px;
  flex-shrink: 0;
}
.nav-chat-tool,
.nav-chat-link,
.nav-chat-send {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  min-height: 32px;
  white-space: nowrap;
  transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}
.nav-chat-tool {
  border: 0;
  background: transparent;
  padding: 0 6px;
  border-radius: var(--wao-radius-control);
  color: var(--wao-text-3);
  font-size: var(--wao-font-caption);
  cursor: pointer;
}
.nav-chat-tool:focus-visible,
.nav-chat-link:focus-visible,
.nav-chat-send:focus-visible,
.nav-chat-room-trigger:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: -2px;
}
.nav-chat-tool:active:not(:disabled) {
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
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
  container-type: inline-size;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 4px;
}
.nav-chat-reply-foot {
  display: flex;
  align-items: center;
  flex-wrap: nowrap;
  margin-top: 6px;
  gap: 2px;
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
  cursor: pointer;
  background: transparent;
  border: 0;
  padding: 0;
  position: relative;
  display: grid;
  place-items: center;
  flex-shrink: 0;
  width: 28px;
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
/* 次级入口：细边框 + 图标，与左侧图标组、右侧主按钮形成层级 */
.nav-chat-link {
  gap: 2px;
  margin-left: 2px;
  margin-right: auto;
  border: 1px solid var(--wao-line-control);
  background: transparent;
  padding: 0 8px;
  border-radius: var(--wao-radius-control);
  color: var(--wao-text-2);
  font-size: var(--wao-font-caption);
  cursor: pointer;
}
.nav-chat-link:hover {
  border-color: var(--wao-primary-line);
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
}
.nav-chat-link:active {
  background: var(--wao-bg-hover-2);
}
.nav-chat-send {
  border: 0;
  border-radius: var(--wao-radius-control);
  background: var(--wao-primary);
  color: var(--wao-on-primary);
  padding: 0 12px;
  font-size: var(--wao-font-caption);
  font-weight: 600;
  cursor: pointer;
}
@container (max-width: 316px) {
  .nav-chat-attach { width: 26px; }
  .nav-chat-link { padding: 0 6px; }
  .nav-chat-send { padding: 0 10px; }
}
.nav-chat-send:hover:not(:disabled) {
  background: var(--wao-primary-hover);
}
.nav-chat-send:active:not(:disabled) {
  background: var(--wao-primary-hover);
  filter: brightness(0.94);
}
.nav-chat-send:disabled {
  opacity: 0.5;
  cursor: default;
}
</style>
