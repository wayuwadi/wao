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

/** 聊天消息共享转存记录 Mapper。所有 SQL 保持兼容 MySQL 9 与 H2 MODE=MySQL。 */
@Mapper
public interface ConversationConversionMapper {
    record Row(
            String id,
            String roomId,
            long seq,
            String kind,
            String creatorId,
            String creatorName,
            String targetId,
            String status,
            String metaJson,
            LocalDateTime createdAt,
            LocalDateTime updatedAt) {}

    record UpsertRow(
            String id,
            String roomId,
            long seq,
            String kind,
            String creatorId,
            String targetId,
            String status,
            String metaJson) {}

    record DocMeta(String id, String kbId, String authorId, String title, LocalDateTime deletedAt) {}

    record TaskMeta(String id, String projectId, String ownerId, String title, String status) {}

    record RoomSeq(String roomId, long seq) {}

    record SourceRoomAccess(
            String roomId,
            boolean direct,
            String roomTitle,
            long lastSeq,
            boolean dissolved,
            String roomKind,
            Long joinedSeq) {}

    record SourceMessageSnippet(
            long seq,
            String body,
            String fileName,
            String mediaType,
            boolean recalled,
            boolean deleted,
            String firstAttachmentName,
            String firstAttachmentMediaType) {
        public SourceMessageSnippet(
                long seq,
                String body,
                String fileName,
                String mediaType,
                boolean recalled,
                String firstAttachmentName,
                String firstAttachmentMediaType) {
            this(seq, body, fileName, mediaType, recalled, false, firstAttachmentName, firstAttachmentMediaType);
        }
    }

    @Select("""
            <script>
            SELECT c.id, c.room_id, c.seq, c.kind, c.creator_id,
                   COALESCE(m.name, '成员') AS creator_name,
                   c.target_id, c.status, c.meta_json, c.created_at, c.updated_at
            FROM im_message_conversion c
            JOIN im_message msg ON msg.room_id = c.room_id AND msg.seq = c.seq AND NOT msg.recalled AND NOT msg.deleted
            LEFT JOIN member m ON m.id = c.creator_id
            WHERE c.room_id = #{roomId}
              AND c.seq IN
              <foreach collection="seqs" item="seq" open="(" close=")" separator=",">#{seq}</foreach>
              AND c.status &lt;&gt; 'revoked'
            ORDER BY c.seq, c.created_at, c.id
            </script>
            """)
    List<Row> findByRoomAndSeqs(@Param("roomId") String roomId, @Param("seqs") Collection<Long> seqs);

    @Select("""
            SELECT c.id, c.room_id, c.seq, c.kind, c.creator_id,
                   COALESCE(m.name, '成员') AS creator_name,
                   c.target_id, c.status, c.meta_json, c.created_at, c.updated_at
            FROM im_message_conversion c
            LEFT JOIN member m ON m.id = c.creator_id
            WHERE c.room_id = #{roomId} AND c.seq = #{seq} AND c.id = #{id}
            """)
    Row findById(@Param("roomId") String roomId, @Param("seq") long seq, @Param("id") String id);

    @Select("""
            SELECT c.id, c.room_id, c.seq, c.kind, c.creator_id,
                   COALESCE(m.name, '成员') AS creator_name,
                   c.target_id, c.status, c.meta_json, c.created_at, c.updated_at
            FROM im_message_conversion c
            LEFT JOIN member m ON m.id = c.creator_id
            WHERE c.room_id = #{roomId} AND c.seq = #{seq} AND c.kind = #{kind} AND c.target_id = #{targetId}
            """)
    Row findByUnique(
            @Param("roomId") String roomId,
            @Param("seq") long seq,
            @Param("kind") String kind,
            @Param("targetId") String targetId);

    @Select("""
            <script>
            SELECT c.id, c.room_id, c.seq, c.kind, c.creator_id,
                   COALESCE(m.name, '成员') AS creator_name,
                   c.target_id, c.status, c.meta_json, c.created_at, c.updated_at
            FROM im_message_conversion c
            LEFT JOIN member m ON m.id = c.creator_id
            WHERE c.room_id = #{roomId}
              AND c.seq IN
              <foreach collection="seqs" item="seq" open="(" close=")" separator=",">#{seq}</foreach>
              AND c.kind IN
              <foreach collection="kinds" item="kind" open="(" close=")" separator=",">#{kind}</foreach>
              AND c.target_id = #{targetId}
            </script>
            """)
    List<Row> findByRoomSeqsKindsAndTarget(
            @Param("roomId") String roomId,
            @Param("seqs") Collection<Long> seqs,
            @Param("kinds") Collection<String> kinds,
            @Param("targetId") String targetId);

    @Insert("""
            <script>
            INSERT INTO im_message_conversion (id, room_id, seq, kind, creator_id, target_id, status, meta_json, created_at, updated_at)
            VALUES
            <foreach collection="rows" item="row" separator=",">
              (#{row.id}, #{row.roomId}, #{row.seq}, #{row.kind}, #{row.creatorId}, #{row.targetId}, #{row.status}, #{row.metaJson}, CURRENT_TIMESTAMP(6), CURRENT_TIMESTAMP(6))
            </foreach>
            ON DUPLICATE KEY UPDATE kind = VALUES(kind), creator_id = VALUES(creator_id), status = VALUES(status), meta_json = VALUES(meta_json), updated_at = CURRENT_TIMESTAMP(6)
            </script>
            """)
    void upsertBatch(@Param("rows") Collection<UpsertRow> rows);

    @Insert("""
            INSERT INTO im_message_conversion (id, room_id, seq, kind, creator_id, target_id, status, meta_json, created_at, updated_at)
            VALUES (#{id}, #{roomId}, #{seq}, #{kind}, #{creatorId}, #{targetId}, #{status}, #{metaJson}, CURRENT_TIMESTAMP(6), CURRENT_TIMESTAMP(6))
            ON DUPLICATE KEY UPDATE kind = #{kind}, creator_id = #{creatorId}, status = #{status}, meta_json = #{metaJson}, updated_at = CURRENT_TIMESTAMP(6)
            """)
    void upsert(
            @Param("id") String id,
            @Param("roomId") String roomId,
            @Param("seq") long seq,
            @Param("kind") String kind,
            @Param("creatorId") String creatorId,
            @Param("targetId") String targetId,
            @Param("status") String status,
            @Param("metaJson") String metaJson);

    @Update("""
            UPDATE im_message_conversion
            SET status = #{status}, meta_json = #{metaJson}, updated_at = CURRENT_TIMESTAMP(6)
            WHERE id = #{id}
            """)
    int updateStatusAndMeta(@Param("id") String id, @Param("status") String status, @Param("metaJson") String metaJson);

    @Update("""
            UPDATE im_message_conversion
            SET status = 'revoked', updated_at = CURRENT_TIMESTAMP(6)
            WHERE id = #{id}
            """)
    int revoke(@Param("id") String id);

    @Delete("DELETE FROM im_message_conversion WHERE room_id = #{roomId} AND seq = #{seq}")
    int deleteByMessage(@Param("roomId") String roomId, @Param("seq") long seq);

    @Select("""
            <script>
            SELECT DISTINCT room_id, seq
            FROM im_message_conversion
            WHERE kind IN
              <foreach collection="kinds" item="k" open="(" close=")" separator=",">#{k}</foreach>
              AND target_id = #{targetId}
              AND status &lt;&gt; 'revoked'
            </script>
            """)
    List<RoomSeq> findRoomSeqsByKindsAndTarget(
            @Param("kinds") Collection<String> kinds, @Param("targetId") String targetId);

    @Delete("""
            <script>
            DELETE FROM im_message_conversion
            WHERE kind IN
              <foreach collection="kinds" item="k" open="(" close=")" separator=",">#{k}</foreach>
              AND target_id = #{targetId}
            </script>
            """)
    int deleteByKindsAndTarget(@Param("kinds") Collection<String> kinds, @Param("targetId") String targetId);

    @Select("""
            <script>
            SELECT DISTINCT room_id, seq
            FROM im_message_conversion
            WHERE kind IN
              <foreach collection="kinds" item="k" open="(" close=")" separator=",">#{k}</foreach>
              AND target_id IN
              <foreach collection="targetIds" item="tid" open="(" close=")" separator=",">#{tid}</foreach>
              AND status &lt;&gt; 'revoked'
            </script>
            """)
    List<RoomSeq> findRoomSeqsByKindsAndTargets(
            @Param("kinds") Collection<String> kinds, @Param("targetIds") Collection<String> targetIds);

    @Delete("""
            <script>
            DELETE FROM im_message_conversion
            WHERE kind IN
              <foreach collection="kinds" item="k" open="(" close=")" separator=",">#{k}</foreach>
              AND target_id IN
              <foreach collection="targetIds" item="tid" open="(" close=")" separator=",">#{tid}</foreach>
            </script>
            """)
    int deleteByKindsAndTargets(
            @Param("kinds") Collection<String> kinds, @Param("targetIds") Collection<String> targetIds);

    @Update("""
            <script>
            UPDATE im_message_conversion
            SET status = #{status}, meta_json = #{metaJson}, updated_at = CURRENT_TIMESTAMP(6)
            WHERE kind = #{kind} AND target_id = #{targetId} AND status &lt;&gt; 'revoked'
            </script>
            """)
    int updateStatusByTarget(
            @Param("kind") String kind,
            @Param("targetId") String targetId,
            @Param("status") String status,
            @Param("metaJson") String metaJson);

    @Select("""
            <script>
            SELECT id, kb_id, author_id, title, deleted_at
            FROM doc
            WHERE id IN
              <foreach collection="ids" item="id" open="(" close=")" separator=",">#{id}</foreach>
            </script>
            """)
    List<DocMeta> selectDocMeta(@Param("ids") Collection<String> ids);

    @Select("""
            <script>
            SELECT id, project_id, owner_id, title, status
            FROM task
            WHERE id IN
              <foreach collection="ids" item="id" open="(" close=")" separator=",">#{id}</foreach>
            </script>
            """)
    List<TaskMeta> selectTaskMeta(@Param("ids") Collection<String> ids);

    @Select("SELECT id FROM doc WHERE kb_id = #{kbId}")
    List<String> selectDocIdsByKb(@Param("kbId") String kbId);

    @Select("SELECT id FROM doc WHERE folder_id = #{folderId}")
    List<String> selectDocIdsByFolder(@Param("folderId") String folderId);

    @Select("SELECT member_id FROM im_participant WHERE room_id = #{roomId} AND joined_seq < #{minSeq}")
    List<String> eligibleRecipients(@Param("roomId") String roomId, @Param("minSeq") long minSeq);

    @Select("SELECT EXISTS(SELECT 1 FROM im_message WHERE room_id = #{roomId} AND seq = #{seq} AND NOT recalled AND NOT deleted)")
    boolean isMessageActive(@Param("roomId") String roomId, @Param("seq") long seq);

    @Select("""
            <script>
            SELECT COUNT(*) FROM im_message
            WHERE room_id = #{roomId} AND NOT recalled AND NOT deleted AND seq IN
              <foreach collection="seqs" item="seq" open="(" close=")" separator=",">#{seq}</foreach>
            </script>
            """)
    int countActiveMessages(@Param("roomId") String roomId, @Param("seqs") Collection<Long> seqs);

    @Select("""
            <script>
            SELECT task_id
            FROM task_member_access
            WHERE member_id = #{memberId}
              AND task_id IN
              <foreach collection="taskIds" item="id" open="(" close=")" separator=",">#{id}</foreach>
            </script>
            """)
    List<String> selectAccessibleTaskIds(@Param("memberId") String memberId, @Param("taskIds") Collection<String> taskIds);

    @Select("SELECT EXISTS(SELECT 1 FROM task_member_access WHERE task_id = #{taskId} AND member_id = #{memberId})")
    boolean hasTaskAccess(@Param("taskId") String taskId, @Param("memberId") String memberId);

    @Select("""
            <script>
            SELECT DISTINCT room_id, seq
            FROM im_message_conversion
            WHERE kind IN
              <foreach collection="kinds" item="k" open="(" close=")" separator=",">#{k}</foreach>
              AND target_id = #{targetId}
              AND status &lt;&gt; 'revoked'
            ORDER BY seq ASC
            </script>
            """)
    List<RoomSeq> findOrderedRoomSeqsByKindsAndTarget(
            @Param("kinds") Collection<String> kinds, @Param("targetId") String targetId);

    @Select("""
            SELECT r.id AS room_id,
                   r.direct_key IS NOT NULL AS direct,
                   r.title AS room_title,
                   r.last_seq,
                   r.dissolved,
                   COALESCE(NULLIF(r.room_kind, ''), CASE WHEN r.direct_key IS NOT NULL THEN 'direct' ELSE 'group' END) AS room_kind,
                   p.joined_seq
            FROM im_room r
            LEFT JOIN im_participant p ON p.room_id = r.id AND p.member_id = #{viewer}
            WHERE r.id = #{roomId}
            """)
    SourceRoomAccess findSourceRoomAccess(@Param("roomId") String roomId, @Param("viewer") String viewer);

    @Select("""
            SELECT m.name
            FROM im_participant p
            JOIN member m ON m.id = p.member_id
            WHERE p.room_id = #{roomId} AND p.member_id <> #{viewer}
            ORDER BY p.member_id
            LIMIT 1
            """)
    String findDirectPeerName(@Param("roomId") String roomId, @Param("viewer") String viewer);

    @Select("""
            SELECT m.seq,
                   m.body,
                   m.file_name,
                   m.media_type,
                   m.recalled,
                   m.deleted,
                   (SELECT f.file_name
                    FROM im_message_attachment f
                    WHERE f.room_id = m.room_id AND f.seq = m.seq
                    ORDER BY f.idx
                    LIMIT 1) AS first_attachment_name,
                   (SELECT f.media_type
                    FROM im_message_attachment f
                    WHERE f.room_id = m.room_id AND f.seq = m.seq
                    ORDER BY f.idx
                    LIMIT 1) AS first_attachment_media_type
            FROM im_message m
            WHERE m.room_id = #{roomId} AND m.seq = #{seq}
            """)
    SourceMessageSnippet findSourceMessageSnippet(@Param("roomId") String roomId, @Param("seq") long seq);
}
