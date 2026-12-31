package cn.wayuwa.wao.domain;

import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import java.time.LocalDateTime;

/** 外部系统（如飞书多维表格）记录与 WAO 任务的独立幂等映射实体。 */
@TableName("task_external_sync")
public class TaskExternalSyncEntity {

    @TableId
    private String id;
    private String taskId;
    private String projectId;
    private String sourceType;
    private String sourceTableId;
    private String recordId;
    private String ticketNo;
    private Long lastSourceUpdatedAt;
    private String lastPayloadHash;
    private LocalDateTime createdAt;
    private LocalDateTime updatedAt;

    public String getId() { return id; }
    public void setId(String id) { this.id = id; }
    public String getTaskId() { return taskId; }
    public void setTaskId(String taskId) { this.taskId = taskId; }
    public String getProjectId() { return projectId; }
    public void setProjectId(String projectId) { this.projectId = projectId; }
    public String getSourceType() { return sourceType; }
    public void setSourceType(String sourceType) { this.sourceType = sourceType; }
    public String getSourceTableId() { return sourceTableId; }
    public void setSourceTableId(String sourceTableId) { this.sourceTableId = sourceTableId; }
    public String getRecordId() { return recordId; }
    public void setRecordId(String recordId) { this.recordId = recordId; }
    public String getTicketNo() { return ticketNo; }
    public void setTicketNo(String ticketNo) { this.ticketNo = ticketNo; }
    public Long getLastSourceUpdatedAt() { return lastSourceUpdatedAt; }
    public void setLastSourceUpdatedAt(Long lastSourceUpdatedAt) { this.lastSourceUpdatedAt = lastSourceUpdatedAt; }
    public String getLastPayloadHash() { return lastPayloadHash; }
    public void setLastPayloadHash(String lastPayloadHash) { this.lastPayloadHash = lastPayloadHash; }
    public LocalDateTime getCreatedAt() { return createdAt; }
    public void setCreatedAt(LocalDateTime createdAt) { this.createdAt = createdAt; }
    public LocalDateTime getUpdatedAt() { return updatedAt; }
    public void setUpdatedAt(LocalDateTime updatedAt) { this.updatedAt = updatedAt; }
}
