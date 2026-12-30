package cn.wayuwa.wao.mapper;

import java.time.LocalDateTime;
import cn.wayuwa.wao.domain.AutomationJobEntity;
import cn.wayuwa.wao.domain.AutomationRunEntity;
import org.apache.ibatis.annotations.*;

/** 复用自动化表；每日日期主键是不可重领的持久执行凭证。 */
@Mapper
public interface ConversationDailyArchiveMapper {
    @Insert("""
            INSERT IGNORE INTO automation_job
            (id,name,icon,schedule_label,status,description,source,target,steps_json,handler)
            VALUES ('conversation-daily-archive','WAO 双人私聊备份','ri-archive-line','每天上海 00:00','已暂停',
            '只归档前一天，不补扫、不重试','WAO 私聊','知识库','[]','conversation-daily-archive')
            """)
    int ensureJob();

    @Select("SELECT * FROM automation_job WHERE id='conversation-daily-archive'")
    AutomationJobEntity job();

    @Select("SELECT * FROM automation_job WHERE id='conversation-daily-archive' FOR UPDATE")
    AutomationJobEntity lockJob();

    @Update("UPDATE automation_job SET status=#{status},next_fire_at=#{next} WHERE id='conversation-daily-archive'")
    int configure(@Param("status") String status, @Param("next") LocalDateTime next);

    @Insert("""
            INSERT IGNORE INTO automation_run (id,job_id,run_time_label,run_at,result,duration_ms,ord)
            VALUES (#{id},'conversation-daily-archive',#{archiveDate},#{runAt},'RUNNING',0,0)
            """)
    int claim(@Param("id") String id, @Param("archiveDate") String archiveDate,
            @Param("runAt") LocalDateTime runAt);

    @Update("""
            UPDATE automation_run SET result=#{result},duration_ms=#{durationMs}
            WHERE id=#{id} AND job_id='conversation-daily-archive' AND result='RUNNING'
            """)
    int complete(@Param("id") String id, @Param("result") String result, @Param("durationMs") int durationMs);

    @Select("SELECT * FROM automation_run WHERE job_id='conversation-daily-archive' ORDER BY id DESC LIMIT 1")
    AutomationRunEntity latestRun();

    @Select("SELECT cfg_value FROM system_setting WHERE cfg_key='conversation.archive.kb-id'")
    String target();

    record Entry(String roomId, long seq, String senderId, LocalDateTime createdAt,
                 String body, String fileName, Integer idx, String extraName) {}

    @Select("""
            SELECT m.room_id, m.seq, m.sender_id, m.created_at, m.body, m.file_name,
                   f.idx, f.file_name AS extra_name
            FROM im_room r
            JOIN im_participant g ON g.room_id=r.id AND g.member_id='wg'
            JOIN im_participant d ON d.room_id=r.id AND d.member_id='wd'
            JOIN im_message m ON m.room_id=r.id AND m.seq>g.joined_seq AND m.seq>d.joined_seq
            LEFT JOIN im_message_attachment f ON f.room_id=m.room_id AND f.seq=m.seq
            WHERE r.direct_key=#{directKey} AND NOT r.dissolved
              AND NOT EXISTS (SELECT 1 FROM im_participant p WHERE p.room_id=r.id AND p.member_id NOT IN ('wg','wd'))
              AND m.sender_id IN ('wg','wd') AND m.bot_id IS NULL AND NOT m.recalled AND NOT m.deleted
              AND m.created_at>=#{start} AND m.created_at<#{end}
            ORDER BY m.seq, f.idx
            """)
    java.util.List<Entry> entries(String directKey, LocalDateTime start, LocalDateTime end);
}
