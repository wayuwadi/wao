package cn.wayuwa.wao.dto;

import java.time.LocalDateTime;
import java.util.List;

/** WAO「自进化（Auto-Evolve）」跨端契约（兼容 auto-evolve-v1 / v2 / auto-evolve-v2-concurrency）请求与响应 DTO。 */
public final class AutoEvolveDtos {
    private AutoEvolveDtos() {}

    public record QuotaHintDto(
            Integer agyWeeklyRemainPct,
            Integer agyFiveHourRemainPct,
            Integer codexRemainPct,
            Long agyWeeklyResetAt,
            Long agyFiveHourResetAt,
            Long codexResetAt,
            Integer recommendedMinQuotaPct,
            String recommendReason) {
        public QuotaHintDto(
                Integer agyWeeklyRemainPct,
                Integer agyFiveHourRemainPct,
                Integer codexRemainPct) {
            this(agyWeeklyRemainPct, agyFiveHourRemainPct, codexRemainPct, null, null, null, null, null);
        }
    }

    public record DeliveredPrDto(
            int number,
            String title,
            String url,
            String sha) {}

    public record AutoEvolveEventDto(
            String at,
            String stage,
            String summary) {}

    public record AutoEvolveLaneStateDto(
            String lane,
            String label,
            List<String> exclusivePaths,
            String status,
            String currentTask,
            int mergedPrCount,
            String updatedAt) {}

    public record AutoEvolveLaneStatePatchDto(
            String lane,
            String status,
            String currentTask,
            Integer mergedPrCount) {}

    public record AutoEvolveRunDto(
            String id,
            String ownerMemberId,
            String status,
            String scope,
            String focusPrompt,
            boolean autoDecide,
            LocalDateTime stopAt,
            int maxRounds,
            int currentRound,
            int minQuotaPct,
            String dispatchId,
            String stopReason,
            List<DeliveredPrDto> deliveredPrs,
            List<AutoEvolveEventDto> events,
            String summaryMarkdown,
            LocalDateTime startedAt,
            LocalDateTime endedAt,
            LocalDateTime updatedAt,
            boolean orcaOnline,
            String notice,
            int maxConcurrency,
            String laneMode,
            List<String> lanes,
            List<AutoEvolveLaneStateDto> laneStates) {
        public AutoEvolveRunDto(
                String id,
                String ownerMemberId,
                String status,
                String scope,
                String focusPrompt,
                boolean autoDecide,
                LocalDateTime stopAt,
                int maxRounds,
                int currentRound,
                int minQuotaPct,
                String dispatchId,
                String stopReason,
                List<DeliveredPrDto> deliveredPrs,
                List<AutoEvolveEventDto> events,
                String summaryMarkdown,
                LocalDateTime startedAt,
                LocalDateTime endedAt,
                LocalDateTime updatedAt,
                boolean orcaOnline,
                String notice) {
            this(
                    id,
                    ownerMemberId,
                    status,
                    scope,
                    focusPrompt,
                    autoDecide,
                    stopAt,
                    maxRounds,
                    currentRound,
                    minQuotaPct,
                    dispatchId,
                    stopReason,
                    deliveredPrs,
                    events,
                    summaryMarkdown,
                    startedAt,
                    endedAt,
                    updatedAt,
                    orcaOnline,
                    notice,
                    2,
                    "auto",
                    List.of(),
                    List.of());
        }
    }

    public record AutoEvolveCurrentResponse(
            AutoEvolveRunDto active,
            List<AutoEvolveRunDto> recent,
            QuotaHintDto quotaHint,
            boolean orcaOnline) {}

    public record StartAutoEvolveRequest(
            Integer durationMinutes,
            String stopAt,
            Integer maxRounds,
            Integer minQuotaPct,
            String scope,
            String focusPrompt,
            Boolean autoDecide,
            Integer maxConcurrency,
            String laneMode,
            List<String> lanes) {
        public StartAutoEvolveRequest(
                Integer durationMinutes,
                String stopAt,
                Integer maxRounds,
                Integer minQuotaPct,
                String scope,
                String focusPrompt,
                Boolean autoDecide) {
            this(durationMinutes, stopAt, maxRounds, minQuotaPct, scope, focusPrompt, autoDecide, null, null, null);
        }
    }

    public record AutoEvolveHeartbeatRequest(
            Integer currentRound,
            String stage,
            String summary,
            List<DeliveredPrDto> deliveredPrs,
            String summaryMarkdown,
            Boolean completed,
            String failedReason,
            List<AutoEvolveLaneStatePatchDto> laneStates) {
        public AutoEvolveHeartbeatRequest(
                Integer currentRound,
                String stage,
                String summary,
                List<DeliveredPrDto> deliveredPrs,
                String summaryMarkdown,
                Boolean completed,
                String failedReason) {
            this(currentRound, stage, summary, deliveredPrs, summaryMarkdown, completed, failedReason, null);
        }
    }

    public record AutoEvolveHeartbeatResponse(
            boolean shouldContinue,
            String stopReason,
            AutoEvolveRunDto run) {}
}
