package cn.wayuwa.wao.mapper;

import cn.wayuwa.wao.domain.SharedChatMessageEntity;
import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import java.util.List;
import java.time.LocalDateTime;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;
import org.apache.ibatis.annotations.Update;

/** 共享聊天消息查询；游标按数据库中的创建时间和 id 组合排序，避免同一微秒漏消息。 */
@Mapper
public interface SharedChatMessageMapper extends BaseMapper<SharedChatMessageEntity> {

    @Update("""
            UPDATE shared_chat_message SET content = #{content}, updated_at = #{now}
             WHERE id = #{id} AND member_id = #{memberId} AND source = 'WAO'
               AND deleted = 0 AND BINARY content = BINARY #{expectedContent}
            """)
    int editContent(@Param("id") String id, @Param("memberId") String memberId,
            @Param("content") String content, @Param("expectedContent") String expectedContent,
            @Param("now") LocalDateTime now);

    @Select("""
            SELECT * FROM shared_chat_message
             WHERE source = 'WAO'
             ORDER BY created_at DESC, id DESC
             LIMIT #{limit}
            """)
    List<SharedChatMessageEntity> latest(@Param("limit") int limit);

    @Select("""
            SELECT * FROM shared_chat_message
             WHERE source = 'WAO' AND created_at >= #{since}
             ORDER BY created_at ASC, id ASC
            """)
    List<SharedChatMessageEntity> since(@Param("since") LocalDateTime since);

    @Select("""
            SELECT message.* FROM shared_chat_message message
              JOIN shared_chat_message anchor ON anchor.id = #{afterId}
             WHERE message.source = 'WAO' AND (message.created_at > anchor.created_at
                OR (message.created_at = anchor.created_at AND message.id > anchor.id))
             ORDER BY message.created_at ASC, message.id ASC
             LIMIT #{limit}
            """)
    List<SharedChatMessageEntity> after(@Param("afterId") String afterId, @Param("limit") int limit);

    @Select("""
            SELECT * FROM shared_chat_message
             WHERE member_id = #{memberId} AND client_token = #{clientToken}
             LIMIT 1
            """)
    SharedChatMessageEntity findByClientToken(@Param("memberId") String memberId,
                                               @Param("clientToken") String clientToken);

    @Select("SELECT * FROM shared_chat_message WHERE feishu_message_id = #{messageId} LIMIT 1")
    SharedChatMessageEntity findByFeishuMessageId(@Param("messageId") String messageId);

    /** H2 + MySQL 双向可移植的消息聚合水印，供 GET /api/chat/messages 轻量 ETag/304 判定。 */
    @Select("""
            SELECT COUNT(*) AS msg_count,
                   MAX(created_at) AS max_created_at,
                   MAX(updated_at) AS max_updated_at,
                   MAX(id) AS max_id,
                   COALESCE(SUM(CASE WHEN deleted THEN 1 ELSE 0 END), 0) AS deleted_count,
                   COALESCE(SUM(CHAR_LENGTH(COALESCE(content, ''))), 0) AS content_len,
                   COALESCE(SUM(CHAR_LENGTH(COALESCE(image_id, '')) + CHAR_LENGTH(COALESCE(feishu_status, ''))), 0) AS meta_len
              FROM shared_chat_message
             WHERE source = 'WAO'
            """)
    MessageStamp messageStamp();

    @Select("""
            SELECT COUNT(*) AS total_count,
                   COALESCE(SUM(CASE WHEN reader_key = #{readerKey} THEN 1 ELSE 0 END), 0) AS own_count,
                   MAX(read_at) AS max_read_at,
                   MAX(id) AS max_id
              FROM shared_chat_message_read
             WHERE source = 'WAO'
            """)
    ReadStamp readStamp(@Param("readerKey") String readerKey);

    @Select("""
            SELECT COUNT(*) AS total_count,
                   COALESCE(SUM(CASE WHEN reactor_key = #{reactorKey} THEN 1 ELSE 0 END), 0) AS own_count,
                   MAX(created_at) AS max_created_at,
                   MAX(id) AS max_id,
                   COALESCE(SUM(CHAR_LENGTH(emoji_type) + CHAR_LENGTH(COALESCE(reactor_name, ''))), 0) AS meta_len
              FROM shared_chat_reaction
             WHERE source = 'WAO'
            """)
    ReactionStamp reactionStamp(@Param("reactorKey") String reactorKey);

    record MessageStamp(long msgCount, LocalDateTime maxCreatedAt, LocalDateTime maxUpdatedAt,
                        String maxId, long deletedCount, long contentLen, long metaLen) { }

    record ReadStamp(long totalCount, long ownCount, LocalDateTime maxReadAt, String maxId) { }

    record ReactionStamp(long totalCount, long ownCount, LocalDateTime maxCreatedAt, String maxId, long metaLen) { }
}
