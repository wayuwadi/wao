package cn.wayuwa.wao.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.wayuwa.wao.dto.CreateWorkspaceMcpTokenRequest;
import cn.wayuwa.wao.service.WorkspaceMcpTokenService;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.sql.Timestamp;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import javax.sql.DataSource;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.core.io.ClassPathResource;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.init.ResourceDatabasePopulator;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

/**
 * 飞书多维表格到 WAO 任务入站幂等同步接口（POST /api/integrations/tasks/upsert）端到端集成测试。
 */
@SpringBootTest(properties = {
        "spring.datasource.url=jdbc:h2:mem:feishubitablesync;DB_CLOSE_DELAY=-1;MODE=MySQL",
        "wao.auth.protection-enabled=true",
        "wao.scheduling.enabled=false"
})
@AutoConfigureMockMvc
class FeishuBitableTaskSyncIntegrationTest {

    private static final String ENDPOINT = "/api/integrations/tasks/upsert";
    private static final String AMER_PROJECT_ID = "p1797476396032";
    private static final String OTHER_PROJECT_ID = "p-other-visible";
    private static final String PRIVATE_PROJECT_ID = "p-private-other";
    private static final String TABLE_ID = "tblHWw1UdP4oFKiE";

    @Autowired private MockMvc mockMvc;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private DataSource dataSource;
    @Autowired private WorkspaceMcpTokenService tokenService;
    @Autowired private ObjectMapper json;

    private String singleProjectSecret;
    private String multiProjectSecret;
    private String createOnlySecret;
    private String updateOnlySecret;
    private String readOnlySecret;

    @BeforeEach
    void setupSchemaAndSeed() {
        jdbc.execute("DROP ALL OBJECTS");
        createBaseTables();
        runV266Migration();

        jdbc.update("""
                INSERT INTO member (id, name, initial, color, role) VALUES
                ('wd', '娃弟', '弟', '#2c8a5b', '管理员'),
                ('wg', '娃哥', '哥', '#4358d6', '管理员'),
                ('other', '其他成员', '他', '#999999', '成员')
                """);
        jdbc.update("""
                INSERT INTO project (id, name, area, status, health, progress, owner_id, detail_json) VALUES
                (?, 'Amer运维工单', 'career', '进行中', '良好', 0, 'wd', '{"members":["wd","wg"]}'),
                (?, '其他可见项目', 'career', '进行中', '良好', 0, 'wd', '{"members":["wd"]}'),
                (?, '他人私有项目', 'career', '进行中', '良好', 0, 'other', '{"members":["other"]}')
                """, AMER_PROJECT_ID, OTHER_PROJECT_ID, PRIVATE_PROJECT_ID);

        singleProjectSecret = issueToken("wd", "飞书单项目同步",
                List.of("create_task", "update_task"), List.of(AMER_PROJECT_ID));
        multiProjectSecret = issueToken("wd", "飞书多项目同步",
                List.of("create_task", "update_task"), List.of(AMER_PROJECT_ID, OTHER_PROJECT_ID));
        createOnlySecret = issueToken("wd", "仅创建权限",
                List.of("create_task"), List.of(AMER_PROJECT_ID));
        updateOnlySecret = issueToken("wd", "仅更新权限",
                List.of("update_task"), List.of(AMER_PROJECT_ID));
        readOnlySecret = issueToken("wd", "只读令牌",
                List.of("list_tasks"), List.of(AMER_PROJECT_ID));
    }

    private void createBaseTables() {
        jdbc.execute("""
                CREATE TABLE member (
                    id VARCHAR(32) PRIMARY KEY, name VARCHAR(64), initial VARCHAR(4),
                    color VARCHAR(7), role VARCHAR(32), directory_visible INT DEFAULT 1
                )
                """);
        jdbc.execute("""
                CREATE TABLE project (
                    id VARCHAR(32) PRIMARY KEY, name VARCHAR(128), area VARCHAR(32),
                    status VARCHAR(16), health VARCHAR(16), progress INT DEFAULT 0,
                    owner_id VARCHAR(32), start_date VARCHAR(16), due_date VARCHAR(16),
                    visibility VARCHAR(64), updated_label VARCHAR(32), goal VARCHAR(512),
                    detail_json TEXT, notify_enabled BOOLEAN DEFAULT TRUE
                )
                """);
        jdbc.execute("""
                CREATE TABLE task (
                    id VARCHAR(32) PRIMARY KEY, title VARCHAR(256), project_id VARCHAR(32),
                    status VARCHAR(16), pr CHAR(2), owner_id VARCHAR(32),
                    start_date VARCHAR(16), due_date VARCHAR(16), waiting VARCHAR(64),
                    description MEDIUMTEXT, detail_json TEXT,
                    created_by VARCHAR(32), created_at TIMESTAMP, updated_at TIMESTAMP,
                    completed_at TIMESTAMP, parent_task_id VARCHAR(32), sort_order INT NULL
                )
                """);
        jdbc.execute("""
                CREATE TABLE work_item_number (
                    sequence_id BIGINT AUTO_INCREMENT PRIMARY KEY,
                    item_key VARCHAR(512) UNIQUE NOT NULL
                )
                """);
        jdbc.execute("""
                CREATE TABLE task_member_access (
                    task_id VARCHAR(32) NOT NULL, member_id VARCHAR(32) NOT NULL,
                    granted_by VARCHAR(32) NOT NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    PRIMARY KEY (task_id, member_id)
                )
                """);
        jdbc.execute("""
                CREATE TABLE task_mention (
                    id BIGINT AUTO_INCREMENT PRIMARY KEY,
                    task_id VARCHAR(32) NOT NULL, sub_id VARCHAR(64) NOT NULL DEFAULT '',
                    comment_ordinal INT NOT NULL, mentioned_member_id VARCHAR(32) NOT NULL,
                    author_member_id VARCHAR(32) NULL, excerpt VARCHAR(500) NULL,
                    commented_at TIMESTAMP NULL
                )
                """);
        jdbc.execute("""
                CREATE TABLE wao_todo_task_day_event (
                    id BIGINT AUTO_INCREMENT PRIMARY KEY,
                    member_id VARCHAR(32) NOT NULL, task_id VARCHAR(32) NOT NULL,
                    occurred_at TIMESTAMP NOT NULL, business_date DATE NOT NULL,
                    event_type VARCHAR(32) NOT NULL, actor_id VARCHAR(32) NULL,
                    before_snapshot TEXT NULL, after_snapshot TEXT NULL, operation_id VARCHAR(64) NULL
                )
                """);
        jdbc.execute("""
                CREATE TABLE wao_todo_task_day_entry (
                    member_id VARCHAR(32) NOT NULL, task_id VARCHAR(32) NOT NULL,
                    business_date DATE NOT NULL, first_at TIMESTAMP NOT NULL,
                    last_at TIMESTAMP NOT NULL, snapshot TEXT NULL,
                    PRIMARY KEY (member_id, task_id, business_date)
                )
                """);
        jdbc.execute("""
                CREATE TABLE workspace_mcp_token (
                    id VARCHAR(32) PRIMARY KEY, member_id VARCHAR(32) NOT NULL,
                    name VARCHAR(80) NOT NULL, token_prefix VARCHAR(20) NOT NULL,
                    token_hash CHAR(64) NOT NULL UNIQUE, can_write BOOLEAN NOT NULL,
                    can_publish_hosted_page BOOLEAN NOT NULL DEFAULT FALSE,
                    permission_policy CLOB NULL, client_type VARCHAR(8) NULL,
                    last_verified_at TIMESTAMP NULL, verified_tool_count INT NULL,
                    last_verification_failed_at TIMESTAMP NULL,
                    created_at TIMESTAMP NOT NULL, last_used_at TIMESTAMP NULL, revoked_at TIMESTAMP NULL
                )
                """);
        jdbc.execute("""
                CREATE TABLE system_setting (
                    cfg_key VARCHAR(128) PRIMARY KEY, cfg_value TEXT, updated_at TIMESTAMP NOT NULL
                )
                """);
        jdbc.execute("""
                CREATE TABLE feishu_webhook_config (
                    id VARCHAR(32) PRIMARY KEY, name VARCHAR(64), enabled BOOLEAN DEFAULT FALSE,
                    is_default BOOLEAN DEFAULT FALSE, webhook_nonce VARBINARY(32),
                    webhook_ciphertext VARBINARY(2048), created_at TIMESTAMP, updated_at TIMESTAMP
                )
                """);
        jdbc.execute("""
                CREATE TABLE member_feishu_binding (
                    member_id VARCHAR(32) PRIMARY KEY, feishu_open_id VARCHAR(128)
                )
                """);
        jdbc.execute("""
                CREATE TABLE im_message_conversion (
                    id VARCHAR(32) PRIMARY KEY, room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL,
                    kind VARCHAR(16) NOT NULL, creator_id VARCHAR(32) NOT NULL, target_id VARCHAR(64) NOT NULL,
                    status VARCHAR(16) NOT NULL DEFAULT 'active', meta_json TEXT NULL,
                    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    UNIQUE (room_id, seq, kind, target_id)
                )
                """);
    }

    private void runV266Migration() {
        new ResourceDatabasePopulator(
                new ClassPathResource("db/migration/V266__task_external_sync.sql"),
                new ClassPathResource("db/migration/V267__task_external_outbound_sync.sql"))
                .execute(dataSource);
    }

    private String issueToken(String memberId, String name, List<String> permissions, List<String> projectIds) {
        return tokenService.create(memberId, new CreateWorkspaceMcpTokenRequest(
                name, null, null, permissions, projectIds, null, "MCP")).secret();
    }

    @Test
    void authenticationPermissionsAndProjectScopeEnforcement() throws Exception {
        String payload = """
                {
                  "project_id": "%s",
                  "source_table_id": "%s",
                  "record_id": "rec_auth_1",
                  "title": "验证双头鉴权"
                }
                """.formatted(AMER_PROJECT_ID, TABLE_ID);

        // 1. 缺失令牌 -> 401（无 Cookie 也能返回接口扁平 401 JSON）
        mockMvc.perform(post(ENDPOINT).contentType(MediaType.APPLICATION_JSON).content(payload))
                .andExpect(status().isUnauthorized())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-store"))
                .andExpect(jsonPath("$.ok").value(false))
                .andExpect(jsonPath("$.errorCode").value("unauthorized"));

        // 2. 无效令牌 -> 401 且不回显令牌明文
        String bogus = "wao_workspace_invalid_secret_xyz";
        MvcResult invalidRes = mockMvc.perform(post(ENDPOINT)
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + bogus)
                        .contentType(MediaType.APPLICATION_JSON).content(payload))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.ok").value(false))
                .andReturn();
        assertThat(invalidRes.getResponse().getContentAsString()).doesNotContain(bogus);

        // 3. 缺 create_task / 缺 update_task / 只读 -> 403
        for (String token : List.of(createOnlySecret, updateOnlySecret, readOnlySecret)) {
            mockMvc.perform(post(ENDPOINT)
                            .header(HttpHeaders.AUTHORIZATION, "Bearer " + token)
                            .contentType(MediaType.APPLICATION_JSON).content(payload))
                    .andExpect(status().isForbidden())
                    .andExpect(jsonPath("$.ok").value(false))
                    .andExpect(jsonPath("$.errorCode").value("insufficient_permissions"));
        }

        // 4. 越界 project_id（超出令牌 projectIds 范围）-> 403
        String outOfScopePayload = """
                {"project_id": "%s", "record_id": "rec_scope_1", "title": "越界项目"}
                """.formatted(OTHER_PROJECT_ID);
        mockMvc.perform(post(ENDPOINT)
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + singleProjectSecret)
                        .contentType(MediaType.APPLICATION_JSON).content(outOfScopePayload))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.ok").value(false))
                .andExpect(jsonPath("$.errorCode").value("project_out_of_scope"));

        // 5. 令牌未限定项目但目标项目对成员不可见 -> 403
        String unrestrictedSecret = tokenService.create("wd", "不限范围读写", true).secret();
        String privateProjectPayload = """
                {"project_id": "%s", "record_id": "rec_priv_1", "title": "他人私有项目"}
                """.formatted(PRIVATE_PROJECT_ID);
        mockMvc.perform(post(ENDPOINT)
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + unrestrictedSecret)
                        .contentType(MediaType.APPLICATION_JSON).content(privateProjectPayload))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.ok").value(false))
                .andExpect(jsonPath("$.errorCode").value("project_access_denied"));

        // 6. Authorization: bearer（忽略大小写）成功
        mockMvc.perform(post(ENDPOINT)
                        .header(HttpHeaders.AUTHORIZATION, "bearer " + singleProjectSecret)
                        .contentType(MediaType.APPLICATION_JSON).content(payload))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ok").value(true))
                .andExpect(jsonPath("$.action").value("created"))
                .andExpect(jsonPath("$.projectId").value(AMER_PROJECT_ID));

        // 7. 备用头 X-Wao-Token（纯令牌与带 Bearer 前缀）成功，且省略 project_id 自动推导单项目
        String noProjectPayload = """
                {"source_table_id": "%s", "record_id": "rec_xtoken_1", "title": "备用头无 project_id"}
                """.formatted(TABLE_ID);
        mockMvc.perform(post(ENDPOINT)
                        .header("X-Wao-Token", singleProjectSecret)
                        .contentType(MediaType.APPLICATION_JSON).content(noProjectPayload))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ok").value(true))
                .andExpect(jsonPath("$.action").value("created"))
                .andExpect(jsonPath("$.projectId").value(AMER_PROJECT_ID));

        mockMvc.perform(post(ENDPOINT)
                        .header("X-Wao-Token", "Bearer " + singleProjectSecret)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"source_table_id": "%s", "record_id": "rec_xtoken_1", "title": "备用头 Bearer 更新"}
                                """.formatted(TABLE_ID)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.action").value("updated"));

        // 8. 多项目令牌省略 project_id -> 400（带统一 errorCode=invalid_request）
        mockMvc.perform(post(ENDPOINT)
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + multiProjectSecret)
                        .contentType(MediaType.APPLICATION_JSON).content(noProjectPayload))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.ok").value(false))
                .andExpect(jsonPath("$.errorCode").value("invalid_request"));

        // 8b. GET 方法被拒绝（Spring MVC 路由仅映射 POST，返回 405 Method Not Allowed 且 Allow 仅含 POST）
        mockMvc.perform(get(ENDPOINT)
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + singleProjectSecret))
                .andExpect(status().isMethodNotAllowed())
                .andExpect(header().string(HttpHeaders.ALLOW, "POST"));

        // 8c. 非法 Authorization 格式即使同时携带有效 X-Wao-Token 也不静默回退 -> 401
        mockMvc.perform(post(ENDPOINT)
                        .header(HttpHeaders.AUTHORIZATION, "Basic invalid-scheme-token")
                        .header("X-Wao-Token", singleProjectSecret)
                        .contentType(MediaType.APPLICATION_JSON).content(payload))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.ok").value(false))
                .andExpect(jsonPath("$.errorCode").value("unauthorized"));

        // 9. 请求体超 256 KiB -> 413
        String oversized = "{\"record_id\":\"rec_big\",\"title\":\"大包\",\"description\":\"" + "a".repeat(270_000) + "\"}";
        mockMvc.perform(post(ENDPOINT)
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + singleProjectSecret)
                        .contentType(MediaType.APPLICATION_JSON).content(oversized))
                .andExpect(status().isPayloadTooLarge())
                .andExpect(jsonPath("$.errorCode").value("payload_too_large"));
    }

    @Test
    void fullTaskLifecycleCreateUpdateCompleteReopenAndCreateAlreadyCompleted() throws Exception {
        // 新建（待处理 -> 待办）
        JsonNode created = postJson(singleProjectSecret, """
                {
                  "source_table_id": "%s",
                  "record_id": "rec_life_1",
                  "ticket_no": "Amer2026990001",
                  "title": "工单生命周期验证",
                  "description": "初始问题描述",
                  "status": "待处理",
                  "priority": "P1 重要不紧急",
                  "updated_at": 1767140000000
                }
                """.formatted(TABLE_ID));
        assertThat(created.path("action").asText()).isEqualTo("created");
        String taskId = created.path("taskId").asText();
        Map<String, Object> row = loadTask(taskId);
        assertThat(row.get("status")).isEqualTo("待办");
        assertThat(row.get("pr")).isEqualTo("P1");
        assertThat(row.get("completed_at")).isNull();

        // 更新（处理中 -> 进行中）
        JsonNode inProgress = postJson(singleProjectSecret, """
                {
                  "source_table_id": "%s",
                  "record_id": "rec_life_1",
                  "title": "工单生命周期验证-推进中",
                  "status": "处理中",
                  "updated_at": 1767140100000
                }
                """.formatted(TABLE_ID));
        assertThat(inProgress.path("action").asText()).isEqualTo("updated");
        assertThat(inProgress.path("taskId").asText()).isEqualTo(taskId);
        row = loadTask(taskId);
        assertThat(row.get("status")).isEqualTo("进行中");
        assertThat(row.get("pr")).isEqualTo("P1"); // 空 priority 不覆盖
        assertThat(row.get("completed_at")).isNull();

        // 完成（已完成 -> 自动写系统 completed_at）
        JsonNode completed = postJson(singleProjectSecret, """
                {
                  "source_table_id": "%s",
                  "record_id": "rec_life_1",
                  "title": "工单生命周期验证-已完成",
                  "status": "已完成",
                  "completed_at": "2020-01-01 08:00:00",
                  "updated_at": 1767140200000
                }
                """.formatted(TABLE_ID));
        assertThat(completed.path("action").asText()).isEqualTo("updated");
        row = loadTask(taskId);
        assertThat(row.get("status")).isEqualTo("已完成");
        Timestamp systemCompletedAt = (Timestamp) row.get("completed_at");
        assertThat(systemCompletedAt).isNotNull();
        // 飞书 completed_at 仅作参考展示，绝不覆盖系统 completedAt（年份不可能是 2020）
        assertThat(systemCompletedAt.toLocalDateTime().getYear()).isGreaterThanOrEqualTo(2026);
        assertThat((String) row.get("description")).contains("完成时间（飞书参考）：2020-01-01 08:00:00");

        // 重开（待确认 -> 待验证，自动清空系统 completed_at）
        JsonNode reopened = postJson(singleProjectSecret, """
                {
                  "source_table_id": "%s",
                  "record_id": "rec_life_1",
                  "title": "工单生命周期验证-待复测",
                  "status": "待确认",
                  "updated_at": 1767140300000
                }
                """.formatted(TABLE_ID));
        assertThat(reopened.path("action").asText()).isEqualTo("updated");
        row = loadTask(taskId);
        assertThat(row.get("status")).isEqualTo("待验证");
        assertThat(row.get("completed_at")).isNull();

        // 新建即为「已完成」-> 自动迁入已完成并写入系统 completed_at
        JsonNode directDone = postJson(singleProjectSecret, """
                {
                  "source_table_id": "%s",
                  "record_id": "rec_life_done",
                  "ticket_no": "Amer2026990002",
                  "title": "历史已办工单直接入库",
                  "status": "已完成",
                  "completed_at": "2021-06-01 10:00:00"
                }
                """.formatted(TABLE_ID));
        assertThat(directDone.path("action").asText()).isEqualTo("created");
        Map<String, Object> doneRow = loadTask(directDone.path("taskId").asText());
        assertThat(doneRow.get("status")).isEqualTo("已完成");
        Timestamp doneCompletedAt = (Timestamp) doneRow.get("completed_at");
        assertThat(doneCompletedAt).isNotNull();
        assertThat(doneCompletedAt.toLocalDateTime().getYear()).isGreaterThanOrEqualTo(2026);
    }

    @Test
    void prebindMigrationSafelyZeroRowsWithoutProjectAndBindsAllFiveExistingTasksWithRecordIdBackfill() throws Exception {
        // 1. setupSchemaAndSeed 在尚无任何任务时运行了 V266，映射表应 0 行且零报错
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM task_external_sync", Integer.class)).isZero();

        // 2. 构造 p1797476396032 下 5 条既有任务及其精确 work_item_number（display_no = sequence_id - 1）
        record SeedTask(String taskId, long displayNo, String ticketNo, String origTitle) {}
        List<SeedTask> seeds = List.of(
                new SeedTask("t-exist-572", 572, "Amer2026123031", "既有工单 572"),
                new SeedTask("t-exist-578", 578, "Amer2026123032", "既有工单 578"),
                new SeedTask("t-exist-433", 433, "Amer2026123033", "既有工单 433"),
                new SeedTask("t-exist-431", 431, "Amer2026123034", "既有工单 431"),
                new SeedTask("t-exist-463", 463, "Amer2026123035", "既有工单 463")
        );
        for (SeedTask s : seeds) {
            jdbc.update("""
                    INSERT INTO task (id, title, project_id, status, pr, owner_id, description, detail_json)
                    VALUES (?, ?, ?, '待办', 'P2', 'wd', '原任务描述', '{}')
                    """, s.taskId(), s.origTitle(), AMER_PROJECT_ID);
            jdbc.update("INSERT INTO work_item_number (sequence_id, item_key) VALUES (?, ?)",
                    s.displayNo() + 1, s.taskId() + "/");
        }

        // 重建映射表并重新执行真实 V266 + V267 迁移 SQL，验证 5 条预绑定全部生效且 task 行未被迁移修改
        jdbc.execute("DROP TABLE task_external_outbound_config");
        jdbc.execute("DROP TABLE task_external_sync");
        runV266Migration();

        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM task_external_sync", Integer.class)).isEqualTo(5);
        for (SeedTask s : seeds) {
            Map<String, Object> syncRow = jdbc.queryForMap(
                    "SELECT * FROM task_external_sync WHERE ticket_no = ?", s.ticketNo());
            assertThat(syncRow.get("task_id")).isEqualTo(s.taskId());
            assertThat(syncRow.get("record_id")).isNull();
            assertThat(syncRow.get("source_table_id")).isEqualTo(TABLE_ID);
            assertThat(loadTask(s.taskId()).get("title")).isEqualTo(s.origTitle());
        }

        // 首次收到 5 条既有工单的飞书编辑事件：全部命中原任务、回填 record_id、不新建重复任务
        for (int i = 0; i < seeds.size(); i++) {
            SeedTask s = seeds.get(i);
            String recId = "rec_backfill_" + (i + 1);
            JsonNode res = postJson(singleProjectSecret, """
                    {
                      "source_table_id": "%s",
                      "record_id": "%s",
                      "ticket_no": "%s",
                      "title": "%s-已同步",
                      "status": "处理中",
                      "updated_at": 1767150000000
                    }
                    """.formatted(TABLE_ID, recId, s.ticketNo(), s.origTitle()));
            assertThat(res.path("action").asText()).isEqualTo("updated");
            assertThat(res.path("taskId").asText()).isEqualTo(s.taskId());
            assertThat(res.path("recordId").asText()).isEqualTo(recId);
            assertThat(jdbc.queryForObject(
                    "SELECT record_id FROM task_external_sync WHERE task_id = ?", String.class, s.taskId()))
                    .isEqualTo(recId);
        }
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM task WHERE project_id = ?", Integer.class, AMER_PROJECT_ID))
                .isEqualTo(5);

        // 后续事件只带 record_id（不带 ticket_no）仍精确命中原任务
        JsonNode byRecordOnly = postJson(singleProjectSecret, """
                {
                  "source_table_id": "%s",
                  "record_id": "rec_backfill_1",
                  "title": "仅凭回填 record_id 命中",
                  "updated_at": 1767150050000
                }
                """.formatted(TABLE_ID));
        assertThat(byRecordOnly.path("action").asText()).isEqualTo("updated");
        assertThat(byRecordOnly.path("taskId").asText()).isEqualTo("t-exist-572");
        assertThat(byRecordOnly.path("ticketNo").asText()).isEqualTo("Amer2026123031");
    }

    @Test
    void concurrentDuplicateCreatesOnlyOneTaskWithZeroOrphansAndDetectsConflictsAndDeletedTask() throws Exception {
        String payload = """
                {
                  "source_table_id": "%s",
                  "record_id": "rec_concurrent_1",
                  "ticket_no": "Amer2026888001",
                  "title": "并发去重验证工单",
                  "description": "并发提交正文",
                  "status": "待处理",
                  "priority": "P0",
                  "updated_at": 1767160000000
                }
                """.formatted(TABLE_ID);

        ExecutorService pool = Executors.newFixedThreadPool(2);
        CountDownLatch ready = new CountDownLatch(2);
        CountDownLatch go = new CountDownLatch(1);
        List<Future<JsonNode>> futures = new ArrayList<>();
        try {
            for (int i = 0; i < 2; i++) {
                futures.add(pool.submit(() -> {
                    ready.countDown();
                    assertThat(go.await(5, TimeUnit.SECONDS)).isTrue();
                    return postJson(singleProjectSecret, payload);
                }));
            }
            assertThat(ready.await(5, TimeUnit.SECONDS)).isTrue();
            go.countDown();
            JsonNode first = futures.get(0).get(15, TimeUnit.SECONDS);
            JsonNode second = futures.get(1).get(15, TimeUnit.SECONDS);
            assertThat(first.path("ok").asBoolean()).isTrue();
            assertThat(second.path("ok").asBoolean()).isTrue();
            assertThat(first.path("taskId").asText()).isEqualTo(second.path("taskId").asText());
            assertThat(List.of(first.path("action").asText(), second.path("action").asText()))
                    .containsExactlyInAnyOrder("created", "skipped");
            JsonNode skippedRes = "skipped".equals(first.path("action").asText()) ? first : second;
            assertThat(skippedRes.path("reason").asText()).isEqualTo("no_change");
        } finally {
            pool.shutdownNow();
        }

        // 零重复任务、零孤儿行
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM task", Integer.class)).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM task_external_sync", Integer.class)).isEqualTo(1);

        // 同 ticket_no 传入不同 record_id -> 409 Conflict 防错绑
        mockMvc.perform(post(ENDPOINT)
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + singleProjectSecret)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "source_table_id": "%s",
                                  "record_id": "rec_different_hijack",
                                  "ticket_no": "Amer2026888001",
                                  "title": "试图错绑同工单号"
                                }
                                """.formatted(TABLE_ID)))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.ok").value(false))
                .andExpect(jsonPath("$.errorCode").value("ticket_record_conflict"));

        // 映射任务被移出目标项目 -> 返回明确 409 Conflict (mapped_task_project_mismatch)，不跨项目修改
        String taskId = jdbc.queryForObject("SELECT task_id FROM task_external_sync", String.class);
        jdbc.update("UPDATE task SET project_id = ? WHERE id = ?", OTHER_PROJECT_ID, taskId);
        mockMvc.perform(post(ENDPOINT)
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + singleProjectSecret)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "source_table_id": "%s",
                                  "record_id": "rec_concurrent_1",
                                  "title": "试图跨项目修改已移动任务"
                                }
                                """.formatted(TABLE_ID)))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.ok").value(false))
                .andExpect(jsonPath("$.errorCode").value("mapped_task_project_mismatch"));
        assertThat(loadTask(taskId).get("title")).isEqualTo("并发去重验证工单");
        // 恢复原项目后测试手工删除
        jdbc.update("UPDATE task SET project_id = ? WHERE id = ?", AMER_PROJECT_ID, taskId);

        // 手工删除任务后再次同步 -> 返回明确 409 Conflict，不报 500、不静默重建
        jdbc.update("DELETE FROM task WHERE id = ?", taskId);
        mockMvc.perform(post(ENDPOINT)
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + singleProjectSecret)
                        .contentType(MediaType.APPLICATION_JSON).content(payload))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.ok").value(false))
                .andExpect(jsonPath("$.errorCode").value("mapped_task_deleted"));
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM task", Integer.class)).isZero();
    }

    @Test
    void staleEventAndEmptyTitleAreSafelySkippedWithoutMutation() throws Exception {
        // 空标题的各种形态均返回 200 skipped(empty_title) 且不创建脏任务
        for (String titleJson : List.of("\"\"", "\"   \\t\\n  \"", "null", "[]")) {
            mockMvc.perform(post(ENDPOINT)
                            .header(HttpHeaders.AUTHORIZATION, "Bearer " + singleProjectSecret)
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("""
                                    {
                                      "source_table_id": "%s",
                                      "record_id": "rec_empty_title",
                                      "title": %s
                                    }
                                    """.formatted(TABLE_ID, titleJson)))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.ok").value(true))
                    .andExpect(jsonPath("$.action").value("skipped"))
                    .andExpect(jsonPath("$.reason").value("empty_title"));
        }
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM task", Integer.class)).isZero();

        // 创建正常任务（较新 updated_at）
        JsonNode created = postJson(singleProjectSecret, """
                {
                  "source_table_id": "%s",
                  "record_id": "rec_stale_1",
                  "ticket_no": "Amer2026777001",
                  "title": "最新标题",
                  "status": "处理中",
                  "priority": "P0",
                  "updated_at": 1767200000000
                }
                """.formatted(TABLE_ID));
        String taskId = created.path("taskId").asText();

        // 对既有任务传入空标题 -> skipped 且不覆盖原任务
        mockMvc.perform(post(ENDPOINT)
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + singleProjectSecret)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "source_table_id": "%s",
                                  "record_id": "rec_stale_1",
                                  "title": "   ",
                                  "status": "已完成",
                                  "updated_at": 1767200999000
                                }
                                """.formatted(TABLE_ID)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.action").value("skipped"))
                .andExpect(jsonPath("$.reason").value("empty_title"))
                .andExpect(jsonPath("$.taskId").value(taskId));
        assertThat(loadTask(taskId).get("title")).isEqualTo("最新标题");
        assertThat(loadTask(taskId).get("status")).isEqualTo("进行中");

        // 乱序旧事件（updated_at 更早）-> 200 skipped(stale_event)，绝不回退状态
        mockMvc.perform(post(ENDPOINT)
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + singleProjectSecret)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "source_table_id": "%s",
                                  "record_id": "rec_stale_1",
                                  "title": "迟到的旧标题",
                                  "status": "待处理",
                                  "priority": "P3",
                                  "updated_at": 1767199999000
                                }
                                """.formatted(TABLE_ID)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ok").value(true))
                .andExpect(jsonPath("$.action").value("skipped"))
                .andExpect(jsonPath("$.reason").value("stale_event"))
                .andExpect(jsonPath("$.taskId").value(taskId));

        Map<String, Object> untouched = loadTask(taskId);
        assertThat(untouched.get("title")).isEqualTo("最新标题");
        assertThat(untouched.get("status")).isEqualTo("进行中");
        assertThat(untouched.get("pr")).isEqualTo("P0");
    }

    @Test
    void polymorphicPayloadsPriorityMappingsUrlFilteringAndIdempotentDescriptionBlock() throws Exception {
        // 1. 飞书多态载荷 + 危险 javascript: URL 过滤 + 优先级 P0..P3 / 带说明 / 高中低 / 默认 P2
        String longEmojiTitle = "运维工单🔥".repeat(45); // 225 code points，含 4 字节 emoji 跨 200 码点截断边界
        JsonNode created = postJson(singleProjectSecret, """
                {
                  "sourceTableId": "%s",
                  "recordId": "rec_poly_1",
                  "ticketNo": ["Amer2026555001"],
                  "title": [{"text": "%s", "type": "text"}],
                  "description": [
                    {"text": "第一行描述\\n", "type": "text"},
                    {"text": "第二行描述", "type": "text"}
                  ],
                  "status": [{"text": "待处理"}],
                  "priority": "p1 重要不紧急",
                  "issueType": ["网络故障", "应急"],
                  "submittedBy": [{"name": "张三", "id": "ou_1", "en_name": "Zhang San"}],
                  "ownerName": [{"name": "李四", "id": "ou_2"}, {"en_name": "Wang Wu", "id": "ou_3"}],
                  "effortDays": 1.5,
                  "submittedAt": 1767146400,
                  "completedAt": "2026-12-31 18:30:00",
                  "recordUrl": {"link": "javascript:alert(1)", "text": "恶意链接"},
                  "updatedAt": "2026-12-31 10:00:00"
                }
                """.formatted(TABLE_ID, longEmojiTitle));

        String taskId = created.path("taskId").asText();
        Map<String, Object> row = loadTask(taskId);
        String storedTitle = (String) row.get("title");
        assertThat(storedTitle.codePointCount(0, storedTitle.length())).isEqualTo(200);
        assertThat(row.get("pr")).isEqualTo("P1");
        assertThat(row.get("status")).isEqualTo("待办");
        assertThat(row.get("completed_at")).isNull();

        String desc1 = (String) row.get("description");
        assertThat(desc1)
                .contains("第一行描述\n第二行描述")
                .contains("**飞书工单同步信息**")
                .contains("- 工单编号：Amer2026555001")
                .contains("- 问题类型：网络故障, 应急")
                .contains("- 提交人：张三")
                .contains("- 负责人（飞书）：李四, Wang Wu")
                .contains("- 预计工时：1.5 天")
                .contains("- 提交时间：2025-12-31 10:00:00")
                .contains("- 完成时间（飞书参考）：2026-12-31 18:30:00")
                .doesNotContain("javascript:");

        // 2. 模拟用户在 WAO Tiptap MarkdownEditor 中补充了手写正文，且 Tiptap 将 --- 改写为 ***、列表改写为 * 松散列表
        String tiptapEditedDesc = "第一行描述\n第二行描述\n\n用户手写补充：已排查交换机端口\n\n***\n\n**飞书工单同步信息**\n\n* 工单编号：Amer2026555001\n\n* 飞书记录 ID：rec_poly_1";
        jdbc.update("UPDATE task SET description = ? WHERE id = ?", tiptapEditedDesc, taskId);

        // 3. 连续 3 次更新（不传 description / 传 null），同步块原地替换不叠加、不吞掉手写正文，且合法 https 超链接对象生效
        for (int round = 1; round <= 3; round++) {
            postJson(singleProjectSecret, """
                    {
                      "source_table_id": "%s",
                      "record_id": "rec_poly_1",
                      "title": "多态工单第 %d 次更新",
                      "description": null,
                      "record_url": {"link": "https://example.feishu.cn/base/app?record=rec_poly_1&r=%d", "text": "工单详情"},
                      "effort_days": "2.0"
                    }
                    """.formatted(TABLE_ID, round, round));
        }

        String descAfter3 = (String) loadTask(taskId).get("description");
        assertThat(countOccurrences(descAfter3, "飞书工单同步信息")).isEqualTo(1);
        assertThat(descAfter3)
                .contains("用户手写补充：已排查交换机端口")
                .contains("- 预计工时：2 天")
                .contains("- 飞书记录：[查看原工单](https://example.feishu.cn/base/app?record=rec_poly_1&r=3)")
                .doesNotContain("r=1")
                .doesNotContain("r=2");

        // 4. 优先级全量映射校验（高/中/低、P0-P3、空值新建默认 P2 & 更新不覆盖）
        Map<String, String> priorityCases = Map.of(
                "高", "P0",
                "中", "P1",
                "低", "P3",
                "P0 重要紧急", "P0",
                "P2：一般", "P2",
                "p3-不重要不紧急", "P3"
        );
        int idx = 0;
        for (var entry : priorityCases.entrySet()) {
            JsonNode res = postJson(singleProjectSecret, """
                    {
                      "source_table_id": "%s",
                      "record_id": "rec_pr_%d",
                      "title": "优先级测试 %s",
                      "priority": "%s"
                    }
                    """.formatted(TABLE_ID, idx++, entry.getKey(), entry.getKey()));
            assertThat(loadTask(res.path("taskId").asText()).get("pr")).isEqualTo(entry.getValue());
        }

        // 空优先级新建默认 P2，后续设为 P0 后再以空优先级更新不覆盖
        JsonNode defaultPr = postJson(singleProjectSecret, """
                {"source_table_id": "%s", "record_id": "rec_pr_default", "title": "默认优先级"}
                """.formatted(TABLE_ID));
        String defaultPrTaskId = defaultPr.path("taskId").asText();
        assertThat(loadTask(defaultPrTaskId).get("pr")).isEqualTo("P2");

        postJson(singleProjectSecret, """
                {"source_table_id": "%s", "record_id": "rec_pr_default", "title": "升为P0", "priority": "P0"}
                """.formatted(TABLE_ID));
        assertThat(loadTask(defaultPrTaskId).get("pr")).isEqualTo("P0");

        postJson(singleProjectSecret, """
                {"source_table_id": "%s", "record_id": "rec_pr_default", "title": "空优先级不覆盖", "priority": ""}
                """.formatted(TABLE_ID));
        assertThat(loadTask(defaultPrTaskId).get("pr")).isEqualTo("P0");

        // 5. 超长描述（> 20000 字）安全截断正文并完整保留底部同步信息块
        String hugeBody = "日志详情".repeat(6000); // 24000 chars
        JsonNode hugeRes = postJson(singleProjectSecret, """
                {
                  "source_table_id": "%s",
                  "record_id": "rec_huge_desc",
                  "ticket_no": "Amer2026555999",
                  "title": "超长描述安全截断",
                  "description": "%s"
                }
                """.formatted(TABLE_ID, hugeBody));
        String hugeStoredDesc = (String) loadTask(hugeRes.path("taskId").asText()).get("description");
        assertThat(hugeStoredDesc.length()).isLessThanOrEqualTo(20_000);
        assertThat(hugeStoredDesc)
                .contains("...(已截断)")
                .contains("**飞书工单同步信息**")
                .contains("- 工单编号：Amer2026555999")
                .contains("- 飞书记录 ID：rec_huge_desc");

        // 6. 非法入参显式返回 400 且统一包含 errorCode=invalid_request
        mockMvc.perform(post(ENDPOINT)
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + singleProjectSecret)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"record_id":"rec_bad_1","title":"t","status":"已归档未知态"}
                                """))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.ok").value(false))
                .andExpect(jsonPath("$.errorCode").value("invalid_request"));
        mockMvc.perform(post(ENDPOINT)
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + singleProjectSecret)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"record_id":"rec_bad_2","title":"t","priority":"P9"}
                                """))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.ok").value(false))
                .andExpect(jsonPath("$.errorCode").value("invalid_request"));
        mockMvc.perform(post(ENDPOINT)
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + singleProjectSecret)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"title":"缺少外部标识"}
                                """))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.ok").value(false))
                .andExpect(jsonPath("$.errorCode").value("invalid_request"));
        mockMvc.perform(post(ENDPOINT)
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + singleProjectSecret)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"record_id":"rec_bad_3","title":"t","updated_at":"not-a-timestamp"}
                                """))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.ok").value(false))
                .andExpect(jsonPath("$.errorCode").value("invalid_request"));

        // 7. P2 回归：同步块下方紧邻的用户手写无序列表不被误清 + 超长 record_url(>2048) 被过滤 + 带 id 多选选项对象数组用逗号分隔
        String overlongUrl = "https://example.feishu.cn/base/" + "x".repeat(2050);
        JsonNode p2Created = postJson(singleProjectSecret, """
                {
                  "source_table_id": "%s",
                  "record_id": "rec_p2_regression",
                  "ticket_no": "Amer2026666001",
                  "title": "P2 加固回归验证",
                  "description": "工单正文",
                  "issue_type": [
                    {"id": "opt1", "text": "网络"},
                    {"id": "opt2", "text": "安全"}
                  ],
                  "record_url": "%s"
                }
                """.formatted(TABLE_ID, overlongUrl));
        String p2TaskId = p2Created.path("taskId").asText();
        String p2Desc1 = (String) loadTask(p2TaskId).get("description");
        assertThat(p2Desc1)
                .contains("- 问题类型：网络, 安全")
                .doesNotContain("查看原工单")
                .doesNotContain("xxxx");

        // 模拟用户在同步块下方紧邻追加手写无序列表（无中间段落隔开）
        String descWithBottomUserList = p2Desc1 + "\n- 用户手写跟进项 A\n- 用户手写跟进项 B";
        jdbc.update("UPDATE task SET description = ? WHERE id = ?", descWithBottomUserList, p2TaskId);

        postJson(singleProjectSecret, """
                {
                  "source_table_id": "%s",
                  "record_id": "rec_p2_regression",
                  "ticket_no": "Amer2026666001",
                  "title": "P2 加固回归验证-更新",
                  "description": null,
                  "issue_type": [
                    {"id": "opt1", "text": "网络"},
                    {"id": "opt3", "text": "数据库"}
                  ]
                }
                """.formatted(TABLE_ID));
        String p2Desc2 = (String) loadTask(p2TaskId).get("description");
        assertThat(countOccurrences(p2Desc2, "飞书工单同步信息")).isEqualTo(1);
        assertThat(p2Desc2)
                .contains("工单正文")
                .contains("- 用户手写跟进项 A")
                .contains("- 用户手写跟进项 B")
                .contains("- 问题类型：网络, 数据库");
    }

    @Test
    void dueDateSupportClearAndNoChangeIdempotency() throws Exception {
        // 1. 创建带 due（毫秒时间戳 -> Asia/Shanghai yyyy-MM-dd）
        JsonNode created = postJson(singleProjectSecret, """
                {
                  "source_table_id": "%s",
                  "record_id": "rec_due_1",
                  "ticket_no": "Amer2026999001",
                  "title": "预计完成时间测试",
                  "description": "正文内容",
                  "status": "待处理",
                  "priority": "P1",
                  "due": "2026-12-31",
                  "updated_at": 1767300000000
                }
                """.formatted(TABLE_ID));
        assertThat(created.path("action").asText()).isEqualTo("created");
        String taskId = created.path("taskId").asText();
        assertThat(loadTask(taskId).get("due_date")).isEqualTo("2026-12-31");

        // 2. 相同业务字段 + 更新的 updated_at -> skipped(no_change)
        JsonNode sameEcho = postJson(singleProjectSecret, """
                {
                  "source_table_id": "%s",
                  "record_id": "rec_due_1",
                  "ticket_no": "Amer2026999001",
                  "title": "预计完成时间测试",
                  "description": "正文内容  \\r\\n",
                  "status": "待处理",
                  "priority": "P1",
                  "due_date": "2026/12/31",
                  "updated_at": 1767300500000
                }
                """.formatted(TABLE_ID));
        assertThat(sameEcho.path("action").asText()).isEqualTo("skipped");
        assertThat(sameEcho.path("reason").asText()).isEqualTo("no_change");

        // 3. 显式清空 due（支持 "" / null / []）
        JsonNode clearedByEmpty = postJson(singleProjectSecret, """
                {
                  "source_table_id": "%s",
                  "record_id": "rec_due_1",
                  "title": "预计完成时间测试",
                  "due": "",
                  "updated_at": 1767300600000
                }
                """.formatted(TABLE_ID));
        assertThat(clearedByEmpty.path("action").asText()).isEqualTo("updated");
        assertThat(loadTask(taskId).get("due_date")).isEqualTo("");

        // 4. due 现为空串，再传 due: null 或 due: [] -> null == "" 视为 no_change
        for (String emptyDueJson : List.of("null", "[]", "\"\"")) {
            JsonNode repeatEmpty = postJson(singleProjectSecret, """
                    {
                      "source_table_id": "%s",
                      "record_id": "rec_due_1",
                      "ticket_no": "Amer2026999001",
                      "title": "预计完成时间测试",
                      "due": %s,
                      "updated_at": 1767300700000
                    }
                    """.formatted(TABLE_ID, emptyDueJson));
            assertThat(repeatEmpty.path("action").asText()).isEqualTo("skipped");
            assertThat(repeatEmpty.path("reason").asText()).isEqualTo("no_change");
        }

        // 5. 通过时间戳重新设置 due，再通过 null 清空
        JsonNode setByTs = postJson(singleProjectSecret, """
                {
                  "source_table_id": "%s",
                  "record_id": "rec_due_1",
                  "title": "预计完成时间测试",
                  "dueDate": 1798646400000,
                  "updated_at": 1767300800000
                }
                """.formatted(TABLE_ID));
        assertThat(setByTs.path("action").asText()).isEqualTo("updated");
        assertThat(loadTask(taskId).get("due_date")).isEqualTo("2026-12-31");

        JsonNode clearedByNull = postJson(singleProjectSecret, """
                {
                  "source_table_id": "%s",
                  "record_id": "rec_due_1",
                  "title": "预计完成时间测试",
                  "due": null,
                  "updated_at": 1767300900000
                }
                """.formatted(TABLE_ID));
        assertThat(clearedByNull.path("action").asText()).isEqualTo("updated");
        assertThat(loadTask(taskId).get("due_date")).isEqualTo("");

        // 6. 非法 due 格式 -> 400 invalid_request
        mockMvc.perform(post(ENDPOINT)
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + singleProjectSecret)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"source_table_id":"%s","record_id":"rec_due_1","title":"t","due":"not-a-date"}
                                """.formatted(TABLE_ID)))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.ok").value(false))
                .andExpect(jsonPath("$.errorCode").value("invalid_request"));
    }

    private JsonNode postJson(String secret, String body) throws Exception {
        MvcResult result = mockMvc.perform(post(ENDPOINT)
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + secret)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isOk())
                .andReturn();
        return json.readTree(result.getResponse().getContentAsString());
    }

    private Map<String, Object> loadTask(String taskId) {
        return jdbc.queryForMap("SELECT * FROM task WHERE id = ?", taskId);
    }

    private static int countOccurrences(String haystack, String needle) {
        int count = 0;
        int idx = 0;
        while ((idx = haystack.indexOf(needle, idx)) != -1) {
            count++;
            idx += needle.length();
        }
        return count;
    }
}
