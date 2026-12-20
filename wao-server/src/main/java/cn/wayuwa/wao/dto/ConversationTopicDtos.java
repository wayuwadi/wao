package cn.wayuwa.wao.dto;

import java.time.LocalDateTime;
import java.util.List;

/** 聊天话题（Topic）相关请求与响应 DTO。 */
public final class ConversationTopicDtos {
    private ConversationTopicDtos() {}

    public record TopicMetaDto(
            String roomId,
            String parentRoomId,
            String parentRoomTitle,
            List<Long> sourceSeqs,
            String status,
            String visibility,
            String createdBy,
            String orcaOwnerMemberId,
            String orcaBotId,
            String orcaBotName,
            String orcaNodeId,
            String orcaChatId,
            boolean orcaAutoDispatch,
            String orcaTriggerPolicy,
            long lastDispatchedSeq,
            LocalDateTime createdAt,
            LocalDateTime updatedAt,
            LocalDateTime resolvedAt) {}

    public record CreateTopicRequest(
            String nonce,
            String title,
            String parentRoomId,
            List<Long> sourceSeqs,
            String visibility,
            String initialMessage,
            String orcaBotId,
            String orcaBotName,
            String orcaNodeId,
            Boolean orcaAutoDispatch,
            String orcaTriggerPolicy,
            Boolean includeQuotes,
            List<String> selectedAttachments) {}

    public record UpdateTopicRequest(
            String title,
            String status,
            String orcaBotId,
            String orcaBotName,
            String orcaNodeId,
            Boolean orcaAutoDispatch,
            String orcaTriggerPolicy,
            Boolean unbindOrca) {}

    public record SyncTopicOrcaRequest(String instruction, String targetNodeId) {}

    public record TopicDetailDto(
            String roomId,
            String title,
            TopicMetaDto topic,
            Long anchorSeq,
            OrcaRelayDtos.OrcaDispatchDto dispatch,
            List<MessageConversionDto> conversions) {}

    public record TopicListItemDto(
            String roomId,
            String title,
            long lastSeq,
            long unread,
            String preview,
            LocalDateTime updatedAt,
            boolean completed,
            TopicMetaDto topic) {}
}
