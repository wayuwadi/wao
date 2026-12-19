package cn.wayuwa.wao.mapper;

import java.time.LocalDateTime;
import org.apache.ibatis.annotations.Delete;
import org.apache.ibatis.annotations.Insert;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;

/** 任务与子任务评论 @提及物化索引读写。 */
@Mapper
public interface TaskMentionMapper {
    record Row(
            String mentionedMemberId,
            String eventId,
            String taskId,
            String subId,
            int commentOrdinal,
            String authorMemberId,
            String commentText,
            LocalDateTime occurredAt) {}

    @Delete("DELETE FROM task_mention WHERE task_id = #{taskId}")
    void deleteByTaskId(@Param("taskId") String taskId);

    @Insert("""
            INSERT IGNORE INTO task_mention (
                mentioned_member_id, event_id, task_id, sub_id, comment_ordinal,
                author_member_id, comment_text, occurred_at
            ) VALUES (
                #{mentionedMemberId}, #{eventId}, #{taskId}, #{subId}, #{commentOrdinal},
                #{authorMemberId}, #{commentText}, #{occurredAt}
            )
            """)
    void insert(Row row);
}
