package cn.wayuwa.wao.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.wayuwa.wao.dto.CommentDto;
import cn.wayuwa.wao.dto.CreateWorkspaceMcpTokenRequest;
import cn.wayuwa.wao.dto.PatchTaskRequest;
import cn.wayuwa.wao.dto.TaskDto;
import cn.wayuwa.wao.service.AiRunService;
import cn.wayuwa.wao.service.TaskService;
import cn.wayuwa.wao.service.WorkspaceMcpTokenService;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.sun.net.httpserver.HttpServer;
import java.io.OutputStream;
import java.lang.reflect.Method;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import javax.sql.DataSource;
import org.junit.jupiter.api.AfterEach;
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
import org.springframework.mock.web.MockHttpSession;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * WAO 任务变更与评论摘要出站回写飞书工作流（Phase 1 + Phase 1.5）全链路 Mock HTTP 集成测试。
 */
@SpringBootTest(properties = {
        "spring.datasource.url=jdbc:h2:mem:feishuoutboundsync;DB_CLOSE_DELAY=-1;MODE=MySQL",
        "wao.auth.protection-enabled=true",
        "wao.scheduling.enabled=false",
        "wao.external-sync.outbound.enabled=true",
        "wao.external-sync.outbound.debounce-ms=80",
        "wao.external-sync.outbound.retry-base-delay-ms=10",
        "wao.external-sync.outbound.allow-unsafe-local-for-test=true"
})
@AutoConfigureMockMvc(addFilters = false)
class TaskExternalOutboundSyncIntegrationTest {

    private static final String INBOUND_ENDPOINT = "/api/integrations/tasks/upsert";
    private static final String PROJECT_ID = "p1797476396032";
    private static final String PRIVATE_PROJECT_ID = "p-private-other";
    private static final String TABLE_ID = "tblHWw1UdP4oFKiE";

    @Autowired private MockMvc mockMvc;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private DataSource dataSource;
    @Autowired private TaskService taskService;
    @Autowired private AiRunService aiRunService;
    @Autowired private WorkspaceMcpTokenService tokenService;
    @Autowired private PlatformTransactionManager txManager;
    @Autowired private ObjectMapper json;

    private HttpServer mockWebhookServer;
    private String mockWebhookUrl;
    private final List<CapturedRequest> captured = new CopyOnWriteArrayList<>();
    private final AtomicInteger mockResponseStatus = new AtomicInteger(200);
    private final AtomicInteger inFlight = new AtomicInteger();
    private final AtomicInteger maxConcurrentInFlight = new AtomicInteger();
    private final AtomicReference<CountDownLatch> firstRequestStarted = new AtomicReference<>();
    private final AtomicReference<CountDownLatch> releaseFirstRequest = new AtomicReference<>();

    private String inboundSecret;
    private MockHttpSession adminSession;
    private MockHttpSession memberSession;

    private record CapturedRequest(String authorization, JsonNode body) {}

    @BeforeEach
    void setUp() throws Exception {
        captured.clear();
        mockResponseStatus.set(200);
        inFlight.set(0);
        maxConcurrentInFlight.set(0);
        firstRequestStarted.set(null);
        releaseFirstRequest.set(null);

        mockWebhookServer = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        mockWebhookServer.createContext("/feishu-flow-hook", ex -> {
            int currentInFlight = inFlight.incrementAndGet();
            maxConcurrentInFlight.accumulateAndGet(currentInFlight, Math::max);
            try {
                byte[] raw = ex.getRequestBody().readAllBytes();
                String auth = ex.getRequestHeaders().getFirst("Authorization");
                JsonNode parsed = json.readTree(raw);
                CountDownLatch started = firstRequestStarted.getAndSet(null);
                CountDownLatch gate = releaseFirstRequest.getAndSet(null);
                if (started != null) {
                    started.countDown();
                }
                if (gate != null) {
                    try {
                        gate.await(5, TimeUnit.SECONDS);
                    } catch (InterruptedException ie) {
                        Thread.currentThread().interrupt();
                    }
                }
                captured.add(new CapturedRequest(auth, parsed));
                int code = mockResponseStatus.get();
                byte[] resp = ("{\"ok\":" + (code >= 200 && code < 300) + "}").getBytes(StandardCharsets.UTF_8);
                ex.sendResponseHeaders(code, resp.length);
                try (OutputStream out = ex.getResponseBody()) {
                    out.write(resp);
                }
            } finally {
                inFlight.decrementAndGet();
            }
        });
        mockWebhookServer.setExecutor(Executors.newCachedThreadPool());
        mockWebhookServer.start();
        mockWebhookUrl = "http://127.0.0.1:" + mockWebhookServer.getAddress().getPort() + "/feishu-flow-hook";

        jdbc.execute("DROP ALL OBJECTS");
        createBaseTables();
        new ResourceDatabasePopulator(
                new ClassPathResource("db/migration/V266__task_external_sync.sql"),
                new ClassPathResource("db/migration/V267__task_external_outbound_sync.sql"))
                .execute(dataSource);

        jdbc.update("""
                INSERT INTO member (id, name, initial, color, role) VALUES
                ('wd', '娃弟', '弟', '#2c8a5b', '管理员'),
                ('wg', '娃哥', '哥', '#4358d6', '超级管理员'),
                ('other', '普通成员', '普', '#999999', '成员')
                """);
        jdbc.update("""
                INSERT INTO account (id, member_id, status, created_at, updated_at) VALUES
                ('acc_wd', 'wd', 'ACTIVE', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
                ('acc_other', 'other', 'ACTIVE', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                """);
        jdbc.update("""
                INSERT INTO project (id, name, area, status, health, progress, owner_id, detail_json) VALUES
                (?, 'Amer运维工单', 'career', '进行中', '良好', 0, 'wd', '{"members":["wd","wg","other"]}'),
                (?, '他人私有项目', 'career', '进行中', '良好', 0, 'other', '{"members":["other"]}')
                """, PROJECT_ID, PRIVATE_PROJECT_ID);

        adminSession = new MockHttpSession();
        adminSession.setAttribute("wao.accountId", "acc_wd");
        memberSession = new MockHttpSession();
        memberSession.setAttribute("wao.accountId", "acc_other");

        inboundSecret = tokenService.create("wd", new CreateWorkspaceMcpTokenRequest(
                "飞书入站同步", null, null, List.of("create_task", "update_task"), List.of(PROJECT_ID), null, "MCP")).secret();
    }

    @AfterEach
    void tearDown() {
        if (mockWebhookServer != null) {
            mockWebhookServer.stop(0);
        }
    }

    @Test
    void configRestApiAuthEncryptionPartialUpdateTestPingAndDelete() throws Exception {
        String configPath = "/api/projects/" + PROJECT_ID + "/external-sync/outbound";
        String privateConfigPath = "/api/projects/" + PRIVATE_PROJECT_ID + "/external-sync/outbound";

        // 1. 未登录 -> 401；普通成员 -> 403；管理员无项目可见性 -> 404
        mockMvc.perform(get(configPath)).andExpect(status().isUnauthorized());
        mockMvc.perform(get(configPath).session(memberSession))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.data.errorCode").value("admin_required"));
        mockMvc.perform(get(privateConfigPath).session(adminSession))
                .andExpect(status().isNotFound());

        // 2. 初始 GET 返回未配置空状态（脱敏元数据，启用 private, no-cache + 强 ETag）
        mockMvc.perform(get(configPath).session(adminSession))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data.configured").value(false))
                .andExpect(jsonPath("$.data.enabled").value(false))
                .andExpect(jsonPath("$.data.hasBearerToken").value(false));

        // 3. SSRF 非法目标在保存期直接 400 拒绝
        mockMvc.perform(put(configPath).session(adminSession)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"webhookUrl":"https://evil.example.com/hook","enabled":true}
                                """))
                .andExpect(status().isBadRequest());

        // 4. 保存合法配置（含 Bearer 密钥），验证加密落库、GET 严格脱敏
        String rawSecretToken = "feishu-flow-bearer-xyz-999";
        MvcResult saveRes = mockMvc.perform(put(configPath).session(adminSession)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "sourceTableId": "%s",
                                  "enabled": true,
                                  "webhookUrl": "%s",
                                  "bearerToken": "%s",
                                  "timeoutMs": 5000,
                                  "maxRetries": 2
                                }
                                """.formatted(TABLE_ID, mockWebhookUrl, rawSecretToken)))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-store"))
                .andExpect(jsonPath("$.data.configured").value(true))
                .andExpect(jsonPath("$.data.enabled").value(true))
                .andExpect(jsonPath("$.data.hasBearerToken").value(true))
                .andExpect(jsonPath("$.data.timeoutMs").value(5000))
                .andExpect(jsonPath("$.data.maxRetries").value(2))
                .andReturn();
        String saveJson = saveRes.getResponse().getContentAsString();
        assertThat(saveJson).doesNotContain(rawSecretToken).doesNotContain("feishu-flow-hook");

        // 校验数据库中存的是 AES-256-GCM 密文而非明文
        Map<String, Object> dbRow = jdbc.queryForMap(
                "SELECT webhook_url_ciphertext, bearer_token_ciphertext FROM task_external_outbound_config WHERE project_id = ?",
                PROJECT_ID);
        assertThat(new String((byte[]) dbRow.get("webhook_url_ciphertext"), StandardCharsets.UTF_8))
                .doesNotContain("feishu-flow-hook");
        assertThat(new String((byte[]) dbRow.get("bearer_token_ciphertext"), StandardCharsets.UTF_8))
                .doesNotContain(rawSecretToken);

        // 5. 部分更新省略 webhookUrl 与 bearerToken -> 原密文完整保留
        mockMvc.perform(put(configPath).session(adminSession)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"enabled": true, "timeoutMs": 6000}
                                """))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.hasBearerToken").value(true))
                .andExpect(jsonPath("$.data.timeoutMs").value(6000));

        // 6. POST /test 携带原 Bearer 密钥探测成功
        mockMvc.perform(post(configPath + "/test").session(adminSession))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.ok").value(true))
                .andExpect(jsonPath("$.data.httpStatus").value(200));
        assertThat(captured).hasSize(1);
        assertThat(captured.get(0).authorization()).isEqualTo("Bearer " + rawSecretToken);
        assertThat(captured.get(0).body().path("event_type").asText()).isEqualTo("outbound_test");

        // 7. 显式 clearBearerToken=true 清空密钥
        mockMvc.perform(put(configPath).session(adminSession)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"clearBearerToken": true}
                                """))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.hasBearerToken").value(false));

        // 8. DELETE 幂等删除
        mockMvc.perform(delete(configPath).session(adminSession)).andExpect(status().isOk());
        mockMvc.perform(get(configPath).session(adminSession))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.configured").value(false));
    }

    @Test
    void fullOutboundLifecycleAntiLoopRichTextProtectionAiRunAndComments() throws Exception {
        configureOutbound("flow-token-abc");

        // 1. 入站创建任务（EXTERNAL_SYNC_INBOUND）-> 绝不触发出站
        JsonNode inboundCreated = postInbound("""
                {
                  "source_table_id": "%s",
                  "record_id": "rec_bi_001",
                  "ticket_no": "Amer2026300001",
                  "title": "初始工单标题",
                  "description": "初始纯文本描述",
                  "status": "待处理",
                  "priority": "P2",
                  "due": "2026-12-20",
                  "updated_at": 1767400000000
                }
                """.formatted(TABLE_ID));
        assertThat(inboundCreated.path("action").asText()).isEqualTo("created");
        String taskId = inboundCreated.path("taskId").asText();
        Thread.sleep(220);
        assertThat(captured).isEmpty();

        // 2. WAO 原生 patch 修改富文本 Markdown、状态为已完成、优先级 P0、due -> 出站推送干净纯文本与全部 17 个顶层字段
        String richMarkdown = """
                ## 根因分析

                - **结论**：光模块衰减超标
                - 截图：![光功率截图](/api/images/img_999/raw)

                | 端口 | 丢包率 |
                | --- | --- |
                | eth0 | 5% |

                ---

                **飞书工单同步信息**

                - 工单编号：Amer2026300001
                - 飞书记录 ID：rec_bi_001
                """;
        taskService.patch(taskId, new PatchTaskRequest(
                "排查完成-更换光模块", "已完成", "P0", null, richMarkdown, null, "2026-12-25"), "wd");

        CapturedRequest push1 = awaitCapture(1);
        assertThat(push1.authorization()).isEqualTo("Bearer flow-token-abc");
        JsonNode body1 = push1.body();
        assertThat(body1.path("event_id").asText()).startsWith("evt_");
        assertThat(body1.path("event_type").asText()).isEqualTo("task_updated");
        assertThat(body1.path("project_id").asText()).isEqualTo(PROJECT_ID);
        assertThat(body1.path("source_table_id").asText()).isEqualTo(TABLE_ID);
        assertThat(body1.path("record_id").asText()).isEqualTo("rec_bi_001");
        assertThat(body1.path("ticket_no").asText()).isEqualTo("Amer2026300001");
        assertThat(body1.path("wao_task_id").asText()).isEqualTo(taskId);
        assertThat(body1.path("title").asText()).isEqualTo("排查完成-更换光模块");
        assertThat(body1.path("status").asText()).isEqualTo("已完成");
        assertThat(body1.path("has_feishu_status").asBoolean()).isTrue();
        assertThat(body1.path("priority").asText()).isEqualTo("P0");
        assertThat(body1.path("due").asText()).isEqualTo("2026-12-25");
        assertThat(body1.path("completed_at").asText()).matches("\\d{4}-\\d{2}-\\d{2}");
        assertThat(body1.path("latest_comments_text").asText()).isEmpty();
        assertThat(body1.path("latest_comment").asText()).isEmpty();
        assertThat(body1.path("updated_at").asText()).isNotBlank();

        String sentPlainDesc = body1.path("description").asText();
        assertThat(sentPlainDesc)
                .contains("根因分析")
                .contains("- 结论：光模块衰减超标")
                .contains("[图片: 光功率截图]")
                .contains("端口 | 丢包率")
                .contains("eth0 | 5%")
                .doesNotContain("飞书工单同步信息");

        // 校验出站留痕字段已落库
        Map<String, Object> syncState = jdbc.queryForMap(
                "SELECT last_outbound_status, last_outbound_http_status, last_outbound_hash, last_outbound_plain_desc_hash FROM task_external_sync WHERE task_id = ?",
                taskId);
        assertThat(syncState.get("last_outbound_status")).isEqualTo("SUCCESS");
        assertThat(syncState.get("last_outbound_http_status")).isEqualTo(200);
        assertThat((String) syncState.get("last_outbound_hash")).hasSize(64);
        assertThat((String) syncState.get("last_outbound_plain_desc_hash")).hasSize(64);

        // 3. 飞书回声带着更新的 updated_at 与上述纯文本打回入站 -> 100% skipped(no_change)、不触发出站、且 WAO Markdown 富文本完好无损
        JsonNode echoRes = postInbound(json.createObjectNode()
                .put("source_table_id", TABLE_ID)
                .put("record_id", "rec_bi_001")
                .put("ticket_no", "Amer2026300001")
                .put("title", "排查完成-更换光模块")
                .put("description", sentPlainDesc + "  \r\n")
                .put("status", "已完成")
                .put("priority", "P0")
                .put("due", "2026-12-25")
                .put("updated_at", 1767499999000L)
                .toString());
        assertThat(echoRes.path("action").asText()).isEqualTo("skipped");
        assertThat(echoRes.path("reason").asText()).isEqualTo("no_change");
        Thread.sleep(220);
        assertThat(captured).hasSize(1);
        String storedRichDescAfterEcho = jdbc.queryForObject(
                "SELECT description FROM task WHERE id = ?", String.class, taskId);
        assertThat(storedRichDescAfterEcho)
                .contains("## 根因分析")
                .contains("**结论**")
                .contains("| 端口 | 丢包率 |")
                .contains("![光功率截图](/api/images/img_999/raw)");

        // 4. 飞书仅修改优先级为 P1，但自动化顺带回传旧纯文本描述 -> 仅更新优先级，WAO 富文本依然 100% 保护，且不反向触发出站
        JsonNode feishuPriorityEdit = postInbound(json.createObjectNode()
                .put("source_table_id", TABLE_ID)
                .put("record_id", "rec_bi_001")
                .put("ticket_no", "Amer2026300001")
                .put("title", "排查完成-更换光模块")
                .put("description", sentPlainDesc)
                .put("status", "已完成")
                .put("priority", "P1")
                .put("due", "2026-12-25")
                .put("updated_at", 1767500100000L)
                .toString());
        assertThat(feishuPriorityEdit.path("action").asText()).isEqualTo("updated");
        Thread.sleep(220);
        assertThat(captured).hasSize(1);
        Map<String, Object> afterPriorityEdit = jdbc.queryForMap("SELECT pr, description FROM task WHERE id = ?", taskId);
        assertThat(afterPriorityEdit.get("pr")).isEqualTo("P1");
        assertThat((String) afterPriorityEdit.get("description"))
                .contains("## 根因分析")
                .contains("| 端口 | 丢包率 |")
                .contains("![光功率截图](/api/images/img_999/raw)");

        // 5. WAO 重开并进入特有状态「收集中」-> status="" 且 has_feishu_status=false，completed_at=""
        taskService.patch(taskId, new PatchTaskRequest(null, "收集中", null, null, null, null, ""), "wd");
        CapturedRequest pushCollecting = awaitCapture(2);
        assertThat(pushCollecting.body().path("status").asText()).isEmpty();
        assertThat(pushCollecting.body().path("has_feishu_status").asBoolean()).isFalse();
        assertThat(pushCollecting.body().path("completed_at").asText()).isEmpty();
        assertThat(pushCollecting.body().path("due").asText()).isEmpty();

        // 6. AiRunService.setTaskStatus 旁路收口：迁入「AI 进行中」-> status="" + has_feishu_status=false；再迁入「待验证」-> 待确认 + true
        AiRunService targetAiRunService = org.springframework.test.util.AopTestUtils.getTargetObject(aiRunService);
        Method setTaskStatus = AiRunService.class.getDeclaredMethod("setTaskStatus", String.class, String.class);
        setTaskStatus.setAccessible(true);
        setTaskStatus.invoke(targetAiRunService, taskId, "AI 进行中");
        CapturedRequest pushAiRunning = awaitCapture(3);
        assertThat(pushAiRunning.body().path("status").asText()).isEmpty();
        assertThat(pushAiRunning.body().path("has_feishu_status").asBoolean()).isFalse();

        setTaskStatus.invoke(targetAiRunService, taskId, "待验证");
        CapturedRequest pushVerify = awaitCapture(4);
        assertThat(pushVerify.body().path("status").asText()).isEqualTo("待确认");
        assertThat(pushVerify.body().path("has_feishu_status").asBoolean()).isTrue();

        // 7. updateFromChat 入口触发出站
        taskService.updateFromChat(taskId, "聊天修订标题", richMarkdown, "wd");
        CapturedRequest pushChat = awaitCapture(5);
        assertThat(pushChat.body().path("title").asText()).isEqualTo("聊天修订标题");

        // 8. 评论（addComment / updateComment / deleteComment + replace 路径）：倒序最新 5 条、图片转 [图片]
        CommentDto c1 = taskService.addComment(taskId, "wg", "第 1 条评论");
        CapturedRequest pushComment1 = awaitCapture(6);
        assertThat(pushComment1.body().path("event_type").asText()).isEqualTo("comment_updated");
        assertThat(pushComment1.body().path("latest_comment").asText()).contains("娃哥：第 1 条评论");

        taskService.updateComment(taskId, c1.id(), "wg", "第 1 条评论已修改");
        CapturedRequest pushCommentEdit = awaitCapture(7);
        assertThat(pushCommentEdit.body().path("latest_comment").asText()).contains("娃哥：第 1 条评论已修改");

        // 通过 TaskService.replace 模拟 Web 端一次性写入 6 条评论（含图片）
        TaskDto current = taskService.get(taskId, "wd");
        List<CommentDto> sixComments = List.of(
                new CommentDto("cm1", "wg", "2026-12-31T08:00:00+08:00", "最旧评论-应被裁掉"),
                new CommentDto("cm2", "wd", "2026-12-31T09:00:00+08:00", "进展二"),
                new CommentDto("cm3", "wg", "2026-12-31T10:00:00+08:00", "进展三"),
                new CommentDto("cm4", "wd", "2026-12-31T11:00:00+08:00", "进展四"),
                new CommentDto("cm5", "wg", "2026-12-31T12:00:00+08:00", "进展五"),
                new CommentDto("cm6", "wd", "2026-12-31T13:15:00+08:00", "最新进展 ![图片](/api/images/cmt_img_1/raw)")
        );
        ObjectNode replaceNode = json.valueToTree(current);
        replaceNode.set("comments", json.valueToTree(sixComments));
        taskService.replace(taskId, json.convertValue(replaceNode, TaskDto.class), "wd");

        CapturedRequest pushReplaceComments = awaitCapture(8);
        assertThat(pushReplaceComments.body().path("event_type").asText()).isEqualTo("comment_updated");
        String latest5 = pushReplaceComments.body().path("latest_comments_text").asText();
        assertThat(latest5.split("\n")).hasSize(5);
        assertThat(latest5.split("\n")[0]).isEqualTo("[12-31 13:15] 娃弟：最新进展 [图片]");
        assertThat(latest5).doesNotContain("最旧评论-应被裁掉");
        assertThat(pushReplaceComments.body().path("latest_comment").asText())
                .isEqualTo("[12-31 13:15] 娃弟：最新进展 [图片]");

        // 删除最新一条评论 -> 触发出站且最新评论回退为 cm5
        taskService.deleteComment(taskId, "cm6", "wd");
        CapturedRequest pushDeleteComment = awaitCapture(9);
        assertThat(pushDeleteComment.body().path("latest_comment").asText()).isEqualTo("[12-31 12:00] 娃哥：进展五");
    }

    @Test
    void debounceCoalescesToLatestSnapshotAndRollbackOrUnboundRecordNeverPushes() throws Exception {
        configureOutbound("flow-token-debounce");

        // 1. 仅按 ticket_no 预绑定但 record_id IS NULL -> Phase 1 绝不推送
        jdbc.update("""
                INSERT INTO task (id, title, project_id, status, pr, owner_id, description, detail_json)
                VALUES ('t_prebound_only', '待回填工单', ?, '待办', 'P2', 'wd', '', '{}')
                """, PROJECT_ID);
        jdbc.update("""
                INSERT INTO task_external_sync (id, task_id, project_id, source_type, source_table_id, record_id, ticket_no, created_at, updated_at)
                VALUES ('sync_pre_only', 't_prebound_only', ?, 'feishu_bitable', ?, NULL, 'Amer2026999888', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                """, PROJECT_ID, TABLE_ID);
        taskService.patch("t_prebound_only", new PatchTaskRequest("预绑定改动", null, null, null, null, null, null), "wd");
        Thread.sleep(220);
        assertThat(captured).isEmpty();

        // 2. 创建已绑定任务
        JsonNode created = postInbound("""
                {
                  "source_table_id": "%s",
                  "record_id": "rec_coalesce_1",
                  "ticket_no": "Amer2026400001",
                  "title": "初始标题",
                  "status": "待处理",
                  "priority": "P2"
                }
                """.formatted(TABLE_ID));
        String taskId = created.path("taskId").asText();

        // 3. 事务回滚 -> AFTER_COMMIT 绝不触发出站
        TransactionTemplate tx = new TransactionTemplate(txManager);
        try {
            tx.executeWithoutResult(status -> {
                taskService.patch(taskId, new PatchTaskRequest("应该回滚的标题", null, null, null, null, null, null), "wd");
                throw new RuntimeException("force rollback");
            });
        } catch (RuntimeException expected) {
            // expected
        }
        Thread.sleep(220);
        assertThat(captured).isEmpty();

        // 4. 去抖窗口内连续 3 次快速修改 -> 合并为 1 次推送且内容为最新已提交快照
        taskService.patch(taskId, new PatchTaskRequest("快速保存-1", null, null, null, null, null, null), "wd");
        taskService.patch(taskId, new PatchTaskRequest("快速保存-2", "进行中", "P1", null, null, null, null), "wd");
        taskService.patch(taskId, new PatchTaskRequest("快速保存-最终态", "待验证", "P0", null, null, null, "2026-12-30"), "wd");

        CapturedRequest coalesced = awaitCapture(1);
        Thread.sleep(220);
        assertThat(captured).hasSize(1);
        assertThat(coalesced.body().path("title").asText()).isEqualTo("快速保存-最终态");
        assertThat(coalesced.body().path("status").asText()).isEqualTo("待确认");
        assertThat(coalesced.body().path("priority").asText()).isEqualTo("P0");
        assertThat(coalesced.body().path("due").asText()).isEqualTo("2026-12-30");

        // 5. 外部 Webhook 返回 500 时重试并持久化 FAILED 留痕、回滚指纹，且不破坏后续入站富文本保护
        Map<String, Object> confirmedBeforeFail = jdbc.queryForMap(
                "SELECT last_outbound_hash, last_outbound_plain_desc_hash FROM task_external_sync WHERE task_id = ?",
                taskId);
        String prevHash = (String) confirmedBeforeFail.get("last_outbound_hash");
        String prevPlainHash = (String) confirmedBeforeFail.get("last_outbound_plain_desc_hash");
        assertThat(prevHash).hasSize(64);
        assertThat(prevPlainHash).hasSize(64);

        // 先设置一次成功的富文本版本 A 并记录确认指纹，随后在 500 失败下改为富文本版本 B
        String richA = "## 初始排查\n\n- **步骤 A**：检查端口\n- ![旧图](/api/images/img_a/raw)";
        taskService.patch(taskId, new PatchTaskRequest("版本A", "进行中", "P1", null, richA, null, "2026-12-30"), "wd");
        CapturedRequest pushA = awaitCapture(2);
        String plainA = pushA.body().path("description").asText();
        Map<String, Object> confirmedA = jdbc.queryForMap(
                "SELECT last_outbound_hash, last_outbound_plain_desc_hash FROM task_external_sync WHERE task_id = ?",
                taskId);
        String hashA = (String) confirmedA.get("last_outbound_hash");
        String plainHashA = (String) confirmedA.get("last_outbound_plain_desc_hash");

        mockResponseStatus.set(500);
        String richB = "## 深度排查\n\n- **步骤 B**：定位光模块\n- ![新图](/api/images/img_b/raw)\n\n| 项 | 值 |\n| --- | --- |\n| rx | -28dBm |";
        taskService.patch(taskId, new PatchTaskRequest("触发500重试留痕", null, null, null, richB, null, null), "wd");
        // maxRetries=2 -> 共收到 3 次额外请求（累计 2 + 3 = 5 次）
        awaitCapture(5);
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
        Map<String, Object> failedRow = null;
        while (System.nanoTime() < deadline) {
            failedRow = jdbc.queryForMap(
                    "SELECT last_outbound_status, last_outbound_http_status, last_outbound_error, last_outbound_hash, last_outbound_plain_desc_hash FROM task_external_sync WHERE task_id = ?",
                    taskId);
            if ("FAILED".equals(failedRow.get("last_outbound_status"))) {
                break;
            }
            Thread.sleep(25);
        }
        assertThat(failedRow).isNotNull();
        assertThat(failedRow.get("last_outbound_status")).isEqualTo("FAILED");
        assertThat(failedRow.get("last_outbound_http_status")).isEqualTo(500);
        assertThat((String) failedRow.get("last_outbound_error"))
                .contains("500")
                .doesNotContain("feishu-flow-hook")
                .doesNotContain("flow-token-debounce");
        // P1-1 核心断言：出站失败后两列指纹恢复为失败前已确认值 A
        assertThat(failedRow.get("last_outbound_hash")).isEqualTo(hashA);
        assertThat(failedRow.get("last_outbound_plain_desc_hash")).isEqualTo(plainHashA);

        // 随后飞书仅修改优先级为 P3 并携带旧纯文本 A 推入站 -> 因 last_outbound_plain_desc_hash 已正确回滚为 plainHashA，
        // 命中 plainMatchesLastOutbound，WAO 的最新富文本 Markdown B 完好无损不被旧纯文本 A 覆盖！
        JsonNode inboundAfterFail = postInbound(json.createObjectNode()
                .put("source_table_id", TABLE_ID)
                .put("record_id", "rec_coalesce_1")
                .put("ticket_no", "Amer2026400001")
                .put("title", "触发500重试留痕")
                .put("description", plainA)
                .put("status", "处理中")
                .put("priority", "P3")
                .put("due", "2026-12-30")
                .put("updated_at", 1767600000000L)
                .toString());
        assertThat(inboundAfterFail.path("action").asText()).isEqualTo("updated");
        Map<String, Object> afterInboundRow = jdbc.queryForMap("SELECT pr, description FROM task WHERE id = ?", taskId);
        assertThat(afterInboundRow.get("pr")).isEqualTo("P3");
        assertThat((String) afterInboundRow.get("description"))
                .contains("## 深度排查")
                .contains("![新图](/api/images/img_b/raw)")
                .contains("| 项 | 值 |");
    }

    @Test
    void singleTaskSerializationTableMatchingDefaultFallbackAndSpecialStatusEchoProtection() throws Exception {
        configureOutbound("flow-token-review-fixes");

        // 1. P1-3: source_table_id 不匹配时跳过发包；mapping 为 "default" 时正确回退为 config.sourceTableId
        JsonNode otherTableCreated = postInbound("""
                {
                  "source_table_id": "tblOtherUnrelated999",
                  "record_id": "rec_other_tbl_1",
                  "ticket_no": "Amer2026700001",
                  "title": "其他表任务",
                  "status": "待处理"
                }
                """);
        String otherTableTaskId = otherTableCreated.path("taskId").asText();
        taskService.patch(otherTableTaskId, new PatchTaskRequest("修改其他表任务", "进行中", null, null, null, null, null), "wd");
        Thread.sleep(220);
        assertThat(captured).isEmpty();

        // 入站省略 source_table_id -> 映射行落为 "default"，出站必须回退输出 config 的 TABLE_ID
        JsonNode defaultTableCreated = postInbound("""
                {
                  "record_id": "rec_default_tbl_1",
                  "ticket_no": "Amer2026700002",
                  "title": "缺省表任务",
                  "status": "待处理"
                }
                """);
        String defaultTableTaskId = defaultTableCreated.path("taskId").asText();
        taskService.patch(defaultTableTaskId, new PatchTaskRequest("缺省表任务-更新", "进行中", null, null, null, null, null), "wd");
        CapturedRequest defaultPush = awaitCapture(1);
        assertThat(defaultPush.body().path("source_table_id").asText()).isEqualTo(TABLE_ID);

        // 2. P2-5: WAO 特有状态（AI 进行中 / 收集中）在飞书整行回声（同 last_source_status）下绝不被覆写
        // 上一步成功出站「进行中」后 last_source_status 已刷新为 "进行中"；现由 AI Run 迁入「AI 进行中」
        AiRunService targetAiRun = org.springframework.test.util.AopTestUtils.getTargetObject(aiRunService);
        Method setTaskStatus = AiRunService.class.getDeclaredMethod("setTaskStatus", String.class, String.class);
        setTaskStatus.setAccessible(true);
        setTaskStatus.invoke(targetAiRun, defaultTableTaskId, "AI 进行中");
        CapturedRequest aiPush = awaitCapture(2);
        assertThat(aiPush.body().path("status").asText()).isEmpty();
        assertThat(aiPush.body().path("has_feishu_status").asBoolean()).isFalse();

        // 飞书整行回声带着未变的 status="处理中"（映射到 "进行中" == last_source_status）打回 WAO -> 保留 AI 进行中且 skipped(no_change)
        JsonNode specialStatusEcho = postInbound("""
                {
                  "record_id": "rec_default_tbl_1",
                  "ticket_no": "Amer2026700002",
                  "title": "缺省表任务-更新",
                  "status": "处理中",
                  "priority": "P2",
                  "updated_at": 1767700000000
                }
                """);
        assertThat(specialStatusEcho.path("action").asText()).isEqualTo("skipped");
        assertThat(specialStatusEcho.path("reason").asText()).isEqualTo("no_change");
        assertThat(jdbc.queryForObject("SELECT status FROM task WHERE id = ?", String.class, defaultTableTaskId))
                .isEqualTo("AI 进行中");

        // 但若飞书用户真实修改状态为「已完成」（与 last_source_status 不同），则正常同步到 WAO
        JsonNode genuineStatusChange = postInbound("""
                {
                  "record_id": "rec_default_tbl_1",
                  "ticket_no": "Amer2026700002",
                  "title": "缺省表任务-更新",
                  "status": "已完成",
                  "priority": "P2",
                  "updated_at": 1767700500000
                }
                """);
        assertThat(genuineStatusChange.path("action").asText()).isEqualTo("updated");
        assertThat(jdbc.queryForObject("SELECT status FROM task WHERE id = ?", String.class, defaultTableTaskId))
                .isEqualTo("已完成");

        // 3. P1-2: 同一 taskId 在第一个 HTTP 请求阻塞期间并发多次修改 -> 最大并发在途数恒为 1 且最终补发最新快照
        captured.clear();
        inFlight.set(0);
        maxConcurrentInFlight.set(0);
        CountDownLatch started = new CountDownLatch(1);
        CountDownLatch gate = new CountDownLatch(1);
        firstRequestStarted.set(started);
        releaseFirstRequest.set(gate);

        taskService.patch(defaultTableTaskId, new PatchTaskRequest("在途第1版", "进行中", "P1", null, null, null, null), "wd");
        assertThat(started.await(5, TimeUnit.SECONDS)).isTrue();

        ExecutorService writers = Executors.newFixedThreadPool(4);
        try {
            CountDownLatch writersDone = new CountDownLatch(4);
            for (int i = 1; i <= 4; i++) {
                final int idx = i;
                writers.submit(() -> {
                    try {
                        taskService.patch(defaultTableTaskId,
                                new PatchTaskRequest("并发改-" + idx, null, null, null, null, null, null), "wd");
                    } finally {
                        writersDone.countDown();
                    }
                });
            }
            assertThat(writersDone.await(5, TimeUnit.SECONDS)).isTrue();
            // 最后一次确定性写入作为期望最终态
            taskService.patch(defaultTableTaskId, new PatchTaskRequest("并发在途最终态", "待验证", "P0", null, null, null, null), "wd");
        } finally {
            writers.shutdownNow();
        }

        // 阻塞期间绝不允许第二个请求并发进入
        assertThat(maxConcurrentInFlight.get()).isEqualTo(1);
        gate.countDown();

        // 等待首次请求完成及脏标记触发的补发请求到达
        CapturedRequest followUp = awaitCapture(2);
        Thread.sleep(220);
        assertThat(maxConcurrentInFlight.get()).isEqualTo(1);
        assertThat(followUp.body().path("title").asText()).isEqualTo("并发在途最终态");
        assertThat(followUp.body().path("status").asText()).isEqualTo("待确认");
        assertThat(followUp.body().path("priority").asText()).isEqualTo("P0");
    }

    @Test
    void firstOutboundFailureRestoresBothFingerprintColumnsBackToNull() throws Exception {
        configureOutbound("flow-token-first-fail");

        // 入站创建新映射任务，此时 last_outbound_hash 与 last_outbound_plain_desc_hash 均为 NULL
        JsonNode created = postInbound("""
                {
                  "source_table_id": "%s",
                  "record_id": "rec_first_fail_1",
                  "ticket_no": "Amer2026800001",
                  "title": "首次出站即失败测试",
                  "description": "初始描述",
                  "status": "待处理",
                  "priority": "P2"
                }
                """.formatted(TABLE_ID));
        String taskId = created.path("taskId").asText();
        Map<String, Object> beforeRow = jdbc.queryForMap(
                "SELECT last_outbound_hash, last_outbound_plain_desc_hash FROM task_external_sync WHERE task_id = ?",
                taskId);
        assertThat(beforeRow.get("last_outbound_hash")).isNull();
        assertThat(beforeRow.get("last_outbound_plain_desc_hash")).isNull();

        // 模拟首次出站即返回 500（maxRetries=2 -> 共 3 次请求）
        mockResponseStatus.set(500);
        taskService.patch(taskId, new PatchTaskRequest("首次出站失败改动", "进行中", "P1", null, "首次出站失败正文", null, null), "wd");
        awaitCapture(3);

        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
        Map<String, Object> failedRow = null;
        while (System.nanoTime() < deadline) {
            failedRow = jdbc.queryForMap(
                    "SELECT last_outbound_status, last_outbound_http_status, last_outbound_error, last_outbound_hash, last_outbound_plain_desc_hash FROM task_external_sync WHERE task_id = ?",
                    taskId);
            if ("FAILED".equals(failedRow.get("last_outbound_status"))) {
                break;
            }
            Thread.sleep(25);
        }
        assertThat(failedRow).isNotNull();
        assertThat(failedRow.get("last_outbound_status")).isEqualTo("FAILED");
        assertThat(failedRow.get("last_outbound_http_status")).isEqualTo(500);
        assertThat((String) failedRow.get("last_outbound_error")).contains("500");
        assertThat(failedRow.get("last_outbound_hash")).isNull();
        assertThat(failedRow.get("last_outbound_plain_desc_hash")).isNull();
    }

    private void configureOutbound(String bearerToken) throws Exception {
        mockMvc.perform(put("/api/projects/" + PROJECT_ID + "/external-sync/outbound")
                        .session(adminSession)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "sourceTableId": "%s",
                                  "enabled": true,
                                  "webhookUrl": "%s",
                                  "bearerToken": "%s",
                                  "timeoutMs": 5000,
                                  "maxRetries": 2
                                }
                                """.formatted(TABLE_ID, mockWebhookUrl, bearerToken)))
                .andExpect(status().isOk());
    }

    private JsonNode postInbound(String body) throws Exception {
        MvcResult result = mockMvc.perform(post(INBOUND_ENDPOINT)
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + inboundSecret)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isOk())
                .andReturn();
        return json.readTree(result.getResponse().getContentAsString());
    }

    private CapturedRequest awaitCapture(int expectedCount) throws InterruptedException {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
        while (System.nanoTime() < deadline) {
            if (captured.size() >= expectedCount) {
                return captured.get(expectedCount - 1);
            }
            Thread.sleep(25);
        }
        throw new AssertionError("等待第 " + expectedCount + " 次出站推送超时，当前仅收到 " + captured.size() + " 次");
    }

    private void createBaseTables() {
        jdbc.execute("""
                CREATE TABLE member (
                    id VARCHAR(32) PRIMARY KEY, name VARCHAR(64), initial VARCHAR(4),
                    color VARCHAR(7), role VARCHAR(32), directory_visible INT DEFAULT 1
                )
                """);
        jdbc.execute("""
                CREATE TABLE account (
                    id VARCHAR(32) PRIMARY KEY, member_id VARCHAR(32), status VARCHAR(16),
                    created_at TIMESTAMP, updated_at TIMESTAMP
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
                    default_marker VARCHAR(16), webhook_nonce VARBINARY(32),
                    webhook_ciphertext VARBINARY(2048), created_at TIMESTAMP, updated_at TIMESTAMP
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
}
