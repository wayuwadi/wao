package cn.wayuwa.wao.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.util.List;

/** 待办自然语言 AI 解析与异步自动执行的请求和结构化结果 DTO。 */
public final class TaskNlDtos {

    private TaskNlDtos() { }

    /** 自然语言解析提交请求。 */
    public record SubmitRequest(
            @NotBlank @Pattern(regexp = "[a-f0-9]{32}") String requestId,
            @NotBlank @Pattern(regexp = "CREATE|UPDATE") String mode,
            @NotBlank @Size(max = 4000) String instruction,
            @Size(max = 64) String taskId,
            @Size(max = 64) String subId,
            @Size(max = 64) String defaultProjectId,
            @Size(max = 64) String aiCapabilityId,
            Boolean autoApply) {

        public SubmitRequest(
                String requestId,
                String mode,
                String instruction,
                String taskId,
                String subId,
                String defaultProjectId,
                String aiCapabilityId) {
            this(requestId, mode, instruction, taskId, subId, defaultProjectId, aiCapabilityId, Boolean.TRUE);
        }
    }

    /** 冲突解决请求（已人工处理或忽略）。 */
    public record ResolveRequest(
            @NotBlank @Pattern(regexp = "APPLIED|DISMISSED") String action) { }

    /** 后台自动落库后的任务引用。 */
    public record AppliedTaskRef(
            String id,
            String title) { }

    public record Alarm(String taskId, String subId, String alarmAt) { }

    /** 后台自动创建或更新的结果摘要。 */
    public record AppliedResult(
            List<AppliedTaskRef> createdTasks,
            String updatedTaskId,
            String updatedTaskTitle,
            List<String> appliedChanges,
            List<Alarm> alarms,
            List<String> warnings) { }

    /** 异步解析任务状态及结构化结果。 */
    public record JobResult(
            String id,
            String status,
            String mode,
            String taskId,
            String subId,
            String instructionPreview,
            String capabilityId,
            String capabilityLabel,
            String summary,
            String error,
            String createdAt,
            String finishedAt,
            AppliedResult appliedResult,
            CreateProposal createProposal,
            UpdateProposal updateProposal) { }

    /** 新建模式提案（支持 1–10 条主任务）。 */
    public record CreateProposal(
            String summary,
            List<String> warnings,
            List<CreateTaskDraft> tasks) { }

    /** 单条新建任务草案。 */
    public record CreateTaskDraft(
            String title,
            String project,
            String projectName,
            String pr,
            String status,
            String due,
            String start,
            String startAt,
            String endAt,
            String schedulePeriod,
            String desc,
            List<String> tags,
            String alarmAt,
            List<SubtaskDraft> subtasks) { }

    /** 子任务草案（新建或更新时追加）。 */
    public record SubtaskDraft(
            String title,
            String pr,
            String due,
            boolean done,
            String alarmAt) { }

    /** 修改模式提案。 */
    public record UpdateProposal(
            String taskId,
            String subId,
            String baseEditVersion,
            String summary,
            List<String> warnings,
            List<FieldChange> fieldChanges,
            DescriptionChange descriptionChange,
            ProgressNote progressNote,
            List<SubtaskDraft> subtaskAdds,
            List<SubtaskUpdate> subtaskUpdates,
            List<String> tagsToAdd,
            List<String> tagsToRemove,
            String alarmAt) { }

    /** 单个字段的变更前后对比。 */
    public record FieldChange(
            String field,
            String label,
            String beforeValue,
            String afterValue,
            boolean clear) { }

    /** 任务描述变更。 */
    public record DescriptionChange(
            String mode,
            String text) { }

    /** 阶段进展/结论记录（默认落评论，人工冲突核对时可切换为追加描述）。 */
    public record ProgressNote(
            String text,
            String defaultTarget) { }

    /** 对既有内嵌子任务的修改。 */
    public record SubtaskUpdate(
            String subId,
            String currentTitle,
            String title,
            String state,
            String due,
            String pr,
            String alarmAt) { }
}
