package cn.wayuwa.wao.mapper;

import java.time.LocalDateTime;
import java.util.Collection;
import java.util.List;
import org.apache.ibatis.annotations.Insert;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;
import org.apache.ibatis.annotations.Update;

/** 话题元数据、话题消息流与 Connector 话题安全访问 Mapper（兼容 MySQL 9 与 H2 MODE=MySQL）。 */
@Mapper
public interface ConversationTopicMapper {
    record TopicMetaRow(
            String roomId,
            String parentRoomId,
            String parentRoomTitle,
            String sourceSeqsJson,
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

    record TopicListRow(
            String roomId,
            String title,
            long lastSeq,
            long unread,
            String preview,
            LocalDateTime updatedAt,
            boolean completed,
            String parentRoomId,
            String parentRoomTitle,
            String sourceSeqsJson,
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
            LocalDateTime topicCreatedAt,
            LocalDateTime topicUpdatedAt,
            LocalDateTime resolvedAt) {}

    record TopicConversionMeta(
            String roomId,
            String title,
            boolean dissolved,
            String status,
            String orcaBotName) {}

    record TopicMessageRow(
            long seq,
            String senderId,
            String botId,
            String author,
            String body,
            Long replySeq,
            String fileName,
            String mediaType,
            LocalDateTime createdAt) {}

    record TopicAttachmentMeta(long seq, int idx, String fileName, String mediaType, long byteSize) {}

    record SourceAttachmentBinary(long seq, int idx, String fileName, String mediaType, byte[] payload) {}

    @Insert("""
            INSERT INTO im_room(id, room_kind, direct_key, title, owner_id, updated_at)
            VALUES(#{id}, 'topic', NULL, #{title}, #{ownerId}, #{now})
            ON DUPLICATE KEY UPDATE id = im_room.id
            """)
    void createTopicRoom(
            @Param("id") String id,
            @Param("title") String title,
            @Param("ownerId") String ownerId,
            @Param("now") LocalDateTime now);

    @Insert("""
            INSERT INTO im_topic_meta (
                room_id, parent_room_id, parent_room_title, source_seqs_json,
                status, visibility, created_by,
                orca_owner_member_id, orca_bot_id, orca_bot_name, orca_node_id, orca_chat_id,
                orca_auto_dispatch, orca_trigger_policy, last_dispatched_seq,
                created_at, updated_at, resolved_at
            ) VALUES (
                #{roomId}, #{parentRoomId}, #{parentRoomTitle}, #{sourceSeqsJson},
                #{status}, #{visibility}, #{createdBy},
                #{orcaOwnerMemberId}, #{orcaBotId}, #{orcaBotName}, #{orcaNodeId}, #{orcaChatId},
                #{orcaAutoDispatch}, #{orcaTriggerPolicy}, #{lastDispatchedSeq},
                #{now}, #{now}, NULL
            )
            ON DUPLICATE KEY UPDATE room_id = im_topic_meta.room_id
            """)
    void insertTopicMeta(
            @Param("roomId") String roomId,
            @Param("parentRoomId") String parentRoomId,
            @Param("parentRoomTitle") String parentRoomTitle,
            @Param("sourceSeqsJson") String sourceSeqsJson,
            @Param("status") String status,
            @Param("visibility") String visibility,
            @Param("createdBy") String createdBy,
            @Param("orcaOwnerMemberId") String orcaOwnerMemberId,
            @Param("orcaBotId") String orcaBotId,
            @Param("orcaBotName") String orcaBotName,
            @Param("orcaNodeId") String orcaNodeId,
            @Param("orcaChatId") String orcaChatId,
            @Param("orcaAutoDispatch") boolean orcaAutoDispatch,
            @Param("orcaTriggerPolicy") String orcaTriggerPolicy,
            @Param("lastDispatchedSeq") long lastDispatchedSeq,
            @Param("now") LocalDateTime now);

    @Select("""
            SELECT room_id, parent_room_id, parent_room_title, source_seqs_json,
                   status, visibility, created_by,
                   orca_owner_member_id, orca_bot_id, orca_bot_name, orca_node_id, orca_chat_id,
                   orca_auto_dispatch, orca_trigger_policy, last_dispatched_seq,
                   created_at, updated_at, resolved_at
            FROM im_topic_meta
            WHERE room_id = #{roomId}
            """)
    TopicMetaRow findByRoomId(@Param("roomId") String roomId);

    @Select("""
            <script>
            SELECT room_id, parent_room_id, parent_room_title, source_seqs_json,
                   status, visibility, created_by,
                   orca_owner_member_id, orca_bot_id, orca_bot_name, orca_node_id, orca_chat_id,
                   orca_auto_dispatch, orca_trigger_policy, last_dispatched_seq,
                   created_at, updated_at, resolved_at
            FROM im_topic_meta
            WHERE room_id IN
            <foreach collection="roomIds" item="rid" open="(" close=")" separator=",">#{rid}</foreach>
            </script>
            """)
    List<TopicMetaRow> findByRoomIds(@Param("roomIds") Collection<String> roomIds);

    @Select("""
            <script>
            SELECT r.id AS room_id, r.title, r.dissolved, t.status, t.orca_bot_name
            FROM im_room r
            JOIN im_topic_meta t ON t.room_id = r.id
            WHERE r.room_kind = 'topic'
              AND r.id IN
              <foreach collection="roomIds" item="rid" open="(" close=")" separator=",">#{rid}</foreach>
            </script>
            """)
    List<TopicConversionMeta> selectTopicConversionMeta(@Param("roomIds") Collection<String> roomIds);

    @Select("""
            <script>
            SELECT room_id FROM im_participant
            WHERE member_id = #{memberId} AND room_id IN
              <foreach collection="roomIds" item="rid" open="(" close=")" separator=",">#{rid}</foreach>
            </script>
            """)
    List<String> filterParticipatingRooms(
            @Param("memberId") String memberId, @Param("roomIds") Collection<String> roomIds);

    @Select("""
            SELECT p.member_id
            FROM im_participant p
            WHERE p.room_id = #{roomId}
            ORDER BY p.member_id
            """)
    List<String> participantIds(@Param("roomId") String roomId);

    @Select("""
            <script>
            SELECT r.id AS room_id, r.title, r.last_seq,
                   COALESCE((
                       SELECT COUNT(*) FROM im_message um
                       WHERE um.room_id = r.id AND um.seq &gt; p.read_seq
                         AND (um.sender_id IS NULL OR um.sender_id &lt;&gt; p.member_id)
                         AND NOT um.recalled
                   ), 0) AS unread,
                   CASE WHEN m.recalled THEN '消息已撤回'
                        WHEN m.body IS NOT NULL AND m.body &lt;&gt; '' THEN LEFT(m.body, 120)
                        WHEN m.file_name IS NOT NULL THEN m.file_name
                        ELSE '' END AS preview,
                   r.updated_at,
                   COALESCE(p.completed_seq = r.last_seq, FALSE) AS completed,
                   t.parent_room_id, t.parent_room_title, t.source_seqs_json,
                   t.status, t.visibility, t.created_by,
                   t.orca_owner_member_id, t.orca_bot_id, t.orca_bot_name, t.orca_node_id, t.orca_chat_id,
                   t.orca_auto_dispatch, t.orca_trigger_policy, t.last_dispatched_seq,
                   t.created_at AS topic_created_at, t.updated_at AS topic_updated_at, t.resolved_at
            FROM im_participant p
            JOIN im_room r ON r.id = p.room_id AND r.room_kind = 'topic' AND NOT r.dissolved
            JOIN im_topic_meta t ON t.room_id = r.id
            LEFT JOIN im_message m ON m.room_id = r.id AND m.seq = r.last_seq AND m.seq &gt; p.joined_seq
            WHERE p.member_id = #{memberId}
            <if test="status != null and status != '' and status != 'all'">AND t.status = #{status}</if>
            <if test="parentRoomId != null and parentRoomId != ''">AND t.parent_room_id = #{parentRoomId}</if>
            <if test="orcaOwnerOnly">AND t.orca_owner_member_id = #{memberId}</if>
            <if test="botName != null and botName != ''">AND t.orca_bot_name = #{botName}</if>
            ORDER BY r.updated_at DESC, r.id ASC
            LIMIT #{limit}
            </script>
            """)
    List<TopicListRow> listTopics(
            @Param("memberId") String memberId,
            @Param("status") String status,
            @Param("parentRoomId") String parentRoomId,
            @Param("orcaOwnerOnly") boolean orcaOwnerOnly,
            @Param("botName") String botName,
            @Param("limit") int limit);

    @Select("""
            SELECT t.room_id, t.parent_room_id, t.parent_room_title, t.source_seqs_json,
                   t.status, t.visibility, t.created_by,
                   t.orca_owner_member_id, t.orca_bot_id, t.orca_bot_name, t.orca_node_id, t.orca_chat_id,
                   t.orca_auto_dispatch, t.orca_trigger_policy, t.last_dispatched_seq,
                   t.created_at, t.updated_at, t.resolved_at
            FROM im_topic_meta t
            JOIN im_room r ON r.id = t.room_id AND r.room_kind = 'topic' AND NOT r.dissolved
            JOIN im_participant p ON p.room_id = r.id AND p.member_id = #{ownerMemberId}
            WHERE t.room_id = #{topicId} AND t.orca_owner_member_id = #{ownerMemberId}
            """)
    TopicMetaRow findConnectorOwnedTopic(
            @Param("topicId") String topicId, @Param("ownerMemberId") String ownerMemberId);

    @Select("SELECT title FROM im_room WHERE id = #{roomId} AND NOT dissolved")
    String roomTitle(@Param("roomId") String roomId);

    @Update("""
            UPDATE im_topic_meta
            SET status = #{status},
                orca_owner_member_id = #{orcaOwnerMemberId},
                orca_bot_id = #{orcaBotId},
                orca_bot_name = #{orcaBotName},
                orca_node_id = #{orcaNodeId},
                orca_chat_id = #{orcaChatId},
                orca_auto_dispatch = #{orcaAutoDispatch},
                orca_trigger_policy = #{orcaTriggerPolicy},
                resolved_at = #{resolvedAt},
                updated_at = #{now}
            WHERE room_id = #{roomId}
            """)
    int updateTopicMeta(
            @Param("roomId") String roomId,
            @Param("status") String status,
            @Param("orcaOwnerMemberId") String orcaOwnerMemberId,
            @Param("orcaBotId") String orcaBotId,
            @Param("orcaBotName") String orcaBotName,
            @Param("orcaNodeId") String orcaNodeId,
            @Param("orcaChatId") String orcaChatId,
            @Param("orcaAutoDispatch") boolean orcaAutoDispatch,
            @Param("orcaTriggerPolicy") String orcaTriggerPolicy,
            @Param("resolvedAt") LocalDateTime resolvedAt,
            @Param("now") LocalDateTime now);

    @Update("""
            UPDATE im_topic_meta
            SET last_dispatched_seq = GREATEST(last_dispatched_seq, #{seq}),
                updated_at = #{now}
            WHERE room_id = #{roomId}
            """)
    int advanceLastDispatchedSeq(
            @Param("roomId") String roomId, @Param("seq") long seq, @Param("now") LocalDateTime now);

    @Update("""
            UPDATE im_topic_meta
            SET orca_chat_id = #{chatId},
                orca_node_id = COALESCE(#{nodeId}, orca_node_id),
                updated_at = #{now}
            WHERE room_id = #{roomId} AND orca_owner_member_id = #{ownerMemberId}
            """)
    int bindOrcaChat(
            @Param("roomId") String roomId,
            @Param("ownerMemberId") String ownerMemberId,
            @Param("chatId") String chatId,
            @Param("nodeId") String nodeId,
            @Param("now") LocalDateTime now);

    @Update("""
            UPDATE im_topic_meta
            SET status = #{status},
                resolved_at = #{resolvedAt},
                updated_at = #{now}
            WHERE room_id = #{roomId}
            """)
    int updateStatus(
            @Param("roomId") String roomId,
            @Param("status") String status,
            @Param("resolvedAt") LocalDateTime resolvedAt,
            @Param("now") LocalDateTime now);

    @Update("""
            UPDATE im_participant
            SET completed_seq = CASE WHEN #{completed} THEN #{lastSeq} ELSE NULL END
            WHERE room_id = #{roomId}
            """)
    int setAllParticipantsCompleted(
            @Param("roomId") String roomId, @Param("completed") boolean completed, @Param("lastSeq") long lastSeq);

    @Select("""
            SELECT seq FROM im_message
            WHERE room_id = #{roomId} AND seq > #{afterSeq} AND seq <= #{throughSeq}
              AND NOT recalled
            ORDER BY seq ASC
            """)
    List<Long> selectActiveSeqRange(
            @Param("roomId") String roomId,
            @Param("afterSeq") long afterSeq,
            @Param("throughSeq") long throughSeq);

    @Select("""
            <script>
            SELECT m.seq, m.sender_id, m.bot_id, COALESCE(m.bot_name, a.name, '成员') AS author,
                   m.body, m.reply_seq, m.file_name, m.media_type, m.created_at
            FROM im_message m
            LEFT JOIN member a ON a.id = m.sender_id
            WHERE m.room_id = #{roomId}
              AND NOT m.recalled
              <if test="afterSeq != null">AND m.seq &gt; #{afterSeq}</if>
              <if test="beforeSeq != null">AND m.seq &lt; #{beforeSeq}</if>
            ORDER BY m.seq DESC
            LIMIT #{limit}
            </script>
            """)
    List<TopicMessageRow> selectTopicMessagesDesc(
            @Param("roomId") String roomId,
            @Param("afterSeq") Long afterSeq,
            @Param("beforeSeq") Long beforeSeq,
            @Param("limit") int limit);

    @Select("""
            <script>
            SELECT m.seq, 0 AS idx, m.file_name, m.media_type, OCTET_LENGTH(f.payload) AS byte_size
            FROM im_attachment f
            JOIN im_message m ON m.room_id = f.room_id AND m.seq = f.seq
            WHERE f.room_id = #{roomId} AND NOT m.recalled AND m.seq IN
              <foreach collection="seqs" item="seq" open="(" close=")" separator=",">#{seq}</foreach>
            UNION ALL
            SELECT f.seq, f.idx, f.file_name, f.media_type, OCTET_LENGTH(f.payload) AS byte_size
            FROM im_message_attachment f
            JOIN im_message m ON m.room_id = f.room_id AND m.seq = f.seq
            WHERE f.room_id = #{roomId} AND NOT m.recalled AND f.seq IN
              <foreach collection="seqs" item="seq" open="(" close=")" separator=",">#{seq}</foreach>
            ORDER BY seq ASC, idx ASC
            </script>
            """)
    List<TopicAttachmentMeta> selectTopicAttachments(
            @Param("roomId") String roomId, @Param("seqs") Collection<Long> seqs);

    @Select("""
            <script>
            SELECT m.seq, 0 AS idx, m.file_name, m.media_type, f.payload
            FROM im_attachment f
            JOIN im_message m ON m.room_id = f.room_id AND m.seq = f.seq
            WHERE f.room_id = #{roomId} AND NOT m.recalled AND m.seq IN
              <foreach collection="seqs" item="seq" open="(" close=")" separator=",">#{seq}</foreach>
            UNION ALL
            SELECT f.seq, f.idx, f.file_name, f.media_type, f.payload
            FROM im_message_attachment f
            JOIN im_message m ON m.room_id = f.room_id AND m.seq = f.seq
            WHERE f.room_id = #{roomId} AND NOT m.recalled AND f.seq IN
              <foreach collection="seqs" item="seq" open="(" close=")" separator=",">#{seq}</foreach>
            ORDER BY seq ASC, idx ASC
            </script>
            """)
    List<SourceAttachmentBinary> selectSourceAttachments(
            @Param("roomId") String roomId, @Param("seqs") Collection<Long> seqs);

    @Select("SELECT seq FROM im_message WHERE room_id = #{roomId} AND sender_id IS NULL AND bot_id = #{botId} AND nonce = #{nonce} LIMIT 1")
    Long findBotMessageByNonce(
            @Param("roomId") String roomId, @Param("botId") String botId, @Param("nonce") String nonce);

    @Select("""
            SELECT COUNT(*) FROM im_message
            WHERE room_id = #{roomId} AND sender_id IS NULL AND bot_id IS NOT NULL
              AND created_at >= #{since}
            """)
    long countRecentBotReplies(@Param("roomId") String roomId, @Param("since") LocalDateTime since);

    @Select("""
            SELECT sender_id FROM im_message
            WHERE room_id = #{roomId} AND NOT recalled
            ORDER BY seq DESC
            LIMIT #{limit}
            """)
    List<String> recentMessageSendersDesc(@Param("roomId") String roomId, @Param("limit") int limit);

    @Insert("""
            INSERT INTO im_message(room_id, seq, bot_id, bot_name, nonce, body, reply_seq, rich_body, created_at)
            VALUES(#{roomId}, #{seq}, #{botId}, #{botName}, #{nonce}, #{body}, #{replySeq}, #{richBody}, #{now})
            """)
    void insertBotReply(
            @Param("roomId") String roomId,
            @Param("seq") long seq,
            @Param("botId") String botId,
            @Param("botName") String botName,
            @Param("nonce") String nonce,
            @Param("body") String body,
            @Param("replySeq") Long replySeq,
            @Param("richBody") String richBody,
            @Param("now") LocalDateTime now);
}
