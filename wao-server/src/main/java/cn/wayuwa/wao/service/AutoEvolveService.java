package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ConflictException;
import cn.wayuwa.wao.common.ForbiddenException;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.dto.AgyQuotaAccountDto;
import cn.wayuwa.wao.dto.AgyQuotaBucketDto;
import cn.wayuwa.wao.dto.AgyQuotaGroupDto;
import cn.wayuwa.wao.dto.AutoEvolveDtos.AutoEvolveCurrentResponse;
import cn.wayuwa.wao.dto.AutoEvolveDtos.AutoEvolveEventDto;
import cn.wayuwa.wao.dto.AutoEvolveDtos.AutoEvolveHeartbeatRequest;
import cn.wayuwa.wao.dto.AutoEvolveDtos.AutoEvolveHeartbeatResponse;
import cn.wayuwa.wao.dto.AutoEvolveDtos.AutoEvolveLaneStateDto;
import cn.wayuwa.wao.dto.AutoEvolveDtos.AutoEvolveLaneStatePatchDto;
import cn.wayuwa.wao.dto.AutoEvolveDtos.AutoEvolveRunDto;
import cn.wayuwa.wao.dto.AutoEvolveDtos.DeliveredPrDto;
import cn.wayuwa.wao.dto.AutoEvolveDtos.QuotaHintDto;
import cn.wayuwa.wao.dto.AutoEvolveDtos.StartAutoEvolveRequest;
import cn.wayuwa.wao.dto.CodexQuotaAccountDto;
import cn.wayuwa.wao.dto.CodexQuotaLimitDto;
import cn.wayuwa.wao.dto.CodexQuotaWindowDto;
import cn.wayuwa.wao.mapper.AutoEvolveSessionMapper;
import cn.wayuwa.wao.mapper.AutoEvolveSessionMapper.SessionRow;
import cn.wayuwa.wao.service.MemberOrcaRelayService.AutoEvolveDispatchResult;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

/**
 * WAO「自进化（Auto-Evolve）」编排会话服务（auto-evolve-v1）。
 *
 * <p>严格按 {@code owner_member_id} 私密隔离、单活防重入，100% 复用既有
 * {@link MemberOrcaRelayService} + {@link AgyQuotaService} + {@link CodexQuotaService} + SSE 通道，
 * 0 新守护进程、0 新令牌体系。
 */
@Service
public class AutoEvolveService {
    private static final Logger log = LoggerFactory.getLogger(AutoEvolveService.class);

    public static final String STATUS_RUNNING = "RUNNING";
    public static final String STATUS_STOPPING = "STOPPING";
    public static final String STATUS_STOPPED = "STOPPED";
    public static final String STATUS_COMPLETED = "COMPLETED";
    public static final String STATUS_FAILED = "FAILED";

    public static final String LANE_STATUS_QUEUED = "QUEUED";
    public static final String LANE_STATUS_RUNNING = "RUNNING";
    public static final String LANE_STATUS_STOPPING = "STOPPING";
    public static final String LANE_STATUS_STOPPED = "STOPPED";
    public static final String LANE_STATUS_COMPLETED = "COMPLETED";
    public static final String LANE_STATUS_FAILED = "FAILED";

    public static final String LANE_MODE_AUTO = "auto";
    public static final String LANE_MODE_CUSTOM = "custom";
    public static final int DEFAULT_MAX_CONCURRENCY = 2;
    public static final Set<Integer> ALLOWED_CONCURRENCIES = Set.of(1, 2, 4, 6);
    public static final Set<String> ALLOWED_LANE_MODES = Set.of(LANE_MODE_AUTO, LANE_MODE_CUSTOM);
    public static final Set<String> ALLOWED_LANE_STATUSES = Set.of(
            LANE_STATUS_QUEUED,
            LANE_STATUS_RUNNING,
            LANE_STATUS_STOPPING,
            LANE_STATUS_STOPPED,
            LANE_STATUS_COMPLETED,
            LANE_STATUS_FAILED);
    private static final int MAX_LANE_TASK_CHARS = 200;
    private static final int ENVELOPE_VERSION = 2;

    public static final String LANE_WEB_UX = "web_ux";
    public static final String LANE_PERF_STABILITY = "perf_stability";
    public static final String LANE_IOS_NATIVE = "ios_native";
    public static final String LANE_MAC_DESKTOP = "mac_desktop";
    public static final String LANE_SERVER_SYNC = "server_sync";
    public static final String LANE_KNOWLEDGE_TOOLS = "knowledge_tools";

    private record LaneSpec(String id, String label, List<String> exclusivePaths) {}

    private record ResolvedLaneConfig(int maxConcurrency, String laneMode, List<String> lanes) {}

    private record EventsEnvelope(
            Integer v,
            Integer maxConcurrency,
            String laneMode,
            List<String> lanes,
            List<AutoEvolveLaneStateDto> laneStates,
            List<AutoEvolveEventDto> events) {}

    private static final Map<String, LaneSpec> LANE_SPECS = buildLaneSpecs();

    private static Map<String, LaneSpec> buildLaneSpecs() {
        Map<String, LaneSpec> map = new LinkedHashMap<>();
        map.put(
                LANE_WEB_UX,
                new LaneSpec(
                        LANE_WEB_UX,
                        "Web 体验与减噪",
                        List.of("wao-web/src/components/", "wao-web/src/views/（排除知识库/小记/待办）")));
        map.put(
                LANE_PERF_STABILITY,
                new LaneSpec(
                        LANE_PERF_STABILITY,
                        "性能与稳定性",
                        List.of("wao-web/src/composables/", "wao-web/src/utils/", "wao-web/src/__tests__/perf*")));
        map.put(
                LANE_IOS_NATIVE,
                new LaneSpec(LANE_IOS_NATIVE, "iOS 原生端", List.of("wao-ios/")));
        map.put(
                LANE_MAC_DESKTOP,
                new LaneSpec(LANE_MAC_DESKTOP, "Mac 桌面端", List.of("wao-client/")));
        map.put(
                LANE_SERVER_SYNC,
                new LaneSpec(LANE_SERVER_SYNC, "服务端与同步", List.of("wao-server/", "docs/api.md")));
        map.put(
                LANE_KNOWLEDGE_TOOLS,
                new LaneSpec(
                        LANE_KNOWLEDGE_TOOLS,
                        "知识库与效率工具",
                        List.of(
                                "wao-web/src/views/Knowledge*",
                                "wao-web/src/views/Notes*",
                                "wao-web/src/views/Todo*",
                                "wao-web/src/components/knowledge/",
                                "wao-web/src/components/notes/",
                                "wao-web/src/components/todo/")));
        return Collections.unmodifiableMap(map);
    }

    public static final String STOP_MANUAL = "MANUAL_STOP";
    public static final String STOP_DEADLINE = "DEADLINE_REACHED";
    public static final String STOP_MAX_ROUNDS = "MAX_ROUNDS_REACHED";
    public static final String STOP_QUOTA_FLOOR = "QUOTA_FLOOR_REACHED";
    public static final String STOP_ORCA_OFFLINE = "ORCA_OFFLINE";

    public static final Set<String> ALLOWED_SCOPES = Set.of("all", "pc", "ios", "polish");
    public static final int MAX_ROUNDS_HARD_LIMIT = 10;
    public static final int DEFAULT_MAX_ROUNDS = 5;
    public static final int DEFAULT_DURATION_MINUTES = 120;
    public static final int MIN_DURATION_MINUTES = 15;
    public static final int MAX_DURATION_MINUTES = 720;
    public static final int DEFAULT_MIN_QUOTA_PCT = 15;
    public static final int MAX_FOCUS_PROMPT_CHARS = 500;
    private static final int RECENT_LIMIT = 20;
    private static final int MAX_EVENTS = 80;
    private static final long RECOMMEND_WINDOW_SECONDS = 24L * 3600L;
    private static final int RECOMMEND_LOW_FLOOR_PCT = 10;
    private static final int RECOMMEND_HIGH_FLOOR_PCT = 20;
    private static final String RECOMMEND_REASON_RELEASE = "临近刷新且余量充裕，可放宽至 10% 充分释放额度";
    private static final String RECOMMEND_REASON_TIGHT = "当前周余量偏紧，建议保留 20% 白天保底";
    private static final String RECOMMEND_REASON_DEFAULT = "当前额度状态平稳，建议沿用默认 15% 保护底线";
    private static final ZoneId ZONE = ZoneId.of("Asia/Shanghai");
    private static final DateTimeFormatter TS_FMT = DateTimeFormatter.ISO_LOCAL_DATE_TIME;

    private static final TypeReference<List<DeliveredPrDto>> PRS_TYPE = new TypeReference<>() {};
    private static final TypeReference<List<AutoEvolveEventDto>> EVENTS_TYPE = new TypeReference<>() {};

    private final AutoEvolveSessionMapper mapper;
    private final MemberOrcaRelayService relayService;
    private final ObjectMapper json;
    @Autowired(required = false)
    private AgyQuotaService agyQuotaService;
    @Autowired(required = false)
    private CodexQuotaService codexQuotaService;
    @Autowired(required = false)
    private ApplicationEventPublisher events;

    public AutoEvolveService(
            AutoEvolveSessionMapper mapper,
            MemberOrcaRelayService relayService,
            ObjectMapper json) {
        this.mapper = mapper;
        this.relayService = relayService;
        this.json = json;
    }

    @Transactional(readOnly = true)
    public AutoEvolveCurrentResponse getCurrent(String actor) {
        requireActor(actor);
        boolean orcaOnline = relayService != null && relayService.hasOnlineNode(actor);
        QuotaHintDto quotaHint = readQuotaHint();
        SessionRow activeRow = mapper.findActiveByOwner(actor);
        List<SessionRow> recentRows = mapper.listRecentByOwner(actor, RECENT_LIMIT + 1);
        AutoEvolveRunDto active = activeRow == null ? null : toDto(activeRow, orcaOnline, null);
        List<AutoEvolveRunDto> recent = recentRows.stream()
                .filter(row -> activeRow == null || !row.id().equals(activeRow.id()))
                .limit(RECENT_LIMIT)
                .map(row -> toDto(row, orcaOnline, null))
                .toList();
        return new AutoEvolveCurrentResponse(active, recent, quotaHint, orcaOnline);
    }

    @Transactional(readOnly = true)
    public List<AutoEvolveRunDto> listRuns(String actor, Integer limit) {
        requireActor(actor);
        int safeLimit = limit == null ? RECENT_LIMIT : Math.max(1, Math.min(RECENT_LIMIT, limit));
        boolean orcaOnline = relayService != null && relayService.hasOnlineNode(actor);
        return mapper.listRecentByOwner(actor, safeLimit).stream()
                .map(row -> toDto(row, orcaOnline, null))
                .toList();
    }

    @Transactional
    public AutoEvolveRunDto startRun(String actor, StartAutoEvolveRequest req) {
        requireActor(actor);
        StartAutoEvolveRequest input = req == null
                ? new StartAutoEvolveRequest(null, null, null, null, null, null, null)
                : req;

        SessionRow existingActive = mapper.findActiveByOwner(actor);
        if (existingActive != null) {
            throw new ConflictException(
                    "AUTO_EVOLVE_ALREADY_RUNNING",
                    "当前已有进行中的自进化会话，请先等待完成或点击一键急停");
        }

        String scope = validateScope(input.scope());
        int maxRounds = validateMaxRounds(input.maxRounds());
        int minQuotaPct = validateMinQuotaPct(input.minQuotaPct());
        String focusPrompt = sanitizeFocusPrompt(input.focusPrompt());
        boolean autoDecide = input.autoDecide() == null || input.autoDecide();
        ResolvedLaneConfig laneConfig = resolveLaneConfig(input.maxConcurrency(), input.laneMode(), input.lanes());
        LocalDateTime now = LocalDateTime.now();
        LocalDateTime stopAt = resolveStopAt(input, now);

        String runId = UUID.randomUUID().toString();
        List<AutoEvolveLaneStateDto> initialLaneStates = buildInitialLaneStates(laneConfig.lanes(), now);
        String instruction = buildStartInstruction(
                runId,
                scope,
                focusPrompt,
                autoDecide,
                stopAt,
                maxRounds,
                minQuotaPct,
                laneConfig.maxConcurrency(),
                laneConfig.laneMode(),
                laneConfig.lanes());

        AutoEvolveDispatchResult dispatch = relayService == null
                ? AutoEvolveDispatchResult.offline("当前环境未启用 Orca 中继，任务已记录。")
                : relayService.dispatchAutoEvolve(
                        actor,
                        MemberOrcaRelayService.DISPATCH_KIND_AUTO_EVOLVE,
                        instruction,
                        "ae_start_" + runId.replace("-", "").substring(0, 24));

        List<AutoEvolveEventDto> eventList = new ArrayList<>();
        eventList.add(new AutoEvolveEventDto(
                TS_FMT.format(now),
                "STARTED",
                dispatch.dispatched()
                        ? "已通过既有 Orca 中继下发至个人域 WAO 协调 Bot"
                        : "会话已创建，但本机 Orca 桌面端离线，待本机上线后承接"));
        if (!dispatch.dispatched()) {
            eventList.add(new AutoEvolveEventDto(
                    TS_FMT.format(now),
                    STOP_ORCA_OFFLINE,
                    dispatch.notice()));
        }

        EventsEnvelope envelope = new EventsEnvelope(
                ENVELOPE_VERSION,
                laneConfig.maxConcurrency(),
                laneConfig.laneMode(),
                laneConfig.lanes(),
                initialLaneStates,
                eventList);

        mapper.insert(
                runId,
                actor,
                STATUS_RUNNING,
                scope,
                focusPrompt,
                autoDecide,
                stopAt,
                maxRounds,
                0,
                minQuotaPct,
                dispatch.dispatchId(),
                null,
                "[]",
                writeJson(envelope),
                null,
                now,
                null,
                now);

        SessionRow created = mapper.findById(runId);
        publishUpdated(created, 0);
        return toDto(created, dispatch.orcaOnline(), dispatch.notice());
    }

    @Transactional
    public AutoEvolveRunDto stopRun(String actor, String runId) {
        requireActor(actor);
        SessionRow row = requireOwnedRun(actor, runId);
        boolean orcaOnline = relayService != null && relayService.hasOnlineNode(actor);
        if (isTerminal(row.status())) {
            return toDto(row, orcaOnline, null);
        }

        LocalDateTime now = LocalDateTime.now();
        EventsEnvelope envelope = readEventsEnvelope(row.eventsJson());
        String stopInstruction = buildStopInstruction(row.id(), row.dispatchId(), envelope.lanes());
        AutoEvolveDispatchResult stopDispatch = relayService == null
                ? AutoEvolveDispatchResult.offline("本机 Orca 桌面端离线，已直接标记停止。")
                : relayService.dispatchAutoEvolve(
                        actor,
                        MemberOrcaRelayService.DISPATCH_KIND_AUTO_EVOLVE_STOP,
                        stopInstruction,
                        "ae_stop_" + row.id().replace("-", "").substring(0, 24));

        boolean immediateStopped = !stopDispatch.dispatched() || !StringUtils.hasText(row.dispatchId());
        String nextStatus = immediateStopped ? STATUS_STOPPED : STATUS_STOPPING;
        LocalDateTime endedAt = immediateStopped ? now : row.endedAt();

        List<DeliveredPrDto> prs = readPrs(row.deliveredPrsJson());
        List<AutoEvolveEventDto> eventList = new ArrayList<>(envelope.events());
        List<AutoEvolveLaneStateDto> nextLaneStates = transitionNonTerminalLanes(
                envelope.laneStates(),
                immediateStopped ? LANE_STATUS_STOPPED : LANE_STATUS_STOPPING,
                now);
        appendEvent(eventList, now, STOP_MANUAL,
                stopDispatch.dispatched()
                        ? "已触发一键急停，急停指令已通过既有 Orca 中继发出，正在安全收口"
                        : "已触发一键急停（本机 Orca 离线，已直接收敛为已停止）");

        String summary = StringUtils.hasText(row.summaryMarkdown())
                ? row.summaryMarkdown()
                : buildSummaryMarkdown(row, nextStatus, STOP_MANUAL, row.currentRound(), prs);

        EventsEnvelope updatedEnvelope = new EventsEnvelope(
                ENVELOPE_VERSION,
                envelope.maxConcurrency(),
                envelope.laneMode(),
                envelope.lanes(),
                nextLaneStates,
                eventList);

        mapper.updateState(
                row.id(),
                actor,
                nextStatus,
                row.currentRound(),
                null,
                STOP_MANUAL,
                writeJson(prs),
                writeJson(updatedEnvelope),
                summary,
                endedAt,
                now);

        SessionRow updated = mapper.findById(row.id());
        publishUpdated(updated, prs.size());
        return toDto(updated, stopDispatch.orcaOnline(), stopDispatch.notice());
    }

    @Transactional
    public AutoEvolveHeartbeatResponse heartbeat(String actor, String runId, AutoEvolveHeartbeatRequest req) {
        requireActor(actor);
        SessionRow row = requireOwnedRun(actor, runId);
        AutoEvolveHeartbeatRequest input = req == null
                ? new AutoEvolveHeartbeatRequest(null, null, null, null, null, null, null)
                : req;
        LocalDateTime now = LocalDateTime.now();
        boolean orcaOnline = relayService != null && relayService.hasOnlineNode(actor);

        int currentRound = row.currentRound();
        if (input.currentRound() != null && input.currentRound() >= 0) {
            currentRound = Math.max(currentRound, Math.min(input.currentRound(), row.maxRounds() + 1));
        }

        List<DeliveredPrDto> prs = mergeDeliveredPrs(readPrs(row.deliveredPrsJson()), input.deliveredPrs());
        EventsEnvelope envelope = readEventsEnvelope(row.eventsJson());
        List<AutoEvolveEventDto> eventList = new ArrayList<>(envelope.events());
        List<AutoEvolveLaneStateDto> laneStates = mergeLaneStates(
                envelope.lanes(),
                envelope.laneStates(),
                input.laneStates(),
                now);
        if (StringUtils.hasText(input.stage()) || StringUtils.hasText(input.summary())) {
            String stage = truncate(input.stage(), 48, "HEARTBEAT");
            String summary = truncate(input.summary(), 300, "第 " + currentRound + " 轮心跳上报");
            appendEvent(eventList, now, stage, summary);
        }

        String summaryMarkdown = StringUtils.hasText(input.summaryMarkdown())
                ? input.summaryMarkdown().trim()
                : row.summaryMarkdown();

        QuotaHintDto quotaHint = readQuotaHint();
        String nextStatus = row.status();
        String stopReason = row.stopReason();
        boolean shouldContinue = true;

        // 4 闸门自动刹车：status != RUNNING / deadline / maxRounds / minQuotaPct
        if (!STATUS_RUNNING.equals(row.status())) {
            shouldContinue = false;
            if (STATUS_STOPPING.equals(row.status())) {
                nextStatus = STATUS_STOPPED;
            }
            if (!StringUtils.hasText(stopReason)) {
                stopReason = STOP_MANUAL;
            }
            appendEvent(eventList, now, "BRAKE_STATUS", "检测到会话已停止（" + stopReason + "），收口完成");
        } else if (Boolean.TRUE.equals(input.completed())) {
            shouldContinue = false;
            nextStatus = STATUS_COMPLETED;
            appendEvent(eventList, now, "COMPLETED", "自进化按计划完成并收口");
        } else if (StringUtils.hasText(input.failedReason())) {
            shouldContinue = false;
            nextStatus = STATUS_FAILED;
            stopReason = truncate(input.failedReason(), 64, "EXECUTION_FAILED");
            appendEvent(eventList, now, "FAILED", "自进化因异常停止：" + stopReason);
        } else if (!now.isBefore(row.stopAt())) {
            shouldContinue = false;
            nextStatus = STATUS_COMPLETED;
            stopReason = STOP_DEADLINE;
            appendEvent(eventList, now, STOP_DEADLINE, "已到达设定截止时刻，自动刹车并生成收口战报");
        } else if (currentRound >= row.maxRounds()) {
            shouldContinue = false;
            nextStatus = STATUS_COMPLETED;
            stopReason = STOP_MAX_ROUNDS;
            appendEvent(eventList, now, STOP_MAX_ROUNDS, "已达到最大演进轮次（" + row.maxRounds() + " 轮），自动收口");
        } else if (isQuotaBelowFloor(quotaHint, row.minQuotaPct())) {
            shouldContinue = false;
            nextStatus = STATUS_STOPPED;
            stopReason = STOP_QUOTA_FLOOR;
            appendEvent(eventList, now, STOP_QUOTA_FLOOR,
                    "AI 剩余额度已触及保护底线（≤" + row.minQuotaPct() + "%），自动刹车留足白天保底额度");
        }

        if (!shouldContinue) {
            String terminalLaneStatus = STATUS_COMPLETED.equals(nextStatus)
                    ? LANE_STATUS_COMPLETED
                    : STATUS_FAILED.equals(nextStatus)
                            ? LANE_STATUS_FAILED
                            : LANE_STATUS_STOPPED;
            laneStates = transitionNonTerminalLanes(laneStates, terminalLaneStatus, now);
        }

        LocalDateTime endedAt = shouldContinue ? row.endedAt() : (row.endedAt() != null ? row.endedAt() : now);
        if (!shouldContinue && !StringUtils.hasText(summaryMarkdown)) {
            summaryMarkdown = buildSummaryMarkdown(row, nextStatus, stopReason, currentRound, prs);
        }

        EventsEnvelope updatedEnvelope = new EventsEnvelope(
                ENVELOPE_VERSION,
                envelope.maxConcurrency(),
                envelope.laneMode(),
                envelope.lanes(),
                laneStates,
                eventList);

        mapper.updateState(
                row.id(),
                actor,
                nextStatus,
                currentRound,
                null,
                stopReason,
                writeJson(prs),
                writeJson(updatedEnvelope),
                summaryMarkdown,
                endedAt,
                now);

        SessionRow updated = mapper.findById(row.id());
        publishUpdated(updated, prs.size());
        return new AutoEvolveHeartbeatResponse(shouldContinue, stopReason, toDto(updated, orcaOnline, null));
    }

    QuotaHintDto readQuotaHint() {
        Integer agyWeekly = null;
        Integer agyFiveHour = null;
        Integer codexRemain = null;
        Long agyWeeklyResetAt = null;
        Long agyFiveHourResetAt = null;
        Long codexResetAt = null;

        if (agyQuotaService != null) {
            try {
                List<AgyQuotaAccountDto> accounts = agyQuotaService.listAccounts();
                if (accounts != null) {
                    for (AgyQuotaAccountDto account : accounts) {
                        if (account == null || account.groups() == null) continue;
                        for (AgyQuotaGroupDto group : account.groups()) {
                            if (group == null || group.buckets() == null) continue;
                            for (AgyQuotaBucketDto bucket : group.buckets()) {
                                if (bucket == null || !Double.isFinite(bucket.remainingPercent())) continue;
                                int pct = clampPct((int) Math.round(bucket.remainingPercent()));
                                Long resetAt = (bucket.resetsAt() != null && bucket.resetsAt() > 0)
                                        ? bucket.resetsAt()
                                        : null;
                                String win = bucket.window() == null ? "" : bucket.window().trim().toLowerCase(Locale.ROOT);
                                if ("weekly".equals(win)) {
                                    if (agyWeekly == null || pct < agyWeekly) {
                                        agyWeekly = pct;
                                        if (resetAt != null) agyWeeklyResetAt = resetAt;
                                    } else if (agyWeeklyResetAt == null && resetAt != null) {
                                        agyWeeklyResetAt = resetAt;
                                    }
                                } else if ("5h".equals(win)) {
                                    if (agyFiveHour == null || pct < agyFiveHour) {
                                        agyFiveHour = pct;
                                        if (resetAt != null) agyFiveHourResetAt = resetAt;
                                    } else if (agyFiveHourResetAt == null && resetAt != null) {
                                        agyFiveHourResetAt = resetAt;
                                    }
                                }
                            }
                        }
                    }
                }
            } catch (RuntimeException ex) {
                log.debug("读取 AGY 额度提示失败（忽略不阻断）：{}", ex.getMessage());
            }
        }

        if (codexQuotaService != null) {
            try {
                List<CodexQuotaAccountDto> accounts = codexQuotaService.listAccounts();
                if (accounts != null) {
                    for (CodexQuotaAccountDto account : accounts) {
                        if (account == null || account.limits() == null) continue;
                        for (CodexQuotaLimitDto limit : account.limits()) {
                            if (limit == null || limit.windows() == null) continue;
                            for (CodexQuotaWindowDto window : limit.windows()) {
                                if (window == null) continue;
                                if ("codex".equalsIgnoreCase(limit.id())
                                        && (window.windowDurationMinutes() == null
                                                || window.windowDurationMinutes() == 10_080L)) {
                                    int remain = clampPct(100 - window.usedPercent());
                                    Long resetAt = (window.resetsAt() != null && window.resetsAt() > 0)
                                            ? window.resetsAt()
                                            : null;
                                    if (codexRemain == null || remain < codexRemain) {
                                        codexRemain = remain;
                                        if (resetAt != null) codexResetAt = resetAt;
                                    } else if (codexResetAt == null && resetAt != null) {
                                        codexResetAt = resetAt;
                                    }
                                }
                            }
                        }
                    }
                }
            } catch (RuntimeException ex) {
                log.debug("读取 Codex 额度提示失败（忽略不阻断）：{}", ex.getMessage());
            }
        }

        return buildQuotaHintWithRecommendation(
                agyWeekly,
                agyFiveHour,
                codexRemain,
                agyWeeklyResetAt,
                agyFiveHourResetAt,
                codexResetAt,
                Instant.now().getEpochSecond());
    }

    static QuotaHintDto buildQuotaHintWithRecommendation(
            Integer agyWeekly,
            Integer agyFiveHour,
            Integer codexRemain,
            Long agyWeeklyResetAt,
            Long agyFiveHourResetAt,
            Long codexResetAt,
            long nowEpochSeconds) {
        if (agyWeekly == null && agyFiveHour == null && codexRemain == null) {
            return new QuotaHintDto(null, null, null, null, null, null, null, null);
        }
        Integer effectiveWeekly = agyWeekly != null ? agyWeekly : codexRemain;
        Long effectiveWeeklyResetAt = agyWeekly != null ? agyWeeklyResetAt : codexResetAt;
        int recommended = DEFAULT_MIN_QUOTA_PCT;
        String reason = RECOMMEND_REASON_DEFAULT;
        if (effectiveWeekly != null) {
            if (effectiveWeekly <= 25) {
                recommended = RECOMMEND_HIGH_FLOOR_PCT;
                reason = RECOMMEND_REASON_TIGHT;
            } else if (effectiveWeekly >= 40 && effectiveWeeklyResetAt != null) {
                long remainSeconds = effectiveWeeklyResetAt - nowEpochSeconds;
                if (remainSeconds > 0 && remainSeconds <= RECOMMEND_WINDOW_SECONDS) {
                    recommended = RECOMMEND_LOW_FLOOR_PCT;
                    reason = RECOMMEND_REASON_RELEASE;
                }
            }
        }
        return new QuotaHintDto(
                agyWeekly,
                agyFiveHour,
                codexRemain,
                agyWeeklyResetAt,
                agyFiveHourResetAt,
                codexResetAt,
                recommended,
                reason);
    }

    static boolean isQuotaBelowFloor(QuotaHintDto hint, int minQuotaPct) {
        if (hint == null || minQuotaPct <= 0) return false;
        if (hint.agyWeeklyRemainPct() != null && hint.agyWeeklyRemainPct() <= minQuotaPct) return true;
        if (hint.agyFiveHourRemainPct() != null && hint.agyFiveHourRemainPct() <= minQuotaPct) return true;
        return hint.codexRemainPct() != null && hint.codexRemainPct() <= minQuotaPct;
    }

    private SessionRow requireOwnedRun(String actor, String runId) {
        if (!StringUtils.hasText(runId)) {
            throw new NotFoundException("AUTO_EVOLVE_NOT_FOUND", "自进化会话不存在");
        }
        SessionRow row = mapper.findById(runId.trim());
        if (row == null) {
            throw new NotFoundException("AUTO_EVOLVE_NOT_FOUND", "自进化会话不存在");
        }
        if (!actor.equals(row.ownerMemberId())) {
            throw new ForbiddenException("AUTO_EVOLVE_FORBIDDEN", "无权访问或操作他人的自进化会话");
        }
        return row;
    }

    private static String validateScope(String raw) {
        String scope = StringUtils.hasText(raw) ? raw.trim().toLowerCase(Locale.ROOT) : "all";
        if (!ALLOWED_SCOPES.contains(scope)) {
            throw new BadRequestException(
                    "AUTO_EVOLVE_SCOPE_INVALID",
                    "进化范围仅限个人域 WAO 白名单（all / pc / ios / polish）");
        }
        return scope;
    }

    private static int validateMaxRounds(Integer raw) {
        int value = raw == null ? DEFAULT_MAX_ROUNDS : raw;
        if (value < 1 || value > MAX_ROUNDS_HARD_LIMIT) {
            throw new BadRequestException(
                    "AUTO_EVOLVE_ROUNDS_INVALID",
                    "最大演进轮次需在 1–" + MAX_ROUNDS_HARD_LIMIT + " 之间");
        }
        return value;
    }

    private static int validateMinQuotaPct(Integer raw) {
        int value = raw == null ? DEFAULT_MIN_QUOTA_PCT : raw;
        if (value < 0 || value > 80) {
            throw new BadRequestException(
                    "AUTO_EVOLVE_QUOTA_FLOOR_INVALID",
                    "剩余额度保护底线需在 0–80% 之间");
        }
        return value;
    }

    private static LocalDateTime resolveStopAt(StartAutoEvolveRequest input, LocalDateTime now) {
        if (StringUtils.hasText(input.stopAt())) {
            LocalDateTime parsed = parseStopAt(input.stopAt().trim());
            if (!parsed.isAfter(now.plusMinutes(1))) {
                throw new BadRequestException("AUTO_EVOLVE_STOP_AT_PAST", "截止时刻必须晚于当前时间");
            }
            if (parsed.isAfter(now.plusMinutes(MAX_DURATION_MINUTES))) {
                throw new BadRequestException("AUTO_EVOLVE_STOP_AT_TOO_FAR", "单次自进化最长不超过 12 小时");
            }
            return parsed;
        }
        int minutes = input.durationMinutes() == null ? DEFAULT_DURATION_MINUTES : input.durationMinutes();
        if (minutes < MIN_DURATION_MINUTES || minutes > MAX_DURATION_MINUTES) {
            throw new BadRequestException(
                    "AUTO_EVOLVE_DURATION_INVALID",
                    "自进化时长需在 " + MIN_DURATION_MINUTES + "–" + MAX_DURATION_MINUTES + " 分钟之间");
        }
        return now.plusMinutes(minutes);
    }

    private static LocalDateTime parseStopAt(String raw) {
        try {
            return OffsetDateTime.parse(raw).atZoneSameInstant(ZONE).toLocalDateTime();
        } catch (DateTimeParseException ignored) {
            // fall through
        }
        try {
            return Instant.parse(raw).atZone(ZONE).toLocalDateTime();
        } catch (DateTimeParseException ignored) {
            // fall through
        }
        try {
            return LocalDateTime.parse(raw);
        } catch (DateTimeParseException ex) {
            throw new BadRequestException("AUTO_EVOLVE_STOP_AT_INVALID", "截止时刻格式无效，请使用 ISO-8601 格式");
        }
    }

    private static String sanitizeFocusPrompt(String raw) {
        if (!StringUtils.hasText(raw)) return null;
        String trimmed = raw.trim();
        if (trimmed.codePointCount(0, trimmed.length()) > MAX_FOCUS_PROMPT_CHARS) {
            throw new BadRequestException(
                    "AUTO_EVOLVE_FOCUS_TOO_LONG",
                    "可选焦点不能超过 " + MAX_FOCUS_PROMPT_CHARS + " 字");
        }
        return trimmed;
    }

    private static ResolvedLaneConfig resolveLaneConfig(
            Integer rawMaxConcurrency,
            String rawLaneMode,
            List<String> rawLanes) {
        int requestedMaxConcurrency = validateMaxConcurrency(rawMaxConcurrency);
        String laneMode = validateLaneMode(rawLaneMode);
        if (LANE_MODE_AUTO.equals(laneMode)) {
            List<String> autoLanes = switch (requestedMaxConcurrency) {
                case 1 -> List.of(LANE_WEB_UX);
                case 2 -> List.of(LANE_WEB_UX, LANE_IOS_NATIVE);
                case 4 -> List.of(LANE_WEB_UX, LANE_PERF_STABILITY, LANE_IOS_NATIVE, LANE_MAC_DESKTOP);
                case 6 -> List.of(
                        LANE_WEB_UX,
                        LANE_PERF_STABILITY,
                        LANE_IOS_NATIVE,
                        LANE_MAC_DESKTOP,
                        LANE_SERVER_SYNC,
                        LANE_KNOWLEDGE_TOOLS);
                default -> throw new BadRequestException(
                        "AUTO_EVOLVE_CONCURRENCY_INVALID",
                        "并发线程数仅允许 1 / 2 / 4 / 6");
            };
            return new ResolvedLaneConfig(requestedMaxConcurrency, laneMode, autoLanes);
        }

        if (rawLanes == null || rawLanes.isEmpty()) {
            throw new BadRequestException(
                    "AUTO_EVOLVE_LANES_REQUIRED",
                    "自选方向模式下至少需要选择 1 条演进泳道");
        }
        LinkedHashSet<String> deduped = new LinkedHashSet<>();
        for (String item : rawLanes) {
            if (!StringUtils.hasText(item)) {
                throw new BadRequestException(
                        "AUTO_EVOLVE_LANE_INVALID",
                        "演进泳道标识不能为空");
            }
            String normalized = item.trim().toLowerCase(Locale.ROOT);
            if (!LANE_SPECS.containsKey(normalized)) {
                throw new BadRequestException(
                        "AUTO_EVOLVE_LANE_INVALID",
                        "不支持的演进泳道：" + item);
            }
            deduped.add(normalized);
        }
        List<String> customLanes = List.copyOf(deduped);
        int effectiveMaxConcurrency = Math.min(requestedMaxConcurrency, customLanes.size());
        return new ResolvedLaneConfig(effectiveMaxConcurrency, laneMode, customLanes);
    }

    private static int validateMaxConcurrency(Integer raw) {
        int value = raw == null ? DEFAULT_MAX_CONCURRENCY : raw;
        if (!ALLOWED_CONCURRENCIES.contains(value)) {
            throw new BadRequestException(
                    "AUTO_EVOLVE_CONCURRENCY_INVALID",
                    "并发线程数仅允许 1 / 2 / 4 / 6");
        }
        return value;
    }

    private static String validateLaneMode(String raw) {
        String mode = StringUtils.hasText(raw) ? raw.trim().toLowerCase(Locale.ROOT) : LANE_MODE_AUTO;
        if (!ALLOWED_LANE_MODES.contains(mode)) {
            throw new BadRequestException(
                    "AUTO_EVOLVE_LANE_MODE_INVALID",
                    "分轨模式仅允许 auto 或 custom");
        }
        return mode;
    }

    private static List<AutoEvolveLaneStateDto> buildInitialLaneStates(List<String> lanes, LocalDateTime now) {
        String ts = TS_FMT.format(now);
        List<AutoEvolveLaneStateDto> states = new ArrayList<>(lanes.size());
        for (String laneId : lanes) {
            LaneSpec spec = LANE_SPECS.get(laneId);
            if (spec == null) continue;
            states.add(new AutoEvolveLaneStateDto(
                    spec.id(),
                    spec.label(),
                    spec.exclusivePaths(),
                    LANE_STATUS_QUEUED,
                    null,
                    0,
                    ts));
        }
        return List.copyOf(states);
    }

    private static List<AutoEvolveLaneStateDto> mergeLaneStates(
            List<String> activeLanes,
            List<AutoEvolveLaneStateDto> existing,
            List<AutoEvolveLaneStatePatchDto> patches,
            LocalDateTime now) {
        if (patches == null || patches.isEmpty()) {
            return existing == null ? List.of() : existing;
        }
        Map<String, AutoEvolveLaneStateDto> byLane = new LinkedHashMap<>();
        if (existing != null) {
            for (AutoEvolveLaneStateDto state : existing) {
                if (state != null && StringUtils.hasText(state.lane())) {
                    byLane.put(state.lane(), state);
                }
            }
        }
        String ts = TS_FMT.format(now);
        boolean enforceActiveSet = activeLanes != null && !activeLanes.isEmpty();
        for (AutoEvolveLaneStatePatchDto patch : patches) {
            if (patch == null || !StringUtils.hasText(patch.lane())) {
                throw new BadRequestException("AUTO_EVOLVE_LANE_INVALID", "泳道标识不能为空");
            }
            String laneId = patch.lane().trim().toLowerCase(Locale.ROOT);
            LaneSpec spec = LANE_SPECS.get(laneId);
            if (spec == null || (enforceActiveSet && !activeLanes.contains(laneId))) {
                throw new BadRequestException(
                        "AUTO_EVOLVE_LANE_INVALID",
                        "非法或未激活的演进泳道：" + patch.lane());
            }
            String nextStatus = null;
            if (patch.status() != null) {
                String normalizedStatus = patch.status().trim().toUpperCase(Locale.ROOT);
                if (!ALLOWED_LANE_STATUSES.contains(normalizedStatus)) {
                    throw new BadRequestException(
                            "AUTO_EVOLVE_LANE_STATUS_INVALID",
                            "非法的泳道状态：" + patch.status());
                }
                nextStatus = normalizedStatus;
            }
            if (patch.mergedPrCount() != null && patch.mergedPrCount() < 0) {
                throw new BadRequestException(
                        "AUTO_EVOLVE_LANE_PR_COUNT_INVALID",
                        "泳道已合入 PR 数不能为负数");
            }
            AutoEvolveLaneStateDto prev = byLane.get(laneId);
            String mergedStatus = nextStatus != null
                    ? nextStatus
                    : (prev != null ? prev.status() : LANE_STATUS_QUEUED);
            String mergedTask = patch.currentTask() != null
                    ? (StringUtils.hasText(patch.currentTask())
                            ? truncate(patch.currentTask(), MAX_LANE_TASK_CHARS, null)
                            : null)
                    : (prev != null ? prev.currentTask() : null);
            int mergedPrCount = patch.mergedPrCount() != null
                    ? patch.mergedPrCount()
                    : (prev != null ? prev.mergedPrCount() : 0);
            byLane.put(
                    laneId,
                    new AutoEvolveLaneStateDto(
                            spec.id(),
                            spec.label(),
                            spec.exclusivePaths(),
                            mergedStatus,
                            mergedTask,
                            mergedPrCount,
                            ts));
        }
        return List.copyOf(byLane.values());
    }

    private static List<AutoEvolveLaneStateDto> transitionNonTerminalLanes(
            List<AutoEvolveLaneStateDto> laneStates,
            String targetStatus,
            LocalDateTime now) {
        if (laneStates == null || laneStates.isEmpty()) {
            return List.of();
        }
        String ts = TS_FMT.format(now);
        List<AutoEvolveLaneStateDto> updated = new ArrayList<>(laneStates.size());
        for (AutoEvolveLaneStateDto state : laneStates) {
            if (state == null) continue;
            if (isTerminal(state.status())) {
                updated.add(state);
            } else {
                updated.add(new AutoEvolveLaneStateDto(
                        state.lane(),
                        state.label(),
                        state.exclusivePaths(),
                        targetStatus,
                        state.currentTask(),
                        state.mergedPrCount(),
                        ts));
            }
        }
        return List.copyOf(updated);
    }

    private static String buildStartInstruction(
            String runId,
            String scope,
            String focusPrompt,
            boolean autoDecide,
            LocalDateTime stopAt,
            int maxRounds,
            int minQuotaPct,
            int maxConcurrency,
            String laneMode,
            List<String> lanes) {
        StringBuilder sb = new StringBuilder();
        sb.append("[WAO Auto-Evolve v2 | START | contract=auto-evolve-v2-concurrency]\n");
        sb.append("runId=").append(runId).append('\n');
        sb.append("scope=").append(scope).append(" (仅限个人域 WAO)\n");
        sb.append("maxConcurrency=").append(maxConcurrency).append('\n');
        sb.append("laneMode=").append(laneMode).append('\n');
        sb.append("lanes=").append(String.join(",", lanes)).append('\n');
        sb.append("laneBoundaries:\n");
        for (String laneId : lanes) {
            LaneSpec spec = LANE_SPECS.get(laneId);
            if (spec == null) continue;
            sb.append("  - ")
                    .append(spec.id())
                    .append(" (")
                    .append(spec.label())
                    .append("): ")
                    .append(String.join(" | ", spec.exclusivePaths()))
                    .append('\n');
        }
        sb.append("stopAt=").append(TS_FMT.format(stopAt)).append('\n');
        sb.append("maxRounds=").append(maxRounds).append('\n');
        sb.append("minQuotaPct=").append(minQuotaPct).append("%\n");
        sb.append("autoDecide=").append(autoDecide).append('\n');
        if (StringUtils.hasText(focusPrompt)) {
            sb.append("focusPrompt=").append(focusPrompt).append('\n');
        }
        sb.append("guardrails=仅限个人 WAO | 严禁同批次两条线程触碰同一目录或同一文件 | 必过单测与视觉门禁 | 截止前 20-30 分钟自动收口 | 随时一键急停与自动战报\n");
        sb.append("heartbeatEndpoint=POST /api/auto-evolve/runs/").append(runId).append("/heartbeat");
        return sb.toString();
    }

    private static String buildStopInstruction(String runId, String dispatchId, List<String> lanes) {
        StringBuilder sb = new StringBuilder();
        sb.append("[WAO Auto-Evolve v2 | KILL_SWITCH]\n");
        sb.append("runId=").append(runId).append('\n');
        if (StringUtils.hasText(dispatchId)) {
            sb.append("originDispatchId=").append(dispatchId).append('\n');
        }
        if (lanes != null && !lanes.isEmpty()) {
            sb.append("activeLanes=").append(String.join(",", lanes)).append('\n');
        }
        sb.append("action=MANUAL_STOP\n");
        sb.append("directive=立即停派新单、取消待触发巡检、向全部激活泳道广播统一刹车并安全收口上报最终战报。");
        return sb.toString();
    }

    private static String buildSummaryMarkdown(
            SessionRow row,
            String finalStatus,
            String stopReason,
            int rounds,
            List<DeliveredPrDto> prs) {
        StringBuilder sb = new StringBuilder();
        sb.append("### WAO 自进化收口战报\n");
        sb.append("- **状态**：").append(finalStatus);
        if (StringUtils.hasText(stopReason)) {
            sb.append("（").append(stopReason).append("）");
        }
        sb.append('\n');
        sb.append("- **范围**：").append(row.scope())
                .append(" · **完成轮次**：").append(rounds).append('/').append(row.maxRounds()).append('\n');
        sb.append("- **交付 PR**：").append(prs.size()).append(" 个\n");
        for (DeliveredPrDto pr : prs) {
            sb.append("  - #").append(pr.number()).append(' ').append(pr.title());
            if (StringUtils.hasText(pr.sha())) {
                sb.append(" (`").append(pr.sha()).append("`)");
            }
            sb.append('\n');
        }
        return sb.toString();
    }

    private List<DeliveredPrDto> mergeDeliveredPrs(List<DeliveredPrDto> existing, List<DeliveredPrDto> incoming) {
        Map<Integer, DeliveredPrDto> byNumber = new LinkedHashMap<>();
        if (existing != null) {
            for (DeliveredPrDto pr : existing) {
                if (pr != null && pr.number() > 0) byNumber.put(pr.number(), pr);
            }
        }
        if (incoming != null) {
            for (DeliveredPrDto pr : incoming) {
                if (pr == null || pr.number() <= 0) continue;
                byNumber.put(pr.number(), new DeliveredPrDto(
                        pr.number(),
                        truncate(pr.title(), 180, "PR #" + pr.number()),
                        truncate(pr.url(), 300, ""),
                        truncate(pr.sha(), 40, "")));
            }
        }
        return List.copyOf(byNumber.values());
    }

    private static void appendEvent(List<AutoEvolveEventDto> list, LocalDateTime at, String stage, String summary) {
        list.add(new AutoEvolveEventDto(TS_FMT.format(at), stage, summary));
        while (list.size() > MAX_EVENTS) {
            list.remove(0);
        }
    }

    private AutoEvolveRunDto toDto(SessionRow row, boolean orcaOnline, String notice) {
        EventsEnvelope envelope = readEventsEnvelope(row.eventsJson());
        return new AutoEvolveRunDto(
                row.id(),
                row.ownerMemberId(),
                row.status(),
                row.scope(),
                row.focusPrompt(),
                row.autoDecide(),
                row.stopAt(),
                row.maxRounds(),
                row.currentRound(),
                row.minQuotaPct(),
                row.dispatchId(),
                row.stopReason(),
                readPrs(row.deliveredPrsJson()),
                envelope.events(),
                row.summaryMarkdown(),
                row.startedAt(),
                row.endedAt(),
                row.updatedAt(),
                orcaOnline,
                notice,
                envelope.maxConcurrency(),
                envelope.laneMode(),
                envelope.lanes(),
                envelope.laneStates());
    }

    private void publishUpdated(SessionRow row, int deliveredPrCount) {
        if (events == null || row == null) return;
        events.publishEvent(new AutoEvolveUpdatedEvent(
                row.ownerMemberId(),
                row.id(),
                row.status(),
                row.stopReason(),
                row.currentRound(),
                row.maxRounds(),
                deliveredPrCount,
                System.currentTimeMillis()));
    }

    private List<DeliveredPrDto> readPrs(String raw) {
        return readJson(raw, PRS_TYPE, List.of());
    }

    private EventsEnvelope readEventsEnvelope(String raw) {
        if (!StringUtils.hasText(raw)) {
            return defaultEnvelope(List.of());
        }
        String trimmed = raw.trim();
        if (trimmed.startsWith("[")) {
            List<AutoEvolveEventDto> legacyEvents = readJson(trimmed, EVENTS_TYPE, List.of());
            return defaultEnvelope(legacyEvents);
        }
        try {
            EventsEnvelope parsed = json.readValue(trimmed, EventsEnvelope.class);
            if (parsed == null) {
                return defaultEnvelope(List.of());
            }
            int maxConcurrency = (parsed.maxConcurrency() != null && parsed.maxConcurrency() > 0)
                    ? parsed.maxConcurrency()
                    : DEFAULT_MAX_CONCURRENCY;
            String laneMode = (parsed.laneMode() != null && ALLOWED_LANE_MODES.contains(parsed.laneMode()))
                    ? parsed.laneMode()
                    : LANE_MODE_AUTO;
            List<String> lanes = parsed.lanes() == null ? List.of() : List.copyOf(parsed.lanes());
            List<AutoEvolveLaneStateDto> laneStates = parsed.laneStates() == null
                    ? List.of()
                    : List.copyOf(parsed.laneStates());
            List<AutoEvolveEventDto> eventList = parsed.events() == null
                    ? List.of()
                    : List.copyOf(parsed.events());
            return new EventsEnvelope(ENVELOPE_VERSION, maxConcurrency, laneMode, lanes, laneStates, eventList);
        } catch (Exception ignored) {
            return defaultEnvelope(List.of());
        }
    }

    private static EventsEnvelope defaultEnvelope(List<AutoEvolveEventDto> eventList) {
        return new EventsEnvelope(
                ENVELOPE_VERSION,
                DEFAULT_MAX_CONCURRENCY,
                LANE_MODE_AUTO,
                List.of(),
                List.of(),
                eventList == null ? List.of() : List.copyOf(eventList));
    }

    private <T> T readJson(String raw, TypeReference<T> type, T fallback) {
        if (!StringUtils.hasText(raw)) return fallback;
        try {
            T parsed = json.readValue(raw, type);
            return parsed == null ? fallback : parsed;
        } catch (Exception ignored) {
            return fallback;
        }
    }

    private String writeJson(Object value) {
        try {
            return json.writeValueAsString(value);
        } catch (Exception ex) {
            throw new IllegalStateException("序列化自进化数据失败", ex);
        }
    }

    private static boolean isTerminal(String status) {
        return STATUS_STOPPED.equals(status) || STATUS_COMPLETED.equals(status) || STATUS_FAILED.equals(status);
    }

    private static int clampPct(int pct) {
        return Math.max(0, Math.min(100, pct));
    }

    private static void requireActor(String actor) {
        if (!StringUtils.hasText(actor)) {
            throw new ForbiddenException("请先登录");
        }
    }

    private static String truncate(String raw, int maxChars, String fallback) {
        if (!StringUtils.hasText(raw)) return fallback;
        String trimmed = raw.trim();
        int count = trimmed.codePointCount(0, trimmed.length());
        return count <= maxChars ? trimmed : trimmed.substring(0, trimmed.offsetByCodePoints(0, maxChars));
    }
}
