package cn.wayuwa.wao.mapper;

import java.time.LocalDateTime;
import org.apache.ibatis.annotations.Insert;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;

/** 待办自然语言解析任务的归属与幂等写入；成员锁仅在入队事务内持有。 */
@Mapper
public interface TaskNlJobMapper {

    @Select("SELECT id FROM member WHERE id = #{memberId} FOR UPDATE")
    String lockMember(String memberId);

    @Select("SELECT id, member_id, mode, task_id, sub_id, default_project_id, ai_capability_id, "
            + "ai_run_id, request_hash, reference_date, created_at "
            + "FROM task_nl_job WHERE id = #{id} AND member_id = #{memberId}")
    Job findOwned(@Param("id") String id, @Param("memberId") String memberId);

    @Insert("INSERT INTO task_nl_job (id, member_id, mode, task_id, sub_id, default_project_id, "
            + "ai_capability_id, ai_run_id, request_hash, reference_date) "
            + "VALUES (#{id}, #{memberId}, #{mode}, #{taskId}, #{subId}, #{defaultProjectId}, "
            + "#{aiCapabilityId}, #{aiRunId}, #{requestHash}, #{referenceDate})")
    void insert(Job job);

    record Job(
            String id,
            String memberId,
            String mode,
            String taskId,
            String subId,
            String defaultProjectId,
            String aiCapabilityId,
            String aiRunId,
            String requestHash,
            String referenceDate,
            LocalDateTime createdAt) { }
}
