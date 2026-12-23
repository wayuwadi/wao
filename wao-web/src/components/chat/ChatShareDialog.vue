<script setup lang="ts">
import { avatarMonogram } from '@/utils/avatarMonogram'
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { avatarUrl, contacts, createRoom, inbox, send, type Room } from '@/api/conversations'
import { useConversations } from '@/stores/conversations'
import { useSessionStore } from '@/stores/session'
import { toast } from '@/composables/toast'
import { loadChatSnapshot, type ChatSnapshot, type ShareSource } from '@/utils/chatSnapshot'
import SettingsDialogShell from '@/components/ui/SettingsDialogShell.vue'
import WaoButton from '@/components/ui/WaoButton.vue'
import GroupAvatar from './GroupAvatar.vue'
import ChatAvatarImage from './ChatAvatarImage.vue'

interface Target {
  key: string
  room?: string
  member?: string
  name: string
  initial: string
  avatarVersion?: number
  kind: '私聊' | '群聊' | '新私聊'
  isGroup: boolean
  memberCount?: number
  detail: string
  roomData?: Room
}

interface DeliveryState {
  roomNonce: string
  cardNonce: string
  noteNonce: string
  cardSent: boolean
  noteSent: boolean
  noteSnapshot?: string
}

const props = defineProps<{ source: ShareSource; roomTitle?: string }>()
const emit = defineEmits<{ close: []; confirm: [value: ChatSnapshot | 'link'] }>()

const session = useSessionStore()
const conversations = useConversations()
const owner = session.currentUser.id
const account = session.account?.accountId

const targets = ref<Target[]>([])
const selectedKeys = ref<string[]>([])
const sentKeys = ref<Set<string>>(new Set())
const failedKeys = ref<Set<string>>(new Set())
const deliveryMap = new Map<string, DeliveryState>()

const snapshot = shallowRef<ChatSnapshot>()
const previewUrl = ref('')
watch(snapshot, (copy, _, onCleanup) => {
  if (copy?.kind !== 'drawing') {
    previewUrl.value = ''
    return
  }
  const url = URL.createObjectURL(copy.file)
  previewUrl.value = url
  onCleanup(() => URL.revokeObjectURL(url))
})

const query = ref('')
const noteText = ref('')
const noteComposing = ref(false)
const previewExpanded = ref(false)
const loading = ref(false)
const sending = ref(false)
const error = ref('')

let active = true

const isConfirmMode = computed(() => props.roomTitle !== undefined)

const targetMap = computed(() => new Map(targets.value.map((t) => [t.key, t])))

const visible = computed(() => {
  const term = query.value.trim().toLowerCase()
  if (!term) return targets.value
  return targets.value.filter((t) =>
    [t.name, t.detail, t.kind].join(' ').toLowerCase().includes(term),
  )
})

const selectedTargets = computed(() =>
  selectedKeys.value
    .map((key) => targetMap.value.get(key))
    .filter((item): item is Target => Boolean(item)),
)

const hasRetryTargets = computed(() =>
  selectedTargets.value.some((t) => failedKeys.value.has(t.key)),
)

const snapshotIcon = computed(() => {
  if (!snapshot.value) return 'ri-file-text-line'
  if (snapshot.value.kind === 'task') return 'ri-checkbox-circle-line'
  if (snapshot.value.kind === 'document') return 'ri-file-text-line'
  return 'ri-sticky-note-line'
})

function directAvatarSrc(target: Target): string | undefined {
  if (target.isGroup || !target.member || !target.avatarVersion) return undefined
  return conversations.resolveAvatar(avatarUrl(target.member, target.avatarVersion))
}

function isSelected(target: Target): boolean {
  return selectedKeys.value.includes(target.key)
}

function clearTargetFailure(key: string) {
  if (!failedKeys.value.has(key)) return
  const nextFailed = new Set(failedKeys.value)
  nextFailed.delete(key)
  failedKeys.value = nextFailed
  if (!nextFailed.size) error.value = ''
}

function toggleTarget(target: Target) {
  if (sending.value || sentKeys.value.has(target.key)) return
  if (isSelected(target)) {
    selectedKeys.value = selectedKeys.value.filter((k) => k !== target.key)
    clearTargetFailure(target.key)
    return
  }
  selectedKeys.value = [...selectedKeys.value, target.key]
}

function removeTarget(target: Target) {
  if (sending.value) return
  selectedKeys.value = selectedKeys.value.filter((k) => k !== target.key)
  clearTargetFailure(target.key)
}

watch(
  () => [session.currentUser.id, session.account?.accountId],
  () => {
    if (owner !== session.currentUser.id || account !== session.account?.accountId) {
      active = false
      emit('close')
    }
  },
  { flush: 'sync' },
)

onBeforeUnmount(() => {
  active = false
})

async function load() {
  loading.value = true
  error.value = ''
  try {
    const value = await loadChatSnapshot(props.source, owner)
    if (!active) return
    snapshot.value = value
    if (isConfirmMode.value) return
    const [{ rooms, people }, members] = await Promise.all([inbox(), contacts()])
    if (!active) return
    const memberAvatarVersions = new Map<string, number>()
    for (const person of people) {
      if (person.avatarVersion && person.avatarVersion > 0) {
        memberAvatarVersions.set(person.memberId, person.avatarVersion)
      }
    }
    const directMembers = new Set<string>()
    const choices: Target[] = []
    for (const room of rooms) {
      const allParticipants = people.filter((p) => p.roomId === room.id)
      const otherParticipants = allParticipants.filter((p) => p.memberId !== owner)
      if (room.direct) {
        const other = otherParticipants[0]
        if (!other) continue
        directMembers.add(other.memberId)
        const displayName = other.name || '私聊'
        choices.push({
          key: 'room:' + room.id,
          room: room.id,
          member: other.memberId,
          name: displayName,
          initial: avatarMonogram(displayName),
          avatarVersion:
            (other.avatarVersion && other.avatarVersion > 0 ? other.avatarVersion : undefined) ??
            memberAvatarVersions.get(other.memberId),
          kind: '私聊',
          isGroup: false,
          detail: '',
        })
      } else {
        const title = room.title || '群聊'
        choices.push({
          key: 'room:' + room.id,
          room: room.id,
          name: title,
          initial: avatarMonogram(title),
          kind: '群聊',
          isGroup: true,
          memberCount: allParticipants.length || undefined,
          detail: otherParticipants.map((p) => p.name).join('、'),
          roomData: room,
        })
      }
    }
    for (const member of members) {
      if (member.id !== owner && !directMembers.has(member.id)) {
        const displayName = member.name || '私聊'
        choices.push({
          key: 'member:' + member.id,
          member: member.id,
          name: displayName,
          initial: avatarMonogram(member.initial) || avatarMonogram(displayName),
          avatarVersion: memberAvatarVersions.get(member.id),
          kind: '新私聊',
          isGroup: false,
          detail: '',
        })
      }
    }
    targets.value = choices
  } catch (cause) {
    snapshot.value = undefined
    error.value =
      cause instanceof Error ? cause.message : '无法读取已保存的内容或会话，请检查网络和访问权限'
  } finally {
    loading.value = false
  }
}

onMounted(load)

function ensureDelivery(key: string): DeliveryState {
  let state = deliveryMap.get(key)
  if (!state) {
    state = {
      roomNonce: crypto.randomUUID(),
      cardNonce: crypto.randomUUID(),
      noteNonce: crypto.randomUUID(),
      cardSent: false,
      noteSent: false,
    }
    deliveryMap.set(key, state)
  }
  return state
}

async function share() {
  const copy = snapshot.value
  const batch = [...selectedTargets.value]
  if (!active || sending.value || !copy || !batch.length) return
  sending.value = true
  error.value = ''
  const trimmedNote = noteText.value.trim()
  const succeeded: Target[] = []
  const failed: Array<{ target: Target; cardAlreadySent: boolean }> = []
  const nextSent = new Set(sentKeys.value)
  const nextFailed = new Set(failedKeys.value)

  try {
    for (const target of batch) {
      if (!active) return
      const delivery = ensureDelivery(target.key)
      try {
        if (!target.room) {
          const roomId = await createRoom([target.member!], '', delivery.roomNonce)
          if (!active) return
          target.room = roomId
        }
        if (!delivery.cardSent) {
          await send(target.room, { nonce: delivery.cardNonce, body: copy.body }, copy.file)
          if (!active) return
          delivery.cardSent = true
        }
        if (trimmedNote && !delivery.noteSent) {
          if (delivery.noteSnapshot !== undefined && delivery.noteSnapshot !== trimmedNote) {
            delivery.noteNonce = crypto.randomUUID()
          }
          delivery.noteSnapshot = trimmedNote
          await send(target.room, { nonce: delivery.noteNonce, body: trimmedNote })
          if (!active) return
          delivery.noteSent = true
        }
        succeeded.push(target)
        nextSent.add(target.key)
        nextFailed.delete(target.key)
      } catch {
        if (!active) return
        failed.push({ target, cardAlreadySent: delivery.cardSent })
        nextFailed.add(target.key)
      }
    }

    if (!active) return
    sentKeys.value = nextSent
    failedKeys.value = nextFailed

    if (succeeded.length > 0 && conversations.ready) {
      void conversations.refresh()
    }

    if (failed.length === 0) {
      const text =
        succeeded.length === 1
          ? `已分享给 ${succeeded[0]!.name}`
          : `已发送给 ${succeeded.length} 个聊天`
      toast(text, 'ri-checkbox-circle-line')
      emit('close')
      return
    }

    const failedNames = failed.map((item) => item.target.name).join('、')
    if (succeeded.length > 0) {
      selectedKeys.value = failed.map((item) => item.target.key)
      if (failed.length === 1 && failed[0]!.cardAlreadySent) {
        error.value = `已发送给 ${succeeded.length} 个聊天；「${failed[0]!.target.name}」内容已发送，附带留言失败，可重试补发。`
      } else {
        error.value = `已发送给 ${succeeded.length} 个聊天，以下聊天发送失败：${failedNames}。可重试发送或取消关闭。`
      }
      toast(`已发送给 ${succeeded.length} 个聊天，${failed.length} 个发送失败`, 'ri-information-line', {
        duration: 4000,
      })
      return
    }

    if (failed.length === 1) {
      error.value = failed[0]!.cardAlreadySent
        ? `内容已发送给「${failed[0]!.target.name}」，但附带留言发送失败，可重试补发留言。`
        : `未能发送给「${failed[0]!.target.name}」，可重试发送或到聊天中核对。`
      return
    }

    error.value = `${failed.length} 个聊天发送失败（${failedNames}），可重试发送或到聊天中核对。`
  } finally {
    sending.value = false
  }
}

function onNoteKeydown(event: KeyboardEvent) {
  if (event.isComposing || noteComposing.value || event.keyCode === 229) return
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
    event.preventDefault()
    void share()
  }
}
</script>

<template>
  <SettingsDialogShell
    v-if="isConfirmMode"
    title="分享到聊天"
    icon="ri-chat-forward-line"
    width="540px"
    height="min(560px, calc(100dvh - 48px))"
    :close-disabled="sending"
    @close="emit('close')"
  >
    <div class="confirm-body">
      <p v-if="loading" role="status">正在读取已保存的内容…</p>
      <template v-else-if="snapshot">
        <template v-if="snapshot.kind === 'drawing'">
          <strong>{{ snapshot.title }}</strong>
          <img class="drawing-preview" :src="previewUrl" :alt="snapshot.title" />
          <p class="confirm-hint">发送已保存画布的 PNG 图片。会话成员可以查看和下载图片，无法通过图片访问原画布。</p>
        </template>
        <template v-else>
          <details open class="confirm-details">
            <summary>
              <i :class="snapshotIcon" aria-hidden="true" />
              <template v-if="snapshot.kind === 'note'"> 小记 · 预览正文</template>
              <template v-else> {{ snapshot.title }} · 预览正文</template>
            </summary>
            <p class="confirm-snapshot">{{ snapshot.text }}</p>
          </details>
          <p class="confirm-hint">
            发送到「{{ roomTitle }}」· 以文字副本发送，不含草稿、图片和附件，不同步后续修改。
          </p>
        </template>
      </template>
      <p v-if="error" class="share-error" role="alert">{{ error }}</p>
    </div>
    <template #footer>
      <div class="confirm-actions">
        <WaoButton :disabled="sending" @click="emit('close')">关闭</WaoButton>
        <WaoButton @click="emit('confirm', 'link')">只发链接</WaoButton>
        <WaoButton v-if="snapshot" variant="primary" @click="emit('confirm', snapshot)">发送副本</WaoButton>
        <WaoButton v-else-if="error" @click="load">重新加载</WaoButton>
      </div>
    </template>
  </SettingsDialogShell>

  <SettingsDialogShell
    v-else
    title="分享到聊天"
    appearance="frameless"
    width="720px"
    height="min(560px, calc(100dvh - 48px))"
    :close-disabled="sending"
    @close="emit('close')"
  >
    <div class="share-shell">
      <header class="share-mobile-head">
        <h2>分享到聊天</h2>
        <button
          type="button"
          class="share-mobile-close"
          aria-label="关闭分享到聊天"
          :disabled="sending"
          @click="emit('close')"
        >
          <i class="ri-close-line" aria-hidden="true" />
        </button>
      </header>

      <div v-if="loading" class="share-dialog-state">
        <p class="share-state-text" role="status">
          <i class="ri-loader-4-line share-spin" aria-hidden="true" />
          正在读取已保存的内容…
        </p>
        <div class="share-state-actions">
          <WaoButton :disabled="sending" @click="emit('close')">取消</WaoButton>
        </div>
      </div>

      <div v-else-if="!snapshot && error" class="share-dialog-state">
        <p class="share-error share-state-text" role="alert">{{ error }}</p>
        <div class="share-state-actions">
          <WaoButton @click="emit('close')">关闭</WaoButton>
          <WaoButton variant="primary" @click="load">重新加载</WaoButton>
        </div>
      </div>

      <div v-else-if="snapshot" class="share-split">
        <section class="share-pane-left" aria-label="选择会话">
          <div class="share-search-box">
            <i class="ri-search-line share-search-icon" aria-hidden="true" />
            <input
              v-model="query"
              type="search"
              class="share-search-input"
              placeholder="搜索联系人或群聊"
              aria-label="搜索联系人或群聊"
              autofocus
              :disabled="sending"
            />
            <button
              v-if="query && !sending"
              type="button"
              class="share-search-clear"
              aria-label="清除搜索"
              @click="query = ''"
            >
              <i class="ri-close-circle-fill" aria-hidden="true" />
            </button>
          </div>

          <div class="share-section-label">最近聊天</div>

          <div class="share-target-list" role="group" aria-label="最近聊天">
            <button
              v-for="t in visible"
              :key="t.key"
              type="button"
              class="share-target-row"
              :class="{
                selected: isSelected(t),
                failed: failedKeys.has(t.key),
                sent: sentKeys.has(t.key),
              }"
              :aria-pressed="isSelected(t)"
              :disabled="sending || sentKeys.has(t.key)"
              @click="toggleTarget(t)"
            >
              <span
                class="share-checkbox"
                :class="{ checked: isSelected(t) || sentKeys.has(t.key) }"
                aria-hidden="true"
              >
                <i v-if="isSelected(t) || sentKeys.has(t.key)" class="ri-check-line" />
              </span>

              <GroupAvatar v-if="t.isGroup && t.roomData" :room="t.roomData" class="share-avatar" />
              <span v-else class="share-avatar share-avatar--direct" aria-hidden="true">
                <ChatAvatarImage :src="directAvatarSrc(t)">{{ t.initial }}</ChatAvatarImage>
              </span>

              <span class="share-target-meta">
                <span class="share-target-title">
                  <span class="share-target-name" :title="t.name">{{ t.name }}</span>
                  <span v-if="t.isGroup && t.memberCount" class="share-target-count">({{ t.memberCount }})</span>
                </span>
                <span class="share-target-detail">
                  <template v-if="t.isGroup">{{ t.detail ? `群聊 · ${t.detail}` : '群聊' }}</template>
                  <template v-else>{{ t.kind === '新私聊' ? '联系人 · 新私聊' : '私聊' }}</template>
                </span>
              </span>

              <span v-if="sentKeys.has(t.key)" class="share-target-badge share-target-badge--sent">
                已发送
              </span>
            </button>

            <p v-if="!visible.length" class="share-empty">
              {{ targets.length ? '没有匹配的联系人或群聊' : '暂无可分享的会话或联系人' }}
            </p>
          </div>
        </section>

        <section class="share-pane-right" aria-label="确认与留言">
          <div class="share-right-header">
            <span class="share-right-title">发送给</span>
            <span class="share-right-count">已选择 {{ selectedTargets.length }} 个聊天</span>
          </div>

          <div class="share-selected-list">
            <p v-if="!selectedTargets.length" class="share-selected-empty">
              请从左侧选择联系人或群聊
            </p>
            <div
              v-for="t in selectedTargets"
              :key="t.key"
              class="share-selected-item"
              :class="{ failed: failedKeys.has(t.key) }"
            >
              <GroupAvatar
                v-if="t.isGroup && t.roomData"
                :room="t.roomData"
                class="share-avatar share-avatar--sm"
              />
              <span
                v-else
                class="share-avatar share-avatar--direct share-avatar--sm"
                aria-hidden="true"
              >
                <ChatAvatarImage :src="directAvatarSrc(t)">{{ t.initial }}</ChatAvatarImage>
              </span>

              <span class="share-selected-name-wrap">
                <span class="share-selected-name" :title="t.name">{{ t.name }}</span>
                <span v-if="t.isGroup && t.memberCount" class="share-selected-count">({{ t.memberCount }})</span>
              </span>

              <span
                v-if="failedKeys.has(t.key)"
                class="share-target-badge share-target-badge--failed"
              >
                发送失败
              </span>

              <button
                type="button"
                class="share-remove-btn"
                :aria-label="`移除 ${t.name}`"
                :title="`移除 ${t.name}`"
                :disabled="sending"
                @click="removeTarget(t)"
              >
                <i class="ri-close-line" aria-hidden="true" />
              </button>
            </div>
          </div>

          <div class="share-compose-stack">
            <div class="share-preview-card">
              <template v-if="snapshot.kind === 'drawing'">
                <div class="share-preview-drawing-row">
                  <img class="drawing-preview" :src="previewUrl" :alt="snapshot.title" />
                  <div class="share-preview-drawing-meta">
                    <strong class="share-preview-title" :title="snapshot.title">{{ snapshot.title }}</strong>
                    <p class="share-preview-hint">画布 PNG 副本 · 仅展示当前已保存画面</p>
                  </div>
                </div>
              </template>
              <template v-else>
                <div class="share-preview-head">
                  <i :class="snapshotIcon" class="share-preview-icon" aria-hidden="true" />
                  <strong class="share-preview-title" :title="snapshot.kind === 'note' ? '小记' : snapshot.title">
                    {{ snapshot.kind === 'note' ? '小记' : snapshot.title }}
                  </strong>
                  <button
                    type="button"
                    class="share-preview-toggle"
                    :aria-expanded="previewExpanded"
                    @click="previewExpanded = !previewExpanded"
                  >
                    {{ previewExpanded ? '收起' : '预览正文' }}
                    <i
                      :class="previewExpanded ? 'ri-arrow-up-s-line' : 'ri-arrow-down-s-line'"
                      aria-hidden="true"
                    />
                  </button>
                </div>
                <pre v-if="previewExpanded" class="share-preview-text">{{ snapshot.text }}</pre>
                <p class="share-preview-hint">文字副本 · 不含图片附件，不同步后续修改</p>
              </template>
            </div>

            <textarea
              v-model="noteText"
              class="share-note-input"
              rows="2"
              maxlength="4000"
              placeholder="留言..."
              aria-label="留言"
              :disabled="sending"
              @compositionstart="noteComposing = true"
              @compositionend="noteComposing = false"
              @keydown="onNoteKeydown"
            />

            <p v-if="error" class="share-error" role="alert">{{ error }}</p>

            <div class="share-footer-actions">
              <WaoButton :disabled="sending" @click="emit('close')">取消</WaoButton>
              <WaoButton
                variant="primary"
                :disabled="!selectedTargets.length || sending"
                :loading="sending"
                @click="share"
              >
                {{ sending ? '发送中' : hasRetryTargets ? '重试发送' : '发送' }}
              </WaoButton>
            </div>
          </div>
        </section>
      </div>
    </div>
  </SettingsDialogShell>
</template>

<style scoped>
.share-shell {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  color: var(--wao-text);
  overflow: hidden;
}

.share-mobile-head {
  display: none;
  align-items: center;
  justify-content: space-between;
  gap: var(--wao-space-1);
  padding: max(12px, env(safe-area-inset-top)) var(--wao-space-2) 12px;
  border-bottom: 1px solid var(--wao-divider);
  background: var(--wao-bg-card);
  flex-shrink: 0;
}

.share-mobile-head h2 {
  margin: 0;
  font-size: var(--wao-font-section);
  font-weight: var(--wao-weight-heading);
  line-height: var(--wao-line-heading);
}

.share-mobile-close {
  display: inline-grid;
  place-items: center;
  width: 34px;
  height: 34px;
  padding: 0;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  color: var(--wao-text-3);
  cursor: pointer;
  font-size: var(--wao-font-section);
}

.share-mobile-close:disabled {
  opacity: 0.5;
  cursor: wait;
}

.share-dialog-state {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--wao-space-2);
  padding: var(--wao-space-3);
  text-align: center;
}

.share-state-text {
  margin: 0;
  display: inline-flex;
  align-items: center;
  gap: var(--wao-space-1);
  color: var(--wao-text-2);
}

.share-state-actions {
  display: flex;
  align-items: center;
  gap: var(--wao-space-1);
}

.share-spin {
  animation: share-spin 1s linear infinite;
}

@keyframes share-spin {
  to {
    transform: rotate(360deg);
  }
}

.share-split {
  flex: 1;
  display: flex;
  min-height: 0;
  min-width: 0;
}

.share-pane-left {
  flex: 0 0 310px;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--wao-bg-sub);
  border-right: 1px solid var(--wao-divider);
  padding: var(--wao-space-2) 12px 12px;
  gap: 10px;
}

.share-search-box {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 10px;
  min-height: 36px;
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  flex-shrink: 0;
}

.share-search-box:focus-within {
  border-color: var(--wao-primary);
}

.share-search-icon {
  color: var(--wao-text-3);
  flex-shrink: 0;
  font-size: var(--wao-font-body);
}

.share-search-input {
  flex: 1;
  min-width: 0;
  border: 0;
  background: transparent;
  color: var(--wao-text);
  font: inherit;
  padding: 6px 0;
  outline: none;
}

.share-search-input:focus-visible {
  outline: none;
}

.share-search-input::placeholder {
  color: var(--wao-text-weak);
}

.share-search-input::-webkit-search-cancel-button {
  display: none;
}

.share-search-clear {
  display: inline-grid;
  place-items: center;
  border: 0;
  padding: 0;
  background: transparent;
  color: var(--wao-text-weak);
  cursor: pointer;
  font-size: var(--wao-font-body);
}

.share-search-clear:hover {
  color: var(--wao-text-2);
}

.share-section-label {
  padding: 0 4px;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  flex-shrink: 0;
}

.share-target-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-right: 2px;
}

.share-target-row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-width: 0;
  padding: 8px 10px;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text);
  font: inherit;
  text-align: start;
  cursor: pointer;
}

.share-target-row:hover:not(:disabled) {
  background: var(--wao-bg-hover);
}

.share-target-row.selected {
  background: var(--wao-primary-soft);
  border-color: var(--wao-primary-line);
}

.share-target-row.sent {
  opacity: 0.72;
}

.share-target-row:disabled {
  cursor: default;
}

.share-checkbox {
  flex-shrink: 0;
  width: 18px;
  height: 18px;
  display: inline-grid;
  place-items: center;
  border: 1px solid var(--wao-line-strong);
  border-radius: var(--wao-radius-checkbox);
  background: var(--wao-bg-card);
  color: var(--wao-on-primary);
  font-size: var(--wao-font-caption);
}

.share-checkbox.checked {
  background: var(--wao-primary);
  border-color: var(--wao-primary);
}

.share-avatar,
.share-split :deep(.im-avatar) {
  flex-shrink: 0;
  width: 34px;
  height: 34px;
  display: inline-grid;
  place-items: center;
  overflow: hidden;
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
  border: 1px solid transparent;
  box-sizing: border-box;
}

.share-avatar--direct {
  border-radius: 50%;
  background: var(--wao-primary-soft);
  color: var(--wao-primary-text);
  border-color: var(--wao-primary-line);
}

.share-split :deep(.im-avatar.im-group) {
  border-radius: var(--wao-radius-control);
  background: var(--wao-primary);
  color: var(--wao-on-primary);
}

.share-avatar :deep(img),
.share-split :deep(.im-avatar img) {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  border-radius: inherit;
}

.share-split :deep(.im-group-monogram) {
  font-size: var(--wao-font-caption);
  line-height: 1;
  text-align: center;
  white-space: nowrap;
}

.share-avatar--sm,
.share-split :deep(.im-avatar.share-avatar--sm) {
  width: 28px;
  height: 28px;
  font-size: var(--wao-font-caption);
}

.share-target-meta {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.share-target-title {
  display: flex;
  align-items: baseline;
  gap: 4px;
  min-width: 0;
}

.share-target-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 500;
}

.share-target-count,
.share-selected-count {
  flex-shrink: 0;
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
}

.share-target-detail {
  font-size: var(--wao-font-caption);
  color: var(--wao-text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.share-target-badge {
  flex-shrink: 0;
  padding: 2px 6px;
  border-radius: var(--wao-radius-pill);
  font-size: var(--wao-font-caption);
  line-height: 1.3;
}

.share-target-badge--sent {
  background: var(--wao-success-bg);
  color: var(--wao-success-strong);
  border: 1px solid var(--wao-success-line);
}

.share-target-badge--failed {
  background: var(--wao-danger-bg);
  color: var(--wao-danger-strong);
  border: 1px solid var(--wao-danger-line);
}

.share-empty {
  margin: var(--wao-space-2) 0;
  text-align: center;
  color: var(--wao-text-3);
  font-size: var(--wao-font-help);
}

.share-pane-right {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--wao-bg-card);
}

.share-right-header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--wao-space-1);
  padding: var(--wao-space-2) var(--wao-space-2) 10px;
  flex-shrink: 0;
}

.share-right-title {
  font-size: var(--wao-font-section);
  font-weight: var(--wao-weight-heading);
  line-height: var(--wao-line-heading);
}

.share-right-count {
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
}

.share-selected-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 0 var(--wao-space-2) 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.share-selected-empty {
  margin: auto 0;
  padding: var(--wao-space-2) 0;
  text-align: center;
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
}

.share-selected-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 8px;
  border: 1px solid transparent;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  min-width: 0;
}

.share-selected-item.failed {
  border-color: var(--wao-danger-line);
  background: var(--wao-danger-bg);
}

.share-selected-name-wrap {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: baseline;
  gap: 4px;
}

.share-selected-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--wao-font-body);
}

.share-remove-btn {
  flex-shrink: 0;
  display: inline-grid;
  place-items: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-text-3);
  cursor: pointer;
  font-size: var(--wao-font-body);
}

.share-remove-btn:hover:not(:disabled) {
  background: var(--wao-bg-hover-2);
  color: var(--wao-text);
}

.share-remove-btn:disabled {
  opacity: 0.45;
  cursor: default;
}

.share-compose-stack {
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px var(--wao-space-2) var(--wao-space-2);
  border-top: 1px solid var(--wao-divider);
}

.share-preview-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  border: 1px solid var(--wao-line);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  min-width: 0;
}

.share-preview-head {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.share-preview-icon {
  flex-shrink: 0;
  color: var(--wao-primary-text);
  font-size: var(--wao-font-section);
}

.share-preview-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--wao-font-body);
  font-weight: var(--wao-weight-heading);
}

.share-preview-toggle {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px 6px;
  border: 0;
  border-radius: var(--wao-radius-control);
  background: transparent;
  color: var(--wao-primary-text);
  font: inherit;
  font-size: var(--wao-font-caption);
  cursor: pointer;
}

.share-preview-toggle:hover {
  background: var(--wao-primary-soft);
}

.share-preview-text {
  margin: 0;
  padding: 8px;
  max-height: 112px;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-family: inherit;
  font-size: var(--wao-font-help);
  line-height: 1.55;
  color: var(--wao-text-2);
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-divider);
  border-radius: var(--wao-radius-control);
}

.share-preview-drawing-row {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.drawing-preview {
  max-width: 112px;
  max-height: 72px;
  object-fit: contain;
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  border: 1px solid var(--wao-divider);
  flex-shrink: 0;
}

.share-preview-drawing-meta {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.share-preview-hint {
  margin: 0;
  font-size: var(--wao-font-caption);
  line-height: 1.45;
  color: var(--wao-text-3);
}

.share-note-input {
  box-sizing: border-box;
  width: 100%;
  min-height: 58px;
  max-height: 120px;
  padding: 8px 10px;
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-card);
  color: var(--wao-text);
  font: inherit;
  line-height: 1.5;
  resize: none;
  outline: none;
}

.share-note-input:focus {
  border-color: var(--wao-primary);
}

.share-note-input::placeholder {
  color: var(--wao-text-weak);
}

.share-error {
  margin: 0;
  font-size: var(--wao-font-help);
  line-height: 1.5;
  color: var(--wao-danger-strong);
}

.share-footer-actions {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}

/* 确认模式（RoomThread 内发送站内链接副本确认） */
.confirm-body {
  display: grid;
  gap: var(--wao-space-2);
  padding: var(--wao-space-3);
  color: var(--wao-text);
  overflow-wrap: anywhere;
  min-width: 0;
}

.confirm-body p {
  margin: 0;
  line-height: 1.6;
}

.confirm-hint {
  font-size: var(--wao-font-help);
  color: var(--wao-text-3);
}

.confirm-details {
  padding: var(--wao-space-2);
  border: 1px solid var(--wao-line-control);
  border-radius: var(--wao-radius-control);
  background: var(--wao-bg-sub);
  min-width: 0;
}

.confirm-details summary {
  cursor: pointer;
  font-weight: var(--wao-weight-heading);
}

.confirm-details summary i {
  color: var(--wao-primary-text);
}

.confirm-snapshot {
  white-space: pre-wrap;
  max-height: 30vh;
  overflow: auto;
  padding-top: var(--wao-space-1);
  color: var(--wao-text-2);
}

.confirm-body .drawing-preview {
  max-width: 100%;
  max-height: min(24dvh, 180px);
}

.confirm-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--wao-space-1);
  width: 100%;
}

:focus-visible {
  outline: 2px solid var(--wao-primary);
  outline-offset: 2px;
}

@media (max-width: 650px) {
  .share-mobile-head {
    display: flex;
  }

  .share-split {
    flex-direction: column;
  }

  .share-pane-left {
    flex: 1 1 46%;
    border-right: 0;
    border-bottom: 1px solid var(--wao-divider);
    padding: 10px var(--wao-space-2);
  }

  .share-pane-right {
    flex: 0 1 54%;
  }

  .share-right-header {
    padding: 10px var(--wao-space-2) 6px;
  }

  .share-selected-list {
    max-height: 112px;
    padding: 0 var(--wao-space-2) 8px;
  }

  .share-compose-stack {
    padding: 10px var(--wao-space-2) max(12px, env(safe-area-inset-bottom));
    gap: 8px;
  }
}

@media (pointer: coarse) {
  .share-target-row,
  .share-mobile-close {
    min-height: 44px;
  }

  .share-mobile-close {
    min-width: 44px;
  }

  .share-remove-btn {
    min-width: 36px;
    min-height: 36px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .share-spin {
    animation: none;
  }
}
</style>
