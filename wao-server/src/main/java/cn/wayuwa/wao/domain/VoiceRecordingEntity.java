package cn.wayuwa.wao.domain;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableField;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import java.time.LocalDateTime;

/** 个人私密 AI 录音纪要（默认仅 owner_member_id 本人可见，按 source + external_voice_id 幂等同步）。 */
@TableName("voice_recording")
public class VoiceRecordingEntity {

    @TableId(type = IdType.INPUT)
    private String id;

    @TableField("owner_member_id")
    private String ownerMemberId;

    @TableField("folder_id")
    private String folderId;

    private String source;

    @TableField("external_voice_id")
    private String externalVoiceId;

    @TableField("external_version")
    private Integer externalVersion;

    private String title;

    @TableField("recorded_at")
    private Long recordedAt;

    @TableField("duration_ms")
    private Long durationMs;

    @TableField("transcript_text")
    private String transcriptText;

    @TableField("raw_html")
    private String rawHtml;

    @TableField("share_token")
    private String shareToken;

    @TableField("editable_markdown")
    private String editableMarkdown;

    @TableField("user_edited")
    private Boolean userEdited;

    @TableField("wao_analysis_json")
    private String waoAnalysisJson;

    @TableField("wao_template_id")
    private String waoTemplateId;

    @TableField("archived_doc_id")
    private String archivedDocId;

    @TableField("created_at")
    private LocalDateTime createdAt;

    @TableField("updated_at")
    private LocalDateTime updatedAt;

    public String getId() {
        return id;
    }

    public void setId(String id) {
        this.id = id;
    }

    public String getOwnerMemberId() {
        return ownerMemberId;
    }

    public void setOwnerMemberId(String ownerMemberId) {
        this.ownerMemberId = ownerMemberId;
    }

    public String getFolderId() {
        return folderId;
    }

    public void setFolderId(String folderId) {
        this.folderId = folderId;
    }

    public String getSource() {
        return source;
    }

    public void setSource(String source) {
        this.source = source;
    }

    public String getExternalVoiceId() {
        return externalVoiceId;
    }

    public void setExternalVoiceId(String externalVoiceId) {
        this.externalVoiceId = externalVoiceId;
    }

    public Integer getExternalVersion() {
        return externalVersion;
    }

    public void setExternalVersion(Integer externalVersion) {
        this.externalVersion = externalVersion;
    }

    public String getTitle() {
        return title;
    }

    public void setTitle(String title) {
        this.title = title;
    }

    public Long getRecordedAt() {
        return recordedAt;
    }

    public void setRecordedAt(Long recordedAt) {
        this.recordedAt = recordedAt;
    }

    public Long getDurationMs() {
        return durationMs;
    }

    public void setDurationMs(Long durationMs) {
        this.durationMs = durationMs;
    }

    public String getTranscriptText() {
        return transcriptText;
    }

    public void setTranscriptText(String transcriptText) {
        this.transcriptText = transcriptText;
    }

    public String getRawHtml() {
        return rawHtml;
    }

    public void setRawHtml(String rawHtml) {
        this.rawHtml = rawHtml;
    }

    public String getShareToken() {
        return shareToken;
    }

    public void setShareToken(String shareToken) {
        this.shareToken = shareToken;
    }

    public String getEditableMarkdown() {
        return editableMarkdown;
    }

    public void setEditableMarkdown(String editableMarkdown) {
        this.editableMarkdown = editableMarkdown;
    }

    public Boolean getUserEdited() {
        return userEdited;
    }

    public void setUserEdited(Boolean userEdited) {
        this.userEdited = userEdited;
    }

    public String getWaoAnalysisJson() {
        return waoAnalysisJson;
    }

    public void setWaoAnalysisJson(String waoAnalysisJson) {
        this.waoAnalysisJson = waoAnalysisJson;
    }

    public String getWaoTemplateId() {
        return waoTemplateId;
    }

    public void setWaoTemplateId(String waoTemplateId) {
        this.waoTemplateId = waoTemplateId;
    }

    public String getArchivedDocId() {
        return archivedDocId;
    }

    public void setArchivedDocId(String archivedDocId) {
        this.archivedDocId = archivedDocId;
    }

    public LocalDateTime getCreatedAt() {
        return createdAt;
    }

    public void setCreatedAt(LocalDateTime createdAt) {
        this.createdAt = createdAt;
    }

    public LocalDateTime getUpdatedAt() {
        return updatedAt;
    }

    public void setUpdatedAt(LocalDateTime updatedAt) {
        this.updatedAt = updatedAt;
    }
}
