package cn.wayuwa.wao.dto;

import java.time.LocalDateTime;

/** 聊天右键一键「问 AI」接口与分页附带 DTO。 */
public final class ChatAskAiDtos {
    private ChatAskAiDtos() {}

    public record AskAiRequest(
            String clientRequestId,
            String instruction,
            Boolean webSearch,
            Boolean forceNew) {}

    public record AiAskDto(
            String id,
            long targetSeq,
            long answerSeq,
            String requesterId,
            String requesterName,
            String status,
            boolean webSearch,
            String modelLabel,
            String errorMessage,
            int attemptCount,
            boolean canRetry,
            boolean canCancel,
            LocalDateTime updatedAt) {}

    public record AskAiResponse(
            String askId,
            long answerSeq,
            String status,
            boolean alreadyExists,
            AiAskDto ask) {}
}
