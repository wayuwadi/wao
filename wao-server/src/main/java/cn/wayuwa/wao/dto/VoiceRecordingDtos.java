package cn.wayuwa.wao.dto;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import java.time.LocalDateTime;
import java.util.List;

/** AI 录音纪要与个人文件夹的全部请求/响应 DTO。 */
public final class VoiceRecordingDtos {
    private VoiceRecordingDtos() { }

    /** 跨端锁定同步入参：与 Mac wao-client 严格字段对齐。 */
    @JsonIgnoreProperties(ignoreUnknown = true)
    public record VoiceRecordingSyncRequest(
            String source,
            String externalVoiceId,
            Integer externalVersion,
            String title,
            Long recordedAt,
            Long durationMs,
            String transcriptText,
            String rawHtml,
            String shareToken) { }

    /** 跨端锁定同步出参：与 Mac wao-client 严格字段对齐。 */
    public record VoiceRecordingSyncResponse(
            String id,
            String status,
            int externalVersion,
            boolean userEditedProtected,
            String title) { }

    public record VoiceRecordingFolderDto(
            String id,
            String name,
            int sortOrder,
            long count,
            LocalDateTime createdAt,
            LocalDateTime updatedAt) { }

    public record VoiceRecordingFoldersResponse(
            List<VoiceRecordingFolderDto> folders,
            long totalCount,
            long uncategorizedCount) { }

    @JsonIgnoreProperties(ignoreUnknown = true)
    public record VoiceRecordingFolderRequest(
            String name,
            Integer sortOrder) { }

    public record VoiceRecordingSummaryDto(
            String id,
            String folderId,
            String source,
            String externalVoiceId,
            int externalVersion,
            String title,
            long recordedAt,
            long durationMs,
            String excerpt,
            boolean hasRawHtml,
            boolean hasAnalysis,
            boolean userEdited,
            String waoTemplateId,
            String archivedDocId,
            LocalDateTime createdAt,
            LocalDateTime updatedAt) { }

    public record VoiceRecordingDetailDto(
            String id,
            String folderId,
            String source,
            String externalVoiceId,
            int externalVersion,
            String title,
            long recordedAt,
            long durationMs,
            String transcriptText,
            String rawHtml,
            String shareToken,
            String editableMarkdown,
            boolean userEdited,
            String waoAnalysisJson,
            String waoTemplateId,
            String archivedDocId,
            LocalDateTime createdAt,
            LocalDateTime updatedAt) { }

    @JsonIgnoreProperties(ignoreUnknown = true)
    public record CreateVoiceRecordingRequest(
            String title,
            String transcriptText,
            String rawHtml,
            String shareToken,
            String folderId,
            String source,
            String externalVoiceId,
            Integer externalVersion,
            Long recordedAt,
            Long durationMs) { }

    /**
     * 局部更新录音纪要：
     * - 仅移动文件夹（传 folderId 或 clearFolder=true）不触发 userEdited；
     * - 修改 title / editableMarkdown / waoAnalysisJson 会自动置 userEdited=true。
     */
    @JsonIgnoreProperties(ignoreUnknown = true)
    public record PatchVoiceRecordingRequest(
            String title,
            String folderId,
            Boolean clearFolder,
            String editableMarkdown,
            String waoAnalysisJson,
            String waoTemplateId) { }

    @JsonIgnoreProperties(ignoreUnknown = true)
    public record AnalyzeVoiceRecordingRequest(
            String templateId,
            String promptText,
            Boolean applyResult) { }

    public record AnalyzeVoiceRecordingResponse(
            VoiceRecordingDetailDto recording,
            String analysisJson,
            String templateId,
            boolean applied) { }

    @JsonIgnoreProperties(ignoreUnknown = true)
    public record ConvertVoiceActionTodoRequest(
            String text,
            String dueDate,
            String pr) { }

    public record ConvertVoiceActionTodoResponse(
            String taskId,
            String title,
            boolean alreadyConverted,
            VoiceRecordingDetailDto recording) { }

    @JsonIgnoreProperties(ignoreUnknown = true)
    public record ArchiveVoiceRecordingRequest(
            String kbId,
            String folderId,
            String mode,
            String title) { }

    public record ArchiveVoiceRecordingResponse(
            String docId,
            String kbId,
            String folderId,
            String title,
            String kbUrl,
            VoiceRecordingDetailDto recording) { }
}
