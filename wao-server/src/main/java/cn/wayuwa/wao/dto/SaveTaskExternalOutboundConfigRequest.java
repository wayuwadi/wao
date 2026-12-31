package cn.wayuwa.wao.dto;

/** 保存项目外部同步出站配置请求；支持部分更新，省略 webhookUrl 或 bearerToken 时保留已有密文。 */
public record SaveTaskExternalOutboundConfigRequest(
        String sourceType,
        String sourceTableId,
        Boolean enabled,
        String webhookUrl,
        String bearerToken,
        Boolean clearBearerToken,
        Integer timeoutMs,
        Integer maxRetries
) {}
