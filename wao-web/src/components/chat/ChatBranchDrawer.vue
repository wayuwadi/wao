<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import * as im from '@/api/conversations'
import { useConversations } from '@/stores/conversations'
import ChatAvatarImage from './ChatAvatarImage.vue'
import OrcaTwinMessageView from './OrcaTwinMessageView.vue'
import ChatAiAnswerView from './ChatAiAnswerView.vue'

const props = defineProps<{
  roomId: string
  rootSeq: number
  me: string
  people: im.Participant[]
  initialRootMessage?: im.Message | null
  initialSummary?: im.ThreadSummary | null
  canOperateTwin?: (meta: im.MessageMeta) => boolean
  avatarFor?: (senderId: string) => string | undefined
  formatTime?: (iso: string) => string
  twinActionBusy?: boolean
  aiActionBusy?: boolean
  isTodoConverted?: (seq: number) => boolean
  isNoteConverted?: (seq: number) => boolean
  isTodoBusy?: (seq: number) => boolean
  isNoteBusy?: (seq: number) => boolean
}>()

const emit = defineEmits<{
  close: []
  summaryUpdated: [rootSeq: number, summary: im.ThreadSummary | null]
  cancelTwin: [dispatchId: string]
  retryTwin: [dispatchId: string]
  cancelAi: [ask: im.AiAsk]
  retryAi: [ask: im.AiAsk]
  saveNote: [message: im.Message]
  toggleTodo: [message: im.Message]
  seen: [rootSeq: number, latestSeq: number]
  syncedMain: []
}>()

const store = useConversations()

const loading = ref(false)
const loadingOlder = ref(false)
const loadError = ref('')
const rootMessage = ref<im.Message | null>(props.initialRootMessage ?? null)
const originQuestion = ref<im.Message | null>(null)
const branchMessages = ref<im.Message[]>([])
const hasMore = ref(false)
const summary = ref<im.ThreadSummary | null>(props.initialSummary ?? props.initialRootMessage?.threadSummary ?? null)
const aiAskMap = ref<Map<number, im.AiAsk>>(new Map())

const draftText = ref('')
const sending = ref(false)
const sendError = ref('')
const composing = ref(false)
const autoContinueEnabled = ref(true)
const alsoSendToMain = ref(false)

const streamRef = ref<HTMLElement>()
const inputRef = ref<HTMLTextAreaElement>()

function isAiMessage(m: im.Message | null | undefined): boolean {
  return Boolean(m && m.senderId === 'bot:wao-ai')
}

function isTwinMessage(m: im.Message | null | undefined): boolean {
  return Boolean(m && m.meta?.kind === 'orca_twin')
}

function isTwinNotice(m: im.Message | null | undefined): boolean {
  return Boolean(m && m.meta?.kind === 'orca_twin_notice')
}

function avatarMonogram(name: string): string {
  const clean = (name || '').trim()
  return clean ? [...clean][0]! : '?'
}

function timeLabel(iso: string): string {
  if (props.formatTime) return props.formatTime(iso)
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function rootCardSummary(body: string | null | undefined): string {
  if (!body) return ''
  return body
    .replace(/\r\n/g, '\n')
    .replace(/```[\s\S]*?```/g, ' [代码片段] ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/^\s*#+\s+/gm, '')
    .replace(/([：:])\s*\n+\s*[-*+]\s+/g, '$1')
    .replace(/\n+\s*[-*+]\s+/g, '；')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/；+/g, '；')
    .replace(/([：:；。！？])\s*；/g, '$1')
    .replace(/\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

const boundTwinBotId = computed(() => {
  if (summary.value?.boundTwinBotId) return summary.value.boundTwinBotId
  if (rootMessage.value && isTwinMessage(rootMessage.value)) {
    return rootMessage.value.meta?.groupBotId || rootMessage.value.senderId.replace(/^bot:/, '')
  }
  return null
})

const boundTwinName = computed(() => {
  if (summary.value?.boundTwinName) return summary.value.boundTwinName
  if (rootMessage.value && isTwinMessage(rootMessage.value)) {
    return rootMessage.value.meta?.botName || rootMessage.value.author || '数字分身'
  }
  return null
})

const boundAi = computed(() => Boolean(summary.value?.boundAi || isAiMessage(rootMessage.value)))

const hasAutoTarget = computed(() => Boolean(boundTwinBotId.value || boundAi.value))

const autoTargetName = computed(() => {
  if (boundTwinBotId.value) return boundTwinName.value || '数字分身'
  if (boundAi.value) return 'WAO AI'
  return ''
})

const effectiveAutoTarget = computed<im.AutoContinueTarget>(() => {
  if (!hasAutoTarget.value || !autoContinueEnabled.value) return 'none'
  if (boundTwinBotId.value) return 'twin'
  if (boundAi.value) return 'ai'
  return 'none'
})

const totalCount = computed(() => {
  const fromSummary = summary.value?.replyCount ?? 0
  return Math.max(fromSummary, branchMessages.value.filter((m) => !m.recalled).length)
})

const inputPlaceholder = computed(() => {
  if (hasAutoTarget.value && autoContinueEnabled.value) {
    return `追问 ${autoTargetName.value}，回车发送…`
  }
  if (hasAutoTarget.value) {
    return '仅人工讨论，@ 可唤起分身…'
  }
  return '在当前分支回复，回车发送…'
})

function syncInputHeight() {
  const el = inputRef.value
  if (!el) return
  if (!draftText.value) {
    el.style.height = '40px'
    return
  }
  el.style.height = 'auto'
  el.style.height = `${Math.min(112, Math.max(40, el.scrollHeight))}px`
}

function scrollToBottom() {
  void nextTick(() => {
    const el = streamRef.value
    if (el) el.scrollTop = el.scrollHeight
  })
}

function mergeAiAsks(list?: im.AiAsk[]) {
  if (!list?.length) return
  const next = new Map(aiAskMap.value)
  for (const item of list) {
    next.set(item.answerSeq, item)
  }
  aiAskMap.value = next
}

async function loadThread(resetAutoDefault = false) {
  loading.value = true
  loadError.value = ''
  try {
    const page = await im.threadMessages(props.roomId, props.rootSeq, undefined, 50)
    rootMessage.value = page.rootMessage
    originQuestion.value = page.originQuestion ?? null
    branchMessages.value = page.messages ?? []
    hasMore.value = Boolean(page.hasMore)
    summary.value = page.threadSummary ?? null
    aiAskMap.value = new Map()
    mergeAiAsks(page.aiAsks)
    if (resetAutoDefault) {
      autoContinueEnabled.value = true
      alsoSendToMain.value = false
    }
    emit('summaryUpdated', props.rootSeq, summary.value)
    const latestSeq = branchMessages.value.reduce((max, item) => Math.max(max, item.seq), props.rootSeq)
    emit('seen', props.rootSeq, latestSeq)
    scrollToBottom()
  } catch (err) {
    loadError.value = err instanceof Error ? err.message : '分支消息加载失败，请重试'
  } finally {
    loading.value = false
  }
}

async function loadOlderMessages() {
  if (loadingOlder.value || !hasMore.value || !branchMessages.value.length) return
  const firstSeq = branchMessages.value[0]!.seq
  loadingOlder.value = true
  try {
    const page = await im.threadMessages(props.roomId, props.rootSeq, firstSeq, 50)
    const existing = new Set(branchMessages.value.map((m) => m.seq))
    const older = (page.messages ?? []).filter((m) => !existing.has(m.seq))
    branchMessages.value = [...older, ...branchMessages.value]
    hasMore.value = Boolean(page.hasMore)
    mergeAiAsks(page.aiAsks)
  } catch (err) {
    loadError.value = err instanceof Error ? err.message : '加载更早分支消息失败'
  } finally {
    loadingOlder.value = false
  }
}

function upsertBranchMessage(msg: im.Message, aiAsk?: im.AiAsk | null) {
  const idx = branchMessages.value.findIndex((item) => item.seq === msg.seq)
  if (idx >= 0) {
    const next = [...branchMessages.value]
    next[idx] = msg
    branchMessages.value = next
  } else {
    branchMessages.value = [...branchMessages.value, msg].sort((a, b) => a.seq - b.seq)
    scrollToBottom()
  }
  if (aiAsk) {
    const next = new Map(aiAskMap.value)
    next.set(aiAsk.answerSeq, aiAsk)
    aiAskMap.value = next
  }
  emit('seen', props.rootSeq, msg.seq)
}

async function sendReply() {
  const text = draftText.value.trim()
  if (!text || sending.value) return
  sending.value = true
  sendError.value = ''
  const nonce = `br_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
  const target = effectiveAutoTarget.value
  const syncToMain = alsoSendToMain.value
  try {
    const seq = await im.send(props.roomId, {
      nonce,
      body: text,
      threadRootSeq: props.rootSeq,
      autoContinueTarget: target,
      ...(target === 'twin' && boundTwinBotId.value ? { autoContinueTwinBotId: boundTwinBotId.value } : {}),
      ...(syncToMain ? { alsoSendToMain: true } : {}),
    })
    draftText.value = ''
    alsoSendToMain.value = false
    if (syncToMain) {
      emit('syncedMain')
    }
    const selfName = props.people.find((p) => p.memberId === props.me)?.name || '我'
    if (!branchMessages.value.some((m) => m.seq === seq)) {
      upsertBranchMessage({
        seq,
        senderId: props.me,
        author: selfName,
        body: text,
        replySeq: null,
        quote: null,
        fileName: null,
        mediaType: null,
        createdAt: new Date().toISOString(),
        revision: 0,
        recalled: false,
        nonce,
        threadRootSeq: props.rootSeq,
      })
    }
    // 若开启了自动续聊，立即拉取一次最新分支流以承接即时占位卡（SSE 同样会实时推送）
    if (target === 'twin' || target === 'ai') {
      void loadThread(false)
    } else {
      const nextCount = branchMessages.value.filter((m) => !m.recalled).length
      const nextNames = [selfName, ...(summary.value?.participantNames ?? []).filter((n) => n !== selfName)].slice(0, 4)
      const nextSummary: im.ThreadSummary = {
        rootSeq: props.rootSeq,
        replyCount: nextCount,
        participantNames: nextNames,
        latestReplyAt: new Date().toISOString(),
        boundTwinBotId: boundTwinBotId.value,
        boundTwinName: boundTwinName.value,
        boundAi: boundAi.value,
        generating: Boolean(summary.value?.generating),
      }
      summary.value = nextSummary
      emit('summaryUpdated', props.rootSeq, nextSummary)
    }
  } catch (err) {
    // 失败保护草稿：绝不清空 draftText，提供原位错误与重试
    sendError.value = err instanceof Error ? err.message : '发送分支回复失败，草稿已保留'
  } finally {
    sending.value = false
  }
}

function onInputKeydown(event: KeyboardEvent) {
  if (event.key === 'Enter' && !event.shiftKey && !composing.value && !event.isComposing) {
    event.preventDefault()
    void sendReply()
  }
}

function onWindowKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.stopPropagation()
    emit('close')
  }
}

watch(
  () => [props.roomId, props.rootSeq] as const,
  () => {
    rootMessage.value = props.initialRootMessage ?? null
    summary.value = props.initialSummary ?? props.initialRootMessage?.threadSummary ?? null
    originQuestion.value = null
    branchMessages.value = []
    sendError.value = ''
    void loadThread(true)
  },
  { immediate: true },
)

watch(
  () => store.threadMessageHint,
  (hint) => {
    if (!hint || hint.roomId !== props.roomId || hint.rootSeq !== props.rootSeq) return
    if (hint.message) {
      upsertBranchMessage(hint.message, hint.aiAsk)
    }
  },
)

watch(
  () => store.threadSummaryHint,
  (hint) => {
    if (!hint || hint.roomId !== props.roomId || hint.rootSeq !== props.rootSeq) return
    summary.value = hint.threadSummary
    emit('summaryUpdated', props.rootSeq, hint.threadSummary)
  },
)

watch(draftText, () => {
  void nextTick(syncInputHeight)
})

onMounted(() => {
  window.addEventListener('keydown', onWindowKeydown)
  void nextTick(() => {
    syncInputHeight()
    inputRef.value?.focus()
  })
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onWindowKeydown)
})
</script>

<template>
  <div class="im-branch-backdrop" aria-hidden="true" @click="emit('close')" />
  <aside
    class="im-branch-drawer"
    role="complementary"
    aria-label="分支回复"
    data-testid="chat-branch-drawer"
  >
    <header class="im-branch-head">
      <div class="im-branch-title-group">
        <i class="ri-chat-3-line im-branch-head-icon" aria-hidden="true" />
        <strong class="im-branch-title">分支回复</strong>
        <span class="im-branch-count" data-testid="branch-drawer-count">{{ totalCount }} 条</span>
      </div>
      <button
        type="button"
        class="im-icon im-branch-close"
        aria-label="关闭分支回复"
        title="关闭（Esc）"
        @click="emit('close')"
      >
        <i class="ri-close-line" aria-hidden="true" />
      </button>
    </header>

    <div v-if="rootMessage" class="im-branch-root-pin" data-testid="branch-root-pin">
      <div v-if="originQuestion" class="im-branch-origin-row">
        <span class="im-branch-origin-label">原提问 · {{ originQuestion.author }}</span>
        <span class="im-branch-origin-text">{{ originQuestion.body }}</span>
      </div>
      <div
        v-if="isTwinMessage(rootMessage) || isAiMessage(rootMessage)"
        class="im-branch-card is-pinned im-branch-root-card"
        :class="{ 'is-twin': isTwinMessage(rootMessage), 'is-ai': isAiMessage(rootMessage) }"
        data-testid="branch-pinned-root-card"
      >
        <div class="im-branch-root-meta">
          <span class="im-branch-root-author">
            <span
              class="im-branch-avatar"
              :class="{ 'is-twin': isTwinMessage(rootMessage), 'is-ai': isAiMessage(rootMessage) }"
              aria-hidden="true"
            >
              <i v-if="isAiMessage(rootMessage)" class="ri-sparkling-2-line" />
              <i v-else class="ri-sparkling-2-fill" />
            </span>
            <span>{{ rootMessage.author }}</span>
            <span v-if="isTwinMessage(rootMessage)" class="im-bot-badge">
              <i class="ri-sparkling-2-fill" aria-hidden="true" />分身
            </span>
            <span v-else class="im-bot-badge">
              <i class="ri-sparkling-2-line" aria-hidden="true" />AI
            </span>
            <span class="im-branch-root-tag">首答卡</span>
          </span>
          <time class="im-branch-root-time">{{ timeLabel(rootMessage.createdAt) }}</time>
        </div>
        <p class="im-branch-root-body im-branch-root-clamp">
          {{ rootCardSummary(rootMessage.body) || rootMessage.fileName || '原消息' }}
        </p>
      </div>
      <template v-else>
        <div class="im-branch-root-meta">
          <span class="im-branch-root-author">根消息 · {{ rootMessage.author }}</span>
          <time class="im-branch-root-time">{{ timeLabel(rootMessage.createdAt) }}</time>
        </div>
        <p class="im-branch-root-body im-branch-root-clamp">
          {{ rootMessage.body || rootMessage.fileName || '原消息' }}
        </p>
      </template>
    </div>

    <div class="im-branch-ctx-bar" role="status" data-testid="branch-context-bar">
      <span class="im-branch-ctx-main">
        <i class="ri-shield-check-line" aria-hidden="true" />
        <span>纯净上下文：仅含本分支 · 0 主聊闲聊</span>
      </span>
      <span class="im-branch-ctx-badge">隔离态 ✓</span>
    </div>

    <div class="im-branch-stream-wrap">
      <div ref="streamRef" class="im-branch-stream im-scroll" role="log" aria-label="分支消息流">
      <div v-if="loadError" class="im-branch-alert" role="alert">
        <span>{{ loadError }}</span>
        <button type="button" class="im-branch-retry-link" @click="loadThread(false)">重试</button>
      </div>
      <button
        v-if="hasMore"
        type="button"
        class="im-branch-more"
        :disabled="loadingOlder"
        @click="loadOlderMessages"
      >
        {{ loadingOlder ? '加载中…' : '加载更早分支回复' }}
      </button>
      <p v-if="loading && !branchMessages.length" class="im-branch-empty" aria-busy="true">正在加载分支回复…</p>
      <p v-else-if="!branchMessages.length" class="im-branch-empty">
        暂无分支回复 · 在下方输入即可开启独立纯净讨论
      </p>

      <article
        v-for="msg in branchMessages"
        :key="msg.seq"
        class="im-branch-msg"
        :class="{
          'is-own': msg.senderId === me,
          'is-card': isTwinMessage(msg) || isAiMessage(msg),
          'is-notice': isTwinNotice(msg),
        }"
        :data-branch-seq="msg.seq"
      >
        <div v-if="isTwinNotice(msg) && !msg.recalled" class="im-twin-notice" role="status">
          <i class="ri-shield-keyhole-line" aria-hidden="true" />
          <span>{{ msg.body }}</span>
        </div>
        <div v-else-if="msg.recalled" class="im-branch-recalled">
          {{ msg.senderId === me ? '你撤回了一条分支回复' : `${msg.author} 撤回了一条分支回复` }}
        </div>
        <template v-else>
          <div class="im-branch-msg-meta">
            <span
              class="im-branch-avatar"
              :class="{ 'is-twin': isTwinMessage(msg), 'is-ai': isAiMessage(msg) }"
              aria-hidden="true"
            >
              <i v-if="isAiMessage(msg)" class="ri-sparkling-2-line" />
              <i v-else-if="isTwinMessage(msg)" class="ri-sparkling-2-fill" />
              <ChatAvatarImage v-else :src="avatarFor ? avatarFor(msg.senderId) : ''">
                {{ avatarMonogram(msg.author) }}
              </ChatAvatarImage>
            </span>
            <span class="im-branch-author">
              {{ msg.author }}
              <span v-if="isTwinMessage(msg)" class="im-bot-badge">
                <i class="ri-sparkling-2-fill" aria-hidden="true" />分身
              </span>
              <span v-else-if="isAiMessage(msg)" class="im-bot-badge">
                <i class="ri-sparkling-2-line" aria-hidden="true" />AI
              </span>
            </span>
            <time class="im-branch-time">{{ timeLabel(msg.createdAt) }}</time>
          </div>

          <div v-if="isTwinMessage(msg) && msg.meta" class="im-branch-card is-twin">
            <OrcaTwinMessageView
              :body="msg.body"
              :meta="msg.meta"
              :can-operate="canOperateTwin ? canOperateTwin(msg.meta) : false"
              :busy="twinActionBusy"
              in-branch
              @cancel="emit('cancelTwin', $event)"
              @retry="emit('retryTwin', $event)"
              @save-note="emit('saveNote', msg)"
            />
          </div>
          <div v-else-if="isAiMessage(msg)" class="im-branch-card is-ai">
            <ChatAiAnswerView
              :body="msg.body"
              :ask="aiAskMap.get(msg.seq)"
              :busy="aiActionBusy"
              in-branch
              @cancel="emit('cancelAi', $event)"
              @retry="emit('retryAi', $event)"
              @save-note="emit('saveNote', msg)"
            />
          </div>
          <div v-else class="im-branch-bubble">
            {{ msg.body }}
          </div>
          <div class="im-branch-msg-actions" role="group" aria-label="分支消息操作">
            <button
              type="button"
              class="im-branch-act-btn"
              :class="{ 'is-active': isTodoConverted ? isTodoConverted(msg.seq) : false }"
              :aria-pressed="isTodoConverted ? isTodoConverted(msg.seq) : false"
              :disabled="isTodoBusy ? isTodoBusy(msg.seq) : false"
              data-testid="branch-msg-todo-btn"
              @click="emit('toggleTodo', msg)"
            >
              <i
                :class="isTodoConverted && isTodoConverted(msg.seq) ? 'ri-checkbox-circle-fill' : 'ri-checkbox-circle-line'"
                aria-hidden="true"
              />
              <span>{{ isTodoConverted && isTodoConverted(msg.seq) ? '已转待办' : '转待办' }}</span>
            </button>
            <button
              v-if="!isTwinMessage(msg) && !isAiMessage(msg)"
              type="button"
              class="im-branch-act-btn"
              :class="{ 'is-active': isNoteConverted ? isNoteConverted(msg.seq) : false }"
              :aria-pressed="isNoteConverted ? isNoteConverted(msg.seq) : false"
              :disabled="isNoteBusy ? isNoteBusy(msg.seq) : false"
              data-testid="branch-msg-note-btn"
              @click="emit('saveNote', msg)"
            >
              <i
                :class="isNoteConverted && isNoteConverted(msg.seq) ? 'ri-sticky-note-fill' : 'ri-sticky-note-line'"
                aria-hidden="true"
              />
              <span>{{ isNoteConverted && isNoteConverted(msg.seq) ? '已转小记' : '转小记' }}</span>
            </button>
          </div>
        </template>
      </article>
      </div>
    </div>

    <footer class="im-branch-composer">
      <div
        v-if="hasAutoTarget"
        class="im-branch-auto-bar"
        :class="{ 'is-manual': !autoContinueEnabled }"
        data-testid="branch-auto-bar"
      >
        <span class="im-branch-auto-text">
          <i
            :class="autoContinueEnabled ? 'ri-sparkling-2-line' : 'ri-user-voice-line'"
            aria-hidden="true"
          />
          <template v-if="autoContinueEnabled">
            免重复 @，自动续聊 {{ autoTargetName }}
          </template>
          <template v-else>
            仅人工讨论 · 不自动唤起「{{ autoTargetName }}」
          </template>
        </span>
        <button
          type="button"
          class="im-branch-auto-toggle"
          :class="{ 'is-on': autoContinueEnabled }"
          :aria-pressed="autoContinueEnabled"
          data-testid="branch-auto-toggle"
          @click="autoContinueEnabled = !autoContinueEnabled"
        >
          {{ autoContinueEnabled ? '仅人工讨论' : `续聊 ${autoTargetName}` }}
        </button>
      </div>
      <div v-else class="im-branch-plain-hint">
        <span>独立分支讨论 · 不刷屏主聊（手敲 @ 可唤醒分身）</span>
      </div>

      <p v-if="sendError" class="im-branch-send-error" role="alert">
        <span>{{ sendError }}</span>
        <button type="button" class="im-branch-retry-link" @click="sendReply">重试</button>
      </p>

      <div class="im-branch-input-row">
        <textarea
          ref="inputRef"
          v-model="draftText"
          class="im-branch-input"
          rows="1"
          :placeholder="inputPlaceholder"
          aria-label="输入分支回复内容"
          :disabled="sending"
          @input="syncInputHeight"
          @compositionstart="composing = true"
          @compositionend="composing = false"
          @keydown="onInputKeydown"
        />
        <button
          type="button"
          class="im-branch-send-btn"
          :disabled="sending || !draftText.trim()"
          data-testid="branch-send-btn"
          @click="sendReply"
        >
          {{ sending ? '发送中' : '发送' }}
        </button>
      </div>

      <div class="im-branch-send-foot">
        <label class="im-branch-sync-main" :class="{ 'is-checked': alsoSendToMain }">
          <input
            v-model="alsoSendToMain"
            type="checkbox"
            class="im-branch-sync-check"
            data-testid="branch-also-send-main"
            :disabled="sending"
          />
          <span>同时发送到主会话</span>
        </label>
      </div>
    </footer>
  </aside>
</template>
