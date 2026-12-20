package cn.wayuwa.wao.dto;

import java.time.LocalDateTime;
import java.util.List;

/** Orca 双向连接器令牌与可选 Webhook 兜底配置 DTO。 */
public final class OrcaConnectorDtos {
    private OrcaConnectorDtos() {}

    public record ConnectorTokenDto(
            String id,
            String name,
            String tokenPrefix,
            List<String> scopes,
            LocalDateTime createdAt,
            LocalDateTime lastUsedAt,
            LocalDateTime lastVerifiedAt) {}

    public record CreateConnectorTokenRequest(String name) {}

    public record CreatedConnectorTokenDto(ConnectorTokenDto token, String secret) {}

    public record ConnectorWebhookDto(
            String id,
            String botId,
            String botName,
            String urlHint,
            boolean enabled,
            LocalDateTime lastDeliveredAt,
            String lastError,
            LocalDateTime updatedAt) {}

    public record UpsertConnectorWebhookRequest(
            String botName,
            String webhookUrl,
            Boolean enabled) {}
}
