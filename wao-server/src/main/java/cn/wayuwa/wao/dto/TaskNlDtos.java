package cn.wayuwa.wao.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.util.List;

/** 待办自然语言 AI 解析的请求与结构化提案 DTO。 */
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
            @Size(max = 64) String aiCapabilityId) { }

    /** 解析任务轮询结果。 */
    public record JobResult(
            String id,
            String status,
            String mode,
            String capabilityId,
            String capabilityLabel,
            String error,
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
            List<SubtaskDraft> subtasks) { }

    /** 子任务草案（新建或更新时追加）。 */
    public record SubtaskDraft(
            String title,
            String pr,
            String due,
            boolean done) { }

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
            List<String> tagsToRemove) { }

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

    /** 阶段进展/结论记录（默认落评论，前端可切换为追加描述）。 */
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
            String pr) { }
}
