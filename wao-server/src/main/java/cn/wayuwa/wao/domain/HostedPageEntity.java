package cn.wayuwa.wao.domain;

import java.time.LocalDateTime;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;

/** 用户上传并公开托管的单文件 HTML 页面。 */
@TableName("hosted_page")
public class HostedPageEntity {
    @TableId private String id;
    private String slug;
    private String title;
    private String fileName;
    private String sourceType;
    private String projectId;
    private byte[] htmlContent;
    private byte[] iconContent;
    private String iconContentType;
    private String createdBy;
    private LocalDateTime createdAt;
    private LocalDateTime updatedAt;
    private long revision;
    private boolean published = true;
    public boolean isPublished() { return published; }
    public void setPublished(boolean value) { published = value; }
    public String getId() { return id; } public void setId(String value) { id = value; }
    public String getSlug() { return slug; } public void setSlug(String value) { slug = value; }
    public String getTitle() { return title; } public void setTitle(String value) { title = value; }
    public String getFileName() { return fileName; } public void setFileName(String value) { fileName = value; }
    public String getSourceType() { return sourceType; } public void setSourceType(String value) { sourceType = value; }
    public String getProjectId() { return projectId; } public void setProjectId(String value) { projectId = value; }
    public byte[] getHtmlContent() { return htmlContent; } public void setHtmlContent(byte[] value) { htmlContent = value; }
    public byte[] getIconContent() { return iconContent; } public void setIconContent(byte[] value) { iconContent = value; }
    public String getIconContentType() { return iconContentType; } public void setIconContentType(String value) { iconContentType = value; }
    public String getCreatedBy() { return createdBy; } public void setCreatedBy(String value) { createdBy = value; }
    public LocalDateTime getCreatedAt() { return createdAt; } public void setCreatedAt(LocalDateTime value) { createdAt = value; }
    public LocalDateTime getUpdatedAt() { return updatedAt; } public void setUpdatedAt(LocalDateTime value) { updatedAt = value; }
    public long getRevision() { return revision; } public void setRevision(long value) { revision = value; }
}
