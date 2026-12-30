package cn.wayuwa.wao.dto;

import cn.wayuwa.wao.mapper.ConversationMapper.AttachmentMeta;
import cn.wayuwa.wao.mapper.ConversationMapper.Message;
import cn.wayuwa.wao.mapper.ConversationMapper.Reaction;
import java.time.LocalDateTime;
import java.util.List;

/** 跨端锁定协议 chat-branch-v1 DTO。 */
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
            boolean generating) {}

    public record ThreadPage(
            Message rootMessage,
            Message originQuestion,
            List<Message> messages,
            boolean hasMore,
            ThreadSummary threadSummary,
            List<Reaction> reactions,
            List<AttachmentMeta> attachments,
            List<MessageConversionDto> conversions,
            List<ChatAskAiDtos.AiAskDto> aiAsks) {}
}
