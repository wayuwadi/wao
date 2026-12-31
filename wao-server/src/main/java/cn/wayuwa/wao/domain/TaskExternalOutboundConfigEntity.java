package cn.wayuwa.wao.domain;

import com.baomidou.mybatisplus.annotation.FieldStrategy;
import com.baomidou.mybatisplus.annotation.TableField;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import java.time.LocalDateTime;

/** 项目级外部任务同步出站 Webhook 配置实体（目标地址与 Bearer 密钥均经 AES-256-GCM 静态加密存储）。 */
@TableName("task_external_outbound_config")
public class TaskExternalOutboundConfigEntity {

    @TableId
    private String id;
    private String projectId;
    private String sourceType;
    private String sourceTableId;
    private Boolean enabled;
    private byte[] webhookUrlCiphertext;
    private byte[] webhookUrlNonce;
    // 允许显式清空 Bearer Token，使用 FieldStrategy.ALWAYS 保证 NULL 写透。
    @TableField(updateStrategy = FieldStrategy.ALWAYS)
    private byte[] bearerTokenCiphertext;
    @TableField(updateStrategy = FieldStrategy.ALWAYS)
    private byte[] bearerTokenNonce;
    private Integer timeoutMs;
    private Integer maxRetries;
    private LocalDateTime createdAt;
    private LocalDateTime updatedAt;

    public String getId() { return id; }
    public void setId(String id) { this.id = id; }
    public String getProjectId() { return projectId; }
    public void setProjectId(String projectId) { this.projectId = projectId; }
    public String getSourceType() { return sourceType; }
    public void setSourceType(String sourceType) { this.sourceType = sourceType; }
    public String getSourceTableId() { return sourceTableId; }
    public void setSourceTableId(String sourceTableId) { this.sourceTableId = sourceTableId; }
    public Boolean getEnabled() { return enabled; }
    public void setEnabled(Boolean enabled) { this.enabled = enabled; }
    public byte[] getWebhookUrlCiphertext() { return webhookUrlCiphertext; }
    public void setWebhookUrlCiphertext(byte[] webhookUrlCiphertext) { this.webhookUrlCiphertext = webhookUrlCiphertext; }
    public byte[] getWebhookUrlNonce() { return webhookUrlNonce; }
    public void setWebhookUrlNonce(byte[] webhookUrlNonce) { this.webhookUrlNonce = webhookUrlNonce; }
    public byte[] getBearerTokenCiphertext() { return bearerTokenCiphertext; }
    public void setBearerTokenCiphertext(byte[] bearerTokenCiphertext) { this.bearerTokenCiphertext = bearerTokenCiphertext; }
    public byte[] getBearerTokenNonce() { return bearerTokenNonce; }
    public void setBearerTokenNonce(byte[] bearerTokenNonce) { this.bearerTokenNonce = bearerTokenNonce; }
    public Integer getTimeoutMs() { return timeoutMs; }
    public void setTimeoutMs(Integer timeoutMs) { this.timeoutMs = timeoutMs; }
    public Integer getMaxRetries() { return maxRetries; }
    public void setMaxRetries(Integer maxRetries) { this.maxRetries = maxRetries; }
    public LocalDateTime getCreatedAt() { return createdAt; }
    public void setCreatedAt(LocalDateTime createdAt) { this.createdAt = createdAt; }
    public LocalDateTime getUpdatedAt() { return updatedAt; }
    public void setUpdatedAt(LocalDateTime updatedAt) { this.updatedAt = updatedAt; }
}
