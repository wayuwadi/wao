package cn.wayuwa.wao.dto;

import java.util.List;

/** WAO「问 AI」动态模型目录与执行回退元信息 DTO（零本机路径、零配对码、零凭据）。 */
public final class AskAiModelDtos {
    private AskAiModelDtos() {}

    public static final String AUTO_MODEL = "auto";
    public static final String STATUS_AVAILABLE = "available";
    public static final String STATUS_COOLING_DOWN = "cooling_down";

    public record AskAiModelOptionDto(
            String key,
            String agent,
            String agentLabel,
            String modelId,
            String label,
            String description,
            boolean isDefault,
            String defaultEffort,
            List<String> efforts,
            String status,
            boolean available,
            String cooldownUntil,
            long cooldownRemainingSeconds,
            String cooldownReason) {
        public AskAiModelOptionDto {
            efforts = efforts == null ? List.of() : List.copyOf(efforts);
        }
    }

    public record AskAiModelGroupDto(
            String agent,
            String label,
            boolean isDefault,
            List<AskAiModelOptionDto> models) {
        public AskAiModelGroupDto {
            models = models == null ? List.of() : List.copyOf(models);
        }
    }

    public record AskAiModelCatalogDto(
            String provider,
            String defaultSelection,
            boolean healthy,
            boolean stale,
            String updatedAt,
            String statusMessage,
            List<AskAiModelGroupDto> groups) {
        public AskAiModelCatalogDto {
            groups = groups == null ? List.of() : List.copyOf(groups);
        }
    }

    public record AskAiExecutionMetaDto(
            String requestedModel,
            String usedAgent,
            String usedModel,
            String usedModelLabel,
            boolean fallbackTriggered,
            String fallbackReason,
            String fallbackNotice) {}
}
