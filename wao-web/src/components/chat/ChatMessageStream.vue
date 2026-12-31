<script setup lang="ts">
import { avatarMonogram } from '@/utils/avatarMonogram'
import { plainPreview } from '@/utils/plainPreview'
import * as im from '@/api/conversations'
import { drinkBody, drinkHtml } from '@/stores/waterReminder'
import { useConversations } from '@/stores/conversations'
import type { Outgoing } from '@/stores/conversationOutbox'
import type { DirectMediaPeer } from '@/stores/directMedia'
import type { MessageSegment } from '@/utils/chatMessageSegments'
import type { QuickReactionChoice } from '@/utils/chatQuickReactions'
import { rangeSelectLabel, type RangeSelectDirection } from '@/utils/chatMultiSelect'
import type { ChatPhoto } from './ChatImageViewer.vue'
import ChatAvatarImage from './ChatAvatarImage.vue'
import InlineMessageEditor from './InlineMessageEditor.vue'
import WaterMessageEffect from './WaterMessageEffect.vue'
import TaskCommentMentionCard from './TaskCommentMentionCard.vue'
import ChatAiAnswerView from './ChatAiAnswerView.vue'
import OrcaTwinMessageView from './OrcaTwinMessageView.vue'
import WeReadQuoteCard from './WeReadQuoteCard.vue'
import DirectCallMessageBubble from './media/DirectCallMessageBubble.vue'
import ChatMessageText from './ChatMessageText.vue'
import ChatMessageCard from './ChatMessageCard.vue'
import ChatLinkCard from './ChatLinkCard.vue'
import ChatSnapshotCard from './ChatSnapshotCard.vue'
import ChatImage from './ChatImage.vue'
import ChatFileCard from './ChatFileCard.vue'
import MessageConversionBadges from './MessageConversionBadges.vue'
import ReactionBadge from './ReactionBadge.vue'
import MessageReadReceipt from './MessageReadReceipt.vue'
import ChatBranchSummaryPill from './ChatBranchSummaryPill.vue'
import MessageHoverToolbar from './MessageHoverToolbar.vue'

export interface ChatTimelineItem {
  key: string
  message: im.Message
  formattedTime: string
  segments?: MessageSegment[]
  bubbleSegments?: MessageSegment[]
  continued: boolean
  pending?: Outgoing
}

const props = defineProps<{
  timeline: ChatTimelineItem[]
  room: im.Room
  roomId: string
  me: string
  people: im.Participant[]
  directMediaPeer: DirectMediaPeer | null
  initialUnread: number
  choosing: boolean
  selected: number[]
  editingSeq: number | null
  highlight: number
  hoveredRowKey: string | null
  focusedRowKey: string | null
  toolbarAnchorRowKey: string | null
  insideTopRowKey: string | null
  reactionOpenKey: string | null
  contextMenuSeq: number | string | null
  quickReactions: readonly QuickReactionChoice[]
  conversionsBySeq: Map<number, im.MessageConversion[]>
  aiAskByAnswerSeq: Map<number, im.AiAsk>
  activeBranchRootSeq: number | null
  busy: boolean
  aiActionBusy: boolean
  twinActionBusy: boolean
  waterEffectVisible: boolean
  waterEffectScope: string
  hoveredBubbleImage: { key: string; idx: number } | null
  editText: string
  editHtml: string | undefined
  editSaving: boolean
  canSaveEdit: boolean
  editError: string
  emojiHistoryScope: string
  editImageOrder: string[]
  editImages: Map<string, File>
  activeEditFiles: number
  conversionInFlight: ReadonlySet<string>
  avatarFor: (member: string) => string | undefined
  quoteThumbSrc: (seq: number, idx?: number) => string | undefined
  rangeHintFor: (seq: number) => RangeSelectDirection | null
  editSavedImageName: (idx: number) => string
  canQuote: (m: im.Message, pending?: Outgoing) => boolean
  canBranchMessage: (m: im.Message, pending?: Outgoing) => boolean
  canConvertTodoMessage: (m: im.Message, pending?: Outgoing) => boolean
  canConvertNoteMessage: (m: im.Message, pending?: Outgoing) => boolean
  canConvertOrcaMessage: (m: im.Message, pending?: Outgoing) => boolean
  canEditMessage: (m: im.Message, pending?: Outgoing) => boolean
  ownConversionForMessage: (seq: number, kind: 'todo' | 'note') => im.MessageConversion | undefined
  isConversionBusy: (seq: number, kind: 'todo' | 'note') => boolean
  isBranchUnread: (rootSeq: number) => boolean
  isQuoteDeleted: (m: im.Message) => boolean
  quoteIsImage: (m: im.Message) => boolean
  isAiAnswerMessage: (m: im.Message) => boolean
  isOrcaTwinMessage: (m: im.Message) => boolean
  isOrcaTwinNotice: (m: im.Message) => boolean
  isWeReadQuoteMessage: (m: im.Message) => boolean
  isDirectCallMessage: (m: im.Message) => boolean
  canOperateTwin: (meta?: im.MessageMeta | null) => boolean
  isFailedPending: (pending?: Outgoing) => boolean
  itemReactionMap: (m: im.Message, pending?: Outgoing) => Map<string, string[]> | undefined
  ownItemReaction: (m: im.Message, emoji: string, pending?: Outgoing) => boolean
  ownReactionsForItem: (m: im.Message, pending?: Outgoing) => readonly string[]
}>()

const emit = defineEmits<{
  contextmenuRow: [event: MouseEvent | KeyboardEvent, m: im.Message, pending?: Outgoing]
  clickRow: [event: MouseEvent, m: im.Message, pending?: Outgoing]
  rowEnter: [event: Event, key: string]
  rowMove: [event: PointerEvent, key: string]
  rowLeave: [key: string]
  rowFocusIn: [event: FocusEvent, key: string]
  rowFocusOut: [event: FocusEvent, key: string]
  selectToHere: [seq: number]
  startCheckboxDrag: [event: PointerEvent, seq: number]
  checkboxClick: [event: MouseEvent, seq: number]
  reeditRecalled: [seq: number]
  quoteClick: [m: im.Message]
  openCommentSource: [preview: im.TaskCommentPreview]
  retryAiAsk: [ask: im.AiAsk]
  cancelAiAsk: [ask: im.AiAsk]
  saveNote: [messages: im.Message[]]
  branch: [m: im.Message, pending?: Outgoing]
  cancelTwin: [dispatchId: string]
  retryTwin: [dispatchId: string]
  previewAttachment: [segments: MessageSegment[] | undefined, idx: number]
  hoverAttachment: [key: string, idx: number | null]
  previewWebsite: [href: string, title: string]
  previewImage: [source: ChatPhoto['source']]
  imageLoad: []
  openConversion: [item: im.MessageConversion]
  orcaCancelled: [seqs: number[]]
  orcaReceipt: [updated: im.MessageConversion]
  react: [m: im.Message, emoji: string, pending?: Outgoing]
  quickReact: [m: im.Message, emoji: string, pending?: Outgoing]
  openReactions: [event: Event, m: im.Message, pending?: Outgoing]
  reply: [m: im.Message, pending?: Outgoing]
  convertTodo: [m: im.Message]
  convertNote: [m: im.Message]
  convertOrca: [messages: im.Message[]]
  edit: [m: im.Message]
  more: [event: MouseEvent | KeyboardEvent, m: im.Message, pending?: Outgoing]
  toolbarEnter: [key: string]
  retryOutgoing: [pending: Outgoing]
  discardOutgoing: [pending: Outgoing]
  editAddImage: [key: string, file: File]
  editReorderImages: [order: string[]]
  editPreviewImage: [idKey: string]
  editInvalid: [message: string]
  editChange: [text: string, html?: string]
  editCancel: []
  editSave: []
}>()

const store = useConversations()

const mine = (m: im.Message) => m.senderId === props.me

function bubbleHighlightedIdx(timelineKey: string): number | null {
  return props.hoveredBubbleImage?.key === timelineKey ? props.hoveredBubbleImage.idx : null
}

function shouldMountHoverToolbar(key: string, m: im.Message, pending?: Outgoing): boolean {
  if (props.choosing || m.recalled || props.isFailedPending(pending) || (m.seq > 0 && props.editingSeq === m.seq)) {
    return false
  }
  if (
    props.hoveredRowKey === key ||
    props.focusedRowKey === key ||
    props.toolbarAnchorRowKey === key ||
    props.reactionOpenKey === key
  ) {
    return true
  }
  if (props.contextMenuSeq !== null) {
    const seq = pending?.seq || m.seq
    return (
      props.contextMenuSeq === key ||
      (Boolean(pending) && props.contextMenuSeq === pending!.draft.nonce) ||
      (seq > 0 && props.contextMenuSeq === seq)
    )
  }
  return false
}

function savedImageUrlFor(seq: number) {
  return (idx: number) => store.resolveChatImage(im.fileUrl(props.roomId, seq, idx)) || im.fileUrl(props.roomId, seq, idx)
}
</script>

<template>
  <template v-for="{ key, message: m, formattedTime, bubbleSegments: renderedSegments, continued, pending } in timeline" :key="key">
    <p v-if="!pending && m.seq === initialUnread" data-unread-start class="im-caption im-unread-start">
      以下为进入时的未读消息
    </p>
    <article
      :data-seq="pending ? undefined : m.seq"
      :data-outgoing="pending?.status"
      :aria-label="m.author + ' · ' + formattedTime"
      @contextmenu="!choosing && !isFailedPending(pending) && !isOrcaTwinNotice(m) && emit('contextmenuRow', $event, m, pending)"
      @click="emit('clickRow', $event, m, pending)"
      class="im-message"
      @pointerenter="emit('rowEnter', $event, key)"
      @pointermove="emit('rowMove', $event, key)"
      @pointerleave="emit('rowLeave', key)"
      @focusin="emit('rowFocusIn', $event, key)"
      @focusout="emit('rowFocusOut', $event, key)"
      :class="{
        own: mine(m),
        continued,
        'is-bot-message': m.senderId.startsWith('bot:') && !isAiAnswerMessage(m) && !isOrcaTwinNotice(m),
        'is-ai-message': isAiAnswerMessage(m),
        'is-twin-notice': isOrcaTwinNotice(m),
        'im-recalled': m.recalled,
        'im-message-editing': !pending && editingSeq === m.seq,
        'im-message-located': !pending && highlight === m.seq,
        'im-message-choosing': !pending && !isOrcaTwinNotice(m) && choosing && m.seq > 0,
        'im-message-selected': !pending && choosing && selected.includes(m.seq),
      }"
    >
      <div v-if="isOrcaTwinNotice(m) && !m.recalled" class="im-twin-notice" role="status">
        <i class="ri-shield-keyhole-line" aria-hidden="true" />
        <span>{{ m.body }}</span>
      </div>
      <template v-else>
        <div v-if="!pending && !isOrcaTwinNotice(m) && choosing && m.seq > 0" class="im-select-rail">
          <button
            v-if="rangeHintFor(m.seq)"
            type="button"
            class="im-select-to-here"
            :aria-label="rangeSelectLabel(rangeHintFor(m.seq)!)"
            @pointerdown.stop
            @click.stop="emit('selectToHere', m.seq)"
          >
            {{ rangeSelectLabel(rangeHintFor(m.seq)!) }}
          </button>
          <button
            type="button"
            class="im-select-check"
            role="checkbox"
            :aria-checked="selected.includes(m.seq)"
            :aria-label="selected.includes(m.seq) ? '取消选择该消息' : '选择该消息'"
            @pointerdown.stop="emit('startCheckboxDrag', $event, m.seq)"
            @click.stop="emit('checkboxClick', $event, m.seq)"
          >
            <i v-if="selected.includes(m.seq)" class="ri-check-line" aria-hidden="true" />
          </button>
        </div>
        <div v-if="m.recalled" class="im-recall-note">
          <time :datetime="m.createdAt">{{ formattedTime }}</time>
          <span>
            {{ mine(m) ? '你撤回了一条消息' : m.author + '撤回了一条消息' }}
            <button
              v-if="mine(m) && store.recalledText(room, m.seq)"
              type="button"
              class="im-reedit"
              @click="emit('reeditRecalled', m.seq)"
            >重新编辑</button>
          </span>
        </div>
        <span v-if="!m.recalled && !continued" class="im-avatar" :class="{ 'im-avatar-ai': isAiAnswerMessage(m), 'im-avatar-twin': isOrcaTwinMessage(m) }">
          <i v-if="isAiAnswerMessage(m)" class="ri-sparkling-2-line" aria-hidden="true" />
          <i v-else-if="isOrcaTwinMessage(m)" class="ri-sparkling-2-fill" aria-hidden="true" />
          <ChatAvatarImage v-else :src="avatarFor(m.senderId)"><i v-if="m.senderId.startsWith('bot:')" class="ri-robot-2-line" aria-hidden="true" /><template v-else>{{ avatarMonogram(m.author) }}</template></ChatAvatarImage>
        </span>
        <div v-if="!m.recalled" class="im-packet">
          <small v-if="!continued"
            >{{ m.author }}<span v-if="isOrcaTwinMessage(m)" class="im-bot-badge"><i class="ri-sparkling-2-fill" aria-hidden="true" />分身</span><span v-else-if="isAiAnswerMessage(m)" class="im-bot-badge"><i class="ri-sparkling-2-line" aria-hidden="true" />AI</span><span v-else-if="m.senderId.startsWith('bot:')" class="im-bot-badge"><i class="ri-robot-2-line" aria-hidden="true" />Bot</span>　{{ formattedTime }}
            {{ m.revision && !isAiAnswerMessage(m) && !isOrcaTwinMessage(m) && !isDirectCallMessage(m) ? ' · 已编辑' : '' }}</small
          >
          <small v-else-if="m.revision && !m.recalled && !isAiAnswerMessage(m) && !isOrcaTwinMessage(m) && !isDirectCallMessage(m)">已编辑</small>
          <InlineMessageEditor
            v-if="!pending && editingSeq === m.seq"
            :text="editText"
            :html="editHtml"
            :saving="editSaving"
            :can-save="canSaveEdit"
            :error="editError"
            :emoji-history-scope="emojiHistoryScope"
            :saved-image-url="savedImageUrlFor(m.seq)"
            :saved-image-name="editSavedImageName"
            :image-order="editImageOrder"
            :images="editImages"
            :existing-count="activeEditFiles"
            @add-image="(k, file) => emit('editAddImage', k, file)"
            @reorder-images="emit('editReorderImages', $event)"
            @preview-image="emit('editPreviewImage', $event)"
            @invalid="emit('editInvalid', $event)"
            @change="(t, h) => emit('editChange', t, h)"
            @cancel="emit('editCancel')"
            @save="emit('editSave')"
          />
          <template v-else>
            <div class="im-bubble-line">
              <WaterMessageEffect
                v-if="room.direct && !pending && m.body === drinkBody && m.richBody === drinkHtml"
                :scope="waterEffectScope"
                :seq="m.seq"
                :visible="waterEffectVisible"
              />
              <div
                class="im-bubble"
                :class="{
                  'im-bubble-call': isDirectCallMessage(m),
                  'im-bubble-call-live': isDirectCallMessage(m) && m.meta?.status === 'active',
                }"
                :tabindex="pending ? undefined : 0"
                @keydown.shift.f10="!pending && emit('contextmenuRow', $event, m)"
              >
                <small v-if="m.urgent" class="im-urgent-label"><i class="ri-alarm-warning-line" aria-hidden="true" /> 加急</small>
                <button
                  v-if="m.replySeq"
                  type="button"
                  class="im-quote im-quote-link"
                  :class="{ 'is-quote-deleted': isQuoteDeleted(m) }"
                  :title="isQuoteDeleted(m) ? '原消息已删除' : '定位原消息'"
                  @click="emit('quoteClick', m)"
                >
                  <img
                    v-if="!isQuoteDeleted(m) && quoteIsImage(m) && quoteThumbSrc(m.replySeq, m.quoteFileIdx ?? 0)"
                    class="im-quote-thumb"
                    :src="quoteThumbSrc(m.replySeq, m.quoteFileIdx ?? 0)"
                    loading="lazy"
                    decoding="async"
                    alt=""
                  />
                  <span class="im-quote-content">
                    <strong v-if="m.quoteAuthor && !isQuoteDeleted(m)" class="im-clip">{{ m.quoteAuthor }}</strong>
                    <span class="im-quote-excerpt">{{ isQuoteDeleted(m) ? '原消息已删除' : (m.quote ? (plainPreview(m.quote) || m.quote) : (quoteIsImage(m) ? '[图片]' : '原消息')) }}</span>
                  </span>
                </button>
                <TaskCommentMentionCard
                  v-if="m.taskCommentMention"
                  :room="roomId"
                  :seq="m.seq"
                  :mine="mine(m)"
                  @open="emit('openCommentSource', $event)"
                />
                <ChatAiAnswerView
                  v-else-if="isAiAnswerMessage(m)"
                  :body="m.body"
                  :ask="aiAskByAnswerSeq.get(m.seq)"
                  :busy="aiActionBusy"
                  @retry="emit('retryAiAsk', $event)"
                  @cancel="emit('cancelAiAsk', $event)"
                  @save-note="emit('saveNote', [m])"
                  @branch="emit('branch', m, pending)"
                />
                <OrcaTwinMessageView
                  v-else-if="isOrcaTwinMessage(m) && m.meta"
                  :body="m.body"
                  :meta="m.meta"
                  :can-operate="canOperateTwin(m.meta)"
                  :busy="twinActionBusy"
                  @cancel="emit('cancelTwin', $event)"
                  @retry="emit('retryTwin', $event)"
                  @save-note="emit('saveNote', [m])"
                  @branch="emit('branch', m, pending)"
                />
                <WeReadQuoteCard
                  v-else-if="isWeReadQuoteMessage(m) && m.meta"
                  :meta="m.meta"
                  :author="m.author"
                />
                <DirectCallMessageBubble
                  v-else-if="isDirectCallMessage(m) && m.meta"
                  :meta="m.meta"
                  :room-id="roomId"
                  :mine="mine(m)"
                  :peer="directMediaPeer"
                  :fallback-body="m.body"
                />
                <template
                  v-for="(seg, segIdx) in (m.taskCommentMention || isAiAnswerMessage(m) || isOrcaTwinMessage(m) || isWeReadQuoteMessage(m) || isDirectCallMessage(m)) ? [] : renderedSegments ?? []"
                  :key="segIdx"
                >
                  <ChatMessageText
                    v-if="seg.kind === 'html' || seg.kind === 'text'"
                    :segment="seg"
                    :highlighted-attachment-idx="bubbleHighlightedIdx(key)"
                    @preview-attachment="emit('previewAttachment', renderedSegments, $event)"
                    @hover-attachment="emit('hoverAttachment', key, $event)"
                  />
                  <ChatMessageCard v-else-if="seg.kind === 'bot'" class="im-bot-card" kind="bot" :title="seg.title">
                    <ChatMessageText :segment="{ kind: 'html', html: seg.html }" />
                  </ChatMessageCard>
                  <ChatLinkCard v-else-if="seg.kind === 'link'" :link="seg.link" @preview="(href, title) => emit('previewWebsite', href, title)" />
                  <ChatSnapshotCard v-else-if="seg.kind === 'snapshot'" :card="seg.card" :item="seg.item" :mine="mine(m)" />
                  <div
                    v-else-if="seg.kind === 'images' && seg.compact"
                    class="im-compact-image-strip"
                    :class="{ 'is-single': seg.items.length === 1 }"
                  >
                    <div
                      v-for="img in seg.items"
                      :key="img.idx"
                      class="im-compact-image-item"
                      :class="{ 'is-highlighted': bubbleHighlightedIdx(key) === img.idx }"
                      @pointerenter="emit('hoverAttachment', key, img.idx)"
                      @pointerleave="emit('hoverAttachment', key, null)"
                    >
                      <ChatImage
                        :source="img.source"
                        :name="img.fileName"
                        :data-attachment-index="img.idx"
                        @preview="emit('previewImage', $event)"
                        @load="emit('imageLoad')"
                      />
                      <span v-if="seg.numbers?.get(img.idx)" class="im-image-num-badge" aria-hidden="true">
                        #{{ seg.numbers.get(img.idx) }}
                      </span>
                    </div>
                  </div>
                  <div v-else-if="seg.kind === 'images' && seg.items.length > 1" class="im-image-group">
                    <ChatImage
                      v-for="img in seg.items"
                      :key="img.idx"
                      :source="img.source"
                      :name="img.fileName"
                      :data-attachment-index="img.idx"
                      @preview="emit('previewImage', $event)"
                      @load="emit('imageLoad')"
                    />
                  </div>
                  <ChatImage
                    v-else-if="seg.kind === 'images'"
                    :source="seg.items[0]!.source"
                    :name="seg.items[0]!.fileName"
                    :data-attachment-index="seg.items[0]!.idx"
                    @preview="emit('previewImage', $event)"
                    @load="emit('imageLoad')"
                  />
                  <audio
                    v-else-if="seg.kind === 'file' && seg.item.mediaType.startsWith('audio/') && typeof seg.item.source === 'string'"
                    controls
                    preload="none"
                    :src="seg.item.source"
                  />
                  <ChatFileCard
                    v-else-if="seg.kind === 'file'"
                    :source="seg.item.source"
                    :name="seg.item.fileName"
                    :media-type="seg.item.mediaType"
                  />
                </template>
                <div
                  v-if="itemReactionMap(m, pending) || (!pending && !m.recalled && m.seq > 0 && (conversionsBySeq.get(m.seq)?.length ?? 0) > 0)"
                  class="im-bubble-meta-row"
                >
                  <MessageConversionBadges
                    v-if="!pending && !m.recalled && m.seq > 0 && (conversionsBySeq.get(m.seq)?.length ?? 0) > 0"
                    :items="conversionsBySeq.get(m.seq) ?? []"
                    :room-id="roomId"
                    @open="emit('openConversion', $event)"
                    @cancelled="emit('orcaCancelled', $event)"
                    @receipt="emit('orcaReceipt', $event)"
                  />
                  <div v-if="itemReactionMap(m, pending)" class="im-reaction-chips"><button v-for="[value,names] in itemReactionMap(m, pending)" :key="value" :aria-pressed="ownItemReaction(m, value, pending)" :title="names.join('、')" @click="!isFailedPending(pending) && emit('react', m, value, pending)"><ReactionBadge :value="value" /><span>{{ names.join('、') }}</span></button></div>
                </div>
              </div>
              <MessageReadReceipt
                v-if="(!pending || (pending.status === 'confirmed' && m.seq > 0)) && mine(m)"
                :people="people"
                :sender="me"
                :seq="m.seq"
                :room-id="roomId"
              />
              <span
                v-else-if="pending && !pending.files?.length && (pending.status === 'queued' || pending.status === 'sending')"
                class="im-send-status"
                role="status"
                :aria-label="pending.status === 'queued' ? '等待发送' : '发送中'"
                :title="pending.status === 'queued' ? '等待发送' : '发送中'"
              >
                <i :class="pending.status === 'queued' ? 'ri-time-line' : 'ri-loader-4-line'" aria-hidden="true" />
              </span>
            </div>
            <ChatBranchSummaryPill
              v-if="!pending && !m.recalled && m.threadSummary && (m.threadSummary.replyCount > 0 || m.threadSummary.generating)"
              :summary="m.threadSummary"
              :active="activeBranchRootSeq === m.seq"
              :unread="isBranchUnread(m.seq)"
              @open="emit('branch', m)"
            />
          </template>
          <template v-if="pending?.status === 'failed'">
            <small role="status">发送失败 · {{ pending.error }}</small>
            <button @click="emit('retryOutgoing', pending)">重试发送</button>
            <button @click="emit('discardOutgoing', pending)">移除</button>
          </template>
        </div>
        <MessageHoverToolbar
          v-if="shouldMountHoverToolbar(key, m, pending)"
          :quick-reactions="quickReactions"
          :active-reactions="ownReactionsForItem(m, pending)"
          :reaction-palette-open="reactionOpenKey === key"
          :can-quote="canQuote(m, pending)"
          :can-branch="canBranchMessage(m, pending)"
          :can-convert-todo="canConvertTodoMessage(m, pending)"
          :can-convert-note="canConvertNoteMessage(m, pending)"
          :todo-converted="Boolean(ownConversionForMessage(pending?.seq || m.seq, 'todo'))"
          :note-converted="Boolean(ownConversionForMessage(pending?.seq || m.seq, 'note'))"
          :todo-busy="isConversionBusy(pending?.seq || m.seq, 'todo')"
          :note-busy="isConversionBusy(pending?.seq || m.seq, 'note')"
          :can-convert-orca="canConvertOrcaMessage(m, pending)"
          :can-edit="canEditMessage(m, pending)"
          :edit-disabled="editingSeq !== null"
          :busy="busy"
          :inside-top="insideTopRowKey === key"
          @react="emit('quickReact', m, $event, pending)"
          @open-reactions="emit('openReactions', $event, m, pending)"
          @reply="emit('reply', m, pending)"
          @branch="emit('branch', m, pending)"
          @convert-todo="emit('convertTodo', { ...m, seq: pending?.seq || m.seq })"
          @convert-note="emit('convertNote', { ...m, seq: pending?.seq || m.seq })"
          @convert-orca="emit('convertOrca', [{ ...m, seq: pending?.seq || m.seq }])"
          @edit="emit('edit', { ...m, seq: pending?.seq || m.seq })"
          @more="emit('more', $event, m, pending)"
          @toolbar-enter="emit('toolbarEnter', key)"
        />
        <button
          v-if="!choosing && !m.recalled && !isFailedPending(pending) && editingSeq !== m.seq"
          type="button"
          class="im-touch-menu"
          aria-haspopup="menu"
          aria-label="更多消息操作"
          @click="emit('more', $event, m, pending)"
        ><i class="ri-more-line" aria-hidden="true" /></button>
      </template>
    </article>
  </template>
</template>
