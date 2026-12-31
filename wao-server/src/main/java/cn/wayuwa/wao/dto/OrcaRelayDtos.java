package cn.wayuwa.wao.dto;

import java.time.LocalDateTime;
import java.util.List;

/** 属主个人 Orca 执行节点与远程派发接力队列 DTO。 */
public final class OrcaRelayDtos {
    private OrcaRelayDtos() {}

    public record OrcaNodeBotDto(
            String id,
            String name,
            String agent,
            boolean paused,
            String specialty,
            boolean hasHomeChat) {}

    public record HeartbeatRequest(
            String deviceId,
            String deviceLabel,
            String platform,
            String appVersion,
            boolean orcaInstalled,
            boolean orcaRunning,
            List<OrcaNodeBotDto> bots,
            String needsYouSnapshotJson,
            String snapshotHash) {}

    public record HeartbeatResponse(long pendingDispatchCount, LocalDateTime serverNow) {}

    public record OrcaNodeDto(
            String deviceId,
            String deviceLabel,
            String platform,
            String appVersion,
            boolean orcaInstalled,
            boolean orcaRunning,
            String onlineState,
            LocalDateTime lastSeenAt,
            List<OrcaNodeBotDto> bots) {}

    public record NodesResponse(LocalDateTime serverNow, List<OrcaNodeDto> nodes) {}

    public record OrcaSharedTargetDto(
            String groupBotId,
            String orcaBotId,
            String botName,
            String ownerMemberId,
            String ownerName,
            String sourceRoomId,
            String sourceRoomTitle,
            boolean inCurrentRoom,
            boolean paused,
            boolean online,
            String onlineState) {}

    public record OrcaTargetsResponse(
            LocalDateTime serverNow,
            List<OrcaNodeDto> nodes,
            List<OrcaSharedTargetDto> sharedTargets) {}

    public record OrcaBotDirectoryItemDto(
            String botId,
            String botName,
            String nodeId,
            String nodeLabel,
            String platform,
            String onlineState,
            boolean paused,
            String specialty,
            boolean hasHomeChat) {}

    public record CreateDispatchRequest(
            String clientRequestId,
            String targetNodeId,
            String botId,
            String botName,
            String mode,
            String roomId,
            List<Long> seqs,
            Boolean includeQuotes,
            List<String> selectedAttachments,
            String instruction,
            String groupBotId) {
        public CreateDispatchRequest(
                String clientRequestId,
                String targetNodeId,
                String botId,
                String botName,
                String mode,
                String roomId,
                List<Long> seqs,
                Boolean includeQuotes,
                List<String> selectedAttachments,
                String instruction) {
            this(clientRequestId, targetNodeId, botId, botName, mode, roomId, seqs,
                    includeQuotes, selectedAttachments, instruction, null);
        }
    }

    public record OrcaDispatchDto(
            String id,
            String targetNodeId,
            String claimedNodeId,
            String botId,
            String botName,
            String mode,
            String roomId,
            List<Long> seqs,
            boolean includeQuotes,
            List<String> selectedAttachments,
            String status,
            String errorCode,
            String errorMessage,
            LocalDateTime createdAt,
            LocalDateTime updatedAt,
            LocalDateTime expiresAt,
            LocalDateTime finishedAt,
            String dispatchKind,
            String targetChatId,
            String resultChatId,
            String groupBotId,
            Long statusMessageSeq) {
        public OrcaDispatchDto(
                String id,
                String targetNodeId,
                String claimedNodeId,
                String botId,
                String botName,
                String mode,
                String roomId,
                List<Long> seqs,
                boolean includeQuotes,
                List<String> selectedAttachments,
                String status,
                String errorCode,
                String errorMessage,
                LocalDateTime createdAt,
                LocalDateTime updatedAt,
                LocalDateTime expiresAt,
                LocalDateTime finishedAt,
                String dispatchKind,
                String targetChatId,
                String resultChatId) {
            this(id, targetNodeId, claimedNodeId, botId, botName, mode, roomId, seqs, includeQuotes,
                    selectedAttachments, status, errorCode, errorMessage, createdAt, updatedAt, expiresAt, finishedAt,
                    dispatchKind, targetChatId, resultChatId, null, null);
        }

        public OrcaDispatchDto(
                String id,
                String targetNodeId,
                String claimedNodeId,
                String botId,
                String botName,
                String mode,
                String roomId,
                List<Long> seqs,
                boolean includeQuotes,
                List<String> selectedAttachments,
                String status,
                String errorCode,
                String errorMessage,
                LocalDateTime createdAt,
                LocalDateTime updatedAt,
                LocalDateTime expiresAt,
                LocalDateTime finishedAt) {
            this(id, targetNodeId, claimedNodeId, botId, botName, mode, roomId, seqs, includeQuotes,
                    selectedAttachments, status, errorCode, errorMessage, createdAt, updatedAt, expiresAt, finishedAt,
                    "handoff", null, null, null, null);
        }
    }

    public record CreateDispatchResponse(OrcaDispatchDto dispatch, List<MessageConversionDto> conversions) {}

    public record ClaimRequest(String deviceId, boolean orcaRunning, List<String> availableBotIds) {}

    public record ClaimedMessageDto(
            long seq,
            String senderId,
            String author,
            String body,
            String richBody,
            Long replySeq,
            String quote,
            String quoteAuthor,
            String quoteFileName,
            String quoteMediaType,
            Integer quoteFileIdx,
            String fileName,
            String mediaType,
            LocalDateTime createdAt) {}

    public record ClaimedAttachmentDto(long seq, int idx, String fileName, String mediaType) {}

    public record GroupMentionContextDto(
            String groupBotId,
            String botName,
            String requesterId,
            String requesterName,
            String ownerMemberId,
            boolean isOwner,
            String visibility,
            String previousChatId,
            Long statusMessageSeq,
            long triggerSeq,
            boolean autoFollowup,
            List<ClaimedMessageDto> recentMessages,
            String guardrail) {}

    public record ClaimedDispatchDto(
            OrcaDispatchDto dispatch,
            String leaseToken,
            String instruction,
            String roomTitle,
            boolean direct,
            List<ClaimedMessageDto> messages,
            List<ClaimedAttachmentDto> attachments,
            List<ClaimedMessageDto> quotedMessages,
            GroupMentionContextDto groupMention) {
        public ClaimedDispatchDto(
                OrcaDispatchDto dispatch,
                String leaseToken,
                String instruction,
                String roomTitle,
                boolean direct,
                List<ClaimedMessageDto> messages,
                List<ClaimedAttachmentDto> attachments,
                List<ClaimedMessageDto> quotedMessages) {
            this(dispatch, leaseToken, instruction, roomTitle, direct, messages, attachments, quotedMessages, null);
        }
    }

    public record GroupMentionReplyRequest(
            String deviceId,
            String leaseToken,
            Boolean succeeded,
            String body,
            String title,
            String summary,
            String resultChatId,
            String errorCode,
            String errorMessage) {}

    public record CompleteRequest(
            String deviceId,
            String leaseToken,
            boolean succeeded,
            String errorCode,
            String errorMessage,
            String resultChatId,
            String nextStatus) {
        public CompleteRequest(
                String deviceId,
                String leaseToken,
                boolean succeeded,
                String errorCode,
                String errorMessage,
                String resultChatId) {
            this(deviceId, leaseToken, succeeded, errorCode, errorMessage, resultChatId, null);
        }

        public CompleteRequest(
                String deviceId,
                String leaseToken,
                boolean succeeded,
                String errorCode,
                String errorMessage) {
            this(deviceId, leaseToken, succeeded, errorCode, errorMessage, null, null);
        }
    }

    public record ReceiptRequest(
            String status,
            String summary,
            String errorCode,
            Boolean autoNotify,
            String prUrl,
            Integer botItem,
            String source) {
        public ReceiptRequest(String status, String summary, String errorCode) {
            this(status, summary, errorCode, null, null, null, null);
        }
    }

    public record RelayTokenDto(
            String id,
            String name,
            String tokenPrefix,
            List<String> scopes,
            LocalDateTime createdAt,
            LocalDateTime lastUsedAt) {}

    public record CreateRelayTokenRequest(String name) {}

    public record CreatedRelayTokenDto(RelayTokenDto token, String secret) {}

    public record RelayVerifyResponse(
            boolean ok,
            String tokenId,
            String tokenName,
            String tokenPrefix,
            List<String> scopes,
            LocalDateTime serverNow) {}
}
