package cn.wayuwa.wao.mapper;

import cn.wayuwa.wao.domain.MemberLoginUsageRow;
import cn.wayuwa.wao.domain.NotificationEventRow;
import java.time.LocalDateTime;
import java.util.List;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;

/** 通知中心只读聚合查询，不复制已有任务与 AI Run 事实；任务评论提及通过 task_mention 索引检索。 */
@Mapper
public interface NotificationCenterMapper {
    record FeedStamp(
            long routineCount, LocalDateTime maxRoutineAt,
            long chatCount, LocalDateTime maxChatAt,
            long mentionCount, LocalDateTime maxMentionAt, long mentionTextLen,
            long aiRunCount, LocalDateTime maxAiRunAt,
            long loginCount, LocalDateTime maxLoginAt) {}

    record TaskDetailRow(String id, String detailJson) {}

    // Only explicit personal date, habit, task reminders and conversation notifications join the feed; legacy organization cards stay hidden.
    String PERSONAL_ROUTINE_EVENTS = """
            SELECT CONCAT('routine:', n.id) AS event_id, 'INTERNAL' AS event_type,
                   n.title, n.body AS detail, NULL AS actor_name,
                   n.created_at AS occurred_at, n.target_path, 'INFO' AS severity
              FROM internal_notification n
             WHERE n.member_id = #{memberId}
               AND (n.target_path = '/countdowns' OR n.target_path LIKE '/habits?habit=%'
                    OR n.target_path LIKE '/todo?task=_%')
            """;
    String THREAD_MENTION_EVENTS = """
            SELECT CASE WHEN n.id LIKE 'mention-%' THEN n.id ELSE CONCAT('mention-thread:', n.id) END AS event_id,
                   'INTERNAL' AS event_type,
                   n.title, n.body AS detail, NULL AS actor_name,
                   n.created_at AS occurred_at, n.target_path, 'INFO' AS severity
              FROM internal_notification n
             WHERE n.member_id = #{memberId}
               AND n.target_path LIKE '/communication?room=%'
            """;
    String TASK_MENTION_EVENTS = """
            SELECT tm.event_id,
                   'INTERNAL' AS event_type,
                   t.title,
                   tm.comment_text AS detail,
                   sender.name AS actor_name,
                   tm.occurred_at,
                   CASE WHEN tm.sub_id IS NOT NULL AND tm.sub_id <> ''
                        THEN CONCAT('/projects/', t.project_id, '?task=', t.id, '&sub=', tm.sub_id)
                        ELSE CONCAT('/projects/', t.project_id, '?task=', t.id) END AS target_path,
                   'INFO' AS severity
              FROM task_mention tm
              JOIN task t ON t.id = tm.task_id
              JOIN project p ON p.id = t.project_id
              LEFT JOIN member sender ON sender.id = tm.author_member_id
             WHERE tm.mentioned_member_id = #{memberId}
               AND (p.owner_id = #{memberId} OR JSON_CONTAINS(p.detail_json, JSON_QUOTE(#{memberId}), '$.members'))
            """;
    String EVENT_UNION = PERSONAL_ROUTINE_EVENTS + " UNION ALL " + THREAD_MENTION_EVENTS + " UNION ALL " + """
            SELECT CONCAT('mention-chat:', c.id) AS event_id, 'INTERNAL' AS event_type,
                   '聊天中有人 @ 你' AS title, c.content AS detail, sender.name AS actor_name,
                   c.created_at AS occurred_at, '/communication' AS target_path, 'INFO' AS severity
              FROM shared_chat_message c
              JOIN member recipient ON recipient.id = #{memberId}
              LEFT JOIN member sender ON sender.id = c.member_id
             WHERE c.source = 'WAO' AND c.deleted = 0 AND c.member_id <> #{memberId}
               AND LOCATE(CONCAT('@', recipient.name), c.content) > 0
               AND SUBSTRING(c.content, LOCATE(CONCAT('@', recipient.name), c.content) + CHAR_LENGTH(recipient.name) + 1) REGEXP '^([[:space:][:punct:]]|$)'
            """ + " UNION ALL " + TASK_MENTION_EVENTS + " UNION ALL " + """
            SELECT CONCAT('ai-run:', r.id) AS event_id, 'AI_RUN' AS event_type,
                   COALESCE(t.title, '已删除的开发任务') AS title,
                   CASE r.status WHEN 'succeeded' THEN 'AI 运行成功'
                       WHEN 'failed' THEN 'AI 运行失败'
                       WHEN 'cancelled' THEN 'AI 运行已取消'
                       ELSE CONCAT('AI 运行结束：', r.status) END AS detail,
                   requester.name AS actor_name, r.finished_at AS occurred_at,
                   CONCAT('/projects/', r.project_id, '?task=', r.task_id, '&run=', r.id) AS target_path,
                   CASE WHEN r.status = 'failed' THEN 'WARNING'
                       WHEN r.status = 'succeeded' THEN 'SUCCESS' ELSE 'INFO' END AS severity
              FROM ai_task_run r
              LEFT JOIN task t ON t.id = r.task_id
              LEFT JOIN member requester ON requester.id = r.requested_by
             WHERE r.finished_at IS NOT NULL
               AND r.status NOT IN ('queued', 'claimed', 'running')
               AND r.requested_by = #{memberId}
            """;

    @Select("""
            SELECT
              (SELECT COUNT(*) FROM internal_notification n
                WHERE n.member_id = #{memberId}
                  AND (n.target_path = '/countdowns' OR n.target_path LIKE '/habits?habit=%'
                       OR n.target_path LIKE '/todo?task=_%'
                       OR n.target_path LIKE '/communication?room=%')) AS routine_count,
              (SELECT MAX(n.created_at) FROM internal_notification n
                WHERE n.member_id = #{memberId}
                  AND (n.target_path = '/countdowns' OR n.target_path LIKE '/habits?habit=%'
                       OR n.target_path LIKE '/todo?task=_%'
                       OR n.target_path LIKE '/communication?room=%')) AS max_routine_at,
              (SELECT COUNT(*) FROM shared_chat_message c
                WHERE c.source = 'WAO' AND c.deleted = 0 AND c.member_id <> #{memberId}) AS chat_count,
              (SELECT MAX(c.created_at) FROM shared_chat_message c
                WHERE c.source = 'WAO' AND c.deleted = 0 AND c.member_id <> #{memberId}) AS max_chat_at,
              (SELECT COUNT(*) FROM task_mention tm
                WHERE tm.mentioned_member_id = #{memberId}) AS mention_count,
              (SELECT MAX(tm.occurred_at) FROM task_mention tm
                WHERE tm.mentioned_member_id = #{memberId}) AS max_mention_at,
              (SELECT COALESCE(SUM(CHAR_LENGTH(tm.comment_text)), 0) FROM task_mention tm
                WHERE tm.mentioned_member_id = #{memberId}) AS mention_text_len,
              (SELECT COUNT(*) FROM ai_task_run r
                WHERE r.requested_by = #{memberId} AND r.finished_at IS NOT NULL
                  AND r.status NOT IN ('queued', 'claimed', 'running')) AS ai_run_count,
              (SELECT MAX(r.finished_at) FROM ai_task_run r
                WHERE r.requested_by = #{memberId} AND r.finished_at IS NOT NULL
                  AND r.status NOT IN ('queued', 'claimed', 'running')) AS max_ai_run_at,
              (SELECT COUNT(*) FROM account_login_event) AS login_count,
              (SELECT MAX(logged_in_at) FROM account_login_event) AS max_login_at
            """)
    FeedStamp feedStamp(@Param("memberId") String memberId);

    @Select("SELECT events.* FROM (" + EVENT_UNION + ") events "
            + "ORDER BY events.occurred_at DESC, events.event_id DESC LIMIT #{limit}")
    List<NotificationEventRow> recentEvents(@Param("limit") int limit, @Param("memberId") String memberId);

    /** 批量读取任务 detail_json，用于在服务层为任务评论 @ 提醒补齐 &comment=<commentId> 深链参数。 */
    @Select("""
            <script>
            SELECT id, detail_json FROM task
            WHERE id IN
            <foreach collection="taskIds" item="id" open="(" separator="," close=")">
              #{id}
            </foreach>
            </script>
            """)
    List<TaskDetailRow> taskDetailsByIds(@Param("taskIds") List<String> taskIds);

    @Select("SELECT COUNT(*) FROM (" + EVENT_UNION + ") events WHERE events.occurred_at > #{since}")
    long countEventsSince(@Param("since") LocalDateTime since, @Param("memberId") String memberId);

    /** 读取未读窗口内真实事件，由成员级偏好在服务层做同一套过滤后计数。 */
    @Select("SELECT events.* FROM (" + EVENT_UNION + ") events WHERE events.occurred_at > #{since} "
            + "ORDER BY events.occurred_at DESC, events.event_id DESC")
    List<NotificationEventRow> eventsSince(@Param("since") LocalDateTime since, @Param("memberId") String memberId);

    @Select("""
            SELECT m.id AS member_id, m.name AS member_name, m.color,
                   COALESCE(SUM(CASE WHEN e.logged_in_at >= #{sevenDaysAgo} THEN 1 ELSE 0 END), 0) AS count7_days,
                   COALESCE(SUM(CASE WHEN e.logged_in_at >= #{thirtyDaysAgo} THEN 1 ELSE 0 END), 0) AS count30_days,
                   MAX(e.logged_in_at) AS last_login_at
              FROM member m
              LEFT JOIN account_login_event e ON e.member_id = m.id
             WHERE m.directory_visible = 1
             GROUP BY m.id, m.name, m.color
             ORDER BY count7_days DESC, last_login_at DESC, m.name
            """)
    List<MemberLoginUsageRow> loginUsage(@Param("sevenDaysAgo") LocalDateTime sevenDaysAgo,
            @Param("thirtyDaysAgo") LocalDateTime thirtyDaysAgo);
}
