package cn.wayuwa.wao.dto;

import cn.wayuwa.wao.mapper.ConversationMapper.AttachmentMeta;
import cn.wayuwa.wao.mapper.ConversationMapper.Message;
import cn.wayuwa.wao.mapper.ConversationMapper.Reaction;
import java.time.LocalDateTime;
import java.util.List;

/** 跨端锁定协议 chat-branch-v2 DTO（100% 向后兼容 chat-branch-v1）。 */
public final class ChatBranchDtos {
    private ChatBranchDtos() {}

    public record ThreadSummary(
            long rootSeq,
            int replyCount,
            List<String> participantNames,
            LocalDateTime latestReplyAt,
            String boundTwinBotId,
            String boundTwinName,
            boolean boundAi,
            boolean generating,
            long latestSeq,
            long unread,
            boolean completed,
            boolean archived) {
        public ThreadSummary(
                long rootSeq,
                int replyCount,
                List<String> participantNames,
                LocalDateTime latestReplyAt,
                String boundTwinBotId,
                String boundTwinName,
                boolean boundAi,
                boolean generating) {
            this(rootSeq, replyCount, participantNames, latestReplyAt,
                    boundTwinBotId, boundTwinName, boundAi, generating,
                    0L, 0L, false, false);
        }
    }

    public record ThreadParticipantReadDto(
            String memberId,
            String name,
            long joinedSeq,
            long readSeq) {}

    public record ThreadInboxItem(
            String roomId,
            String roomTitle,
            boolean roomDirect,
            long rootSeq,
            String rootAuthor,
            String rootPreview,
            String title,
            long lastSeq,
            int replyCount,
            String latestPreview,
            String latestSenderName,
            LocalDateTime updatedAt,
            long readSeq,
            long unread,
            boolean manualUnread,
            boolean pinned,
            boolean muted,
            boolean flagged,
            boolean completed,
            boolean archived,
            boolean relatedToMe,
            String boundTwinName,
            boolean boundAi,
            boolean generating) {}

    public record ThreadOrganizationRequest(
            Boolean completed,
            Boolean archived,
            Boolean pinned,
            Boolean muted,
            Boolean flagged,
            Boolean unread) {}

    public record ThreadMetaRequest(String title) {}

    public record ThreadPage(
            Message rootMessage,
            Message originQuestion,
            List<Message> messages,
            boolean hasMore,
            ThreadSummary threadSummary,
            List<Reaction> reactions,
            List<AttachmentMeta> attachments,
            List<MessageConversionDto> conversions,
            List<ChatAskAiDtos.AiAskDto> aiAsks,
            String title,
            List<ThreadParticipantReadDto> participants,
            boolean completed,
            boolean archived,
            boolean pinned,
            boolean muted,
            boolean flagged) {
        public ThreadPage(
                Message rootMessage,
                Message originQuestion,
                List<Message> messages,
                boolean hasMore,
                ThreadSummary threadSummary,
                List<Reaction> reactions,
                List<AttachmentMeta> attachments,
                List<MessageConversionDto> conversions,
                List<ChatAskAiDtos.AiAskDto> aiAsks) {
            this(rootMessage, originQuestion, messages, hasMore, threadSummary,
                    reactions, attachments, conversions, aiAsks,
                    null, List.of(), false, false, false, false, false);
        }
    }
}
