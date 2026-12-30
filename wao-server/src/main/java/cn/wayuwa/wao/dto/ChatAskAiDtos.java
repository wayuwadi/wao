package cn.wayuwa.wao.dto;

import java.time.LocalDateTime;

/** 聊天右键一键「问 AI」接口与分页附带 DTO（向后兼容旧客户端）。 */
public final class ChatAskAiDtos {
    private ChatAskAiDtos() {}

    public record AskAiRequest(
            String clientRequestId,
            String instruction,
            Boolean webSearch,
            Boolean forceNew,
            String model,
            String agent,
            Long threadRootSeq,
            Boolean includeRecentContext) {
        public AskAiRequest(
                String clientRequestId,
                String instruction,
                Boolean webSearch,
                Boolean forceNew,
                String model,
                String agent,
                Long threadRootSeq) {
            this(clientRequestId, instruction, webSearch, forceNew, model, agent, threadRootSeq, null);
        }

        public AskAiRequest(
                String clientRequestId,
                String instruction,
                Boolean webSearch,
                Boolean forceNew,
                String model,
                String agent) {
            this(clientRequestId, instruction, webSearch, forceNew, model, agent, null, null);
        }

        public AskAiRequest(String clientRequestId, String instruction, Boolean webSearch, Boolean forceNew) {
            this(clientRequestId, instruction, webSearch, forceNew, null, null, null, null);
        }
    }

    public record RetryAiAskRequest(String model, String agent) {}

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
            LocalDateTime updatedAt,
            String requestedModel,
            String usedAgent,
            String usedModel,
            String usedModelLabel,
            boolean fallbackTriggered,
            String fallbackReason,
            String fallbackNotice) {
        public AiAskDto(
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
                LocalDateTime updatedAt) {
            this(id, targetSeq, answerSeq, requesterId, requesterName, status, webSearch, modelLabel,
                    errorMessage, attemptCount, canRetry, canCancel, updatedAt,
                    null, null, null, modelLabel, false, null, null);
        }
    }

    public record AskAiResponse(
            String askId,
            long answerSeq,
            String status,
            boolean alreadyExists,
            AiAskDto ask,
            String requestedModel,
            String usedAgent,
            String usedModel,
            String usedModelLabel,
            boolean fallbackTriggered,
            String fallbackReason,
            String fallbackNotice) {
        public AskAiResponse(
                String askId,
                long answerSeq,
                String status,
                boolean alreadyExists,
                AiAskDto ask) {
            this(
                    askId,
                    answerSeq,
                    status,
                    alreadyExists,
                    ask,
                    ask == null ? null : ask.requestedModel(),
                    ask == null ? null : ask.usedAgent(),
                    ask == null ? null : ask.usedModel(),
                    ask == null ? null : ask.usedModelLabel(),
                    ask != null && ask.fallbackTriggered(),
                    ask == null ? null : ask.fallbackReason(),
                    ask == null ? null : ask.fallbackNotice());
        }
    }
}
