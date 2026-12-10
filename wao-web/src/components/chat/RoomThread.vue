<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import * as im from '@/api/conversations'
import type { Member } from '@/types'
import { useConversationOutbox } from '@/stores/conversationOutbox'
import { useSessionStore } from '@/stores/session'
import { useConversations } from '@/stores/conversations'
import { useDataStore } from '@/stores/data'
import { createVisibilityPoller } from '@/composables/visibilityPolling'
import ContextActionMenu from '@/components/ui/ContextActionMenu.vue'
import MessageReadReceipt from './MessageReadReceipt.vue'
import { copyText } from '@/utils/clipboard'
import type { ContextAction } from '@/types/contextAction'
import { useConfirmAction } from '@/composables/confirmAction'
import ConfirmActionDialog from '@/components/ui/ConfirmActionDialog.vue'
import RoomCall from './RoomCall.vue'
import ChatRichEditor from './ChatRichEditor.vue'
import ReactionPalette from './ReactionPalette.vue'
import ReactionBadge from './ReactionBadge.vue'
import GroupConversationTabs from './GroupConversationTabs.vue'
import GroupMembers from './GroupMembers.vue'
import GroupProfile from './GroupProfile.vue'
import GroupAvatar from './GroupAvatar.vue'
import GroupBots from './GroupBots.vue'
import { accessAttachmentDraft } from '@/utils/chatAttachmentDrafts'
import { safeChatHtml } from '@/utils/chatFormatting'
import ChatEmojiPicker from './ChatEmojiPicker.vue'
import { prepareChatEmoji, type ChatEmoji, emojiLabel, isChatEmoji } from '@/utils/chatEmoji'
import ChatImage from './ChatImage.vue'
import { chatImageType } from '@/utils/chatImage'
import WaoButton from '@/components/ui/WaoButton.vue'
import { conversationNoteDrafts, selectionKey } from '@/utils/conversationNoteDrafts'
import { toast } from '@/composables/toast'
const { confirmation, confirmAction, dismissConfirmation } = useConfirmAction()
const props = defineProps<{
  room: im.Room
  people: im.Participant[]
  title: string
  contacts: Member[]
  visible: boolean
}>()
const emit = defineEmits(['back', 'appearance', 'group', 'shine', 'contacts'])
const store = useConversations(),
  session = useSessionStore(),
  data = useDataStore(),
  router = useRouter()
const account = session.account?.accountId,
  me = session.userId,
  id = props.room.id
const isOwner = computed(() => me === props.room.ownerId)
const canManage = computed(() => isOwner.value || props.people.some(p => p.memberId === me && p.groupAdmin))
const outbox = useConversationOutbox()
const outgoing = computed(() =>
  outbox.entries.filter((e) => e.roomId === id && e.joinedSeq === props.room.joinedSeq),
)
const cached = store.recentPage(props.room)
const rows = ref<im.Message[]>([...(cached?.page.messages ?? [])]),
  reactions = ref<im.Reaction[]>([...(cached?.page.reactions ?? [])]),
  ready = ref(!!cached),
  issue = ref(''),
  failure = ref('')
const renderedHtml = computed(() => {
  const sanitized = new Map<string, string>()
  const add = (html?: string | null) => {
    if (html && !sanitized.has(html)) sanitized.set(html, safeChatHtml(html))
  }
  rows.value.forEach(message => add(message.richBody))
  outgoing.value.forEach(message => add(message.draft.richBody))
  return sanitized
})
const stream = ref<HTMLElement>(),
  editor = ref<HTMLTextAreaElement>(),
  picker = ref<HTMLInputElement>()
const groupTabActive = ref(false)
const drawer = ref(''),
  editing = ref<im.Message>(),
  editText = ref(''),
  reply = ref<number>()
const query = ref(''),
  results = ref<im.Message[]>([]),
  searching = ref(false),
  found = ref(false),
  highlight = ref(0)
const avatarFor = (member: string) => {
  const version = props.people.find(p => p.memberId === member)?.avatarVersion
  return version ? im.avatarUrl(member,version) : undefined
}
const headingAvatar = computed(() => props.room.direct && avatarFor(props.people.find(p => p.memberId !== me)?.memberId || ''))
const busy = ref(false),
  attachments = ref<{ key: string; file: File }[]>([]),
  emoji = ref(false)
const emojiMounted = ref(false)
const subject = ref('')
const expanded = ref(false), formatted = ref(false), showFormat = ref(false), richBody = ref('')
const rich = ref<InstanceType<typeof ChatRichEditor>>()
const reactionAnchor = ref<HTMLElement>(), reactionMessage = ref<im.Message>()
let closeReactionTimer: ReturnType<typeof setTimeout>
function matchTouch() { return matchMedia('(pointer:coarse)').matches }
function documentFocusReaction() { document.querySelector<HTMLButtonElement>('.im-reaction-palette button')?.focus() }
function keepReactions() { clearTimeout(closeReactionTimer) }
function closeReactions() { keepReactions(); reactionMessage.value = undefined; reactionAnchor.value = undefined }
function leaveReactions() { keepReactions(); closeReactionTimer = setTimeout(closeReactions,240) }
function openReactions(event: Event, message: im.Message) {
  keepReactions()
  reactionMessage.value = message
  reactionAnchor.value = event.currentTarget as HTMLElement
}
function chooseReaction(value: string) {
  const message = reactionMessage.value
  closeReactions()
  if (message) void reactTo(message,value)
}
const toolsMenu = ref<InstanceType<typeof ContextActionMenu>>()
const shortcutKey = 'wao.im.sendShortcut.' + me
const shiftSend = ref(localStorage.getItem(shortcutKey) === 'shift')
function toggleFormat() {
  showFormat.value = !showFormat.value
  formatted.value = true
  void nextTick(() => rich.value?.focus())
}
function expand() {
  expanded.value = !expanded.value
  if (expanded.value) { formatted.value = true; showFormat.value = true }
  void nextTick(() => rich.value?.focus())
}
function insertText(text: string) {
  if (formatted.value) rich.value?.insert(text)
  else {
    const el = editor.value
    const start = el?.selectionStart ?? draft.value.length, end = el?.selectionEnd ?? start
    draft.value = draft.value.slice(0,start) + text + draft.value.slice(end)
    void nextTick(() => { el?.focus(); el?.setSelectionRange(start + text.length,start + text.length) })
  }
}
function pick(accept: string) {
  if (picker.value) { picker.value.accept = accept; picker.value.click() }
}
function toolActions(event: MouseEvent, label: string, items: ContextAction[]) {
  void toolsMenu.value?.openAt(event,label,items,event.currentTarget as HTMLElement)
}
function sendOptions(event: MouseEvent) {
  toolActions(event,'发送快捷键',[false,true].map(shift => ({
    id: String(shift), label: shift ? 'Shift + Enter 发送' : 'Enter 发送', checked: shift === shiftSend.value,
    run: () => { shiftSend.value = shift; localStorage.setItem(shortcutKey,shift ? 'shift' : 'enter') },
  })))
}
function mentions(event: MouseEvent) {
  toolActions(event,'提及成员',props.people.map(p => ({ id:p.memberId, label:p.name, run: () => insertText('@' + p.name + ' ') })))
}
async function capture() {
  let media: MediaStream | undefined
  try {
    if (!navigator.mediaDevices?.getDisplayMedia) throw Error('当前环境请使用系统截图快捷键，截图后粘贴到输入框')
    media = await navigator.mediaDevices.getDisplayMedia({ video: true })
    const video = document.createElement('video')
    video.srcObject = media
    await video.play()
    const canvas = document.createElement('canvas')
    canvas.width = video.videoWidth; canvas.height = video.videoHeight
    canvas.getContext('2d')?.drawImage(video,0,0)
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve,'image/png'))
    if (blob && active()) attach(new File([blob],'截图.png',{type:'image/png'}))
  } catch (error) { if (!(error instanceof DOMException && error.name === 'NotAllowedError')) failure.value = reporting(error) }
  finally { media?.getTracks().forEach(track => track.stop()) }
}
function extras(event: MouseEvent) {
  toolActions(event,'添加',[
    { id:'image',label:'发送图片',icon:'ri-image-line',run:() => pick('image/*') },
    { id:'file',label:'发送文件',icon:'ri-attachment-line',run:() => pick('') },
    { id:'voice',label:'录制语音',icon:'ri-mic-line',disabled:waiting.value || !!attachments.value.length,run:voice },
  ])
}
const forwarding = ref<im.Message>(),
  forwardKey = ref(''),
  thread = ref(0),
  draftChanged = ref(false)
const branch = computed(() =>
  rows.value.filter((m) => m.seq === thread.value || m.replySeq === thread.value),
)
function startForward(m: im.Message) {
  forwarding.value = m
  forwardKey.value = crypto.randomUUID()
  panel('forward')
}
function forward(target: im.Room) {
  const item = forwarding.value
  if (!item || !item.body || item.recalled) return
  const name = target.direct
    ? store.state.people.find((p) => p.roomId === target.id && p.memberId !== me)?.name
    : target.title
  confirmAction({
    title: '转发文字',
    description: '将以下内容发送到「' + name + '」？\\n' + item.body,
    confirmLabel: '转发',
    danger: false,
    run: async () => {
      await im.send(target.id, { body: item.body, richBody: item.richBody, nonce: forwardKey.value })
      if (active()) {
        drawer.value = ''
        toast('已转发')
        await store.refresh()
      }
    },
  })
}
const summary = ref(''),
  thinking = ref(false),
  selected = ref<number[]>([]),
  noteId = ref(''),
  saved = ref(false)
const choosing = ref(false),
  hasOlder = ref((rows.value[0]?.seq ?? 0) > props.room.joinedSeq + 1),
  older = ref(false),
  away = ref(false),
  newCount = ref(0)
const noteDrafts = conversationNoteDrafts(me, id, props.room.joinedSeq)
let noteSelection = ''
const draftKey = 'wao.im.draft.' + me + '.' + id + '.' + props.room.joinedSeq
const draft = ref(''),
  token = ref(crypto.randomUUID()),
  emojis = ['👍', '❤️', '😂', '🎉', '👀', '✅']
let alive = true,
  request = 0,
  readTo = props.room.readSeq,
  searchId = 0
const call = ref<'audio' | 'video'>(),
  offer = computed(() => store.state.calls.find((c) => c.roomId === id))
const recording = ref(false),
  waiting = ref(false),
  elapsed = ref(0)
let recorder: MediaRecorder | undefined, limit: ReturnType<typeof setInterval>
function stopVoice(discard = false) {
  clearInterval(limit)
  recording.value = false
  if (!recorder) return
  if (discard) recorder.onstop = null
  if (recorder.state !== 'inactive') recorder.stop()
  recorder.stream.getTracks().forEach((t) => t.stop())
  recorder = undefined
}
async function voice() {
  if (recording.value) {
    stopVoice()
    return
  }
  if (waiting.value || attachments.value.length) return
  waiting.value = true
  failure.value = ''
  let voiceStream: MediaStream | undefined
  try {
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder)
      throw new Error('当前环境不支持录音')
    voiceStream = await navigator.mediaDevices.getUserMedia({ audio: true })
    if (!active() || !stream.value?.getClientRects().length) {
      voiceStream.getTracks().forEach((t) => t.stop())
      return
    }
    const media = new MediaRecorder(voiceStream),
      chunks: Blob[] = []
    recorder = media
    elapsed.value = 0
    media.ondataavailable = (e) => {
      if (e.data.size) chunks.push(e.data)
    }
    media.onstop = () => {
      if (!active()) return
      const type = media.mimeType.split(';')[0] || 'audio/webm'
      attach(
        new File(
          chunks,
          '语音-' + Date.now() + '.' + (type === 'audio/mp4' ? 'm4a' : type.split('/')[1]),
          { type },
        ),
      )
    }
    media.onerror = () => {
      stopVoice(true)
      failure.value = '录音失败，请重新录制'
    }
    media.start()
    recording.value = true
    limit = setInterval(() => {
      if (++elapsed.value >= 120) stopVoice()
    }, 1000)
  } catch (e) {
    voiceStream?.getTracks().forEach((t) => t.stop())
    failure.value = reporting(e)
  } finally {
    waiting.value = false
  }
}
function leaveMedia() {
  stopVoice(true)
  call.value = undefined
}
watch(
  () => router.currentRoute.value.name,
  (n) => {
    if (!['communication', 'communication-window'].includes(String(n))) leaveMedia()
  },
)
watch(
  () => props.visible,
  (v) => {
    if (!v) {
      resetIntent()
      leaveMedia()
    }
  },
)
const active = () => alive && me === session.userId && account === session.account?.accountId && !session.recoveryRequired
const mine = (m: im.Message) => m.senderId === me
const body = (m: im.Message) => (m.recalled ? '消息已撤回' : m.body || m.fileName || '')
const caption = (seq?: number) => bodyOf(rows.value.find((m) => m.seq === seq))
const bodyOf = (m?: im.Message) => (m ? m.author + ' · ' + body(m) : '原消息')
const time = (s: string) =>
  new Date(s).toDateString() === new Date().toDateString()
    ? s.slice(11, 16)
    : s.slice(5, 16).replace('T', ' ')
const messageMenu = ref<InstanceType<typeof ContextActionMenu>>()
const reactionGroups = computed(() => {
  const result = new Map<number, Map<string, string[]>>()
  const names = new Map(props.people.map(p => [p.memberId, p.name]))
  for (const r of reactions.value) {
    const group = result.get(r.seq) ?? new Map<string, string[]>()
    const members = group.get(r.emoji) ?? []
    members.push(names.get(r.memberId) || '已离群成员')
    group.set(r.emoji, members)
    result.set(r.seq, group)
  }
  return result
})
async function reactTo(m: im.Message, emoji: string) {
  if (busy.value) return
  const own = (r: im.Reaction) => r.seq === m.seq && r.memberId === me
  const previous = reactions.value.find(own)
  const next = previous?.emoji === emoji ? '' : emoji
  reactions.value = reactions.value.filter(r => !own(r))
  if (next) reactions.value.push({ seq: m.seq, memberId: me, emoji: next })
  busy.value = true
  try { await im.react(id, m.seq, next) }
  catch (e) {
    reactions.value = reactions.value.filter(r => !own(r))
    if (previous) reactions.value.push(previous)
    failure.value = reporting(e)
  } finally { busy.value = false }
}
function showMessageMenu(event: MouseEvent | KeyboardEvent, m: im.Message) {
  if (m.recalled || editing.value?.seq === m.seq) return
  event.preventDefault()
  const items: ContextAction[] = [
    { id: 'copy', label: m.body ? '复制文字' : '复制文件名', icon: 'ri-file-copy-line', run: () => copyText(body(m)) },
    ...emojis.map(e => ({
      id: e,
      label: e,
      quickGroup: '表情回复',
      checked: reactions.value.some(r => r.seq === m.seq && r.memberId === me && r.emoji === e),
      run: () => reactTo(m, e),
    })),
    { id: 'reply', label: '引用回复', icon: 'ri-reply-line', run: () => quote(m) },
    { id: 'forward', label: '转发文字', icon: 'ri-share-forward-line', disabled: !m.body, run: () => startForward(m) },
    { id: 'thread', label: '查看讨论', icon: 'ri-discuss-line', run: () => { thread.value = m.replySeq || m.seq; panel('thread') } },
    { id: 'select', label: '多选', icon: 'ri-checkbox-multiple-line', separatorBefore: true,
      run: () => { choosing.value = true; selected.value = [m.seq] } },
    { id: 'note', label: '转小记', icon: 'ri-sticky-note-line', disabled: !m.body, run: () => prepare(m.seq) },
  ]
  if (!props.room.direct) items.push({ id:'pin-message', label:'Pin 消息', icon:'ri-pushpin-line', run:() => action(() => im.pinMessage(id,m.seq,true)) })
  if (mine(m)) {
    if (m.body) items.push({ id: 'edit', label: '编辑消息', icon: 'ri-edit-line', separatorBefore: true,
      run: () => { editing.value = m; editText.value = m.body } })
    items.push({ id: 'recall', label: '撤回消息', icon: 'ri-arrow-go-back-line', danger: true,
      run: () => { confirmAction({ title: '撤回消息', description: '会话成员将看到撤回提示。', confirmLabel: '撤回',
        run: () => action(() => im.change(id, m, '', true)) }) } })
  }
  const anchor = event.type !== 'contextmenu' && event.currentTarget instanceof HTMLElement ? event.currentTarget : undefined
  void messageMenu.value?.openAt(event, '消息', items, anchor)
}
const chosen = computed(() =>
  rows.value.filter((m) => selected.value.includes(m.seq) && !m.recalled && m.body),
)
const reporting = (e: unknown) => (e instanceof Error ? e.message : '网络不可用，请稍后重试')
function persist() {
  try {
    if (draft.value || reply.value || subject.value)
      sessionStorage.setItem(
        draftKey,
        JSON.stringify({ body: draft.value, subject: subject.value, richBody: richBody.value, reply: reply.value, nonce: token.value }),
      )
    else sessionStorage.removeItem(draftKey)
  } catch {
    failure.value = '草稿仅保留在当前页面'
  }
}
try {
  const d = JSON.parse(sessionStorage.getItem(draftKey) || 'null')
  if (d) {
    draft.value = d.body
    subject.value = d.subject || ''
    richBody.value = d.richBody || ''
    formatted.value = !!richBody.value || !!subject.value
    reply.value = d.reply
    token.value = d.nonce
  }
} catch {
  /* 忽略损坏的草稿 */
}
watch(
  [draft, reply, attachments, richBody, subject],
  () => {
    token.value = crypto.randomUUID()
    persist()
  },
  { flush: 'sync' },
)
let attachmentsTouched = false
if (typeof indexedDB !== 'undefined') {
  void accessAttachmentDraft(draftKey).then(files => {
    if (alive && !attachmentsTouched && files.length) attachments.value = files.map(file => ({ key:crypto.randomUUID(),file }))
  }).catch(() => { if (alive) failure.value = '无法读取上次的附件草稿' })
  watch(attachments, entries => {
    attachmentsTouched = true
    void accessAttachmentDraft(draftKey,entries.map(e => e.file)).catch(() => { if (alive) failure.value = '附件草稿仅保留在当前页面' })
  }, {flush:'sync'})
}
function bottom() {
  const el = stream.value
  if (el) el.scrollTop = el.scrollHeight
  away.value = false
  newCount.value = 0
}
const initialUnread = props.room.unread ? (props.room.firstUnreadSeq ?? props.room.readSeq + 1) : 0
// Keep each message independently actionable, even when it shares a sender heading.
function closeInTime(previous: number, current: number) {
  return current >= previous && current - previous <= 5 * 60_000 &&
    new Date(previous).toDateString() === new Date(current).toDateString()
}
const continuations = computed(() => {
  const result = new Set<number>()
  rows.value.forEach((m, index) => {
    const prev = rows.value[index - 1]
    if (!prev || prev.recalled || m.recalled || m.seq !== prev.seq + 1 || m.seq === initialUnread ||
        m.senderId !== prev.senderId) return
    if (closeInTime(Date.parse(prev.createdAt), Date.parse(m.createdAt))) result.add(m.seq)
  })
  return result
})
const outgoingContinues = computed(() => {
  const last = rows.value[rows.value.length - 1]
  let previous = last && mine(last) && !last.recalled ? Date.parse(last.createdAt) : NaN
  return outgoing.value.map(entry => {
    const current = entry.queuedAt ?? NaN
    const continues = closeInTime(previous, current)
    previous = current
    return continues
  })
})
let advanceTo = 0
let pageEnd: number | undefined
const lastLoaded = computed(() => rows.value[rows.value.length - 1]?.seq ?? 0)
const hasNewer = computed(() => ready.value && lastLoaded.value < props.room.lastSeq)
let engaged = false,
  intentUntil = 0,
  readPending = 0,
  writingRead = false
let readTimer: ReturnType<typeof setTimeout> | undefined
function readingSurface(interacting = false) {
  return (
    active() &&
    props.visible &&
    ['communication', 'communication-window'].includes(String(router.currentRoute.value.name)) &&
    !document.hidden &&
    (document.hasFocus() || (interacting && window.matchMedia('(pointer: coarse)').matches)) &&
    !drawer.value && !groupTabActive.value &&
    !call.value &&
    !!stream.value?.getClientRects().length
  )
}
function scrollIntent() {
  if (readingSurface(true)) intentUntil = Date.now() + 1200
}
function resetIntent() {
  engaged = false
  intentUntil = 0
  clearTimeout(readTimer)
}
function scrolled() {
  const el = stream.value
  if (!el) return
  away.value = el.scrollHeight - el.scrollTop - el.clientHeight > 72
  if (!away.value) newCount.value = 0
  if (Date.now() <= intentUntil && readingSurface(true)) {
    engaged = true
    clearTimeout(readTimer)
    readTimer = setTimeout(() => readVisible(true), 100)
  }
}
async function flushRead() {
  if (writingRead) return
  writingRead = true
  try {
    while (active() && readPending > Math.max(readTo, props.room.readSeq)) {
      const seq = readPending
      await im.read(id, seq)
      readTo = Math.max(readTo, seq)
      if (active()) store.receiptConfirmed()
    }
  } catch (e) {
    if (active()) issue.value = reporting(e)
  } finally {
    writingRead = false
  }
}
function tapReadingArea(event: MouseEvent) {
  const target = event.target
  if (event.target === event.currentTarget) {
    messageMenu.value?.close()
    emoji.value = false
  }
  if (
    target instanceof Element &&
    target.closest('article[data-seq]') &&
    !target.closest('button, input, textarea, a, audio')
  )
    readVisible(true)
}
function readVisible(interacting = false) {
  if (!readingSurface(interacting) || !stream.value) return
  engaged = true
  const bounds = stream.value.getBoundingClientRect()
  for (const el of stream.value.querySelectorAll<HTMLElement>('article[data-seq]')) {
    const box = el.getBoundingClientRect()
    if (box.height > 0 && box.bottom > bounds.top && box.bottom <= bounds.bottom + 1)
      readPending = Math.max(readPending, Number(el.dataset.seq))
  }
  void flushRead()
}
async function nextPage() {
  if (!hasNewer.value) return
  readVisible(true)
  advanceTo = lastLoaded.value + 1
  pageEnd = lastLoaded.value + 60
  await reload()
}
async function reload() {
  if (!active() || !stream.value?.getClientRects().length || older.value) return
  const key = ++request
  try {
    const priorEnd = lastLoaded.value
    // Preserve the current history window when a reader has scrolled away from live messages.
    if (away.value && pageEnd === undefined && priorEnd && props.room.lastSeq > priorEnd + 60)
      pageEnd = priorEnd + 60
    const before = pageEnd === undefined ? undefined : pageEnd + 1
    const page = await im.messages(id, before)
    if (!active() || request !== key) return
    if (before === undefined) store.rememberPage(props.room, page)
    const first = page.messages[0]?.seq ?? 0,
      prior = rows.value[rows.value.length - 1]?.seq || 0
    const gap = !!prior && first > prior + 1
    const keep = gap ? [] : rows.value.filter((m) => m.seq < first)
    if (!keep.length) hasOlder.value = first > props.room.joinedSeq + 1
    rows.value = [...keep, ...page.messages]
    reactions.value = [...reactions.value.filter((r) => !gap && r.seq < first), ...page.reactions]
    outbox.reconcile(id, page.messages)
    if (pageEnd !== undefined && pageEnd >= props.room.lastSeq) pageEnd = undefined
    issue.value = ''
    // A failed receipt retains only the furthest position the reader already acknowledged.
    if (readPending > Math.max(readTo, props.room.readSeq)) void flushRead()
    const opening = !ready.value
    ready.value = true
    await nextTick()
    if (advanceTo && lastLoaded.value >= advanceTo) {
      stream.value
        ?.querySelector('[data-seq="' + advanceTo + '"]')
        ?.scrollIntoView({ block: 'start' })
      advanceTo = 0
      intentUntil = 0
    } else if (opening) {
      bottom()
    } else if (!away.value && !hasNewer.value) {
      bottom()
      if (engaged && lastLoaded.value > prior && readingSurface()) readVisible()
    } else newCount.value += Math.max(0, lastLoaded.value - prior)
  } catch (e) {
    if (active() && key === request) {
      issue.value = reporting(e)
      const error = e as { status?: number; response?: { status?: number } }
      if ([401, 403, 404].includes(error.status ?? error.response?.status ?? 0)) {
        store.forgetPage(id)
        reactions.value = []
        rows.value = []
        summary.value = ''
        results.value = []
        void store.refresh()
      }
    }
  }
}
async function history() {
  if (older.value || !hasOlder.value) return
  older.value = true
  ++request
  try {
    const page = await im.messages(id, rows.value[0]?.seq)
    if (!active()) return
    const el = stream.value,
      h = el?.scrollHeight || 0
    rows.value.unshift(...page.messages)
    reactions.value.unshift(...page.reactions)
    hasOlder.value = page.messages.length === 60
    await nextTick()
    if (el) {
      el.scrollTop += el.scrollHeight - h
      scrolled()
    }
  } catch (e) {
    failure.value = reporting(e)
    hasOlder.value = false
  } finally {
    older.value = false
  }
}
async function jump(seq: number) {
  drawer.value = ''
  messageMenu.value?.close()
  while (active() && hasOlder.value && !older.value && (rows.value[0]?.seq || 0) > seq)
    await history()
  await nextTick()
  const el = stream.value?.querySelector('[data-seq="' + seq + '"]')
  if (el) {
    highlight.value = seq
    el.scrollIntoView({ block: 'center' })
  } else failure.value = '暂时无法定位原消息'
}
function send() {
  if (recording.value || waiting.value || (!subject.value.trim() && !draft.value.trim() && !attachments.value.length)) return
  const text = [subject.value.trim(),draft.value].filter(Boolean).join('\n')
  const escaped = (value: string) => value.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
  const html = subject.value.trim() ? '<p><strong>' + escaped(subject.value.trim()) + '</strong></p>' + (richBody.value || '<p>' + escaped(draft.value).replace(/\n/g,'<br>') + '</p>') : richBody.value
  if (text.length > 12000 || html.length > 96000) { failure.value = '消息过长，请分段发送'; return }
  const batch = attachments.value.length ? attachments.value.map(a => a.file) : [undefined]
  batch.forEach((file,index) => outbox.enqueue(props.room, {
    body: index ? '' : text, richBody: index ? undefined : html || undefined,
    nonce: index ? crypto.randomUUID() : token.value, reply: index ? undefined : reply.value,
  }, file))
  draft.value = ''
  reply.value = undefined
  attachments.value = []
  subject.value = ''
  richBody.value = ''
  formatted.value = false
  expanded.value = false
  showFormat.value = false
  emoji.value = false
  failure.value = ''
  editor.value?.focus()
  if (!hasNewer.value && !away.value) void nextTick(bottom)
}
function keydown(e: KeyboardEvent) {
  if (!(e.target instanceof HTMLElement) || !e.target.closest('textarea,[contenteditable="true"]')) return
  if (
    e.isComposing ||
    e.keyCode === 229 ||
    e.key !== 'Enter' ||
    e.shiftKey !== shiftSend.value ||
    matchMedia('(pointer:coarse)').matches
  )
    return
  e.preventDefault()
  e.stopPropagation()
  void send()
}
function attach(f?: File) {
  if (!f) return
  if (f.size > 20 * 1024 * 1024 || !f.size) {
    failure.value = '附件须非空且不超过 20 MB'
    return
  }
  const type = chatImageType(f.name, f.type)
  const file = type && type !== f.type ? new File([f], f.name, { type, lastModified: f.lastModified }) : f
  attachments.value = [...attachments.value, { key: crypto.randomUUID(), file }]
  failure.value = ''
  void nextTick(() => {
    if (formatted.value) rich.value?.focus()
    else editor.value?.focus()
  })
}
let dragDepth = 0
const dragging = ref(false)
function hasDragFiles(event: DragEvent) {
  const dt = event.dataTransfer
  if (!dt) return false
  return Array.from(dt.types ?? []).includes('Files') || (dt.files?.length ?? 0) > 0
}
function dragEnterCompose(event: DragEvent) {
  if (!hasDragFiles(event)) return
  dragDepth++
  dragging.value = true
}
function dragLeaveCompose(event: DragEvent) {
  if (!dragging.value && !hasDragFiles(event)) return
  dragDepth = Math.max(0, dragDepth - 1)
  if (!dragDepth) dragging.value = false
}
function dropCompose(event: DragEvent) {
  dragDepth = 0
  dragging.value = false
  Array.from(event.dataTransfer?.files ?? []).forEach(attach)
}
function pasteAttachment(event: ClipboardEvent) {
  const data = event.clipboardData
  if (!data) return
  const files = Array.from(data.files ?? [])
  if (!files.length) for (const item of Array.from(data.items ?? [])) {
    const file = item.kind === 'file' && item.getAsFile()
    if (file) files.push(file)
  }
  if (!files.length) return
  event.preventDefault()
  event.stopPropagation()
  files.forEach(attach)
}
async function toggleEmoji() {
  emoji.value = !emoji.value
  if (!emoji.value) return
  emojiMounted.value = true
  if (!formatted.value) {
    const start = editor.value?.selectionStart ?? draft.value.length
    const end = editor.value?.selectionEnd ?? start
    formatted.value = true
    await nextTick()
    rich.value?.selectPlainRange(start, end)
  }
}
function selectEmoji(item: ChatEmoji) {
  rich.value?.insertEmoji(item)
}
function choose(e: Event) {
  const input = e.target as HTMLInputElement
  Array.from(input.files ?? []).forEach(attach)
  input.value = ''
}
function quote(m: im.Message) {
  reply.value = m.seq
  messageMenu.value?.close()
  editor.value?.focus()
}
function toggle(seq: number) {
  selected.value = selected.value.includes(seq)
    ? selected.value.filter((k) => k !== seq)
    : [...selected.value, seq]
}
async function action(fn: () => Promise<unknown>) {
  if (busy.value) return
  busy.value = true
  failure.value = ''
  try {
    await fn()
    if (active()) {
      messageMenu.value?.close()
      editing.value = undefined
      await Promise.all([store.refresh(), reload()])
    }
  } catch (e) {
    failure.value = reporting(e)
  } finally {
    busy.value = false
  }
}
function removeMember(member: string) {
  const label = member === me ? '退出群聊' : '移除成员'
  confirmAction({
    title: label,
    confirmLabel: label,
    description: '离开后将无法访问这段群聊记录，重新加入也只能阅读新消息。',
    run: async () => {
      await im.configure(id, { remove: member })
      await store.refresh()
    },
  })
}
function dissolve() {
  confirmAction({ title:'解散群组', confirmLabel:'解散群组', description:'解散「' + props.title + '」后，所有成员将无法打开此会话，群机器人的 Webhook 将立即失效。',
    run: async () => { await im.dissolveRoom(id); await store.refresh() } })
}
function settings(input: im.Settings) {
  void action(() => im.configure(id, input))
}
function panel(key: string) {
  drawer.value = drawer.value === key ? '' : key
  if (drawer.value === 'info') emit('contacts')
  messageMenu.value?.close()
  failure.value = ''
}
async function search() {
  const key = ++searchId
  searching.value = true
  failure.value = ''
  try {
    const p = await im.messages(id, undefined, query.value)
    if (key === searchId) {
      results.value = p.messages
      found.value = true
    }
  } catch (e) {
    failure.value = reporting(e)
  } finally {
    if (key === searchId) searching.value = false
  }
}
function prepare(single?: number) {
  if (thinking.value) return
  if (single) selected.value = [single]
  else if (!choosing.value)
    selected.value = rows.value
      .filter((m) => m.body && !m.recalled)
      .slice(-20)
      .map((m) => m.seq)
  choosing.value = false
  messageMenu.value?.close()
  drawer.value = 'ai'
  failure.value = ''
  const key = selectionKey(chosen.value)
  if (key === noteSelection && draftChanged.value) return
  noteSelection = key
  const previous = noteDrafts.get(key)
  if (previous) {
    summary.value = previous.text
    noteId.value = previous.id
    draftChanged.value = true
    saved.value = false
  } else excerpt()
}
function modifiedNote() {
  draftChanged.value = true
  saved.value = false
  noteId.value = crypto.randomUUID().replace(/-/g, '')
  rememberNote()
}
function rememberNote() {
  if (noteSelection && active())
    noteDrafts.save({ key: noteSelection, id: noteId.value, text: summary.value })
}
function excerpt() {
  noteSelection = selectionKey(chosen.value)
  noteDrafts.remove(noteSelection)
  draftChanged.value = false
  summary.value = chosen.value
    .map((m) => '[' + m.seq + '] ' + m.author + ' · ' + m.body)
    .join('\n\n')
  noteId.value = crypto.randomUUID().replace(/-/g, '')
  saved.value = false
}
async function organize() {
  if (thinking.value || !chosen.value.length) return
  const key = selectionKey(chosen.value)
  const seqs = chosen.value.map((m) => m.seq)
  if (Math.max(...seqs) - Math.min(...seqs) >= 60) {
    failure.value = '请在连续 60 条消息中选择'
    return
  }
  thinking.value = true
  failure.value = ''
  emit('shine')
  try {
    const result = await im.summarize(id, seqs)
    if (active() && key === selectionKey(chosen.value)) {
      noteSelection = key
      summary.value = result
      draftChanged.value = true
      noteId.value = crypto.randomUUID().replace(/-/g, '')
      saved.value = false
      rememberNote()
    }
  } catch (e) {
    failure.value = reporting(e) + ' · 可直接编辑原文摘录'
  } finally {
    thinking.value = false
  }
}
async function save() {
  if (!summary.value.trim() || busy.value || !data.apiLive) return
  if (noteSelection !== selectionKey(chosen.value)) {
    failure.value = '选中的消息已变化，请重新核对原文再保存'
    return
  }
  busy.value = true
  failure.value = ''
  try {
    const key = await data.addNote(
      summary.value,
      props.title + ' · 讨论记录',
      noteId.value,
      undefined,
      undefined,
      { autoTitle: false, autoImage: false, autoPolish: false, autoPolishDisabled: true },
    )
    if (key && active()) {
      saved.value = true
      noteDrafts.remove(noteSelection)
      draftChanged.value = false
      toast('已存为小记')
    }
  } catch (e) {
    failure.value = reporting(e)
  } finally {
    busy.value = false
  }
}
const pageRefreshMs = 4500
const poll = createVisibilityPoller(reload, () => (issue.value ? 5000 : pageRefreshMs))
watch(
  () => props.room.lastSeq,
  () => {
    void poll.trigger()
  },
)
watch(
  () =>
    outgoing.value
      .map((e) => e.seq)
      .filter(Boolean)
      .join(','),
  (value) => {
    if (value) void poll.trigger()
  },
)
watch(
  () => props.visible,
  (visible) => {
    if (visible) void nextTick(openLatest)
  },
)
watch(
  () => router.currentRoute.value.name,
  (name) => {
    if (['communication', 'communication-window'].includes(String(name))) void nextTick(openLatest)
  },
)
function openLatest() {
  resetIntent()
  const leavingHistoryPage = pageEnd !== undefined
  advanceTo = 0
  pageEnd = undefined
  bottom()
  if (leavingHistoryPage) void reload()
  else void poll.trigger()
}
defineExpose({ openLatest })
let blurredAtSeq = props.room.lastSeq
function leaveWindow() {
  blurredAtSeq = props.room.lastSeq
  resetIntent()
}
function focusWindow() {
  if (props.room.unread && props.room.lastSeq > blurredAtSeq && readingSurface()) openLatest()
  updateReadingLock()
}
// Signal the visible conversation across main and detached windows without storing a stale focus flag.
let releaseReading: (() => void) | undefined
function updateReadingLock() {
  if (!navigator.locks) return
  if (readingSurface() && !away.value) {
    if (releaseReading) return
    const held = new Promise<void>(resolve => { releaseReading = resolve })
    const name = 'wao.im.reading.' + session.account?.accountId + ':' + me + ':' + id
    void navigator.locks.request(name, { mode: 'shared' }, () => held).catch(() => {})
  } else {
    releaseReading?.()
    releaseReading = undefined
  }
}
watch([away, drawer, groupTabActive, call, () => props.visible, () => router.currentRoute.value.fullPath], updateReadingLock, { flush: 'post' })
onMounted(() => {
  void prepareChatEmoji()
  updateReadingLock()
  window.addEventListener('focus', focusWindow)
  window.addEventListener('blur', updateReadingLock)
  document.addEventListener('visibilitychange', updateReadingLock)
  window.addEventListener('blur', leaveWindow)
  document.addEventListener('visibilitychange', resetIntent)
  if (cached) bottom()
  const fresh = cached && Date.now() - cached.fetchedAt < pageRefreshMs && lastLoaded.value === props.room.lastSeq
  poll.start(!fresh)
})
onBeforeUnmount(() => {
  closeReactions()
  alive = false
  resetIntent()
  releaseReading?.()
  window.removeEventListener('focus', focusWindow)
  window.removeEventListener('blur', updateReadingLock)
  document.removeEventListener('visibilitychange', updateReadingLock)
  window.removeEventListener('blur', leaveWindow)
  document.removeEventListener('visibilitychange', resetIntent)
  leaveMedia()
  poll.stop()
})
</script>
<template>
  <section class="im-thread" :class="{ 'im-tab-open':groupTabActive, 'im-group-thread':!room.direct }" :data-reading-room="visible && !away && !drawer && !call && !groupTabActive ? room.id : undefined">
    <header class="im-row im-top">
      <button class="im-icon im-back" aria-label="会话列表" @click="emit('back')">
        <i class="ri-arrow-left-s-line" />
      </button>
      <GroupAvatar v-if="!room.direct" :room="room" /><span v-else class="im-avatar im-heading-avatar" aria-hidden="true"><img v-if="headingAvatar" :src="headingAvatar" alt="" /><template v-else>{{ title.slice(0, 1) }}</template></span>
      <button class="im-grow im-name im-clip" @click="panel('info')">
        {{ title }} <small v-if="!room.direct">{{ people.length }} 人</small>
      </button>
      <button
        class="im-icon im-wide"
        aria-label="语音通话"
        :disabled="recording || waiting"
        @click="call = 'audio'"
      >
        <i class="ri-phone-line" />
      </button>
      <button
        class="im-icon im-wide"
        aria-label="视频通话"
        :disabled="recording || waiting"
        @click="call = 'video'"
      >
        <i class="ri-vidicon-line" />
      </button>
      <button class="im-icon im-wide" aria-label="外观" @click="emit('appearance')">
        <i class="ri-palette-line" />
      </button>
      <button class="im-icon" aria-label="搜索聊天" @click="panel('find')">
        <i class="ri-search-line" />
      </button>
      <button class="im-icon" aria-label="会话设置" @click="panel('info')">
        <i class="ri-more-fill" />
      </button>
    </header>
    <GroupConversationTabs v-if="!room.direct" :room="id" :can-manage="canManage" @active="groupTabActive=$event" @locate="jump" />
    <button v-if="offer && !call" class="im-more" @click="call = offer.video ? 'video' : 'audio'">
      {{ offer.count }} 人正在通话 · 加入{{ offer.video ? '视频' : '语音' }}
    </button>
    <div
      ref="stream"
      class="im-scroll im-grow im-stream"
      role="log"
      aria-label="聊天记录"
      tabindex="0"
      @wheel.passive="scrollIntent"
      @touchmove.passive="scrollIntent"
      @pointerdown.self="scrollIntent"
      @keydown.down="scrollIntent"
      @keydown.pagedown="scrollIntent"
      @keydown.end="scrollIntent"
      @scroll.passive="scrolled"
      @click="tapReadingArea"
    >
      <p v-if="issue" role="alert">{{ issue }} · 正在重连 <button @click="reload">重试</button></p>
      <p v-else-if="!ready" class="im-caption">正在读取消息…</p>
      <p v-else-if="!rows.length" class="im-caption">还没有消息，打个招呼吧</p>
      <button v-if="hasOlder" class="im-more" :disabled="older" @click="history">
        {{ older ? '加载中…' : '查看更早消息' }}
      </button>
      <template v-for="m in rows" :key="m.seq">
        <p v-if="m.seq === initialUnread" data-unread-start class="im-caption im-unread-start">
          以下为进入时的未读消息
        </p>
        <article
          :data-seq="m.seq"
          :aria-label="m.author + ' · ' + time(m.createdAt)"
          @contextmenu="showMessageMenu($event, m)"
          class="im-message"
          :class="{
            own: mine(m),
            continued: continuations.has(m.seq),
            lit: highlight === m.seq || (selected.includes(m.seq) && choosing),
          }"
        >
          <span v-if="!m.recalled && !continuations.has(m.seq)" class="im-avatar"><img v-if="avatarFor(m.senderId)" :src="avatarFor(m.senderId)" alt="" /><template v-else>{{ m.author.slice(0, 1) }}</template></span>
          <div class="im-packet">
            <small v-if="!continuations.has(m.seq)"
              >{{ m.author }}　{{ time(m.createdAt) }}
              {{ m.revision && !m.recalled ? ' · 已编辑' : '' }}</small
            >
            <small v-else-if="m.revision && !m.recalled">已编辑</small>
            <small v-if="m.recalled">撤回了一条消息</small>
            <template v-else>
              <div class="im-bubble-line">
                <div class="im-bubble" :class="{ 'im-bot-card': m.richBody && m.senderId.startsWith('bot:') }" tabindex="0" @keydown.shift.f10="showMessageMenu($event, m)">
                  <button v-if="m.replySeq" class="im-quote im-clip" @click="jump(m.replySeq)">
                    {{ m.quote }}
                  </button>
                  <template v-if="m.fileName">
                    <ChatImage
                      v-if="chatImageType(m.fileName, m.mediaType)"
                      :source="im.fileUrl(id, m.seq)"
                      :name="m.fileName"
                      @load="!hasNewer && !away && bottom()"
                    />
                    <audio
                      v-else-if="m.mediaType?.startsWith('audio/')"
                      controls
                      preload="none"
                      :src="im.fileUrl(id, m.seq)"
                    />
                    <a v-if="!chatImageType(m.fileName, m.mediaType)" :href="im.fileUrl(id, m.seq)" :download="m.fileName"
                      ><i class="ri-download-2-line" /> {{ m.fileName }}</a
                    >
                  </template>
                  <div v-if="editing?.seq === m.seq">
                    <textarea v-model="editText" class="im-field" aria-label="编辑消息" />
                    <WaoButton @click="editing = undefined">取消</WaoButton>
                    <WaoButton
                      :loading="busy"
                      @click="action(() => im.change(id, editing!, editText))"
                      >保存</WaoButton
                    >
                  </div>
                  <div v-else-if="m.richBody" class="im-formatted" v-html="renderedHtml.get(m.richBody)" />
                  <div v-else class="im-body">{{ m.body }}</div>
                  <div v-if="reactionGroups.has(m.seq)" class="im-reaction-chips"><button v-for="[value,names] in reactionGroups.get(m.seq)" :key="value" :title="names.join('、')" @click="reactTo(m,value)"><ReactionBadge :value="value" /><span>{{ names.join('、') }}</span></button></div>
                </div>
                <MessageReadReceipt v-if="mine(m)" :people="people" :sender="me" :seq="m.seq" />
                <div v-if="editing?.seq !== m.seq" class="im-hover-tools" role="group" aria-label="消息快捷操作">
                  <button aria-label="点赞" title="点赞 · 选择表情" aria-haspopup="dialog" :aria-expanded="reactionMessage?.seq === m.seq" :disabled="busy"
                    @pointerenter="openReactions($event,m)" @pointerleave="leaveReactions" @keydown.down.prevent="openReactions($event,m); nextTick(() => documentFocusReaction())"
                    @click="($event.detail === 0 || matchTouch()) ? openReactions($event,m) : (closeReactions(), reactTo(m,'👍'))"><i class="ri-thumb-up-fill" /></button>
                  <button aria-label="引用回复" title="引用回复" @click="quote(m)"><i class="ri-reply-line" /></button>
                  <button v-if="m.body" aria-label="转发文字" title="转发文字" @click="startForward(m)"><i class="ri-share-forward-line" /></button>
                  <button v-if="m.body" aria-label="转小记" title="转小记" @click="prepare(m.seq)"><i class="ri-sticky-note-line" /></button>
                  <button aria-label="消息操作" title="更多操作" aria-haspopup="menu" @click="showMessageMenu($event, m)"><i class="ri-more-line" /></button>
                </div>
              </div>
              <div v-if="choosing" class="im-row im-meta">
                <button v-if="choosing" @click="toggle(m.seq)">{{ selected.includes(m.seq) ? '已选' : '选择' }}</button>
              </div>
            </template>
          </div>
        </article>
      </template>
      <button v-if="hasNewer" class="im-more" @click="nextPage">继续阅读后续消息</button>
      <article
        v-for="(e, index) in outgoing"
        :key="e.draft.nonce"
        class="im-message own"
        :class="{ continued: outgoingContinues[index] }"
        :data-outgoing="e.status"
      >
        <span v-if="!outgoingContinues[index]" class="im-avatar"><img v-if="avatarFor(me)" :src="avatarFor(me)" alt="" /><template v-else>{{ session.account?.member.name?.slice(0, 1) || '我' }}</template></span>
        <div class="im-packet">
          <div class="im-bubble">
            <div v-if="e.draft.richBody" class="im-formatted" v-html="renderedHtml.get(e.draft.richBody)" />
            <div v-else class="im-body">{{ e.draft.body }}</div>
            <ChatImage v-if="e.file?.type.startsWith('image/')" :source="e.file" :name="e.file.name" />
            <ChatImage v-else-if="e.seq && e.fileName && chatImageType(e.fileName, e.mediaType)" :source="im.fileUrl(id, e.seq)" :name="e.fileName" />
            <span v-else-if="e.fileName">{{ isChatEmoji(e.fileName) ? emojiLabel(e.fileName) : e.fileName }}</span>
          </div>
          <small role="status">{{
            e.status === 'failed'
              ? '发送失败 · ' + e.error
              : e.status === 'confirmed'
                ? '已发送'
                : '发送中…'
          }}</small>
          <button v-if="e.status === 'failed'" @click="outbox.retry(e)">重试发送</button>
          <button v-if="e.status === 'failed'" @click="outbox.discard(e)">移除</button>
        </div>
      </article>
    </div>
    <button v-if="room.unread" class="im-more" @click="readVisible(true)">
      读至此处 · {{ room.unread }} 条未读
    </button>
    <button v-if="away && !hasNewer" class="im-more" @click="bottom">
      {{ newCount ? newCount + ' 条新消息' : '回到最新' }} ↓
    </button>
    <div v-if="failure" role="alert" class="im-failure">
      {{ failure }} <button @click="failure = ''">关闭</button>
    </div>
    <footer v-if="choosing" class="im-compose im-row">
      <WaoButton
        @click="
          () => {
            choosing = false
            selected = []
          }
        "
        >取消</WaoButton
      ><WaoButton :disabled="!chosen.length" @click="prepare()"
        >整理 {{ chosen.length }} 条文字</WaoButton
      >
    </footer>
    <footer
      v-else
      class="im-compose" :class="{ 'im-expanded':expanded, 'im-has-content': !!reply || attachments.length || showFormat || expanded || draft.length > 80 || draft.includes('\n'), 'im-dragging': dragging }"
      @dragenter.prevent="dragEnterCompose"
      @dragover.prevent="hasDragFiles($event) && (dragging = true)"
      @dragleave="dragLeaveCompose"
      @drop.prevent="dropCompose"
      @keydown.esc="emoji ? (emoji = false) : expanded && expand()"
    >
      <div v-if="dragging" class="im-drop-hint" aria-live="polite">
        <i class="ri-upload-cloud-2-line" /> 松开以添加图片或文件
      </div>
      <button v-if="reply" class="im-quote im-clip" @click="reply = undefined">×　{{ caption(reply) }}</button>
      <button v-if="expanded" class="im-icon im-collapse" title="收起" aria-label="收起编辑器" @click="expand"><i class="ri-collapse-diagonal-line" /></button>
      <div class="im-compose-scroll" @paste.capture="pasteAttachment" @keydown.capture="keydown">
        <div v-if="attachments.length" class="im-draft-attachments" role="list" aria-label="待发送附件">
          <div
            v-for="entry in attachments"
            :key="entry.key"
            role="listitem"
            :class="entry.file.type.startsWith('image/') ? 'im-draft-image' : 'im-draft-file'"
          >
            <ChatImage v-if="entry.file.type.startsWith('image/')" :source="entry.file" :name="entry.file.name" />
            <span v-else class="im-draft-file-name"><i class="ri-attachment-line" /> {{ entry.file.name }}</span>
            <button type="button" class="im-remove-image" :aria-label="'移除 ' + entry.file.name" title="移除附件"
              @click="attachments = attachments.filter(a => a.key !== entry.key)"><i class="ri-close-line" /></button>
          </div>
          <button
            type="button"
            class="im-icon im-draft-add"
            title="继续添加"
            aria-label="继续添加附件"
            @click="
              () => {
                if (picker) {
                  picker.accept = ''
                  picker.click()
                }
              }
            "
          >
            <i class="ri-add-line" />
          </button>
        </div>
        <ChatRichEditor v-if="formatted" ref="rich" :text="draft" :html="richBody" :toolbar="showFormat" :placeholder="'发送给 ' + title"
          @change="(text,html) => { draft = text; richBody = html }">
          <input v-if="expanded || subject" v-model="subject" class="im-subject" maxlength="120" aria-label="消息标题" placeholder="无标题" />
        </ChatRichEditor>
        <textarea v-else ref="editor" v-model="draft" maxlength="12000" :placeholder="'发送给 ' + title" aria-label="发送消息"
          rows="1" @focus="messageMenu?.close()" />
      </div>
      <ChatEmojiPicker v-if="emojiMounted" v-show="emoji" @select="selectEmoji" @close="emoji = false" />
      <div class="im-row im-compose-tools">
        <button class="im-icon" title="文本格式" aria-label="文本格式" :aria-pressed="showFormat" @click="toggleFormat"><i class="ri-font-size" /></button>
        <button class="im-icon" title="表情" aria-label="表情" :aria-expanded="emoji" aria-controls="chat-emoji-picker" @mousedown.prevent @click="toggleEmoji"><i class="ri-emotion-happy-line" /></button>
        <button class="im-icon" title="提及成员" aria-label="提及成员" @click="mentions"><i class="ri-at-line" /></button>
        <button class="im-icon" title="截图" aria-label="截图" @click="capture"><i class="ri-scissors-cut-line" /></button>
        <button class="im-icon" title="添加图片、文件或语音" aria-label="添加附件" @click="extras"><i class="ri-add-circle-line" /></button>
        <button v-if="recording" @click="voice">结束录音</button><button v-if="recording" @click="stopVoice(true)">{{ elapsed }}s 取消</button>
        <button v-if="!expanded" class="im-icon" title="展开编辑器" aria-label="展开编辑器" @click="expand"><i class="ri-expand-diagonal-line" /></button>
        <input ref="picker" type="file" hidden multiple @change="choose" />
        <span class="im-send-group"><button class="im-icon im-send" aria-label="发送" title="发送"
          :disabled="recording || waiting || (!subject.trim() && !draft.trim() && !attachments.length)" @click="send"><i class="ri-send-plane-2-fill" /></button>
          <button class="im-icon im-send-options" aria-label="发送选项" title="发送选项" @click="sendOptions"><i class="ri-arrow-down-s-line" /></button></span>
      </div>
    </footer>
  </section>
  <aside v-if="drawer" class="im-drawer im-scroll">
    <header class="im-row">
      <button v-if="drawer==='profile'||drawer==='bots'" class="im-icon" aria-label="返回会话设置" @click="drawer='info'"><i class="ri-arrow-left-s-line"/></button>
      <b class="im-grow">{{
        drawer === 'ai'
          ? 'AI 整理'
          : drawer === 'find'
            ? '搜索聊天'
            : drawer === 'forward'
              ? '转发文字'
              : drawer === 'thread'
                ? '引用讨论'
                : drawer === 'bots' ? '群机器人' : drawer === 'profile' ? '编辑群信息' : '会话设置'
      }}</b
      ><button class="im-icon" aria-label="收起" @click="drawer = ''">
        <i class="ri-close-line" />
      </button>
    </header>
    <p v-if="failure" role="alert">{{ failure }}</p>
    <template v-if="drawer === 'find'">
      <form class="im-row" @submit.prevent="search">
        <input
          v-model="query"
          class="im-field im-grow"
          type="search"
          placeholder="搜索本会话"
          maxlength="120"
        /><WaoButton type="submit" :loading="searching">搜索</WaoButton>
      </form>
      <p v-if="found && !results.length">未找到消息</p>
      <button v-for="m in results" :key="m.seq" class="im-result" @click="jump(m.seq)">
        <small>{{ m.author }} · {{ time(m.createdAt) }}</small
        >{{ body(m) }}
      </button>
    </template>
    <template v-else-if="drawer === 'forward'">
      <p class="im-caption">选择目标会话，确认后只转发文字。</p>
      <button
        v-for="target in store.state.rooms.filter((r) => r.id !== id)"
        :key="target.id"
        class="im-result"
        @click="forward(target)"
      >
        {{
          target.direct
            ? store.state.people.find((p) => p.roomId === target.id && p.memberId !== me)?.name
            : target.title
        }}
      </button>
      <p v-if="store.state.rooms.length < 2">暂无其他会话</p>
    </template>
    <template v-else-if="drawer === 'thread'">
      <p class="im-caption">已加载消息中的原文与直接回复</p>
      <button
        v-for="message in branch"
        :key="message.seq"
        class="im-result"
        @click="jump(message.seq)"
      >
        {{ message.author }} · {{ body(message) }}
      </button>
      <button v-if="hasOlder" @click="history">加载更早消息</button>
    </template>
    <GroupBots :key="String(canManage)" v-else-if="drawer==='bots'" :room-id="id" :can-manage="canManage"/>
    <GroupProfile v-else-if="drawer==='profile'" :room="room" :can-manage="canManage" @saved="store.refresh()"/>
    <template v-else-if="drawer === 'info'">
      <template v-if="!room.direct">
        <button class="im-profile-link" @click="drawer='profile'"><GroupAvatar :room="room"/><span class="im-grow"><b>{{title}}</b><small>{{canManage?'编辑群信息':'查看群信息'}}</small></span><i class="ri-arrow-right-s-line"/></button>
        <GroupMembers :room="room" :people="people" :contacts="contacts" :owner="isOwner" :can-manage="canManage" @saved="store.refresh()"/>
        <button aria-label="群机器人" class="im-profile-link im-pref-section" @click="drawer='bots'"><b class="im-grow">群机器人</b><i class="ri-arrow-right-s-line"/></button>
      </template>
      <template v-else><b>{{ title }}</b><div v-for="p in people" :key="p.memberId" class="im-row"><span class="im-avatar"><img v-if="avatarFor(p.memberId)" :src="avatarFor(p.memberId)" alt="" /><template v-else>{{p.name.slice(0,1)}}</template></span>{{p.name}}</div><WaoButton @click="emit('group');drawer=''">另建群聊</WaoButton></template>
      <div class="im-setting-options">
        <button role="switch" :aria-checked="room.pinned" :disabled="busy" @click="settings({ pinned: !room.pinned })">置顶会话<span /></button>
        <button role="switch" :aria-checked="room.muted" :disabled="busy" @click="settings({ muted: !room.muted })">消息免打扰<span /></button>
      </div>
      <WaoButton v-if="!room.direct && me === room.ownerId" variant="danger" @click="dissolve">解散群组</WaoButton>
      <WaoButton v-else-if="!room.direct" variant="danger" @click="removeMember(me)">退出群聊</WaoButton>
    </template>
    <template v-else>
      <div class="im-orbit" :class="{ working: thinking }"><i class="ri-sparkling-fill" /></div>
      <b>{{ title }} · {{ chosen.length }} 条文字</b>
      <small>仅在点击生成后，将所选文字交给已配置的 AI 处理。附件不会发送。</small>
      <div class="im-row">
        <WaoButton :disabled="!chosen.length || busy" :loading="thinking" @click="organize">{{
          thinking ? '整理中' : '生成摘要'
        }}</WaoButton
        ><WaoButton :disabled="thinking || busy" @click="excerpt">原文摘录</WaoButton>
      </div>
      <textarea
        v-model="summary"
        aria-label="编辑小记"
        class="im-field im-summary"
        :disabled="busy || thinking"
        @input="modifiedNote()"
      />
      <small>保存后沿用个人小记的可见范围。</small>
      <WaoButton
        variant="primary"
        :disabled="!summary.trim() || thinking || !data.apiLive || saved"
        :loading="busy"
        @click="save"
        >{{ saved ? '已保存' : '存为小记' }}</WaoButton
      >
      <button v-for="m in chosen" :key="m.seq" class="im-result" @click="jump(m.seq)">
        [{{ m.seq }}] {{ m.author }} · {{ m.body }}
      </button>
    </template>
  </aside>
  <ReactionPalette v-if="reactionAnchor && reactionMessage" :anchor="reactionAnchor" :member="me"
    @enter="keepReactions" @leave="leaveReactions" @close="closeReactions" @choose="chooseReaction" />
  <ContextActionMenu ref="messageMenu" /><ContextActionMenu ref="toolsMenu" />
  <ConfirmActionDialog v-if="confirmation" :action="confirmation" @close="dismissConfirmation" />
  <RoomCall
    v-if="call"
    :id="id"
    :video="call === 'video'"
    :people="people"
    @close="call = undefined"
  />
</template>
