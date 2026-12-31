package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import cn.wayuwa.wao.auth.AuthProperties;
import cn.wayuwa.wao.auth.AuthSessionManager;
import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.controller.AccountAuthController;
import cn.wayuwa.wao.controller.TaskChangeAdvice;
import cn.wayuwa.wao.controller.TaskChangeController;
import cn.wayuwa.wao.domain.AccountEntity;
import cn.wayuwa.wao.dto.TaskDto;
import cn.wayuwa.wao.mapper.AccountIdentityMapper;
import cn.wayuwa.wao.mapper.AccountLoginEventMapper;
import cn.wayuwa.wao.mapper.AccountMapper;
import cn.wayuwa.wao.mapper.ConversationConversionMapper;
import cn.wayuwa.wao.mapper.MemberMapper;
import cn.wayuwa.wao.mapper.PasswordCredentialMapper;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;
import org.yaml.snakeyaml.Yaml;

/** Wave S1-a 永久防回归护栏：锁死 SSE 生命周期、TaskChangeAdvice 精确增量与 Nginx/压缩配置基线。 */
class WaveS1aPerfGuardTest {

    @Test
    @SuppressWarnings("unchecked")
    void sseStreamsEnforceLongTimeoutStrictFifoEvictionAndLogoutDisconnect() throws Exception {
        TaskChangeStream taskStream = new TaskChangeStream();
        ConversationEventStream convStream = new ConversationEventStream(
                mock(ConversationConversionMapper.class), new ObjectMapper());
        try {
            assertThat(taskStream.timeoutMs()).isGreaterThanOrEqualTo(1_800_000L);
            assertThat(convStream.timeoutMs()).isGreaterThanOrEqualTo(1_800_000L);

            // (1) TaskChangeStream: timeout >= 30min + strict FIFO eviction over 12-connection cap
            List<SseEmitter> taskEmitters = new ArrayList<>();
            for (int i = 0; i < 14; i++) {
                SseEmitter emitter = taskStream.subscribe("alice");
                assertThat(emitter.getTimeout()).isGreaterThanOrEqualTo(1_800_000L);
                taskEmitters.add(emitter);
            }
            var taskClients = (ConcurrentHashMap<String, Set<SseEmitter>>)
                    ReflectionTestUtils.getField(taskStream, "clients");
            assertThat(taskClients.get("alice"))
                    .containsExactlyElementsOf(taskEmitters.subList(2, 14))
                    .doesNotContain(taskEmitters.get(0), taskEmitters.get(1));

            // (2) ConversationEventStream: timeout >= 30min + strict FIFO eviction over 12-connection cap
            List<SseEmitter> convEmitters = new ArrayList<>();
            for (int i = 0; i < 14; i++) {
                SseEmitter emitter = convStream.subscribe("alice");
                assertThat(emitter.getTimeout()).isGreaterThanOrEqualTo(1_800_000L);
                convEmitters.add(emitter);
            }
            var convClients = (ConcurrentHashMap<String, Set<SseEmitter>>)
                    ReflectionTestUtils.getField(convStream, "clients");
            assertThat(convClients.get("alice"))
                    .containsExactlyElementsOf(convEmitters.subList(2, 14))
                    .doesNotContain(convEmitters.get(0), convEmitters.get(1));

            // (3) AccountAuthController.logout -> AccountAuthService.logout disconnects both streams and removes empty buckets
            AccountMapper accounts = mock(AccountMapper.class);
            AccountEntity account = new AccountEntity();
            account.setId("acc-alice");
            account.setMemberId("alice");
            account.setStatus("ACTIVE");
            when(accounts.selectById("acc-alice")).thenReturn(account);

            AccountAuthService authService = new AccountAuthService(
                    accounts,
                    mock(AccountIdentityMapper.class),
                    mock(AccountLoginEventMapper.class),
                    mock(PasswordCredentialMapper.class),
                    mock(MemberMapper.class),
                    mock(PasswordEncoder.class),
                    new AuthProperties(true, true),
                    taskStream,
                    convStream);
            AuthSessionManager sessions = mock(AuthSessionManager.class);
            MockHttpServletRequest logoutRequest = new MockHttpServletRequest();
            when(sessions.currentAccountId(logoutRequest)).thenReturn("acc-alice");

            AccountAuthController controller = new AccountAuthController(authService, sessions);
            controller.logout(logoutRequest);

            verify(sessions).logout(logoutRequest);
            assertThat(taskStream.activeMemberCount()).isZero();
            assertThat(taskClients).doesNotContainKey("alice");
            assertThat(convStream.activeMemberCount()).isZero();
            assertThat(convClients).doesNotContainKey("alice");

            // (4) TaskChangeStream error/send failure cleans up empty bucket via computeIfPresent
            SseEmitter broken = new SseEmitter(1_800_000L) {
                @Override
                public void send(SseEventBuilder builder) throws IOException {
                    throw new IOException("client disconnected");
                }
            };
            Set<SseEmitter> bobBucket = new java.util.concurrent.CopyOnWriteArraySet<>();
            bobBucket.add(broken);
            taskClients.put("bob", bobBucket);
            taskStream.heartbeat();
            assertThat(taskClients).doesNotContainKey("bob");
            assertThat(taskStream.activeMemberCount()).isZero();
        } finally {
            taskStream.close();
            convStream.close();
        }
    }

    @RestController
    static class GuardWriteController {
        private final TaskChangeStream stream;

        GuardWriteController(TaskChangeStream stream) {
            this.stream = stream;
        }

        @PostMapping("/api/tasks/{id}/notifications")
        ApiResponse<Boolean> notifyManually(@PathVariable String id) {
            return ApiResponse.ok(true);
        }

        @PostMapping("/api/tasks/{id}/subs/{subId}/move")
        ApiResponse<List<TaskDto>> move(@PathVariable String id, @PathVariable String subId) {
            return ApiResponse.ok(List.of(sampleTask(id)));
        }

        @PostMapping("/api/tasks/{id}/subs/{subId}/promote")
        ApiResponse<List<TaskDto>> promote(@PathVariable String id, @PathVariable String subId) {
            return ApiResponse.ok(List.of(sampleTask(id), sampleTask("t901")));
        }

        @PatchMapping("/api/tasks/{id}")
        ApiResponse<TaskDto> patchWithServiceBroadcast(@PathVariable String id) {
            // 模拟服务层 afterCommit 已经先向当前成员推送一次，Advice 必须在同请求内去重。
            stream.changed("alice", id, "upsert");
            return ApiResponse.ok(sampleTask(id));
        }

        private static TaskDto sampleTask(String id) {
            return new TaskDto(id, "测试任务", "p1", "待办", "P2", "alice",
                    List.of(), null, null, null, "", List.of(), List.of(), List.of(), List.of(),
                    List.of(), List.of(), List.of(), List.of(), List.of(), "alice", null, null, null, null, List.of());
        }
    }

    @Test
    void taskChangeAdviceExcludesNotificationsUsesUpsertForMovePromoteDedupsAndPreservesMultiDeviceSync() throws Exception {
        CurrentMember member = mock(CurrentMember.class);
        when(member.id(any())).thenAnswer(call -> ((HttpServletRequest) call.getArgument(0)).getHeader("Test-Member"));
        TaskChangeStream stream = new TaskChangeStream();
        try {
            var mvc = MockMvcBuilders.standaloneSetup(
                            new TaskChangeController(member, stream),
                            new GuardWriteController(stream))
                    .setControllerAdvice(new TaskChangeAdvice(staticProvider(member), staticProvider(stream)))
                    .build();

            // 同一成员两个设备/标签页订阅 SSE
            var tabA = mvc.perform(get("/api/task-changes")
                            .header("Test-Member", "alice")
                            .header(TaskChangeAdvice.CLIENT_ID_HEADER, "tab-A"))
                    .andReturn();
            var tabB = mvc.perform(get("/api/task-changes")
                            .header("Test-Member", "alice")
                            .header(TaskChangeAdvice.CLIENT_ID_HEADER, "tab-B"))
                    .andReturn();

            // 1) POST /api/tasks/{id}/notifications 不触发任何 SSE 刷新
            mvc.perform(post("/api/tasks/t100/notifications").header("Test-Member", "alice"));
            assertThat(tabA.getResponse().getContentAsString()).doesNotContain("event:changed");
            assertThat(tabB.getResponse().getContentAsString()).doesNotContain("event:changed");

            // 2) move 与 promote 均走单任务 upsert，绝不发裸 refresh；未传 clientId 时双端均收到
            mvc.perform(post("/api/tasks/t200/subs/s1/move").header("Test-Member", "alice"));
            mvc.perform(post("/api/tasks/t200/subs/s2/promote").header("Test-Member", "alice"));

            String bodyA = tabA.getResponse().getContentAsString();
            String bodyB = tabB.getResponse().getContentAsString();
            assertThat(bodyA).contains("event:changed\ndata:{\"taskId\":\"t200\",\"action\":\"upsert\"}");
            assertThat(bodyA).contains("event:changed\ndata:{\"taskId\":\"t901\",\"action\":\"upsert\"}");
            assertThat(bodyA).doesNotContain("event:changed\ndata:refresh");
            assertThat(bodyB).contains("event:changed\ndata:{\"taskId\":\"t200\",\"action\":\"upsert\"}");
            assertThat(bodyB).contains("event:changed\ndata:{\"taskId\":\"t901\",\"action\":\"upsert\"}");
            assertThat(bodyB).doesNotContain("event:changed\ndata:refresh");

            // 3) 同一次写请求内服务层 + Advice 不重复广播
            mvc.perform(patch("/api/tasks/t300").header("Test-Member", "alice"));
            assertThat(countOccurrences(tabA.getResponse().getContentAsString(),
                    "event:changed\ndata:{\"taskId\":\"t300\",\"action\":\"upsert\"}")).isEqualTo(1);
            assertThat(countOccurrences(tabB.getResponse().getContentAsString(),
                    "event:changed\ndata:{\"taskId\":\"t300\",\"action\":\"upsert\"}")).isEqualTo(1);

            // 4) 携带 X-WAO-Client-Id: tab-A 时跳过发起窗回声，仍实时推送给另一端 tab-B
            mvc.perform(post("/api/tasks/t400/subs/s3/move")
                    .header("Test-Member", "alice")
                    .header(TaskChangeAdvice.CLIENT_ID_HEADER, "tab-A"));
            assertThat(tabA.getResponse().getContentAsString())
                    .doesNotContain("{\"taskId\":\"t400\",\"action\":\"upsert\"}");
            assertThat(tabB.getResponse().getContentAsString())
                    .contains("event:changed\ndata:{\"taskId\":\"t400\",\"action\":\"upsert\"}");
        } finally {
            stream.close();
        }
    }

    @Test
    @SuppressWarnings("unchecked")
    void compressionAndNginxTemplatesEnforceSseGuardEdgeCacheAndLiveKitSafety() throws IOException {
        Path root = resolveRepoRoot();

        // (1) application.yml & application-prod.yml: 全环境 gzip 启用且严格排除 text/event-stream
        Yaml yaml = new Yaml();
        Map<String, Object> appYaml = yaml.load(Files.readString(
                root.resolve("wao-server/src/main/resources/application.yml"), StandardCharsets.UTF_8));
        Map<String, Object> serverSection = (Map<String, Object>) appYaml.get("server");
        Map<String, Object> compression = (Map<String, Object>) serverSection.get("compression");
        assertThat(compression).isNotNull();
        assertThat(compression.get("enabled")).isEqualTo(Boolean.TRUE);
        assertThat(String.valueOf(compression.get("min-response-size"))).isEqualTo("1KB");
        String mimeTypes = String.valueOf(compression.get("mime-types"));
        assertThat(mimeTypes)
                .contains("application/json")
                .contains("text/plain")
                .contains("text/markdown")
                .contains("text/html")
                .contains("text/css")
                .contains("application/javascript")
                .contains("image/svg+xml")
                .doesNotContain("text/event-stream");

        Map<String, Object> prodYaml = yaml.load(Files.readString(
                root.resolve("wao-server/src/main/resources/application-prod.yml"), StandardCharsets.UTF_8));
        Map<String, Object> prodServer = (Map<String, Object>) prodYaml.get("server");
        if (prodServer != null && prodServer.get("compression") instanceof Map<?, ?> prodCompression) {
            assertThat(String.valueOf(prodCompression.get("mime-types")))
                    .contains("text/markdown", "text/html", "text/css", "application/javascript", "image/svg+xml")
                    .doesNotContain("text/event-stream");
            assertThat(String.valueOf(prodCompression.get("min-response-size"))).isEqualTo("1KB");
        }

        // (2) deploy/nginx/wao.wayuwa.cn.conf.template: SSE 独立块、gzip 护栏与 LiveKit 护栏
        String mainNginx = Files.readString(
                root.resolve("deploy/nginx/wao.wayuwa.cn.conf.template"), StandardCharsets.UTF_8);
        assertThat(mainNginx).contains("gzip_comp_level 5;");
        String mainGzipLine = extractSingleLine(mainNginx, "gzip_types ");
        assertThat(mainGzipLine).contains("text/markdown").doesNotContain("text/event-stream");

        for (String sseLocation : List.of("location = /api/task-changes", "location = /api/conversations/events")) {
            String block = extractBlock(mainNginx, sseLocation);
            assertThat(block)
                    .contains("proxy_pass https://wao_gateway;")
                    .contains("proxy_http_version 1.1;")
                    .contains("proxy_set_header Connection \"\";")
                    .contains("proxy_buffering off;")
                    .contains("proxy_cache off;")
                    .contains("proxy_read_timeout 3600s;")
                    .contains("proxy_next_upstream off;")
                    .contains("gzip off;");
        }

        // LiveKit 护栏：主模板保持 external-apps include 且不拦截/削弱 /livekit-rtc/；如模板存在该块则须保留 WS 头
        assertThat(mainNginx).contains("include /etc/nginx/wao-external-apps.d/*.conf;");
        if (mainNginx.contains("/livekit-rtc/")) {
            String liveKitBlock = extractBlock(mainNginx, "/livekit-rtc/");
            assertThat(liveKitBlock).contains("Upgrade").contains("Connection");
        }
        // 核对仓内 wao-gateway 的 /livekit-rtc/** WebSocket 反代配置完整无损
        Path gatewayLiveKitConfig = root.resolve("wao-gateway/src/main/java/cn/wayuwa/wao/gateway/config/LiveKitGatewayConfig.java");
        Path gatewayAppYaml = root.resolve("wao-gateway/src/main/resources/application.yml");
        assertThat(Files.readString(gatewayLiveKitConfig, StandardCharsets.UTF_8))
                .contains("\"/livekit-rtc/**\"")
                .contains("stripPrefix(1)");
        assertThat(Files.readString(gatewayAppYaml, StandardCharsets.UTF_8))
                .contains("max-frame-payload-length:")
                .contains("response-timeout-ms: ${WAO_MEDIA_LIVEKIT_RESPONSE_TIMEOUT_MS:-1}");

        // (3) deploy/nginx/public-node.conf.template: 放行 If-None-Match / ETag、去硬编码 no-store、gzip 含 text/markdown
        String edgeNginx = Files.readString(
                root.resolve("deploy/nginx/public-node.conf.template"), StandardCharsets.UTF_8);
        assertThat(edgeNginx).contains("gzip_comp_level 5;");
        String edgeGzipLine = extractSingleLine(edgeNginx, "gzip_types ");
        assertThat(edgeGzipLine).contains("text/markdown").doesNotContain("text/event-stream");

        String edgeApiBlock = extractBlock(edgeNginx, "location ~ ^/api/(?:edge/");
        assertThat(edgeApiBlock)
                .contains("Access-Control-Allow-Headers")
                .contains("If-None-Match")
                .contains("Access-Control-Expose-Headers")
                .contains("ETag")
                .doesNotContain("add_header Cache-Control \"no-store\"");
    }

    private static Path resolveRepoRoot() {
        Path current = Path.of("").toAbsolutePath();
        for (int i = 0; i < 6 && current != null; i++) {
            if (Files.exists(current.resolve("deploy/nginx/wao.wayuwa.cn.conf.template"))) {
                return current;
            }
            current = current.getParent();
        }
        throw new IllegalStateException("Cannot locate repository root containing deploy/nginx/wao.wayuwa.cn.conf.template");
    }

    private static String extractSingleLine(String content, String prefix) {
        for (String line : content.split("\\R")) {
            if (line.trim().startsWith(prefix)) {
                return line.trim();
            }
        }
        throw new AssertionError("Missing line starting with: " + prefix);
    }

    private static String extractBlock(String content, String headerFragment) {
        int start = content.indexOf(headerFragment);
        assertThat(start).as("Block containing %s must exist", headerFragment).isGreaterThanOrEqualTo(0);
        int openBrace = content.indexOf('{', start);
        assertThat(openBrace).isGreaterThan(start);
        int depth = 0;
        for (int i = openBrace; i < content.length(); i++) {
            char ch = content.charAt(i);
            if (ch == '{') depth++;
            else if (ch == '}') {
                depth--;
                if (depth == 0) {
                    return content.substring(start, i + 1);
                }
            }
        }
        throw new AssertionError("Unclosed block for: " + headerFragment);
    }

    private static int countOccurrences(String haystack, String needle) {
        int count = 0;
        int idx = 0;
        while ((idx = haystack.indexOf(needle, idx)) >= 0) {
            count++;
            idx += needle.length();
        }
        return count;
    }

    private static <T> ObjectProvider<T> staticProvider(T instance) {
        return new ObjectProvider<>() {
            @Override public T getObject(Object... args) { return instance; }
            @Override public T getIfAvailable() { return instance; }
            @Override public T getIfUnique() { return instance; }
            @Override public T getObject() { return instance; }
        };
    }
}
