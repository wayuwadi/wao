package cn.wayuwa.wao.mapper;

import java.time.LocalDateTime;
import java.util.List;
import org.apache.ibatis.annotations.Insert;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;
import org.apache.ibatis.annotations.Update;

/** 待办自然语言异步任务的归属、幂等与执行收口状态；成员锁仅在入队事务内持有。 */
@Mapper
public interface TaskNlJobMapper {

    @Select("SELECT id FROM member WHERE id = #{memberId} FOR UPDATE")
    String lockMember(String memberId);

    @Select("SELECT id, member_id, mode, task_id, sub_id, default_project_id, ai_capability_id, "
            + "ai_run_id, request_hash, reference_date, instruction_preview, base_edit_version, "
            + "execution_status, summary, result_json, error_message, created_at, finished_at "
            + "FROM task_nl_job WHERE id = #{id} AND member_id = #{memberId}")
    Job findOwned(@Param("id") String id, @Param("memberId") String memberId);

    @Select("SELECT id, member_id, mode, task_id, sub_id, default_project_id, ai_capability_id, "
            + "ai_run_id, request_hash, reference_date, instruction_preview, base_edit_version, "
            + "execution_status, summary, result_json, error_message, created_at, finished_at "
            + "FROM task_nl_job WHERE id = #{id} FOR UPDATE")
    Job findByIdForUpdate(@Param("id") String id);

    @Select("SELECT id, member_id, mode, task_id, sub_id, default_project_id, ai_capability_id, "
            + "ai_run_id, request_hash, reference_date, instruction_preview, base_edit_version, "
            + "execution_status, summary, result_json, error_message, created_at, finished_at "
            + "FROM task_nl_job WHERE ai_run_id = #{aiRunId} LIMIT 1")
    Job findByAiRunId(@Param("aiRunId") String aiRunId);

    @Select("SELECT id, member_id, mode, task_id, sub_id, default_project_id, ai_capability_id, "
            + "ai_run_id, request_hash, reference_date, instruction_preview, base_edit_version, "
            + "execution_status, summary, result_json, error_message, created_at, finished_at "
            + "FROM task_nl_job WHERE member_id = #{memberId} ORDER BY created_at DESC LIMIT 15")
    List<Job> listRecentOwned(@Param("memberId") String memberId);

    @Insert("INSERT INTO task_nl_job (id, member_id, mode, task_id, sub_id, default_project_id, "
            + "ai_capability_id, ai_run_id, request_hash, reference_date, instruction_preview, "
            + "base_edit_version, execution_status) "
            + "VALUES (#{id}, #{memberId}, #{mode}, #{taskId}, #{subId}, #{defaultProjectId}, "
            + "#{aiCapabilityId}, #{aiRunId}, #{requestHash}, #{referenceDate}, #{instructionPreview}, "
            + "#{baseEditVersion}, #{executionStatus})")
    void insert(Job job);

    @Update("UPDATE task_nl_job "
            + "SET execution_status = #{executionStatus}, "
            + "    summary = #{summary}, "
            + "    result_json = #{resultJson}, "
            + "    error_message = #{errorMessage}, "
            + "    finished_at = CURRENT_TIMESTAMP(6) "
            + "WHERE id = #{id} AND execution_status = #{expectedStatus}")
    int completeExecution(
            @Param("id") String id,
            @Param("expectedStatus") String expectedStatus,
            @Param("executionStatus") String executionStatus,
            @Param("summary") String summary,
            @Param("resultJson") String resultJson,
            @Param("errorMessage") String errorMessage);

    @Update("UPDATE task_nl_job "
            + "SET execution_status = #{nextStatus}, "
            + "    finished_at = COALESCE(finished_at, CURRENT_TIMESTAMP(6)) "
            + "WHERE id = #{id} AND member_id = #{memberId} AND execution_status = 'CONFLICT'")
    int resolveConflict(
            @Param("id") String id,
            @Param("memberId") String memberId,
            @Param("nextStatus") String nextStatus);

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
            String instructionPreview,
            String baseEditVersion,
            String executionStatus,
            String summary,
            String resultJson,
            String errorMessage,
            LocalDateTime createdAt,
            LocalDateTime finishedAt) { }
}
