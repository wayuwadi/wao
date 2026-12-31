package cn.wayuwa.wao.dto;

/** 项目外部同步出站配置脱敏 DTO；绝不包含目标 Webhook 明文 URL 或 Bearer 密钥。 */
public record TaskExternalOutboundConfigDto(
        boolean configured,
        String id,
        String projectId,
        String sourceType,
        String sourceTableId,
        boolean enabled,
        String webhookUrlPreview,
        boolean hasBearerToken,
        int timeoutMs,
        int maxRetries,
        String createdAt,
        String updatedAt
) {
    public static TaskExternalOutboundConfigDto empty(String projectId, String sourceType, int defaultTimeoutMs, int defaultMaxRetries) {
        return new TaskExternalOutboundConfigDto(
                false,
                null,
                projectId,
                sourceType,
                "",
                false,
                "",
                false,
                defaultTimeoutMs,
                defaultMaxRetries,
                null,
                null
        );
    }
}
