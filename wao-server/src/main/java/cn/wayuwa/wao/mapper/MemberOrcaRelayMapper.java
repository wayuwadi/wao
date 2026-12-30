package cn.wayuwa.wao.mapper;

import java.time.LocalDateTime;
import java.util.Collection;
import java.util.List;
import org.apache.ibatis.annotations.Delete;
import org.apache.ibatis.annotations.Insert;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;
import org.apache.ibatis.annotations.Update;

/** 属主个人 Orca 执行节点与远程派发队列 Mapper（兼容 MySQL 9 与 H2 MODE=MySQL）。 */
@Mapper
public interface MemberOrcaRelayMapper {
    record NodeRow(
            String memberId,
            String deviceId,
            String deviceLabel,
            String platform,
            String appVersion,
            boolean orcaInstalled,
            boolean orcaRunning,
            String botsJson,
            String needsYouSnapshotJson,
            String snapshotHash,
            LocalDateTime lastSeenAt,
            LocalDateTime updatedAt) {}

    record DispatchRow(
            String id,
            String memberId,
            String clientRequestId,
            String targetNodeId,
            String claimedNodeId,
            String botId,
            String botName,
            String mode,
            String roomId,
            String seqsJson,
            boolean includeQuotes,
            String selectedAttachmentsJson,
            String instruction,
            String status,
            String leaseToken,
            LocalDateTime leaseUntil,
            int attempts,
            int maxAttempts,
            String errorCode,
            String errorMessage,
            LocalDateTime expiresAt,
            LocalDateTime createdAt,
            LocalDateTime updatedAt,
            LocalDateTime finishedAt,
            String dispatchKind,
            String targetChatId,
            String resultChatId,
            String groupBotId,
            String requesterMemberId,
            Long statusMessageSeq,
            String replyCardMetaJson) {}

    record RoomHeader(String id, boolean direct, String title) {}

    record MessageRow(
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

    record AttachmentRow(long seq, int idx, String fileName, String mediaType) {}

    record AttachmentSizeRow(long seq, int idx, long byteSize) {}

    @Insert("""
            INSERT INTO member_orca_agent_node (
                member_id, device_id, device_label, platform, app_version,
                orca_installed, orca_running, bots_json, needs_you_snapshot_json,
                snapshot_hash, last_seen_at, updated_at
            ) VALUES (
                #{memberId}, #{deviceId}, #{deviceLabel}, #{platform}, #{appVersion},
                #{orcaInstalled}, #{orcaRunning}, #{botsJson}, #{needsYouSnapshotJson},
                #{snapshotHash}, #{now}, #{now}
            )
            ON DUPLICATE KEY UPDATE
                device_label = #{deviceLabel},
                platform = #{platform},
                app_version = #{appVersion},
                orca_installed = #{orcaInstalled},
                orca_running = #{orcaRunning},
                bots_json = #{botsJson},
                needs_you_snapshot_json = COALESCE(#{needsYouSnapshotJson}, needs_you_snapshot_json),
                snapshot_hash = COALESCE(#{snapshotHash}, snapshot_hash),
                last_seen_at = #{now},
                updated_at = #{now}
            """)
    int upsertNode(
            @Param("memberId") String memberId,
            @Param("deviceId") String deviceId,
            @Param("deviceLabel") String deviceLabel,
            @Param("platform") String platform,
            @Param("appVersion") String appVersion,
            @Param("orcaInstalled") boolean orcaInstalled,
            @Param("orcaRunning") boolean orcaRunning,
            @Param("botsJson") String botsJson,
            @Param("needsYouSnapshotJson") String needsYouSnapshotJson,
            @Param("snapshotHash") String snapshotHash,
            @Param("now") LocalDateTime now);

    @Select("""
            SELECT member_id, device_id, device_label, platform, app_version,
                   orca_installed, orca_running, bots_json, needs_you_snapshot_json,
                   snapshot_hash, last_seen_at, updated_at
            FROM member_orca_agent_node
            WHERE member_id = #{memberId}
            ORDER BY last_seen_at DESC, device_id ASC
            """)
    List<NodeRow> findNodesByMember(@Param("memberId") String memberId);

    @Select("""
            <script>
            SELECT member_id, device_id, device_label, platform, app_version,
                   orca_installed, orca_running, bots_json, needs_you_snapshot_json,
                   snapshot_hash, last_seen_at, updated_at
            FROM member_orca_agent_node
            WHERE member_id IN
              <foreach collection="memberIds" item="memberId" open="(" close=")" separator=",">#{memberId}</foreach>
            ORDER BY last_seen_at DESC, device_id ASC
            </script>
            """)
    List<NodeRow> findNodesByMembers(@Param("memberIds") Collection<String> memberIds);

    @Select("""
            SELECT member_id, device_id, device_label, platform, app_version,
                   orca_installed, orca_running, bots_json, needs_you_snapshot_json,
                   snapshot_hash, last_seen_at, updated_at
            FROM member_orca_agent_node
            WHERE member_id = #{memberId} AND device_id = #{deviceId}
            """)
    NodeRow findNode(@Param("memberId") String memberId, @Param("deviceId") String deviceId);

    @Delete("""
            DELETE FROM member_orca_agent_node
            WHERE member_id = #{memberId} AND device_id = #{deviceId}
            """)
    int deleteNode(@Param("memberId") String memberId, @Param("deviceId") String deviceId);

    @Select("""
            SELECT COUNT(*) FROM member_orca_dispatch
            WHERE member_id = #{memberId}
              AND status = 'queued'
              AND dispatch_kind <> 'topic_turn'
              AND expires_at > #{now}
              AND (target_node_id IS NULL OR target_node_id = #{deviceId})
            """)
    long countPendingDispatches(
            @Param("memberId") String memberId,
            @Param("deviceId") String deviceId,
            @Param("now") LocalDateTime now);

    @Insert("""
            INSERT INTO member_orca_dispatch (
                id, member_id, client_request_id, target_node_id, bot_id, bot_name,
                mode, room_id, seqs_json, include_quotes, selected_attachments_json,
                instruction, status, attempts, max_attempts, expires_at, created_at, updated_at,
                dispatch_kind, target_chat_id, group_bot_id, requester_member_id,
                status_message_seq, reply_card_meta_json
            ) VALUES (
                #{id}, #{memberId}, #{clientRequestId}, #{targetNodeId}, #{botId}, #{botName},
                #{mode}, #{roomId}, #{seqsJson}, #{includeQuotes}, #{selectedAttachmentsJson},
                #{instruction}, 'queued', 0, 1, #{expiresAt}, #{now}, #{now},
                #{dispatchKind}, #{targetChatId}, #{groupBotId}, #{requesterMemberId},
                #{statusMessageSeq}, #{replyCardMetaJson}
            )
            """)
    int insertGroupDispatch(
            @Param("id") String id,
            @Param("memberId") String memberId,
            @Param("clientRequestId") String clientRequestId,
            @Param("targetNodeId") String targetNodeId,
            @Param("botId") String botId,
            @Param("botName") String botName,
            @Param("mode") String mode,
            @Param("roomId") String roomId,
            @Param("seqsJson") String seqsJson,
            @Param("includeQuotes") boolean includeQuotes,
            @Param("selectedAttachmentsJson") String selectedAttachmentsJson,
            @Param("instruction") String instruction,
            @Param("expiresAt") LocalDateTime expiresAt,
            @Param("now") LocalDateTime now,
            @Param("dispatchKind") String dispatchKind,
            @Param("targetChatId") String targetChatId,
            @Param("groupBotId") String groupBotId,
            @Param("requesterMemberId") String requesterMemberId,
            @Param("statusMessageSeq") Long statusMessageSeq,
            @Param("replyCardMetaJson") String replyCardMetaJson);

    @Insert("""
            INSERT INTO member_orca_dispatch (
                id, member_id, client_request_id, target_node_id, bot_id, bot_name,
                mode, room_id, seqs_json, include_quotes, selected_attachments_json,
                instruction, status, attempts, max_attempts, expires_at, created_at, updated_at,
                dispatch_kind, target_chat_id
            ) VALUES (
                #{id}, #{memberId}, #{clientRequestId}, #{targetNodeId}, #{botId}, #{botName},
                #{mode}, #{roomId}, #{seqsJson}, #{includeQuotes}, #{selectedAttachmentsJson},
                #{instruction}, 'queued', 0, 1, #{expiresAt}, #{now}, #{now},
                #{dispatchKind}, #{targetChatId}
            )
            """)
    int insertDispatch(
            @Param("id") String id,
            @Param("memberId") String memberId,
            @Param("clientRequestId") String clientRequestId,
            @Param("targetNodeId") String targetNodeId,
            @Param("botId") String botId,
            @Param("botName") String botName,
            @Param("mode") String mode,
            @Param("roomId") String roomId,
            @Param("seqsJson") String seqsJson,
            @Param("includeQuotes") boolean includeQuotes,
            @Param("selectedAttachmentsJson") String selectedAttachmentsJson,
            @Param("instruction") String instruction,
            @Param("expiresAt") LocalDateTime expiresAt,
            @Param("now") LocalDateTime now,
            @Param("dispatchKind") String dispatchKind,
            @Param("targetChatId") String targetChatId);

    @Select("""
            SELECT id, member_id, client_request_id, target_node_id, claimed_node_id,
                   bot_id, bot_name, mode, room_id, seqs_json, include_quotes,
                   selected_attachments_json, instruction, status, lease_token, lease_until,
                   attempts, max_attempts, error_code, error_message,
                   expires_at, created_at, updated_at, finished_at,
                   dispatch_kind, target_chat_id, result_chat_id,
                   group_bot_id, requester_member_id, status_message_seq, reply_card_meta_json
            FROM member_orca_dispatch
            WHERE id = #{id} AND member_id = #{memberId}
            """)
    DispatchRow findByIdAndMember(@Param("id") String id, @Param("memberId") String memberId);

    @Select("""
            SELECT id, member_id, client_request_id, target_node_id, claimed_node_id,
                   bot_id, bot_name, mode, room_id, seqs_json, include_quotes,
                   selected_attachments_json, instruction, status, lease_token, lease_until,
                   attempts, max_attempts, error_code, error_message,
                   expires_at, created_at, updated_at, finished_at,
                   dispatch_kind, target_chat_id, result_chat_id,
                   group_bot_id, requester_member_id, status_message_seq, reply_card_meta_json
            FROM member_orca_dispatch
            WHERE id = #{id}
              AND (member_id = #{actor} OR requester_member_id = #{actor})
              AND dispatch_kind <> 'topic_turn'
            """)
    DispatchRow findByIdAndParticipant(@Param("id") String id, @Param("actor") String actor);

    @Select("""
            SELECT id, member_id, client_request_id, target_node_id, claimed_node_id,
                   bot_id, bot_name, mode, room_id, seqs_json, include_quotes,
                   selected_attachments_json, instruction, status, lease_token, lease_until,
                   attempts, max_attempts, error_code, error_message,
                   expires_at, created_at, updated_at, finished_at,
                   dispatch_kind, target_chat_id, result_chat_id,
                   group_bot_id, requester_member_id, status_message_seq, reply_card_meta_json
            FROM member_orca_dispatch
            WHERE member_id = #{memberId} AND client_request_id = #{clientRequestId}
            """)
    DispatchRow findByClientRequestId(
            @Param("memberId") String memberId, @Param("clientRequestId") String clientRequestId);

    @Select("""
            <script>
            SELECT id, member_id, client_request_id, target_node_id, claimed_node_id,
                   bot_id, bot_name, mode, room_id, seqs_json, include_quotes,
                   selected_attachments_json, instruction, status, lease_token, lease_until,
                   attempts, max_attempts, error_code, error_message,
                   expires_at, created_at, updated_at, finished_at,
                   dispatch_kind, target_chat_id, result_chat_id,
                   group_bot_id, requester_member_id, status_message_seq, reply_card_meta_json
            FROM member_orca_dispatch
            WHERE (member_id = #{memberId} OR requester_member_id = #{memberId})
              AND dispatch_kind &lt;&gt; 'topic_turn'
            <if test="roomId != null and roomId != ''">AND room_id = #{roomId}</if>
            ORDER BY created_at DESC, id DESC
            LIMIT #{limit}
            </script>
            """)
    List<DispatchRow> listByMember(
            @Param("memberId") String memberId,
            @Param("roomId") String roomId,
            @Param("limit") int limit);

    @Select("""
            SELECT id, member_id, client_request_id, target_node_id, claimed_node_id,
                   bot_id, bot_name, mode, room_id, seqs_json, include_quotes,
                   selected_attachments_json, instruction, status, lease_token, lease_until,
                   attempts, max_attempts, error_code, error_message,
                   expires_at, created_at, updated_at, finished_at,
                   dispatch_kind, target_chat_id, result_chat_id,
                   group_bot_id, requester_member_id, status_message_seq, reply_card_meta_json
            FROM member_orca_dispatch
            WHERE (member_id = #{memberId} OR requester_member_id = #{memberId})
              AND status = 'queued'
              AND expires_at <= #{now}
            """)
    List<DispatchRow> findExpiredQueued(@Param("memberId") String memberId, @Param("now") LocalDateTime now);

    @Update("""
            UPDATE member_orca_dispatch
            SET status = 'expired', error_code = 'EXPIRED',
                error_message = '超过 12 小时未认领，已自动过期',
                updated_at = #{now}, finished_at = #{now}
            WHERE id = #{id} AND member_id = #{memberId} AND status = 'queued' AND expires_at <= #{now}
            """)
    int markExpiredQueued(
            @Param("id") String id, @Param("memberId") String memberId, @Param("now") LocalDateTime now);

    @Select("""
            SELECT id, member_id, client_request_id, target_node_id, claimed_node_id,
                   bot_id, bot_name, mode, room_id, seqs_json, include_quotes,
                   selected_attachments_json, instruction, status, lease_token, lease_until,
                   attempts, max_attempts, error_code, error_message,
                   expires_at, created_at, updated_at, finished_at,
                   dispatch_kind, target_chat_id, result_chat_id,
                   group_bot_id, requester_member_id, status_message_seq, reply_card_meta_json
            FROM member_orca_dispatch
            WHERE (member_id = #{memberId} OR requester_member_id = #{memberId})
              AND status = 'running'
              AND lease_until <= #{now}
            """)
    List<DispatchRow> findExpiredLeases(@Param("memberId") String memberId, @Param("now") LocalDateTime now);

    @Update("""
            UPDATE member_orca_dispatch
            SET status = 'failed', error_code = 'LEASE_EXPIRED',
                error_message = '执行节点超时或中断，请确认 Orca 是否已收到后再决定是否重试',
                lease_token = NULL, lease_until = NULL,
                updated_at = #{now}, finished_at = #{now}
            WHERE id = #{id} AND member_id = #{memberId} AND status = 'running' AND lease_until <= #{now}
            """)
    int markLeaseExpired(
            @Param("id") String id, @Param("memberId") String memberId, @Param("now") LocalDateTime now);

    @Select("""
            <script>
            SELECT id, member_id, client_request_id, target_node_id, claimed_node_id,
                   bot_id, bot_name, mode, room_id, seqs_json, include_quotes,
                   selected_attachments_json, instruction, status, lease_token, lease_until,
                   attempts, max_attempts, error_code, error_message,
                   expires_at, created_at, updated_at, finished_at,
                   dispatch_kind, target_chat_id, result_chat_id,
                   group_bot_id, requester_member_id, status_message_seq, reply_card_meta_json
            FROM member_orca_dispatch
            WHERE member_id = #{memberId}
              AND status = 'queued'
              AND dispatch_kind &lt;&gt; 'topic_turn'
              AND expires_at &gt; #{now}
              AND attempts &lt; max_attempts
              AND (target_node_id IS NULL OR target_node_id = #{deviceId})
              <if test="botIds != null and !botIds.isEmpty()">
              AND bot_id IN
                <foreach collection="botIds" item="botId" open="(" close=")" separator=",">#{botId}</foreach>
              </if>
            ORDER BY created_at ASC, id ASC
            LIMIT 20
            </script>
            """)
    List<DispatchRow> findClaimCandidates(
            @Param("memberId") String memberId,
            @Param("deviceId") String deviceId,
            @Param("now") LocalDateTime now,
            @Param("botIds") Collection<String> botIds);

    @Update("""
            UPDATE member_orca_dispatch
            SET status = 'running', claimed_node_id = #{deviceId},
                lease_token = #{leaseToken}, lease_until = #{leaseUntil},
                attempts = attempts + 1, updated_at = #{now}
            WHERE id = #{id}
              AND member_id = #{memberId}
              AND status = 'queued'
              AND (target_node_id IS NULL OR target_node_id = #{deviceId})
              AND expires_at > #{now}
              AND attempts < max_attempts
            """)
    int tryClaim(
            @Param("id") String id,
            @Param("memberId") String memberId,
            @Param("deviceId") String deviceId,
            @Param("leaseToken") String leaseToken,
            @Param("leaseUntil") LocalDateTime leaseUntil,
            @Param("now") LocalDateTime now);

    @Update("""
            UPDATE member_orca_dispatch
            SET status = 'cancelled', updated_at = #{now}, finished_at = #{now}
            WHERE id = #{id}
              AND (member_id = #{actor} OR requester_member_id = #{actor})
              AND status = 'queued'
            """)
    int cancelQueued(
            @Param("id") String id, @Param("actor") String actor, @Param("now") LocalDateTime now);

    @Update("""
            UPDATE member_orca_dispatch
            SET status = #{status}, error_code = #{errorCode}, error_message = #{errorMessage},
                result_chat_id = COALESCE(#{resultChatId}, result_chat_id),
                lease_token = NULL, lease_until = NULL,
                updated_at = #{now}, finished_at = #{finishedAt}
            WHERE id = #{id}
              AND member_id = #{memberId}
              AND status = 'running'
              AND lease_token = #{leaseToken}
            """)
    int completeRunning(
            @Param("id") String id,
            @Param("memberId") String memberId,
            @Param("leaseToken") String leaseToken,
            @Param("status") String status,
            @Param("errorCode") String errorCode,
            @Param("errorMessage") String errorMessage,
            @Param("resultChatId") String resultChatId,
            @Param("finishedAt") LocalDateTime finishedAt,
            @Param("now") LocalDateTime now);

    @Update("""
            UPDATE member_orca_dispatch
            SET status = #{status},
                error_code = #{errorCode},
                lease_token = NULL,
                lease_until = NULL,
                updated_at = #{now},
                finished_at = #{finishedAt}
            WHERE id = #{id}
              AND member_id = #{memberId}
              AND status <> 'cancelled'
            """)
    int updateReceipt(
            @Param("id") String id,
            @Param("memberId") String memberId,
            @Param("status") String status,
            @Param("errorCode") String errorCode,
            @Param("finishedAt") LocalDateTime finishedAt,
            @Param("now") LocalDateTime now);

    @Update("""
            UPDATE member_orca_dispatch
            SET status = #{status},
                error_code = #{errorCode},
                lease_token = NULL,
                lease_until = NULL,
                updated_at = #{now},
                finished_at = #{finishedAt}
            WHERE id = #{id}
              AND (member_id = #{actor} OR requester_member_id = #{actor})
              AND status <> 'cancelled'
            """)
    int updateReceiptByParticipant(
            @Param("id") String id,
            @Param("actor") String actor,
            @Param("status") String status,
            @Param("errorCode") String errorCode,
            @Param("finishedAt") LocalDateTime finishedAt,
            @Param("now") LocalDateTime now);

    @Select("""
            SELECT r.id, r.direct_key IS NOT NULL AS direct,
                   CASE
                     WHEN r.direct_key IS NOT NULL THEN COALESCE(
                       (SELECT m.name FROM im_participant op
                        JOIN member m ON m.id = op.member_id
                        WHERE op.room_id = r.id AND op.member_id <> #{memberId}
                        LIMIT 1), r.title)
                     ELSE r.title
                   END AS title
            FROM im_room r
            JOIN im_participant p ON p.room_id = r.id AND p.member_id = #{memberId}
            WHERE r.id = #{roomId} AND NOT r.dissolved AND r.room_kind <> 'topic'
            """)
    RoomHeader selectRoomHeader(@Param("roomId") String roomId, @Param("memberId") String memberId);

    @Select("""
            <script>
            SELECT m.seq, COALESCE(m.sender_id, CONCAT('bot:', m.bot_id)) AS sender_id,
                   COALESCE(m.bot_name, a.name, '成员') AS author,
                   m.body, m.rich_body, m.reply_seq,
                   CASE WHEN q.deleted THEN '原消息已删除'
                        WHEN q.recalled THEN '消息已撤回'
                        ELSE q.body END AS quote,
                   COALESCE(q.bot_name, qa.name) AS quote_author,
                   CASE WHEN q.deleted OR q.recalled THEN NULL ELSE COALESCE(q.file_name,
                        (SELECT f.file_name FROM im_message_attachment f
                         WHERE f.room_id = q.room_id AND f.seq = q.seq ORDER BY f.idx LIMIT 1)) END AS quote_file_name,
                   CASE WHEN q.deleted OR q.recalled THEN NULL ELSE COALESCE(q.media_type,
                        (SELECT f.media_type FROM im_message_attachment f
                         WHERE f.room_id = q.room_id AND f.seq = q.seq ORDER BY f.idx LIMIT 1)) END AS quote_media_type,
                   CASE WHEN q.seq IS NULL OR q.deleted OR q.recalled THEN NULL
                        WHEN q.file_name IS NOT NULL THEN 0
                        ELSE (SELECT f.idx FROM im_message_attachment f
                              WHERE f.room_id = q.room_id AND f.seq = q.seq ORDER BY f.idx LIMIT 1) END AS quote_file_idx,
                   m.file_name, m.media_type, m.created_at
            FROM im_message m
            JOIN im_participant p ON p.room_id = m.room_id AND p.member_id = #{memberId}
            LEFT JOIN member a ON a.id = m.sender_id
            LEFT JOIN im_message q ON q.room_id = m.room_id AND q.seq = m.reply_seq AND q.seq > p.joined_seq
            LEFT JOIN member qa ON qa.id = q.sender_id
            WHERE m.room_id = #{roomId}
              AND m.seq > p.joined_seq
              AND NOT m.recalled
              AND NOT m.deleted
              AND m.seq IN
              <foreach collection="seqs" item="seq" open="(" close=")" separator=",">#{seq}</foreach>
            ORDER BY m.seq ASC
            </script>
            """)
    List<MessageRow> selectActiveMessagesBySeqs(
            @Param("roomId") String roomId,
            @Param("memberId") String memberId,
            @Param("seqs") Collection<Long> seqs);

    @Select("""
            SELECT id, member_id, client_request_id, target_node_id, claimed_node_id,
                   bot_id, bot_name, mode, room_id, seqs_json, include_quotes,
                   selected_attachments_json, instruction, status, lease_token, lease_until,
                   attempts, max_attempts, error_code, error_message,
                   expires_at, created_at, updated_at, finished_at,
                   dispatch_kind, target_chat_id, result_chat_id,
                   group_bot_id, requester_member_id, status_message_seq, reply_card_meta_json
            FROM member_orca_dispatch
            WHERE id = #{id} AND room_id = #{roomId} AND dispatch_kind = 'group_mention'
            """)
    DispatchRow findGroupMentionByIdAndRoom(@Param("id") String id, @Param("roomId") String roomId);

    @Select("""
            SELECT COALESCE(result_chat_id, target_chat_id)
            FROM member_orca_dispatch
            WHERE room_id = #{roomId}
              AND status_message_seq = #{statusMessageSeq}
              AND group_bot_id = #{groupBotId}
              AND dispatch_kind = 'group_mention'
            ORDER BY updated_at DESC
            LIMIT 1
            """)
    String findPreviousChatIdForStatusSeq(
            @Param("roomId") String roomId,
            @Param("statusMessageSeq") long statusMessageSeq,
            @Param("groupBotId") String groupBotId);

    @Select("""
            SELECT id, member_id, client_request_id, target_node_id, claimed_node_id,
                   bot_id, bot_name, mode, room_id, seqs_json, include_quotes,
                   selected_attachments_json, instruction, status, lease_token, lease_until,
                   attempts, max_attempts, error_code, error_message,
                   expires_at, created_at, updated_at, finished_at,
                   dispatch_kind, target_chat_id, result_chat_id,
                   group_bot_id, requester_member_id, status_message_seq, reply_card_meta_json
            FROM member_orca_dispatch
            WHERE dispatch_kind = 'group_mention'
              AND ((status = 'queued' AND expires_at <= #{now})
                   OR (status = 'running' AND lease_until <= #{now}))
            ORDER BY created_at ASC
            LIMIT 50
            """)
    List<DispatchRow> findExpiredGroupMentions(@Param("now") LocalDateTime now);

    @Update("""
            UPDATE member_orca_dispatch
            SET status = 'expired', error_code = 'TIMEOUT',
                error_message = #{errorMessage},
                reply_card_meta_json = #{metaJson},
                lease_token = NULL, lease_until = NULL,
                updated_at = #{now}, finished_at = #{now}
            WHERE id = #{id}
              AND dispatch_kind = 'group_mention'
              AND ((status = 'queued' AND expires_at <= #{now})
                   OR (status = 'running' AND lease_until <= #{now}))
            """)
    int markGroupMentionExpired(
            @Param("id") String id,
            @Param("errorMessage") String errorMessage,
            @Param("metaJson") String metaJson,
            @Param("now") LocalDateTime now);

    @Update("""
            UPDATE member_orca_dispatch
            SET reply_card_meta_json = #{metaJson}, updated_at = #{now}
            WHERE id = #{id}
            """)
    int updateReplyCardMeta(
            @Param("id") String id,
            @Param("metaJson") String metaJson,
            @Param("now") LocalDateTime now);

    @Update("""
            UPDATE member_orca_dispatch
            SET status = #{status}, error_code = #{errorCode}, error_message = #{errorMessage},
                result_chat_id = COALESCE(#{resultChatId}, result_chat_id),
                reply_card_meta_json = #{metaJson},
                lease_token = NULL, lease_until = NULL,
                updated_at = #{now}, finished_at = #{now}
            WHERE id = #{id}
              AND member_id = #{memberId}
              AND dispatch_kind = 'group_mention'
              AND status = 'running'
              AND lease_token = #{leaseToken}
            """)
    int completeGroupMentionRunning(
            @Param("id") String id,
            @Param("memberId") String memberId,
            @Param("leaseToken") String leaseToken,
            @Param("status") String status,
            @Param("errorCode") String errorCode,
            @Param("errorMessage") String errorMessage,
            @Param("resultChatId") String resultChatId,
            @Param("metaJson") String metaJson,
            @Param("now") LocalDateTime now);

    @Update("""
            UPDATE member_orca_dispatch
            SET status = 'cancelled',
                reply_card_meta_json = #{metaJson},
                lease_token = NULL, lease_until = NULL,
                updated_at = #{now}, finished_at = #{now}
            WHERE id = #{id}
              AND dispatch_kind = 'group_mention'
              AND status IN ('queued', 'running')
            """)
    int cancelGroupMention(
            @Param("id") String id,
            @Param("metaJson") String metaJson,
            @Param("now") LocalDateTime now);

    @Update("""
            UPDATE member_orca_dispatch
            SET status = 'queued',
                target_node_id = #{targetNodeId},
                claimed_node_id = NULL,
                lease_token = NULL,
                lease_until = NULL,
                attempts = 0,
                error_code = NULL,
                error_message = NULL,
                reply_card_meta_json = #{metaJson},
                expires_at = #{expiresAt},
                updated_at = #{now},
                finished_at = NULL
            WHERE id = #{id}
              AND dispatch_kind = 'group_mention'
              AND status IN ('failed', 'cancelled', 'expired')
            """)
    int requeueGroupMention(
            @Param("id") String id,
            @Param("targetNodeId") String targetNodeId,
            @Param("metaJson") String metaJson,
            @Param("expiresAt") LocalDateTime expiresAt,
            @Param("now") LocalDateTime now);

    @Select("""
            SELECT id, member_id, client_request_id, target_node_id, claimed_node_id,
                   bot_id, bot_name, mode, room_id, seqs_json, include_quotes,
                   selected_attachments_json, instruction, status, lease_token, lease_until,
                   attempts, max_attempts, error_code, error_message,
                   expires_at, created_at, updated_at, finished_at,
                   dispatch_kind, target_chat_id, result_chat_id,
                   group_bot_id, requester_member_id, status_message_seq, reply_card_meta_json
            FROM member_orca_dispatch
            WHERE room_id = #{roomId}
              AND group_bot_id = #{groupBotId}
              AND dispatch_kind = 'group_mention'
              AND status IN ('queued', 'running')
            """)
    List<DispatchRow> findActiveByGroupBot(
            @Param("roomId") String roomId,
            @Param("groupBotId") String groupBotId);

    @Select("""
            SELECT COALESCE(d.result_chat_id, d.target_chat_id)
            FROM member_orca_dispatch d
            JOIN im_message m ON m.room_id = d.room_id AND m.seq = d.status_message_seq
            WHERE d.room_id = #{roomId}
              AND d.group_bot_id = #{groupBotId}
              AND d.dispatch_kind = 'group_mention'
              AND NOT m.recalled
              AND (m.thread_root_seq = #{rootSeq} OR m.seq = #{rootSeq})
            ORDER BY d.updated_at DESC
            LIMIT 1
            """)
    String findLatestThreadTwinChatId(
            @Param("roomId") String roomId,
            @Param("rootSeq") long rootSeq,
            @Param("groupBotId") String groupBotId);

    @Select("""
            SELECT m.seq, COALESCE(m.sender_id, CONCAT('bot:', m.bot_id)) AS sender_id,
                   COALESCE(m.bot_name, a.name, '成员') AS author,
                   m.body, m.rich_body, m.reply_seq,
                   CASE WHEN q.deleted THEN '原消息已删除'
                        WHEN q.recalled THEN '消息已撤回'
                        ELSE q.body END AS quote,
                   COALESCE(q.bot_name, qa.name) AS quote_author,
                   CASE WHEN q.deleted OR q.recalled THEN NULL ELSE COALESCE(q.file_name,
                        (SELECT f.file_name FROM im_message_attachment f
                         WHERE f.room_id = q.room_id AND f.seq = q.seq ORDER BY f.idx LIMIT 1)) END AS quote_file_name,
                   CASE WHEN q.deleted OR q.recalled THEN NULL ELSE COALESCE(q.media_type,
                        (SELECT f.media_type FROM im_message_attachment f
                         WHERE f.room_id = q.room_id AND f.seq = q.seq ORDER BY f.idx LIMIT 1)) END AS quote_media_type,
                   CASE WHEN q.seq IS NULL OR q.deleted OR q.recalled THEN NULL
                        WHEN q.file_name IS NOT NULL THEN 0
                        ELSE (SELECT f.idx FROM im_message_attachment f
                              WHERE f.room_id = q.room_id AND f.seq = q.seq ORDER BY f.idx LIMIT 1) END AS quote_file_idx,
                   m.file_name, m.media_type, m.created_at
            FROM im_message m
            JOIN im_participant p ON p.room_id = m.room_id AND p.member_id = #{memberId}
            LEFT JOIN member a ON a.id = m.sender_id
            LEFT JOIN im_message q ON q.room_id = m.room_id AND q.seq = m.reply_seq AND q.seq > p.joined_seq
            LEFT JOIN member qa ON qa.id = q.sender_id
            WHERE m.room_id = #{roomId}
              AND m.seq = #{seq}
              AND m.seq > p.joined_seq
              AND NOT m.recalled
              AND NOT m.deleted
            """)
    MessageRow selectSingleContextMessage(
            @Param("roomId") String roomId,
            @Param("memberId") String memberId,
            @Param("seq") long seq);

    @Select("""
            SELECT m.seq, COALESCE(m.sender_id, CONCAT('bot:', m.bot_id)) AS sender_id,
                   COALESCE(m.bot_name, a.name, '成员') AS author,
                   m.body, m.rich_body, m.reply_seq,
                   CASE WHEN q.recalled THEN '消息已撤回' ELSE q.body END AS quote,
                   COALESCE(q.bot_name, qa.name) AS quote_author,
                   CASE WHEN q.recalled THEN NULL ELSE COALESCE(q.file_name,
                        (SELECT f.file_name FROM im_message_attachment f
                         WHERE f.room_id = q.room_id AND f.seq = q.seq ORDER BY f.idx LIMIT 1)) END AS quote_file_name,
                   CASE WHEN q.recalled THEN NULL ELSE COALESCE(q.media_type,
                        (SELECT f.media_type FROM im_message_attachment f
                         WHERE f.room_id = q.room_id AND f.seq = q.seq ORDER BY f.idx LIMIT 1)) END AS quote_media_type,
                   CASE WHEN q.seq IS NULL OR q.recalled THEN NULL
                        WHEN q.file_name IS NOT NULL THEN 0
                        ELSE (SELECT f.idx FROM im_message_attachment f
                              WHERE f.room_id = q.room_id AND f.seq = q.seq ORDER BY f.idx LIMIT 1) END AS quote_file_idx,
                   m.file_name, m.media_type, m.created_at
            FROM im_message m
            JOIN im_participant p ON p.room_id = m.room_id AND p.member_id = #{memberId}
            LEFT JOIN member a ON a.id = m.sender_id
            LEFT JOIN im_message q ON q.room_id = m.room_id AND q.seq = m.reply_seq AND q.seq > p.joined_seq
            LEFT JOIN member qa ON qa.id = q.sender_id
            WHERE m.room_id = #{roomId}
              AND m.thread_root_seq = #{rootSeq}
              AND m.seq > p.joined_seq
              AND m.seq < #{beforeSeq}
              AND NOT m.recalled
              AND NOT m.deleted
            ORDER BY m.seq DESC
            LIMIT #{limit}
            """)
    List<MessageRow> selectThreadContextMessages(
            @Param("roomId") String roomId,
            @Param("memberId") String memberId,
            @Param("rootSeq") long rootSeq,
            @Param("beforeSeq") long beforeSeq,
            @Param("limit") int limit);

    @Select("""
            SELECT m.seq, COALESCE(m.sender_id, CONCAT('bot:', m.bot_id)) AS sender_id,
                   COALESCE(m.bot_name, a.name, '成员') AS author,
                   m.body, m.rich_body, m.reply_seq,
                   CASE WHEN q.recalled THEN '消息已撤回' ELSE q.body END AS quote,
                   COALESCE(q.bot_name, qa.name) AS quote_author,
                   CASE WHEN q.recalled THEN NULL ELSE COALESCE(q.file_name,
                        (SELECT f.file_name FROM im_message_attachment f
                         WHERE f.room_id = q.room_id AND f.seq = q.seq ORDER BY f.idx LIMIT 1)) END AS quote_file_name,
                   CASE WHEN q.recalled THEN NULL ELSE COALESCE(q.media_type,
                        (SELECT f.media_type FROM im_message_attachment f
                         WHERE f.room_id = q.room_id AND f.seq = q.seq ORDER BY f.idx LIMIT 1)) END AS quote_media_type,
                   CASE WHEN q.seq IS NULL OR q.recalled THEN NULL
                        WHEN q.file_name IS NOT NULL THEN 0
                        ELSE (SELECT f.idx FROM im_message_attachment f
                              WHERE f.room_id = q.room_id AND f.seq = q.seq ORDER BY f.idx LIMIT 1) END AS quote_file_idx,
                   m.file_name, m.media_type, m.created_at
            FROM im_message m
            JOIN im_participant p ON p.room_id = m.room_id AND p.member_id = #{memberId}
            LEFT JOIN member a ON a.id = m.sender_id
            LEFT JOIN im_message q ON q.room_id = m.room_id AND q.seq = m.reply_seq AND q.seq > p.joined_seq
            LEFT JOIN member qa ON qa.id = q.sender_id
            WHERE m.room_id = #{roomId}
              AND m.thread_root_seq IS NULL
              AND m.seq > p.joined_seq
              AND m.seq < #{beforeSeq}
              AND NOT m.recalled
              AND NOT m.deleted
            ORDER BY m.seq DESC
            LIMIT 6
            """)
    List<MessageRow> selectRecentGroupContext(
            @Param("roomId") String roomId,
            @Param("memberId") String memberId,
            @Param("beforeSeq") long beforeSeq);

    @Select("""
            <script>
            SELECT seq, idx, file_name, media_type
            FROM im_message_attachment
            WHERE room_id = #{roomId} AND seq IN
              <foreach collection="seqs" item="seq" open="(" close=")" separator=",">#{seq}</foreach>
            ORDER BY seq ASC, idx ASC
            </script>
            """)
    List<AttachmentRow> selectAttachmentsBySeqs(
            @Param("roomId") String roomId, @Param("seqs") Collection<Long> seqs);

    @Select("""
            <script>
            SELECT seq, 0 AS idx, COALESCE(OCTET_LENGTH(payload), 0) AS byte_size
            FROM im_attachment
            WHERE room_id = #{roomId} AND seq IN
              <foreach collection="seqs" item="seq" open="(" close=")" separator=",">#{seq}</foreach>
            UNION ALL
            SELECT seq, idx, COALESCE(OCTET_LENGTH(payload), 0) AS byte_size
            FROM im_message_attachment
            WHERE room_id = #{roomId} AND seq IN
              <foreach collection="seqs" item="seq" open="(" close=")" separator=",">#{seq}</foreach>
            </script>
            """)
    List<AttachmentSizeRow> selectAttachmentSizesBySeqs(
            @Param("roomId") String roomId, @Param("seqs") Collection<Long> seqs);
}
