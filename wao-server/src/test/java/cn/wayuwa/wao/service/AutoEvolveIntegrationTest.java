package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.GlobalExceptionHandler;
import cn.wayuwa.wao.controller.AutoEvolveController;
import cn.wayuwa.wao.dto.AgyQuotaAccountDto;
import cn.wayuwa.wao.dto.AgyQuotaBucketDto;
import cn.wayuwa.wao.dto.AgyQuotaGroupDto;
import cn.wayuwa.wao.dto.AutoEvolveDtos.AutoEvolveHeartbeatRequest;
import cn.wayuwa.wao.dto.AutoEvolveDtos.DeliveredPrDto;
import cn.wayuwa.wao.dto.AutoEvolveDtos.StartAutoEvolveRequest;
import cn.wayuwa.wao.dto.CodexQuotaAccountDto;
import cn.wayuwa.wao.dto.CodexQuotaLimitDto;
import cn.wayuwa.wao.dto.CodexQuotaWindowDto;
import cn.wayuwa.wao.dto.OrcaRelayDtos.ClaimRequest;
import cn.wayuwa.wao.dto.OrcaRelayDtos.ClaimedDispatchDto;
import cn.wayuwa.wao.dto.OrcaRelayDtos.HeartbeatRequest;
import cn.wayuwa.wao.dto.OrcaRelayDtos.OrcaNodeBotDto;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Set;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.ApplicationListener;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.context.PayloadApplicationEvent;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/**
 * 验证 WAO「自进化（Auto-Evolve）」服务端完整契约（auto-evolve-v1）：
 * H2 真实执行 V265 迁移、单活 409、跨人 403、白名单与上限校验、
 * 4 闸门自动刹车（stopAt / maxRounds / status / minQuotaPct）、
 * 一键急停 Kill Switch（在线/离线双态）、复用既有 Orca 中继与 SSE 事件广播。
 */
@SpringBootTest(properties = "spring.datasource.url=jdbc:h2:mem:autoevolve;DB_CLOSE_DELAY=-1;MODE=MySQL")
class AutoEvolveIntegrationTest {

    @Autowired private JdbcTemplate jdbc;
    @Autowired private AutoEvolveService autoEvolveService;
    @Autowired private MemberOrcaRelayService relayService;
    @Autowired private ConfigurableApplicationContext appContext;
    @Autowired private ObjectMapper json;

    private AtomicReference<String> actor;
    private MockMvc mvc;
    private AgyQuotaService mockAgy;
    private CodexQuotaService mockCodex;
    private final List<AutoEvolveUpdatedEvent> capturedEvents = new CopyOnWriteArrayList<>();

    @BeforeEach
    void setup() throws Exception {
        capturedEvents.clear();
        jdbc.execute("DROP ALL OBJECTS");
        jdbc.execute("CREATE TABLE member (id VARCHAR(32) PRIMARY KEY, name VARCHAR(64), initial VARCHAR(4), color VARCHAR(7), role VARCHAR(32), directory_visible INT DEFAULT 1)");
        jdbc.execute("INSERT INTO member (id, name, initial, color, role) VALUES ('m1', '娃哥', '娃', '#4358d6', 'owner'), ('m2', '队友', '队', '#2c8a5b', 'member')");

        // 复用既有 Orca 中继表结构（H2 兼容版）
        jdbc.execute("""
                CREATE TABLE member_orca_agent_node (
                    member_id VARCHAR(32) NOT NULL,
                    device_id VARCHAR(64) NOT NULL,
                    device_label VARCHAR(80) NOT NULL,
                    platform VARCHAR(24) NOT NULL DEFAULT 'macos',
                    app_version VARCHAR(40) NOT NULL DEFAULT '',
                    orca_installed BOOLEAN NOT NULL DEFAULT FALSE,
                    orca_running BOOLEAN NOT NULL DEFAULT FALSE,
                    bots_json TEXT NOT NULL,
                    needs_you_snapshot_json TEXT NULL,
                    snapshot_hash CHAR(64) NULL,
                    last_seen_at TIMESTAMP NOT NULL,
                    updated_at TIMESTAMP NOT NULL,
                    PRIMARY KEY (member_id, device_id)
                )
                """);
        jdbc.execute("""
                CREATE TABLE member_orca_dispatch (
                    id CHAR(32) PRIMARY KEY,
                    member_id VARCHAR(32) NOT NULL,
                    client_request_id VARCHAR(64) NOT NULL,
                    target_node_id VARCHAR(64) NULL,
                    claimed_node_id VARCHAR(64) NULL,
                    bot_id VARCHAR(128) NOT NULL,
                    bot_name VARCHAR(120) NOT NULL,
                    mode VARCHAR(16) NOT NULL DEFAULT 'home',
                    room_id CHAR(32) NOT NULL,
                    seqs_json TEXT NOT NULL,
                    include_quotes BOOLEAN NOT NULL DEFAULT TRUE,
                    selected_attachments_json TEXT NULL,
                    instruction TEXT NULL,
                    status VARCHAR(16) NOT NULL DEFAULT 'queued',
                    lease_token CHAR(32) NULL,
                    lease_until TIMESTAMP NULL,
                    attempts INT NOT NULL DEFAULT 0,
                    max_attempts INT NOT NULL DEFAULT 1,
                    error_code VARCHAR(32) NULL,
                    error_message VARCHAR(240) NULL,
                    expires_at TIMESTAMP NOT NULL,
                    created_at TIMESTAMP NOT NULL,
                    updated_at TIMESTAMP NOT NULL,
                    finished_at TIMESTAMP NULL,
                    dispatch_kind VARCHAR(24) NOT NULL DEFAULT 'handoff',
                    target_chat_id VARCHAR(128) NULL,
                    result_chat_id VARCHAR(128) NULL,
                    group_bot_id VARCHAR(64) NULL,
                    requester_member_id VARCHAR(32) NULL,
                    status_message_seq BIGINT NULL,
                    reply_card_meta_json TEXT NULL,
                    UNIQUE (member_id, client_request_id)
                )
                """);

        // 真实执行 V265 Flyway DDL，确保 MySQL/H2 双向兼容
        Path v265 = Path.of("src/main/resources/db/migration/V265__auto_evolve_session.sql");
        if (!Files.exists(v265)) {
            v265 = Path.of("wao-server/src/main/resources/db/migration/V265__auto_evolve_session.sql");
        }
        String ddl = Files.readString(v265)
                .replaceAll("(?m)^--.*$", "")
                .replaceAll("(?i)ENGINE=InnoDB\\s+DEFAULT\\s+CHARSET=utf8mb4", "");
        for (String stmt : ddl.split(";")) {
            String trimmed = stmt.trim();
            if (!trimmed.isEmpty()) {
                jdbc.execute(trimmed);
            }
        }

        mockAgy = mock(AgyQuotaService.class);
        mockCodex = mock(CodexQuotaService.class);
        setAgyRemaining(68, 82);
        when(mockCodex.listAccounts()).thenReturn(List.of());
        ReflectionTestUtils.setField(autoEvolveService, "agyQuotaService", mockAgy);
        ReflectionTestUtils.setField(autoEvolveService, "codexQuotaService", mockCodex);

        actor = new AtomicReference<>("m1");
        CurrentMember current = mock(CurrentMember.class);
        when(current.id(any())).thenAnswer(inv -> actor.get());
        AutoEvolveController controller = new AutoEvolveController(autoEvolveService, current);
        mvc = MockMvcBuilders.standaloneSetup(controller)
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();

        appContext.addApplicationListener((ApplicationListener<PayloadApplicationEvent<?>>) ev -> {
            if (ev.getPayload() instanceof AutoEvolveUpdatedEvent ae) {
                capturedEvents.add(ae);
            }
        });
    }

    private void setAgyRemaining(int weeklyPct, int fiveHourPct) {
        setAgyRemaining(weeklyPct, fiveHourPct, null, null);
    }

    private void setAgyRemaining(int weeklyPct, int fiveHourPct, Long weeklyResetAt, Long fiveHourResetAt) {
        AgyQuotaAccountDto account = new AgyQuotaAccountDto(
                "agy-main",
                "AGY Main",
                List.of(new AgyQuotaGroupDto("Gemini Models", List.of(
                        new AgyQuotaBucketDto("gemini-weekly", "Weekly", "weekly", weeklyPct, weeklyResetAt),
                        new AgyQuotaBucketDto("gemini-5h", "5h", "5h", fiveHourPct, fiveHourResetAt)))),
                List.of("local"),
                "2026-12-30T12:00:00Z",
                true);
        when(mockAgy.listAccounts()).thenReturn(List.of(account));
    }

    private void registerOnlineNode(String memberId) {
        relayService.heartbeat(memberId, new HeartbeatRequest(
                "macbook-pro-01",
                "MacBook Pro",
                "macos",
                "0.9.2",
                true,
                true,
                List.of(new OrcaNodeBotDto("bot-wage", "娃哥 · WAO 协调官", "claude", false, "WAO 研发编排", true)),
                null,
                null));
    }

    @Test
    void startEnforcesSingleActive409AndValidatesWhitelistAndMaxRounds() throws Exception {
        registerOnlineNode("m1");

        // 非法 scope 拒绝 400
        mvc.perform(post("/api/auto-evolve/runs")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(new StartAutoEvolveRequest(120, null, 5, 15, "external-repo", null, true))))
                .andExpect(status().isBadRequest());

        // maxRounds > 10 拒绝 400
        mvc.perform(post("/api/auto-evolve/runs")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(new StartAutoEvolveRequest(120, null, 11, 15, "all", null, true))))
                .andExpect(status().isBadRequest());

        // 正常启动成功并复用 Orca 中继下发
        String body = mvc.perform(post("/api/auto-evolve/runs")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(new StartAutoEvolveRequest(120, null, 5, 15, "all", "打磨待办体验", true))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("RUNNING"))
                .andExpect(jsonPath("$.data.scope").value("all"))
                .andExpect(jsonPath("$.data.maxRounds").value(5))
                .andExpect(jsonPath("$.data.minQuotaPct").value(15))
                .andExpect(jsonPath("$.data.dispatchId").isNotEmpty())
                .andExpect(jsonPath("$.data.orcaOnline").value(true))
                .andReturn().getResponse().getContentAsString();
        String runId = json.readTree(body).at("/data/id").asText();

        // 桌面中继可正常认领 auto_evolve 派发（不依赖聊天室）
        ClaimedDispatchDto claimed = relayService.claim("m1", new ClaimRequest("macbook-pro-01", true, List.of("bot-wage")));
        assertThat(claimed).isNotNull();
        assertThat(claimed.dispatch().dispatchKind()).isEqualTo(MemberOrcaRelayService.DISPATCH_KIND_AUTO_EVOLVE);
        assertThat(claimed.instruction()).contains("runId=" + runId).contains("仅限个人域 WAO");

        // 同一用户重复启动返回 409
        mvc.perform(post("/api/auto-evolve/runs")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(new StartAutoEvolveRequest(60, null, 3, 15, "pc", null, true))))
                .andExpect(status().isConflict());

        // GET /current 返回 active 与 quotaHint
        mvc.perform(get("/api/auto-evolve/current"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.active.id").value(runId))
                .andExpect(jsonPath("$.data.quotaHint.agyWeeklyRemainPct").value(68))
                .andExpect(jsonPath("$.data.quotaHint.agyFiveHourRemainPct").value(82))
                .andExpect(jsonPath("$.data.orcaOnline").value(true));

        // 跨成员访问 /stop 和 /heartbeat 一律返回 403
        actor.set("m2");
        mvc.perform(post("/api/auto-evolve/runs/" + runId + "/stop"))
                .andExpect(status().isForbidden());
        mvc.perform(post("/api/auto-evolve/runs/" + runId + "/heartbeat")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(new AutoEvolveHeartbeatRequest(1, "ROUND", "test", null, null, null, null))))
                .andExpect(status().isForbidden());

        // SSE 事件已广播
        assertThat(capturedEvents).anyMatch(ev -> ev.runId().equals(runId) && "RUNNING".equals(ev.status()));
    }

    @Test
    void offlineStartReturnsFriendlyNoticeWithout500AndStopConvergesImmediately() throws Exception {
        // 未注册在线 Orca 节点时，启动不报 500，返回友好离线提示
        String body = mvc.perform(post("/api/auto-evolve/runs")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(new StartAutoEvolveRequest(120, null, 5, 15, "polish", null, true))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("RUNNING"))
                .andExpect(jsonPath("$.data.orcaOnline").value(false))
                .andExpect(jsonPath("$.data.notice").isNotEmpty())
                .andReturn().getResponse().getContentAsString();
        String runId = json.readTree(body).at("/data/id").asText();

        // 离线状态一键急停直接收敛为 STOPPED + MANUAL_STOP + 自动战报
        mvc.perform(post("/api/auto-evolve/runs/" + runId + "/stop"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("STOPPED"))
                .andExpect(jsonPath("$.data.stopReason").value("MANUAL_STOP"))
                .andExpect(jsonPath("$.data.summaryMarkdown").isNotEmpty());
    }

    @Test
    void heartbeatEnforcesAllFourBrakeGates() throws Exception {
        registerOnlineNode("m1");

        // 闸门 1：status != RUNNING（在线 Kill Switch 置 STOPPING 后，下一次 heartbeat 强制刹车并收敛为 STOPPED）
        String run1 = json.readTree(mvc.perform(post("/api/auto-evolve/runs")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(new StartAutoEvolveRequest(120, null, 5, 15, "all", null, true))))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString()).at("/data/id").asText();

        mvc.perform(post("/api/auto-evolve/runs/" + run1 + "/stop"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("STOPPING"))
                .andExpect(jsonPath("$.data.stopReason").value("MANUAL_STOP"));

        mvc.perform(post("/api/auto-evolve/runs/" + run1 + "/heartbeat")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(new AutoEvolveHeartbeatRequest(
                                1, "ROUND_1", "完成第 1 轮",
                                List.of(new DeliveredPrDto(421, "feat: polish", "https://github.com/wayuwadi/wao/pull/421", "abc1234")),
                                null, null, null))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.shouldContinue").value(false))
                .andExpect(jsonPath("$.data.stopReason").value("MANUAL_STOP"))
                .andExpect(jsonPath("$.data.run.status").value("STOPPED"))
                .andExpect(jsonPath("$.data.run.deliveredPrs[0].number").value(421));

        // 闸门 2：currentRound >= maxRounds
        String run2 = json.readTree(mvc.perform(post("/api/auto-evolve/runs")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(new StartAutoEvolveRequest(120, null, 2, 15, "pc", null, true))))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString()).at("/data/id").asText();

        mvc.perform(post("/api/auto-evolve/runs/" + run2 + "/heartbeat")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(new AutoEvolveHeartbeatRequest(1, "ROUND_1", "第 1 轮完成", null, null, null, null))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.shouldContinue").value(true));

        mvc.perform(post("/api/auto-evolve/runs/" + run2 + "/heartbeat")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(new AutoEvolveHeartbeatRequest(2, "ROUND_2", "第 2 轮完成", null, null, null, null))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.shouldContinue").value(false))
                .andExpect(jsonPath("$.data.stopReason").value("MAX_ROUNDS_REACHED"))
                .andExpect(jsonPath("$.data.run.status").value("COMPLETED"));

        // 闸门 3：now >= stop_at
        String run3 = json.readTree(mvc.perform(post("/api/auto-evolve/runs")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(new StartAutoEvolveRequest(120, null, 5, 15, "all", null, true))))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString()).at("/data/id").asText();

        jdbc.update("UPDATE auto_evolve_session SET stop_at = ? WHERE id = ?",
                Timestamp.valueOf(LocalDateTime.now().minusMinutes(1)), run3);

        mvc.perform(post("/api/auto-evolve/runs/" + run3 + "/heartbeat")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(new AutoEvolveHeartbeatRequest(1, "TICK", "检查时间闸门", null, null, null, null))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.shouldContinue").value(false))
                .andExpect(jsonPath("$.data.stopReason").value("DEADLINE_REACHED"))
                .andExpect(jsonPath("$.data.run.status").value("COMPLETED"));

        // 闸门 4：额度跌破 minQuotaPct（≤15%）
        String run4 = json.readTree(mvc.perform(post("/api/auto-evolve/runs")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(new StartAutoEvolveRequest(120, null, 5, 15, "all", null, true))))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString()).at("/data/id").asText();

        setAgyRemaining(12, 40);
        mvc.perform(post("/api/auto-evolve/runs/" + run4 + "/heartbeat")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(new AutoEvolveHeartbeatRequest(1, "TICK", "检查额度闸门", null, null, null, null))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.shouldContinue").value(false))
                .andExpect(jsonPath("$.data.stopReason").value("QUOTA_FLOOR_REACHED"))
                .andExpect(jsonPath("$.data.run.status").value("STOPPED"));
    }

    @Test
    void quotaHintExposesResetCountdownAndSmartRecommendationRules() throws Exception {
        long nowSec = Instant.now().getEpochSecond();
        long weeklyResetSoon = nowSec + 13 * 3600L + 55 * 60L;
        long fiveHourReset = nowSec + 3 * 3600L;
        long codexReset = nowSec + 48 * 3600L;

        // 1. 距周刷新 <= 24h 且周余量 >= 40% -> 推荐 10%
        setAgyRemaining(62, 85, weeklyResetSoon, fiveHourReset);
        when(mockCodex.listAccounts()).thenReturn(List.of(
                new CodexQuotaAccountDto(
                        "codex-1",
                        "user@example.test",
                        "pro",
                        null,
                        List.of(new CodexQuotaLimitDto(
                                "codex",
                                "通用",
                                List.of(new CodexQuotaWindowDto(28, 10_080L, codexReset)))),
                        List.of("mac"),
                        "2026-12-31T08:00:00Z",
                        true)));

        mvc.perform(get("/api/auto-evolve/current"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.quotaHint.agyWeeklyRemainPct").value(62))
                .andExpect(jsonPath("$.data.quotaHint.agyFiveHourRemainPct").value(85))
                .andExpect(jsonPath("$.data.quotaHint.codexRemainPct").value(72))
                .andExpect(jsonPath("$.data.quotaHint.agyWeeklyResetAt").value(weeklyResetSoon))
                .andExpect(jsonPath("$.data.quotaHint.agyFiveHourResetAt").value(fiveHourReset))
                .andExpect(jsonPath("$.data.quotaHint.codexResetAt").value(codexReset))
                .andExpect(jsonPath("$.data.quotaHint.recommendedMinQuotaPct").value(10))
                .andExpect(jsonPath("$.data.quotaHint.recommendReason").value("临近刷新且余量充裕，可放宽至 10% 充分释放额度"));

        // 2. 周余量 <= 25% -> 推荐 20%
        setAgyRemaining(22, 60, weeklyResetSoon, fiveHourReset);
        mvc.perform(get("/api/auto-evolve/current"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.quotaHint.recommendedMinQuotaPct").value(20))
                .andExpect(jsonPath("$.data.quotaHint.recommendReason").value("当前周余量偏紧，建议保留 20% 白天保底"));

        // 3. 其余默认 -> 推荐 15%（距刷新 > 24h 且余量正常）
        setAgyRemaining(55, 80, nowSec + 72 * 3600L, fiveHourReset);
        mvc.perform(get("/api/auto-evolve/current"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.quotaHint.recommendedMinQuotaPct").value(15));

        // 4. 无任何额度快照时优雅返回 null，不报错
        when(mockAgy.listAccounts()).thenReturn(List.of());
        when(mockCodex.listAccounts()).thenReturn(List.of());
        mvc.perform(get("/api/auto-evolve/current"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.quotaHint.agyWeeklyRemainPct").doesNotExist())
                .andExpect(jsonPath("$.data.quotaHint.recommendedMinQuotaPct").doesNotExist())
                .andExpect(jsonPath("$.data.quotaHint.recommendReason").doesNotExist());
    }

    @Test
    void listRunsEnforcesOwnerIsolationAndMaxLimit20() throws Exception {
        LocalDateTime base = LocalDateTime.now().minusDays(2);
        // 为 m1 写入 23 条历史记录，为 m2 写入 2 条历史记录
        for (int i = 1; i <= 23; i++) {
            LocalDateTime start = base.plusHours(i);
            LocalDateTime end = start.plusMinutes(45);
            jdbc.update("""
                    INSERT INTO auto_evolve_session (
                        id, owner_member_id, status, scope, focus_prompt, auto_decide,
                        stop_at, max_rounds, current_round, min_quota_pct, dispatch_id,
                        stop_reason, delivered_prs_json, events_json, summary_markdown,
                        started_at, ended_at, updated_at
                    ) VALUES (?, 'm1', 'COMPLETED', 'all', ?, TRUE, ?, 5, 3, 15, NULL,
                        'MAX_ROUNDS_REACHED', ?, ?, ?, ?, ?, ?)
                    """,
                    "m1-run-" + i,
                    "焦点 " + i,
                    Timestamp.valueOf(end),
                    "[{\"number\":" + (400 + i) + ",\"title\":\"feat: pr " + i + "\",\"url\":\"https://github.com/wayuwadi/wao/pull/" + (400 + i) + "\",\"sha\":\"abc1234\"}]",
                    "[{\"at\":\"2026-12-30T22:00:00\",\"stage\":\"COMPLETED\",\"summary\":\"完成\"}]",
                    "### 战报 " + i,
                    Timestamp.valueOf(start),
                    Timestamp.valueOf(end),
                    Timestamp.valueOf(end));
        }
        for (int i = 1; i <= 2; i++) {
            LocalDateTime start = base.plusHours(30 + i);
            LocalDateTime end = start.plusMinutes(30);
            jdbc.update("""
                    INSERT INTO auto_evolve_session (
                        id, owner_member_id, status, scope, focus_prompt, auto_decide,
                        stop_at, max_rounds, current_round, min_quota_pct, dispatch_id,
                        stop_reason, delivered_prs_json, events_json, summary_markdown,
                        started_at, ended_at, updated_at
                    ) VALUES (?, 'm2', 'STOPPED', 'pc', NULL, TRUE, ?, 3, 1, 20, NULL,
                        'MANUAL_STOP', '[]', '[]', '### m2 战报', ?, ?, ?)
                    """,
                    "m2-run-" + i,
                    Timestamp.valueOf(end),
                    Timestamp.valueOf(start),
                    Timestamp.valueOf(end),
                    Timestamp.valueOf(end));
        }

        // m1 请求 limit=50，服务端强制限流为 20 条，且全部属于 m1 并包含完整字段
        String m1Resp = mvc.perform(get("/api/auto-evolve/runs").param("limit", "50"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.length()").value(20))
                .andExpect(jsonPath("$.data[0].id").value("m1-run-23"))
                .andExpect(jsonPath("$.data[0].stopReason").value("MAX_ROUNDS_REACHED"))
                .andExpect(jsonPath("$.data[0].deliveredPrs[0].number").value(423))
                .andExpect(jsonPath("$.data[0].events[0].stage").value("COMPLETED"))
                .andExpect(jsonPath("$.data[0].summaryMarkdown").value("### 战报 23"))
                .andExpect(jsonPath("$.data[0].startedAt").isNotEmpty())
                .andExpect(jsonPath("$.data[0].endedAt").isNotEmpty())
                .andReturn().getResponse().getContentAsString();
        assertThat(m1Resp).doesNotContain("m2-run-");

        // m2 只能看到自己的 2 条，看不到 m1 的记录
        actor.set("m2");
        String m2Resp = mvc.perform(get("/api/auto-evolve/runs").param("limit", "20"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.length()").value(2))
                .andExpect(jsonPath("$.data[0].ownerMemberId").value("m2"))
                .andReturn().getResponse().getContentAsString();
        assertThat(m2Resp).doesNotContain("m1-run-");
    }
}
