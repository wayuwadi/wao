package cn.wayuwa.wao.domain;

import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import java.time.LocalDateTime;

/** 成员微信读书官方 Agent API Key 加密绑定与阅读概览快照。 */
@TableName("member_weread_binding")
public class MemberWeReadBindingEntity {

    @TableId
    private String memberId;
    private byte[] apiKeyCipher;
    private byte[] apiKeyNonce;
    private String keyHint;
    private Boolean shareReadingEnabled;
    private String summaryCacheJson;
    private LocalDateTime summarySyncedAt;
    private LocalDateTime updatedAt;

    public String getMemberId() { return memberId; }
    public void setMemberId(String memberId) { this.memberId = memberId; }
    public byte[] getApiKeyCipher() { return apiKeyCipher; }
    public void setApiKeyCipher(byte[] apiKeyCipher) { this.apiKeyCipher = apiKeyCipher; }
    public byte[] getApiKeyNonce() { return apiKeyNonce; }
    public void setApiKeyNonce(byte[] apiKeyNonce) { this.apiKeyNonce = apiKeyNonce; }
    public String getKeyHint() { return keyHint; }
    public void setKeyHint(String keyHint) { this.keyHint = keyHint; }
    public Boolean getShareReadingEnabled() { return shareReadingEnabled; }
    public void setShareReadingEnabled(Boolean shareReadingEnabled) { this.shareReadingEnabled = shareReadingEnabled; }
    public String getSummaryCacheJson() { return summaryCacheJson; }
    public void setSummaryCacheJson(String summaryCacheJson) { this.summaryCacheJson = summaryCacheJson; }
    public LocalDateTime getSummarySyncedAt() { return summarySyncedAt; }
    public void setSummarySyncedAt(LocalDateTime summarySyncedAt) { this.summarySyncedAt = summarySyncedAt; }
    public LocalDateTime getUpdatedAt() { return updatedAt; }
    public void setUpdatedAt(LocalDateTime updatedAt) { this.updatedAt = updatedAt; }
}
