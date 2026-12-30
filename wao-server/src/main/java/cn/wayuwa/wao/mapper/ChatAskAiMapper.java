package cn.wayuwa.wao.mapper;

import java.time.LocalDateTime;
import java.util.Collection;
import java.util.List;
import org.apache.ibatis.annotations.Insert;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;
import org.apache.ibatis.annotations.Update;

/** 聊天「问 AI」任务表 Mapper；所有 SQL 兼容 MySQL 8/9 与 H2 MODE=MySQL。 */
@Mapper
public interface ChatAskAiMapper {
    record Row(
            String id,
            String roomId,
            long targetSeq,
            long answerSeq,
            String requesterId,
            String requesterName,
            String clientRequestId,
            String aiRunId,
            String capabilityId,
            String modelLabel,
            boolean webSearch,
            String instruction,
            String status,
            String errorMessage,
            int attemptCount,
            LocalDateTime createdAt,
            LocalDateTime updatedAt,
            LocalDateTime finishedAt) {}

    record ContextMessage(
            long seq,
            String senderId,
            String author,
            String body,
            String richBody,
            Long replySeq,
            String fileName,
            String mediaType,
            boolean recalled,
            boolean deleted,
            Long threadRootSeq) {
        public ContextMessage(
                long seq,
                String senderId,
                String author,
                String body,
                String richBody,
                Long replySeq,
                String fileName,
                String mediaType,
                boolean recalled) {
            this(seq, senderId, author, body, richBody, replySeq, fileName, mediaType, recalled, false, null);
        }

        public ContextMessage(
                long seq,
                String senderId,
                String author,
                String body,
                String richBody,
                Long replySeq,
                String fileName,
                String mediaType,
                boolean recalled,
                boolean deleted) {
            this(seq, senderId, author, body, richBody, replySeq, fileName, mediaType, recalled, deleted, null);
        }
    }

    record AttachmentRef(int idx, String fileName, String mediaType) {}

    @Select("""
            SELECT a.id, a.room_id, a.target_seq, a.answer_seq, a.requester_id,
                   COALESCE(m.name, '成员') AS requester_name,
                   a.client_request_id, a.ai_run_id, a.capability_id, a.model_label,
                   a.web_search, a.instruction, a.status, a.error_message, a.attempt_count,
                   a.created_at, a.updated_at, a.finished_at
            FROM im_ai_ask a
            LEFT JOIN member m ON m.id = a.requester_id
            WHERE a.id = #{id} AND a.room_id = #{roomId}
            """)
    Row findById(@Param("roomId") String roomId, @Param("id") String id);

    @Select("""
            SELECT a.id, a.room_id, a.target_seq, a.answer_seq, a.requester_id,
                   COALESCE(m.name, '成员') AS requester_name,
                   a.client_request_id, a.ai_run_id, a.capability_id, a.model_label,
                   a.web_search, a.instruction, a.status, a.error_message, a.attempt_count,
                   a.created_at, a.updated_at, a.finished_at
            FROM im_ai_ask a
            LEFT JOIN member m ON m.id = a.requester_id
            WHERE a.room_id = #{roomId} AND a.requester_id = #{requesterId}
              AND a.client_request_id = #{clientRequestId}
            """)
    Row findByClientRequest(
            @Param("roomId") String roomId,
            @Param("requesterId") String requesterId,
            @Param("clientRequestId") String clientRequestId);

    @Select("""
            SELECT a.id, a.room_id, a.target_seq, a.answer_seq, a.requester_id,
                   COALESCE(m.name, '成员') AS requester_name,
                   a.client_request_id, a.ai_run_id, a.capability_id, a.model_label,
                   a.web_search, a.instruction, a.status, a.error_message, a.attempt_count,
                   a.created_at, a.updated_at, a.finished_at
            FROM im_ai_ask a
            JOIN im_message msg ON msg.room_id = a.room_id AND msg.seq = a.answer_seq AND NOT msg.recalled AND NOT msg.deleted
            LEFT JOIN member m ON m.id = a.requester_id
            WHERE a.room_id = #{roomId} AND a.target_seq = #{targetSeq}
              AND a.status IN ('queued', 'running')
            ORDER BY a.created_at DESC, a.id DESC
            LIMIT 1
            """)
    Row findActiveByTarget(@Param("roomId") String roomId, @Param("targetSeq") long targetSeq);

    @Select("""
            SELECT a.id, a.room_id, a.target_seq, a.answer_seq, a.requester_id,
                   COALESCE(m.name, '成员') AS requester_name,
                   a.client_request_id, a.ai_run_id, a.capability_id, a.model_label,
                   a.web_search, a.instruction, a.status, a.error_message, a.attempt_count,
                   a.created_at, a.updated_at, a.finished_at
            FROM im_ai_ask a
            JOIN im_message msg ON msg.room_id = a.room_id AND msg.seq = a.answer_seq AND NOT msg.recalled AND NOT msg.deleted
            LEFT JOIN member m ON m.id = a.requester_id
            WHERE a.room_id = #{roomId} AND a.target_seq = #{targetSeq}
              AND a.status = 'succeeded'
            ORDER BY a.finished_at DESC, a.id DESC
            LIMIT 1
            """)
    Row findLatestSucceededByTarget(@Param("roomId") String roomId, @Param("targetSeq") long targetSeq);

    @Select("""
            SELECT a.id, a.room_id, a.target_seq, a.answer_seq, a.requester_id,
                   COALESCE(m.name, '成员') AS requester_name,
                   a.client_request_id, a.ai_run_id, a.capability_id, a.model_label,
                   a.web_search, a.instruction, a.status, a.error_message, a.attempt_count,
                   a.created_at, a.updated_at, a.finished_at
            FROM im_ai_ask a
            LEFT JOIN member m ON m.id = a.requester_id
            WHERE a.ai_run_id = #{aiRunId}
            LIMIT 1
            """)
    Row findByAiRunId(@Param("aiRunId") String aiRunId);

    @Select("""
            SELECT a.id, a.room_id, a.target_seq, a.answer_seq, a.requester_id,
                   COALESCE(m.name, '成员') AS requester_name,
                   a.client_request_id, a.ai_run_id, a.capability_id, a.model_label,
                   a.web_search, a.instruction, a.status, a.error_message, a.attempt_count,
                   a.created_at, a.updated_at, a.finished_at
            FROM im_ai_ask a
            LEFT JOIN member m ON m.id = a.requester_id
            WHERE a.room_id = #{roomId} AND a.answer_seq = #{answerSeq}
            LIMIT 1
            """)
    Row findByAnswerSeq(@Param("roomId") String roomId, @Param("answerSeq") long answerSeq);

    @Select("""
            <script>
            SELECT a.id, a.room_id, a.target_seq, a.answer_seq, a.requester_id,
                   COALESCE(m.name, '成员') AS requester_name,
                   a.client_request_id, a.ai_run_id, a.capability_id, a.model_label,
                   a.web_search, a.instruction, a.status, a.error_message, a.attempt_count,
                   a.created_at, a.updated_at, a.finished_at
            FROM im_ai_ask a
            JOIN im_message msg ON msg.room_id = a.room_id AND msg.seq = a.answer_seq AND NOT msg.recalled AND NOT msg.deleted
            LEFT JOIN member m ON m.id = a.requester_id
            WHERE a.room_id = #{roomId}
              AND a.answer_seq IN
              <foreach collection="answerSeqs" item="seq" open="(" close=")" separator=",">#{seq}</foreach>
            ORDER BY a.answer_seq
            </script>
            """)
    List<Row> findByRoomAndAnswerSeqs(
            @Param("roomId") String roomId,
            @Param("answerSeqs") Collection<Long> answerSeqs);

    @Select("""
            SELECT a.id, a.room_id, a.target_seq, a.answer_seq, a.requester_id,
                   COALESCE(m.name, '成员') AS requester_name,
                   a.client_request_id, a.ai_run_id, a.capability_id, a.model_label,
                   a.web_search, a.instruction, a.status, a.error_message, a.attempt_count,
                   a.created_at, a.updated_at, a.finished_at
            FROM im_ai_ask a
            LEFT JOIN member m ON m.id = a.requester_id
            WHERE a.status IN ('queued', 'running')
            ORDER BY a.created_at ASC, a.id ASC
            LIMIT #{limit}
            """)
    List<Row> listActive(@Param("limit") int limit);

    @Select("""
            SELECT id FROM im_ai_ask
            WHERE status IN ('queued', 'running')
              AND updated_at <= TIMESTAMPADD(SECOND, -#{timeoutSeconds}, CURRENT_TIMESTAMP(6))
            ORDER BY updated_at ASC, id ASC
            LIMIT #{limit}
            """)
    List<String> findTimedOutIds(@Param("timeoutSeconds") long timeoutSeconds, @Param("limit") int limit);

    @Select("""
            SELECT COUNT(*) FROM im_ai_ask
            WHERE requester_id = #{requesterId} AND status IN ('queued', 'running')
            """)
    long countActiveByRequester(@Param("requesterId") String requesterId);

    @Select("""
            SELECT COUNT(*) FROM im_ai_ask
            WHERE requester_id = #{requesterId}
              AND created_at >= TIMESTAMPADD(SECOND, -#{windowSeconds}, CURRENT_TIMESTAMP(6))
            """)
    long countSinceByRequester(@Param("requesterId") String requesterId, @Param("windowSeconds") long windowSeconds);

    @Select("""
            SELECT m.seq, COALESCE(m.sender_id, CONCAT('bot:', m.bot_id)) AS sender_id,
                   COALESCE(m.bot_name, u.name, '成员') AS author,
                   m.body, m.rich_body, m.reply_seq, m.file_name, m.media_type, m.recalled, m.deleted,
                   m.thread_root_seq
            FROM im_message m
            LEFT JOIN member u ON u.id = m.sender_id
            WHERE m.room_id = #{roomId} AND m.seq = #{seq} AND m.seq > #{joinedSeq}
            """)
    ContextMessage findContextMessage(
            @Param("roomId") String roomId,
            @Param("seq") long seq,
            @Param("joinedSeq") long joinedSeq);

    @Select("""
            SELECT m.seq, COALESCE(m.sender_id, CONCAT('bot:', m.bot_id)) AS sender_id,
                   COALESCE(m.bot_name, u.name, '成员') AS author,
                   m.body, m.rich_body, m.reply_seq, m.file_name, m.media_type, m.recalled, m.deleted,
                   m.thread_root_seq
            FROM im_message m
            LEFT JOIN member u ON u.id = m.sender_id
            WHERE m.room_id = #{roomId}
              AND m.thread_root_seq = #{rootSeq}
              AND m.seq > #{joinedSeq}
              AND m.seq < #{beforeSeq}
              AND NOT m.recalled
              AND NOT m.deleted
            ORDER BY m.seq DESC
            LIMIT #{limit}
            """)
    List<ContextMessage> findThreadContextMessages(
            @Param("roomId") String roomId,
            @Param("joinedSeq") long joinedSeq,
            @Param("rootSeq") long rootSeq,
            @Param("beforeSeq") long beforeSeq,
            @Param("limit") int limit);

    @Select("""
            SELECT 0 AS idx, m.file_name, m.media_type
            FROM im_attachment f
            JOIN im_message m ON m.room_id = f.room_id AND m.seq = f.seq
            WHERE f.room_id = #{roomId} AND f.seq = #{seq} AND NOT m.recalled AND NOT m.deleted
              AND m.media_type IN ('image/png', 'image/jpeg', 'image/webp', 'image/gif')
            UNION ALL
            SELECT f.idx, f.file_name, f.media_type
            FROM im_message_attachment f
            JOIN im_message m ON m.room_id = f.room_id AND m.seq = f.seq
            WHERE f.room_id = #{roomId} AND f.seq = #{seq} AND NOT m.recalled AND NOT m.deleted
              AND f.media_type IN ('image/png', 'image/jpeg', 'image/webp', 'image/gif')
            ORDER BY idx
            """)
    List<AttachmentRef> findImageAttachments(@Param("roomId") String roomId, @Param("seq") long seq);

    @Insert("""
            INSERT INTO im_ai_ask (
                id, room_id, target_seq, answer_seq, requester_id, client_request_id,
                ai_run_id, capability_id, model_label, web_search, instruction, status,
                error_message, attempt_count, created_at, updated_at
            ) VALUES (
                #{id}, #{roomId}, #{targetSeq}, #{answerSeq}, #{requesterId}, #{clientRequestId},
                #{aiRunId}, #{capabilityId}, #{modelLabel}, #{webSearch}, #{instruction}, #{status},
                NULL, 1, CURRENT_TIMESTAMP(6), CURRENT_TIMESTAMP(6)
            )
            """)
    int insert(
            @Param("id") String id,
            @Param("roomId") String roomId,
            @Param("targetSeq") long targetSeq,
            @Param("answerSeq") long answerSeq,
            @Param("requesterId") String requesterId,
            @Param("clientRequestId") String clientRequestId,
            @Param("aiRunId") String aiRunId,
            @Param("capabilityId") String capabilityId,
            @Param("modelLabel") String modelLabel,
            @Param("webSearch") boolean webSearch,
            @Param("instruction") String instruction,
            @Param("status") String status);

    @Update("""
            UPDATE im_ai_ask
            SET status = 'running', updated_at = CURRENT_TIMESTAMP(6)
            WHERE id = #{id} AND ai_run_id = #{aiRunId} AND status = 'queued'
            """)
    int markRunning(@Param("id") String id, @Param("aiRunId") String aiRunId);

    @Update("""
            UPDATE im_ai_ask
            SET status = 'succeeded', error_message = NULL,
                finished_at = CURRENT_TIMESTAMP(6), updated_at = CURRENT_TIMESTAMP(6)
            WHERE id = #{id} AND ai_run_id = #{aiRunId} AND status IN ('queued', 'running')
            """)
    int markSucceeded(@Param("id") String id, @Param("aiRunId") String aiRunId);

    @Update("""
            UPDATE im_ai_ask
            SET model_label = #{modelLabel}, updated_at = CURRENT_TIMESTAMP(6)
            WHERE id = #{id} AND ai_run_id = #{aiRunId}
            """)
    int updateModelLabel(
            @Param("id") String id,
            @Param("aiRunId") String aiRunId,
            @Param("modelLabel") String modelLabel);

    @Update("""
            UPDATE im_ai_ask
            SET status = 'failed', error_message = #{errorMessage},
                finished_at = CURRENT_TIMESTAMP(6), updated_at = CURRENT_TIMESTAMP(6)
            WHERE id = #{id} AND ai_run_id = #{aiRunId} AND status IN ('queued', 'running')
            """)
    int markFailed(
            @Param("id") String id,
            @Param("aiRunId") String aiRunId,
            @Param("errorMessage") String errorMessage);

    @Update("""
            UPDATE im_ai_ask
            SET status = 'cancelled', error_message = #{errorMessage},
                finished_at = CURRENT_TIMESTAMP(6), updated_at = CURRENT_TIMESTAMP(6)
            WHERE id = #{id} AND status IN ('queued', 'running')
            """)
    int markCancelled(@Param("id") String id, @Param("errorMessage") String errorMessage);

    @Update("""
            UPDATE im_ai_ask
            SET status = 'queued',
                ai_run_id = #{aiRunId},
                capability_id = #{capabilityId},
                model_label = #{modelLabel},
                web_search = #{webSearch},
                error_message = NULL,
                attempt_count = attempt_count + 1,
                finished_at = NULL,
                updated_at = CURRENT_TIMESTAMP(6)
            WHERE id = #{id} AND status IN ('failed', 'cancelled')
            """)
    int requeue(
            @Param("id") String id,
            @Param("aiRunId") String aiRunId,
            @Param("capabilityId") String capabilityId,
            @Param("modelLabel") String modelLabel,
            @Param("webSearch") boolean webSearch);
}
