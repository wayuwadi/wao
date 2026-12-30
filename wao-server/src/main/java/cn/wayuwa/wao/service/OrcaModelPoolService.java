package cn.wayuwa.wao.service;

import cn.wayuwa.wao.dto.AskAiModelDtos.AskAiExecutionMetaDto;
import cn.wayuwa.wao.dto.AskAiModelDtos.AskAiModelCatalogDto;
import cn.wayuwa.wao.dto.AskAiModelDtos.AskAiModelGroupDto;
import cn.wayuwa.wao.dto.AskAiModelDtos.AskAiModelOptionDto;
import cn.wayuwa.wao.service.OrcaCliProcess.AgentModelsRaw;
import cn.wayuwa.wao.service.OrcaCliProcess.CommandResult;
import cn.wayuwa.wao.service.OrcaCliProcess.DiscoveredModelRaw;
import cn.wayuwa.wao.service.OrcaCliProcess.InstalledAgent;
import cn.wayuwa.wao.service.OrcaCliProcess.LaunchResult;
import cn.wayuwa.wao.service.OrcaCliProcess.ReadResult;
import cn.wayuwa.wao.service.OrcaCliProcess.SendResult;
import cn.wayuwa.wao.service.OrcaCliProcess.WaitResult;
import java.io.IOException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.BooleanSupplier;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.core.env.Environment;
import org.springframework.stereotype.Service;
import org.springframework.util.StringUtils;

/**
 * Orca 多厂商动态模型池服务：
 * <ul>
 *   <li>通过 {@code orca agent installed --json} 与 {@code orca agent models --json} 动态发现模型（严禁写死模型列表）；</li>
 *   <li>TTL 缓存 + 手动刷新 + 刷新失败保留最近快照并标出健康/陈旧状态；</li>
 *   <li>按 {@code (agent, modelId)} 维护实时健康与冷却熔断表，故障/额度/登录异常时跨厂商自动切换重试；</li>
 *   <li>{@code ORCA_PAIRING_CODE} 仅通过子进程环境变量注入，绝不进入命令行、日志、异常或 API 响应。</li>
 * </ul>
 */
@Service
public class OrcaModelPoolService {
    public static final String AUTO_MODEL = "auto";
    public static final String PROVIDER_ORCA = "orca";
    public static final String PROVIDER_CODEX = "codex";
    public static final String PROVIDER_AUTO = "auto";
    private static final int MAX_FAILOVER_ATTEMPTS = 4;
    private static final int MAX_META_CACHE_SIZE = 2_048;
    private static final Logger log = LoggerFactory.getLogger(OrcaModelPoolService.class);

    public enum FailureKind {
        QUOTA_EXHAUSTED("quota_exhausted", "额度受限"),
        AUTH_REQUIRED("auth_required", "登录或鉴权异常"),
        TIMEOUT("timeout", "响应超时"),
        EXECUTION_ERROR("execution_error", "执行异常"),
        UNAVAILABLE("unavailable", "模型暂不可用");

        private final String code;
        private final String label;

        FailureKind(String code, String label) {
            this.code = code;
            this.label = label;
        }

        public String code() { return code; }
        public String label() { return label; }
    }

    public record DiscoveredModel(
            String key,
            String agent,
            String agentLabel,
            boolean agentDefault,
            String modelId,
            String label,
            String description,
            boolean isDefault,
            String defaultEffort,
            List<String> efforts) {}

    public record ExecutionResult(String text, AskAiExecutionMetaDto meta) {}

    record CooldownState(
            Instant cooldownUntil,
            FailureKind kind,
            String reason,
            int consecutiveFailures,
            Instant lastFailedAt) {}

    private record RawSnapshot(
            List<DiscoveredModel> models,
            Map<String, InstalledAgent> agents,
            Instant updatedAt,
            boolean healthy,
            boolean stale,
            String statusMessage) {}

    private final Environment environment;
    private final Clock clock;
    private final ConcurrentHashMap<String, CooldownState> cooldowns = new ConcurrentHashMap<>();
    private final Map<String, AskAiExecutionMetaDto> executionMetaByRunId = Collections.synchronizedMap(
            new LinkedHashMap<>(256, 0.75f, true) {
                @Override
                protected boolean removeEldestEntry(Map.Entry<String, AskAiExecutionMetaDto> eldest) {
                    return size() > MAX_META_CACHE_SIZE;
                }
            });

    private volatile RawSnapshot snapshot;
    private volatile Instant nextRefreshAt = Instant.EPOCH;

    @Autowired
    public OrcaModelPoolService(Environment environment) {
        this(environment, Clock.systemUTC());
    }

    OrcaModelPoolService(Environment environment, Clock clock) {
        this.environment = environment;
        this.clock = clock;
    }

    public String providerMode() {
        String raw = environment.getProperty("wao.ai.local-notes.provider", PROVIDER_AUTO);
        if (!StringUtils.hasText(raw)) return PROVIDER_AUTO;
        String normalized = raw.strip().toLowerCase(Locale.ROOT);
        return switch (normalized) {
            case PROVIDER_ORCA, PROVIDER_CODEX, PROVIDER_AUTO -> normalized;
            default -> PROVIDER_AUTO;
        };
    }

    public String executable() {
        String value = environment.getProperty("wao.ai.orca.executable", "orca");
        return StringUtils.hasText(value) ? value.strip() : "orca";
    }

    String pairingCode() {
        return environment.getProperty("wao.ai.orca.pairing-code", "");
    }

    String environmentSelector() {
        return environment.getProperty("wao.ai.orca.environment", "");
    }

    public String worktree() {
        return environment.getProperty("wao.ai.orca.worktree", "").strip();
    }

    public long timeoutSeconds() {
        long seconds = environment.getProperty("wao.ai.orca.timeout-seconds", Long.class, 180L);
        return Math.max(10L, Math.min(600L, seconds));
    }

    public long cacheTtlSeconds() {
        long seconds = environment.getProperty("wao.ai.orca.model-cache-ttl-seconds", Long.class, 300L);
        return Math.max(5L, Math.min(3600L, seconds));
    }

    public long cooldownSeconds() {
        long seconds = environment.getProperty("wao.ai.orca.cooldown-seconds", Long.class, 180L);
        return Math.max(15L, Math.min(3600L, seconds));
    }

    public long authCooldownSeconds() {
        long seconds = environment.getProperty("wao.ai.orca.auth-cooldown-seconds", Long.class, 300L);
        return Math.max(30L, Math.min(3600L, seconds));
    }

    /** 是否已显式配置 Orca 跨账户或工作区参数。 */
    public boolean hasExplicitOrcaConfig() {
        return StringUtils.hasText(pairingCode())
                || StringUtils.hasText(environmentSelector())
                || StringUtils.hasText(worktree())
                || StringUtils.hasText(environment.getProperty("wao.ai.orca.executable"));
    }

    /** 判断当前问答请求应走 Orca 模型池还是回滚到独立 Codex。 */
    public boolean shouldUseOrca() {
        String mode = providerMode();
        if (PROVIDER_CODEX.equals(mode)) return false;
        if (PROVIDER_ORCA.equals(mode)) return true;
        if (hasExplicitOrcaConfig()) return true;
        AskAiModelCatalogDto current = catalog();
        return hasAnyModel(current);
    }

    public static boolean hasAnyModel(AskAiModelCatalogDto catalog) {
        return catalog != null && catalog.groups() != null
                && catalog.groups().stream().anyMatch(g -> g.models() != null && !g.models().isEmpty());
    }

    /** 获取当前模型目录（带 TTL 缓存与实时冷却健康状态）。 */
    public AskAiModelCatalogDto catalog() {
        return toDto(loadSnapshot(false));
    }

    /** 忽略 TTL 立即手动刷新目录；失败时保留最近可用快照并明确标出 stale/healthy 状态。 */
    public AskAiModelCatalogDto refreshCatalog() {
        return toDto(loadSnapshot(true));
    }

    /** 查询某次运行记录的结构化执行与回退元信息。 */
    public AskAiExecutionMetaDto executionMeta(String runId) {
        if (!StringUtils.hasText(runId)) return null;
        return executionMetaByRunId.get(runId);
    }

    /** 记录执行元信息（同时供 Codex 回滚路径补充统一结构）。 */
    public void recordExecutionMeta(String runId, AskAiExecutionMetaDto meta) {
        if (!StringUtils.hasText(runId) || meta == null) return;
        executionMetaByRunId.put(runId, meta);
    }

    /** 解析并规范化请求模型标识（返回 "auto" 或 "<agent>:<modelId>" 或兼容裸 modelId）。 */
    public static String normalizeRequestedModel(String model, String agent) {
        String cleanModel = model == null ? "" : model.strip();
        String cleanAgent = agent == null ? "" : agent.strip().toLowerCase(Locale.ROOT);
        if (cleanModel.isEmpty() || AUTO_MODEL.equalsIgnoreCase(cleanModel)) {
            if (!cleanAgent.isEmpty() && OrcaCliProcess.isSafeIdentifier(cleanAgent)) {
                return cleanAgent + ":" + AUTO_MODEL;
            }
            return AUTO_MODEL;
        }
        int colon = cleanModel.indexOf(':');
        if (colon > 0) {
            String left = cleanModel.substring(0, colon).strip().toLowerCase(Locale.ROOT);
            String right = cleanModel.substring(colon + 1).strip();
            if (OrcaCliProcess.isSafeIdentifier(left)
                    && (AUTO_MODEL.equalsIgnoreCase(right) || OrcaCliProcess.isSafeIdentifier(right))) {
                return left + ":" + (AUTO_MODEL.equalsIgnoreCase(right) ? AUTO_MODEL : right);
            }
            return AUTO_MODEL;
        }
        if (!OrcaCliProcess.isSafeIdentifier(cleanModel)) {
            return AUTO_MODEL;
        }
        if (!cleanAgent.isEmpty() && OrcaCliProcess.isSafeIdentifier(cleanAgent)) {
            return cleanAgent + ":" + cleanModel;
        }
        return cleanModel;
    }

    /** 解析请求模型的可读标签（入队占位展示用）。 */
    public String previewModelLabel(String requestedSpec) {
        if (!StringUtils.hasText(requestedSpec) || AUTO_MODEL.equalsIgnoreCase(requestedSpec.strip())) {
            return "自动优选";
        }
        RawSnapshot snap = loadSnapshot(false);
        if (snap != null && snap.models() != null) {
            DiscoveredModel matched = matchModel(snap.models(), requestedSpec);
            if (matched != null) return matched.label();
        }
        int colon = requestedSpec.indexOf(':');
        return colon > 0 && colon + 1 < requestedSpec.length()
                ? requestedSpec.substring(colon + 1)
                : requestedSpec;
    }

    /** 通过 Orca 模型池执行问答，支持跨模型池自动故障切换与冷却熔断。 */
    public ExecutionResult executeWithFailover(
            String runId,
            String prompt,
            String requestedSpec,
            String requestedEffort,
            Duration timeout,
            BooleanSupplier cancelled) {
        if (!StringUtils.hasText(prompt)) {
            throw new IllegalStateException("提问内容不能为空");
        }
        String normalizedSpec = normalizeRequestedModel(requestedSpec, null);
        RawSnapshot snap = loadSnapshot(false);
        if (snap == null || snap.models() == null || snap.models().isEmpty()) {
            snap = loadSnapshot(true);
        }
        if (snap == null || snap.models() == null || snap.models().isEmpty()) {
            throw new IllegalStateException("Orca 模型池当前无可用模型，请检查本机 Orca 服务与账号登录后刷新模型目录重试");
        }

        CandidatePlan plan = buildCandidatePlan(snap.models(), normalizedSpec);
        List<DiscoveredModel> candidates = plan.candidates();
        if (candidates.isEmpty()) {
            throw new IllegalStateException("Orca 模型池当前无可用模型，请刷新模型目录后重试");
        }

        int maxAttempts = Math.min(candidates.size(), MAX_FAILOVER_ATTEMPTS);
        Duration effectiveBudget = timeout != null && !timeout.isZero() && !timeout.isNegative()
                ? timeout
                : Duration.ofSeconds(timeoutSeconds());
        long deadlineNanos = System.nanoTime() + effectiveBudget.toNanos();

        boolean fallbackTriggered = plan.initialFallbackTriggered();
        FailureKind firstFailureKind = plan.initialFallbackReason();
        List<String> attemptedLabels = new ArrayList<>();
        Set<String> failureReasons = new LinkedHashSet<>();

        for (int idx = 0; idx < maxAttempts; idx++) {
            if (cancelled != null && cancelled.getAsBoolean()) {
                throw new OrcaCliProcess.CancelledException();
            }
            long remainingNanos = deadlineNanos - System.nanoTime();
            if (remainingNanos <= Duration.ofSeconds(2).toNanos()) {
                failureReasons.add(FailureKind.TIMEOUT.label());
                break;
            }
            DiscoveredModel candidate = candidates.get(idx);
            int remainingAttempts = maxAttempts - idx;
            long perAttemptSeconds = remainingAttempts == 1
                    ? Math.max(5L, Duration.ofNanos(remainingNanos).toSeconds())
                    : Math.max(15L, Math.min(
                            timeoutSeconds(),
                            Math.max(Duration.ofNanos(remainingNanos).toSeconds() / remainingAttempts,
                                    Math.min(90L, Duration.ofNanos(remainingNanos).toSeconds()))));
            String effort = resolveEffort(candidate, requestedEffort);
            attemptedLabels.add(candidate.label());
            try {
                String answer = executeSingleModel(candidate, prompt, effort, Duration.ofSeconds(perAttemptSeconds), cancelled);
                clearCooldown(candidate.agent(), candidate.modelId());
                if (idx > 0) {
                    fallbackTriggered = true;
                }
                String reasonCode = fallbackTriggered && firstFailureKind != null
                        ? firstFailureKind.code()
                        : (fallbackTriggered ? (plan.initialFallbackReasonCode() != null ? plan.initialFallbackReasonCode() : FailureKind.UNAVAILABLE.code()) : null);
                String notice = fallbackTriggered
                        ? buildFallbackNotice(candidate.label(), plan.explicitRequest(), plan.initialFallbackReasonCode(), firstFailureKind)
                        : null;
                AskAiExecutionMetaDto meta = new AskAiExecutionMetaDto(
                        normalizedSpec,
                        candidate.agent(),
                        candidate.modelId(),
                        candidate.label(),
                        fallbackTriggered,
                        reasonCode,
                        notice);
                recordExecutionMeta(runId, meta);
                return new ExecutionResult(answer, meta);
            } catch (OrcaCliProcess.CancelledException cancelledEx) {
                throw cancelledEx;
            } catch (ModelInvocationException failed) {
                FailureKind kind = failed.kind();
                if (firstFailureKind == null) firstFailureKind = kind;
                failureReasons.add(kind.label());
                recordFailure(candidate.agent(), candidate.modelId(), kind, failed.safeDetail());
                log.warn("Orca 模型调用失败，准备切换下一候选模型：agent={} model={} kind={} attempt={}/{}",
                        candidate.agent(), candidate.modelId(), kind.code(), idx + 1, maxAttempts);
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
                throw new IllegalStateException("问答等待被中断，请稍后重试");
            } catch (Exception unexpected) {
                FailureKind kind = classifyFailure(unexpected.getMessage(), -1, false);
                if (firstFailureKind == null) firstFailureKind = kind;
                failureReasons.add(kind.label());
                recordFailure(candidate.agent(), candidate.modelId(), kind,
                        OrcaCliProcess.sanitizeUserFacingError(unexpected.getMessage(), pairingCode()));
                log.warn("Orca 模型调用异常，准备切换下一候选模型：agent={} model={} err={} attempt={}/{}",
                        candidate.agent(), candidate.modelId(), unexpected.getClass().getSimpleName(), idx + 1, maxAttempts);
            }
        }

        String tried = attemptedLabels.isEmpty() ? "全部候选模型" : String.join("、", attemptedLabels);
        String reasonSummary = failureReasons.isEmpty() ? "服务暂不可用" : String.join("/", failureReasons);
        throw new IllegalStateException(
                "已依次尝试 " + Math.max(1, attemptedLabels.size()) + " 个可用模型（" + tried
                        + "），均未能完成回答（" + reasonSummary + "）。请稍后重试，或在模型选择器中切换其他可用模型。");
    }

    /** 构造候选模型链：自动优选跨厂商交错排布；显式指定模型冷却或失败后优先跨厂商切换。 */
    CandidatePlan buildCandidatePlan(List<DiscoveredModel> allModels, String requestedSpec) {
        if (allModels == null || allModels.isEmpty()) {
            return new CandidatePlan(List.of(), false, false, null, null);
        }
        Instant now = clock.instant();
        List<DiscoveredModel> healthy = new ArrayList<>();
        List<DiscoveredModel> cooling = new ArrayList<>();
        for (DiscoveredModel model : allModels) {
            if (isCoolingDown(model.agent(), model.modelId(), now)) {
                cooling.add(model);
            } else {
                healthy.add(model);
            }
        }
        cooling.sort(Comparator.comparing(m -> cooldownUntil(m.agent(), m.modelId(), now)));

        boolean isAuto = !StringUtils.hasText(requestedSpec) || AUTO_MODEL.equalsIgnoreCase(requestedSpec);
        if (isAuto) {
            List<DiscoveredModel> ordered = new ArrayList<>(interleaveCrossPool(healthy, null));
            ordered.addAll(interleaveCrossPool(cooling, null));
            return new CandidatePlan(List.copyOf(ordered), false, false, null, null);
        }

        // 支持 "<agent>:auto" 选择指定厂商池
        if (requestedSpec.endsWith(":" + AUTO_MODEL)) {
            String targetAgent = requestedSpec.substring(0, requestedSpec.length() - (":" + AUTO_MODEL).length());
            List<DiscoveredModel> sameHealthy = healthy.stream().filter(m -> m.agent().equals(targetAgent)).toList();
            List<DiscoveredModel> otherHealthy = healthy.stream().filter(m -> !m.agent().equals(targetAgent)).toList();
            List<DiscoveredModel> ordered = new ArrayList<>();
            ordered.addAll(orderPoolModels(sameHealthy));
            ordered.addAll(interleaveCrossPool(otherHealthy, targetAgent));
            ordered.addAll(cooling);
            boolean skipped = sameHealthy.isEmpty() && !otherHealthy.isEmpty();
            return new CandidatePlan(List.copyOf(ordered), true, skipped,
                    skipped ? "cooling_down" : null, skipped ? FailureKind.UNAVAILABLE : null);
        }

        DiscoveredModel matched = matchModel(allModels, requestedSpec);
        if (matched == null) {
            List<DiscoveredModel> ordered = new ArrayList<>(interleaveCrossPool(healthy, null));
            ordered.addAll(interleaveCrossPool(cooling, null));
            return new CandidatePlan(List.copyOf(ordered), true, true, "unavailable", FailureKind.UNAVAILABLE);
        }

        boolean targetCooling = isCoolingDown(matched.agent(), matched.modelId(), now);
        List<DiscoveredModel> otherHealthy = healthy.stream()
                .filter(m -> !m.key().equals(matched.key()))
                .toList();
        List<DiscoveredModel> crossPoolFirst = interleaveCrossPool(otherHealthy, matched.agent());
        List<DiscoveredModel> otherCooling = cooling.stream()
                .filter(m -> !m.key().equals(matched.key()))
                .toList();

        List<DiscoveredModel> ordered = new ArrayList<>();
        if (!targetCooling) {
            ordered.add(matched);
            ordered.addAll(crossPoolFirst);
            ordered.addAll(otherCooling);
            return new CandidatePlan(List.copyOf(ordered), true, false, null, null);
        }
        // 目标模型正在冷却：优先跨池使用健康模型，仅当全池冷却时保留目标模型兜底
        ordered.addAll(crossPoolFirst);
        ordered.add(matched);
        ordered.addAll(otherCooling);
        boolean switchedImmediately = !crossPoolFirst.isEmpty();
        CooldownState state = activeCooldown(matched.agent(), matched.modelId(), now);
        return new CandidatePlan(
                List.copyOf(ordered),
                true,
                switchedImmediately,
                switchedImmediately ? "cooling_down" : null,
                switchedImmediately ? (state != null ? state.kind() : FailureKind.UNAVAILABLE) : null);
    }

    /** 跨厂商交错排序：先各池默认模型，再按轮次交错各池其余模型，避免单点故障。 */
    private static List<DiscoveredModel> interleaveCrossPool(List<DiscoveredModel> models, String deprioritizeAgent) {
        if (models.isEmpty()) return List.of();
        Map<String, List<DiscoveredModel>> byAgent = new LinkedHashMap<>();
        for (DiscoveredModel m : models) {
            byAgent.computeIfAbsent(m.agent(), k -> new ArrayList<>()).add(m);
        }
        List<String> agentOrder = new ArrayList<>(byAgent.keySet());
        agentOrder.sort((a, b) -> {
            if (deprioritizeAgent != null) {
                boolean aDep = a.equals(deprioritizeAgent);
                boolean bDep = b.equals(deprioritizeAgent);
                if (aDep != bDep) return aDep ? 1 : -1;
            }
            // 自动优选优先排布非单一 Codex 池（如 antigravity 优先，随后 codex，再其他池），跨池交错。
            int rankA = poolPriorityRank(a);
            int rankB = poolPriorityRank(b);
            if (rankA != rankB) return Integer.compare(rankA, rankB);
            return a.compareTo(b);
        });
        Map<String, List<DiscoveredModel>> orderedQueues = new LinkedHashMap<>();
        for (String agent : agentOrder) {
            orderedQueues.put(agent, new ArrayList<>(orderPoolModels(byAgent.get(agent))));
        }
        List<DiscoveredModel> result = new ArrayList<>(models.size());
        boolean progressed = true;
        while (progressed) {
            progressed = false;
            for (List<DiscoveredModel> queue : orderedQueues.values()) {
                if (!queue.isEmpty()) {
                    result.add(queue.remove(0));
                    progressed = true;
                }
            }
        }
        return result;
    }

    private static int poolPriorityRank(String agent) {
        if ("antigravity".equalsIgnoreCase(agent)) return 0;
        if ("codex".equalsIgnoreCase(agent)) return 1;
        return 2;
    }

    private static List<DiscoveredModel> orderPoolModels(List<DiscoveredModel> list) {
        List<DiscoveredModel> sorted = new ArrayList<>(list);
        sorted.sort((a, b) -> Boolean.compare(b.isDefault(), a.isDefault()));
        return sorted;
    }

    private static DiscoveredModel matchModel(List<DiscoveredModel> models, String requestedSpec) {
        for (DiscoveredModel m : models) {
            if (m.key().equalsIgnoreCase(requestedSpec)) return m;
        }
        for (DiscoveredModel m : models) {
            if (m.modelId().equalsIgnoreCase(requestedSpec)) return m;
        }
        return null;
    }

    private static String resolveEffort(DiscoveredModel candidate, String requestedEffort) {
        if (candidate.efforts() == null || candidate.efforts().isEmpty()) {
            return null;
        }
        if (StringUtils.hasText(requestedEffort) && candidate.efforts().contains(requestedEffort.strip())) {
            return requestedEffort.strip();
        }
        if (StringUtils.hasText(candidate.defaultEffort()) && candidate.efforts().contains(candidate.defaultEffort())) {
            return candidate.defaultEffort();
        }
        if (candidate.efforts().contains("medium")) return "medium";
        return candidate.efforts().get(0);
    }

    private static String buildFallbackNotice(
            String usedLabel,
            boolean explicitRequest,
            String initialReasonCode,
            FailureKind failureKind) {
        String subject = explicitRequest ? "原模型" : "首选模型";
        String reasonText;
        if ("cooling_down".equals(initialReasonCode)) {
            reasonText = failureKind != null && failureKind != FailureKind.UNAVAILABLE
                    ? subject + failureKind.label() + "冷却中"
                    : subject + "暂不可用（冷却中）";
        } else if ("unavailable".equals(initialReasonCode)) {
            reasonText = subject + "不在当前目录中";
        } else if (failureKind != null) {
            reasonText = switch (failureKind) {
                case QUOTA_EXHAUSTED -> subject + "额度受限";
                case AUTH_REQUIRED -> subject + "登录状态异常";
                case TIMEOUT -> subject + "响应超时";
                case EXECUTION_ERROR, UNAVAILABLE -> subject + "暂不可用";
            };
        } else {
            reasonText = subject + "暂不可用";
        }
        return "已自动切换至 " + usedLabel + "（" + reasonText + "）";
    }

    /** 刷新或读取 TTL 缓存内的模型目录快照。 */
    private synchronized RawSnapshot loadSnapshot(boolean forceRefresh) {
        Instant now = clock.instant();
        if (!forceRefresh && snapshot != null && now.isBefore(nextRefreshAt)) {
            return snapshot;
        }
        try {
            List<InstalledAgent> agents = fetchInstalledAgents();
            List<AgentModelsRaw> rawGroups = fetchModelsCatalog();
            RawSnapshot fresh = mergeCatalog(agents, rawGroups, now);
            if (fresh.models().isEmpty()) {
                throw new IOException("Orca 未返回任何可用模型");
            }
            snapshot = fresh;
            nextRefreshAt = now.plusSeconds(cacheTtlSeconds());
            return fresh;
        } catch (Exception ex) {
            if (ex instanceof InterruptedException) Thread.currentThread().interrupt();
            String safeReason = OrcaCliProcess.sanitizeUserFacingError(ex.getMessage(), pairingCode());
            log.warn("刷新 Orca 模型目录失败（将保留最近快照降级）：{}", safeReason.isEmpty() ? ex.getClass().getSimpleName() : safeReason);
            nextRefreshAt = now.plusSeconds(Math.min(30L, cacheTtlSeconds()));
            if (snapshot != null && !snapshot.models().isEmpty()) {
                snapshot = new RawSnapshot(
                        snapshot.models(),
                        snapshot.agents(),
                        snapshot.updatedAt(),
                        false,
                        true,
                        "Orca 模型目录暂时无法刷新，当前展示最近可用快照（" + (safeReason.isEmpty() ? "服务暂不可达" : safeReason) + "）");
                return snapshot;
            }
            RawSnapshot empty = new RawSnapshot(
                    List.of(),
                    Map.of(),
                    null,
                    false,
                    true,
                    "无法连接 Orca 模型池（" + (safeReason.isEmpty() ? "请检查 Orca 服务与配对配置" : safeReason) + "）");
            snapshot = empty;
            return empty;
        }
    }

    static RawSnapshot mergeCatalog(List<InstalledAgent> agents, List<AgentModelsRaw> rawGroups, Instant now) {
        Map<String, InstalledAgent> agentMap = new LinkedHashMap<>();
        if (agents != null) {
            for (InstalledAgent agent : agents) {
                agentMap.put(agent.id(), agent);
            }
        }
        List<DiscoveredModel> models = new ArrayList<>();
        Set<String> seenKeys = new LinkedHashSet<>();
        if (rawGroups != null) {
            for (AgentModelsRaw group : rawGroups) {
                if (!agentMap.isEmpty() && !agentMap.containsKey(group.agent())) {
                    // 仅展示 Orca 已安装并启用的 agent 模型；若 installed 为空则宽松保留
                    continue;
                }
                InstalledAgent meta = agentMap.get(group.agent());
                String agentLabel = meta != null ? meta.name() : capitalizeAgent(group.agent());
                boolean agentDefault = meta != null && meta.isDefault();
                for (DiscoveredModelRaw raw : group.models()) {
                    String key = group.agent() + ":" + raw.id();
                    if (!seenKeys.add(key)) continue;
                    models.add(new DiscoveredModel(
                            key,
                            group.agent(),
                            agentLabel,
                            agentDefault,
                            raw.id(),
                            raw.label(),
                            raw.description(),
                            raw.isDefault(),
                            raw.defaultEffort(),
                            raw.efforts()));
                }
            }
        }
        long vendorCount = models.stream().map(DiscoveredModel::agent).distinct().count();
        String message = models.isEmpty()
                ? "Orca 模型池暂无可用模型"
                : "已连接 Orca 模型池（" + vendorCount + " 个厂商 · " + models.size() + " 个模型）";
        return new RawSnapshot(List.copyOf(models), Map.copyOf(agentMap), now, !models.isEmpty(), false, message);
    }

    private AskAiModelCatalogDto toDto(RawSnapshot snap) {
        Instant now = clock.instant();
        Map<String, List<AskAiModelOptionDto>> grouped = new LinkedHashMap<>();
        Map<String, String> labels = new LinkedHashMap<>();
        Map<String, Boolean> defaults = new LinkedHashMap<>();
        if (snap != null && snap.models() != null) {
            for (DiscoveredModel model : snap.models()) {
                CooldownState cd = activeCooldown(model.agent(), model.modelId(), now);
                boolean cooling = cd != null;
                long remaining = cooling ? Math.max(1L, Duration.between(now, cd.cooldownUntil()).toSeconds()) : 0L;
                AskAiModelOptionDto option = new AskAiModelOptionDto(
                        model.key(),
                        model.agent(),
                        model.agentLabel(),
                        model.modelId(),
                        model.label(),
                        model.description(),
                        model.isDefault(),
                        model.defaultEffort(),
                        model.efforts(),
                        cooling ? cn.wayuwa.wao.dto.AskAiModelDtos.STATUS_COOLING_DOWN
                                : cn.wayuwa.wao.dto.AskAiModelDtos.STATUS_AVAILABLE,
                        !cooling,
                        cooling ? cd.cooldownUntil().toString() : null,
                        remaining,
                        cooling ? cd.reason() : null);
                grouped.computeIfAbsent(model.agent(), k -> new ArrayList<>()).add(option);
                labels.putIfAbsent(model.agent(), model.agentLabel());
                defaults.putIfAbsent(model.agent(), model.agentDefault());
            }
        }
        List<String> agentOrder = new ArrayList<>(grouped.keySet());
        agentOrder.sort((a, b) -> {
            int rankA = poolPriorityRank(a);
            int rankB = poolPriorityRank(b);
            return rankA != rankB ? Integer.compare(rankA, rankB) : a.compareTo(b);
        });
        List<AskAiModelGroupDto> groups = new ArrayList<>();
        for (String agent : agentOrder) {
            groups.add(new AskAiModelGroupDto(
                    agent,
                    labels.getOrDefault(agent, capitalizeAgent(agent)),
                    Boolean.TRUE.equals(defaults.get(agent)),
                    List.copyOf(grouped.get(agent))));
        }
        return new AskAiModelCatalogDto(
                PROVIDER_CODEX.equals(providerMode()) ? PROVIDER_CODEX : PROVIDER_ORCA,
                AUTO_MODEL,
                snap != null && snap.healthy(),
                snap == null || snap.stale(),
                snap != null && snap.updatedAt() != null ? snap.updatedAt().toString() : null,
                snap != null ? snap.statusMessage() : "Orca 模型池尚未初始化",
                List.copyOf(groups));
    }

    /** 记录模型失败并写入短周期冷却熔断。 */
    public void recordFailure(String agent, String modelId, FailureKind kind, String safeDetail) {
        String key = cooldownKey(agent, modelId);
        Instant now = clock.instant();
        cooldowns.compute(key, (k, prev) -> {
            int consecutive = (prev != null && prev.lastFailedAt().plusSeconds(900).isAfter(now))
                    ? prev.consecutiveFailures() + 1
                    : 1;
            long baseSeconds = switch (kind) {
                case AUTH_REQUIRED -> authCooldownSeconds();
                case QUOTA_EXHAUSTED -> cooldownSeconds();
                case TIMEOUT -> Math.min(cooldownSeconds(), 90L);
                case EXECUTION_ERROR, UNAVAILABLE -> Math.min(cooldownSeconds(), 120L);
            };
            long multiplier = consecutive <= 1 ? 1L : (consecutive == 2 ? 2L : 4L);
            long durationSec = Math.min(900L, baseSeconds * multiplier);
            String reason = kind.label() + "，冷却中";
            return new CooldownState(now.plusSeconds(durationSec), kind, reason, consecutive, now);
        });
    }

    public void clearCooldown(String agent, String modelId) {
        cooldowns.remove(cooldownKey(agent, modelId));
    }

    boolean isCoolingDown(String agent, String modelId, Instant now) {
        return activeCooldown(agent, modelId, now) != null;
    }

    CooldownState activeCooldown(String agent, String modelId, Instant now) {
        String key = cooldownKey(agent, modelId);
        CooldownState state = cooldowns.get(key);
        if (state == null) return null;
        if (!state.cooldownUntil().isAfter(now)) {
            cooldowns.remove(key, state);
            return null;
        }
        return state;
    }

    private Instant cooldownUntil(String agent, String modelId, Instant now) {
        CooldownState state = activeCooldown(agent, modelId, now);
        return state != null ? state.cooldownUntil() : now;
    }

    static FailureKind classifyFailure(String detail, int exitCode, boolean timedOut) {
        if (timedOut || exitCode == 2) return FailureKind.TIMEOUT;
        String lower = detail == null ? "" : detail.toLowerCase(Locale.ROOT);
        if (lower.contains("usage limit") || lower.contains("quota") || lower.contains("rate limit")
                || lower.contains("rate_limit") || lower.contains("429") || lower.contains("insufficient_quota")
                || lower.contains("too many requests") || lower.contains("额度") || lower.contains("限额")
                || lower.contains("频率受限")) {
            return FailureKind.QUOTA_EXHAUSTED;
        }
        if (lower.contains("unauthorized") || lower.contains("401") || lower.contains("403")
                || lower.contains("not logged in") || lower.contains("login required")
                || lower.contains("auth") || lower.contains("token expired")
                || lower.contains("未登录") || lower.contains("鉴权") || lower.contains("登录已失效")) {
            return FailureKind.AUTH_REQUIRED;
        }
        if (lower.contains("timed_out") || lower.contains("timeout") || lower.contains("超时")) {
            return FailureKind.TIMEOUT;
        }
        if (lower.contains("model not found") || lower.contains("unavailable") || lower.contains("不可用")) {
            return FailureKind.UNAVAILABLE;
        }
        return FailureKind.EXECUTION_ERROR;
    }

    protected List<InstalledAgent> fetchInstalledAgents() throws Exception {
        List<String> args = new ArrayList<>(List.of("agent", "installed"));
        if (StringUtils.hasText(worktree())) {
            args.add("--worktree");
            args.add(worktree());
        }
        args.add("--json");
        CommandResult result = runOrca(args, Duration.ofSeconds(15), () -> false);
        if (result.timedOut()) throw new IOException("查询 Orca 已安装 Agent 超时");
        if (result.exitCode() != 0) {
            throw new IOException(firstNonBlank(result.stderr(), result.stdout(), "查询 Orca 已安装 Agent 失败"));
        }
        return OrcaCliProcess.parseInstalledAgents(result.stdout());
    }

    protected List<AgentModelsRaw> fetchModelsCatalog() throws Exception {
        List<String> args = new ArrayList<>(List.of("agent", "models"));
        if (StringUtils.hasText(worktree())) {
            args.add("--worktree");
            args.add(worktree());
        }
        args.add("--json");
        CommandResult result = runOrca(args, Duration.ofSeconds(30), () -> false);
        if (result.timedOut()) throw new IOException("查询 Orca 模型目录超时");
        if (result.exitCode() != 0) {
            throw new IOException(firstNonBlank(result.stderr(), result.stdout(), "查询 Orca 模型目录失败"));
        }
        return OrcaCliProcess.parseModelsCatalog(result.stdout());
    }

    /** 通过 Orca 原生无侵入聊天会话执行单次隔离问答：launch → send → wait → read。 */
    protected String executeSingleModel(
            DiscoveredModel model,
            String prompt,
            String effort,
            Duration timeout,
            BooleanSupplier cancelled) throws Exception {
        long deadline = System.nanoTime() + timeout.toNanos();

        // 1. launch isolated chat session
        List<String> launchArgs = new ArrayList<>(List.of(
                "agent", "launch", "--surface", "chat",
                "--agent", model.agent(),
                "--model", model.modelId()));
        if (StringUtils.hasText(effort)) {
            launchArgs.add("--effort");
            launchArgs.add(effort);
        }
        if (StringUtils.hasText(worktree())) {
            launchArgs.add("--worktree");
            launchArgs.add(worktree());
        }
        launchArgs.add("--json");

        CommandResult launchCmd = runOrca(launchArgs, remainingOrMin(deadline, 20), cancelled);
        if (launchCmd.timedOut()) {
            throw new ModelInvocationException(FailureKind.TIMEOUT, "启动 Orca 会话超时");
        }
        if (launchCmd.exitCode() != 0) {
            String err = OrcaCliProcess.sanitizeUserFacingError(
                    firstNonBlank(launchCmd.stderr(), launchCmd.stdout(), "启动 Orca 会话失败"), pairingCode());
            throw new ModelInvocationException(classifyFailure(err, launchCmd.exitCode(), false), err);
        }
        LaunchResult launched = OrcaCliProcess.parseLaunchResult(launchCmd.stdout());
        if (launched.errorDetail() != null || !StringUtils.hasText(launched.sessionHandle())) {
            String err = OrcaCliProcess.sanitizeUserFacingError(launched.errorDetail(), pairingCode());
            throw new ModelInvocationException(classifyFailure(err, launchCmd.exitCode(), false), err);
        }

        // 2. send prompt
        List<String> sendArgs = List.of("agent", "send", launched.sessionHandle(), prompt, "--json");
        CommandResult sendCmd = runOrca(sendArgs, remainingOrMin(deadline, 20), cancelled);
        if (sendCmd.timedOut()) {
            throw new ModelInvocationException(FailureKind.TIMEOUT, "发送提问到 Orca 会话超时");
        }
        if (sendCmd.exitCode() != 0) {
            String err = OrcaCliProcess.sanitizeUserFacingError(
                    firstNonBlank(sendCmd.stderr(), sendCmd.stdout(), "发送提问到 Orca 会话失败"), pairingCode());
            throw new ModelInvocationException(classifyFailure(err, sendCmd.exitCode(), false), err);
        }
        SendResult sent = OrcaCliProcess.parseSendResult(sendCmd.stdout());
        if (sent.errorDetail() != null || !StringUtils.hasText(sent.requestId())) {
            String err = OrcaCliProcess.sanitizeUserFacingError(sent.errorDetail(), pairingCode());
            throw new ModelInvocationException(classifyFailure(err, sendCmd.exitCode(), false), err);
        }

        // 3. wait for turn completion
        Duration waitBudget = remainingOrMin(deadline, 10);
        long waitSeconds = Math.max(5L, Math.min(600L, waitBudget.toSeconds()));
        List<String> waitArgs = List.of("agent", "wait", sent.requestId(), "--timeout", String.valueOf(waitSeconds), "--json");
        CommandResult waitCmd = runOrca(waitArgs, Duration.ofSeconds(waitSeconds + 10L), cancelled);
        WaitResult waited = OrcaCliProcess.parseWaitResult(waitCmd.stdout(), waitCmd.exitCode(), waitCmd.timedOut());
        if (waited.timedOut()) {
            throw new ModelInvocationException(FailureKind.TIMEOUT, "模型等待回答超时");
        }
        if (!waited.succeeded()) {
            String rawErr = firstNonBlank(waited.errorDetail(), waitCmd.stderr(), waitCmd.stdout(), "模型回答执行失败");
            String err = OrcaCliProcess.sanitizeUserFacingError(rawErr, pairingCode());
            throw new ModelInvocationException(classifyFailure(err, waitCmd.exitCode(), false), err);
        }

        // 4. read final assistant reply
        List<String> readArgs = List.of("agent", "read", launched.sessionHandle(), "--limit", "20", "--json");
        CommandResult readCmd = runOrca(readArgs, Duration.ofSeconds(15), cancelled);
        if (readCmd.timedOut()) {
            throw new ModelInvocationException(FailureKind.TIMEOUT, "读取模型回复超时");
        }
        if (readCmd.exitCode() != 0) {
            String err = OrcaCliProcess.sanitizeUserFacingError(
                    firstNonBlank(readCmd.stderr(), readCmd.stdout(), "读取模型回复失败"), pairingCode());
            throw new ModelInvocationException(classifyFailure(err, readCmd.exitCode(), false), err);
        }
        ReadResult read = OrcaCliProcess.parseReadAssistantReply(readCmd.stdout());
        if (!StringUtils.hasText(read.replyText())) {
            String err = OrcaCliProcess.sanitizeUserFacingError(
                    firstNonBlank(read.errorDetail(), "模型未返回有效回答内容"), pairingCode());
            throw new ModelInvocationException(classifyFailure(err, readCmd.exitCode(), false), err);
        }
        String text = read.replyText().strip();
        if (text.length() > 30_000) {
            text = text.substring(0, 30_000);
        }
        return text;
    }

    protected CommandResult runOrca(List<String> args, Duration timeout, BooleanSupplier cancelled) throws Exception {
        return OrcaCliProcess.execute(executable(), args, pairingCode(), environmentSelector(), timeout, cancelled);
    }

    private static Duration remainingOrMin(long deadlineNanos, long minSeconds) {
        long rem = Duration.ofNanos(deadlineNanos - System.nanoTime()).toSeconds();
        return Duration.ofSeconds(Math.max(minSeconds, Math.min(600L, rem)));
    }

    private static String cooldownKey(String agent, String modelId) {
        return (agent == null ? "" : agent.strip().toLowerCase(Locale.ROOT))
                + ":" + (modelId == null ? "" : modelId.strip());
    }

    private static String capitalizeAgent(String agent) {
        if (!StringUtils.hasText(agent)) return "AI";
        return Character.toUpperCase(agent.charAt(0)) + agent.substring(1);
    }

    private static String firstNonBlank(String... values) {
        for (String value : values) {
            if (value != null && !value.isBlank()) return value.strip();
        }
        return "";
    }

    record CandidatePlan(
            List<DiscoveredModel> candidates,
            boolean explicitRequest,
            boolean initialFallbackTriggered,
            String initialFallbackReasonCode,
            FailureKind initialFallbackReason) {}

    static final class ModelInvocationException extends Exception {
        private final FailureKind kind;
        private final String safeDetail;

        ModelInvocationException(FailureKind kind, String safeDetail) {
            super(safeDetail);
            this.kind = kind == null ? FailureKind.EXECUTION_ERROR : kind;
            this.safeDetail = safeDetail == null ? "" : safeDetail;
        }

        FailureKind kind() { return kind; }
        String safeDetail() { return safeDetail; }
    }
}
