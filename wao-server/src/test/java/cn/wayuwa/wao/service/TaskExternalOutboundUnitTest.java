package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.VaultCryptoService;
import cn.wayuwa.wao.domain.TaskExternalOutboundConfigEntity;
import cn.wayuwa.wao.dto.CommentDto;
import cn.wayuwa.wao.dto.SaveTaskExternalOutboundConfigRequest;
import cn.wayuwa.wao.dto.TaskExternalOutboundConfigDto;
import cn.wayuwa.wao.mapper.TaskExternalOutboundConfigMapper;
import cn.wayuwa.wao.service.ExternalTaskSyncDescriptionFormatter.CommentSummary;
import cn.wayuwa.wao.service.TaskExternalOutboundHttpClient.SendResult;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpServer;
import java.io.OutputStream;
import java.net.Inet6Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

/**
 * 外部任务同步出站核心组件单元测试：Markdown 投影、评论倒序摘要、SSRF 防护与 HTTP 重试策略。
 */
class TaskExternalOutboundUnitTest {

    private final ExternalTaskSyncDescriptionFormatter formatter = new ExternalTaskSyncDescriptionFormatter();

    @Test
    void markdownToPlainTextStripsSyncBlockAndFormatsTablesImagesLinksAndLists() {
        String md = """
                ## 排查进展

                - **现象**：核心接口 `task_external_sync` 超时
                - [x] 已抓包定位，详见 [监控面板](https://monitor.example.com/p/1)
                - 附件截图：![报错曲线](/api/images/img_101/raw) 以及 ![图片](/api/images/img_102/raw)

                | 节点 | 状态 | 说明 |
                | --- | :---: | ---: |
                | **node-1** | 异常 | 丢包 `3.2%` |
                | node-2 | 正常 | - |

                ```bash
                ping -c 3 10.0.0.1
                ```

                ---

                **飞书工单同步信息**

                - 工单编号：Amer2026123031
                - 飞书记录 ID：rec_abc
                """;

        String plain = formatter.toFeishuPlainText(md);
        assertThat(plain)
                .contains("排查进展")
                .contains("- 现象：核心接口 task_external_sync 超时")
                .contains("- [x] 已抓包定位，详见 监控面板 (https://monitor.example.com/p/1)")
                .contains("[图片: 报错曲线]")
                .contains("以及 [图片]")
                .contains("节点 | 状态 | 说明")
                .contains("node-1 | 异常 | 丢包 3.2%")
                .contains("node-2 | 正常 | -")
                .contains("ping -c 3 10.0.0.1")
                .doesNotContain("**")
                .doesNotContain("##")
                .doesNotContain("```")
                .doesNotContain("飞书工单同步信息")
                .doesNotContain("Amer2026123031")
                .doesNotContain("/api/images/img_101/raw");
    }

    @Test
    void formatLatestCommentsSortsNewestFirstLimitsToFiveReplacesImagesAndTruncates() {
        List<CommentDto> comments = List.of(
                new CommentDto("c1", "wg", "2026-12-31T09:00:00+08:00", "第一条旧评论"),
                new CommentDto("c2", "wd", "2026-12-31T10:00:00+08:00", "第二条评论"),
                new CommentDto("c3", "wg", "2026-12-31T11:00:00+08:00", "第三条评论"),
                new CommentDto("c4", "wd", "2026-12-31T12:00:00+08:00", "第四条评论"),
                new CommentDto("c5", "wg", "2026-12-31T13:00:00+08:00", "第五条评论"),
                new CommentDto("c6", "wd", "2026-12-31T14:30:00+08:00", "最新评论\n![图片](/api/images/abc123/raw)")
        );
        Map<String, String> names = Map.of("wd", "娃弟", "wg", "娃哥");

        CommentSummary summary = formatter.formatLatestComments(comments, id -> names.getOrDefault(id, id));
        String[] lines = summary.latestCommentsText().split("\n");
        assertThat(lines).hasSize(5);
        assertThat(lines[0]).isEqualTo("[12-31 14:30] 娃弟：最新评论 [图片]");
        assertThat(lines[1]).isEqualTo("[12-31 13:00] 娃哥：第五条评论");
        assertThat(lines[4]).isEqualTo("[12-31 10:00] 娃弟：第二条评论");
        assertThat(summary.latestCommentsText()).doesNotContain("第一条旧评论");
        assertThat(summary.latestComment()).isEqualTo("[12-31 14:30] 娃弟：最新评论 [图片]");

        // 超长评论截断保护
        CommentDto huge = new CommentDto("c7", "unknown_user", "2026-12-31T15:00:00+08:00", "长进展".repeat(1000));
        CommentSummary truncated = formatter.formatLatestComments(List.of(huge), id -> names.getOrDefault(id, id));
        assertThat(truncated.latestCommentsText().length()).isLessThanOrEqualTo(2_000);
        assertThat(truncated.latestComment().length()).isLessThanOrEqualTo(300);
        assertThat(truncated.latestComment()).startsWith("[12-31 15:00] unknown_user：");
    }

    @Test
    void urlValidatorEnforcesHttpsAllowlistSsrfAndTestSwitchIsolation() throws Exception {
        TaskExternalOutboundProperties prodProps = new TaskExternalOutboundProperties(
                true, 0, 3000, 8000, 3, 10, "feishu.cn,larksuite.com", false);

        TaskExternalOutboundUrlValidator publicValidator = new TaskExternalOutboundUrlValidator(
                prodProps, host -> new InetAddress[]{InetAddress.getByName("110.242.68.66")});

        // 合法飞书 HTTPS 地址放行并脱敏
        URI ok = publicValidator.validate("https://www.feishu.cn/flow/api/trigger-webhook/secret_token_9876");
        assertThat(ok.getHost()).isEqualTo("www.feishu.cn");
        assertThat(publicValidator.maskUrl(ok.toString()))
                .isEqualTo("https://www.feishu.cn/flow/api/trigger-webhook/••••9876")
                .doesNotContain("secret_token");

        // 协议、端口、userinfo、非白名单域名（含无点号前缀拼接 evilfeishu.cn）及超 2048 UTF-8 字节一律拒绝
        String overUtf8BytesUrl = "https://www.feishu.cn/flow/" + "中".repeat(700); // 700*3 = 2100 UTF-8 bytes
        for (String badUrl : List.of(
                "http://www.feishu.cn/flow/api/trigger-webhook/abc",
                "file:///etc/passwd",
                "https://user:pass@www.feishu.cn/flow/api/trigger-webhook/abc",
                "https://www.feishu.cn:8443/flow/api/trigger-webhook/abc",
                "https://evil.example.com/webhook/abc",
                "https://evilfeishu.cn/hook",
                "https://feishu.cn.evil.com/webhook/abc",
                "http://127.0.0.1:18080/hook",
                overUtf8BytesUrl)) {
            assertThatThrownBy(() -> publicValidator.validate(badUrl))
                    .as("Expected SSRF/policy block for %s", badUrl)
                    .isInstanceOf(BadRequestException.class);
        }

        // DNS 解析到私网 / 回环 / 链路本地 / 云元数据 / CGNAT / IPv6 ULA / NAT64 / 6to4 / Teredo / Discard / Doc 一律拦截
        for (String privateIp : List.of(
                "127.0.0.1", "10.0.0.1", "172.16.0.5", "192.168.1.10",
                "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1",
                "::1", "fc00::1", "fd12:3456::1", "fe80::1",
                "64:ff9b::7f00:1", "2002:7f00:1::1", "2001:0000:4136:e378::1",
                "100::1", "2001:db8::1")) {
            TaskExternalOutboundUrlValidator ssrfValidator = new TaskExternalOutboundUrlValidator(
                    prodProps, host -> new InetAddress[]{InetAddress.getByName(privateIp)});
            assertThatThrownBy(() -> ssrfValidator.validate("https://www.feishu.cn/flow/api/trigger-webhook/abc"))
                    .as("Expected SSRF block when DNS resolves to %s", privateIp)
                    .isInstanceOf(BadRequestException.class);
        }

        // 真实 16 字节 IPv4-mapped Inet6Address (::ffff:127.0.0.1) 必须被显式拦截
        byte[] mappedLoopbackBytes = new byte[]{
                0, 0, 0, 0, 0, 0, 0, 0, 0, 0, (byte) 0xFF, (byte) 0xFF, 127, 0, 0, 1
        };
        Inet6Address realIpv4MappedV6 = Inet6Address.getByAddress("mapped-loopback", mappedLoopbackBytes, 0);
        assertThat(realIpv4MappedV6).isInstanceOf(Inet6Address.class);
        assertThat(realIpv4MappedV6.getAddress()).hasSize(16);
        TaskExternalOutboundUrlValidator mappedV6Validator = new TaskExternalOutboundUrlValidator(
                prodProps, host -> new InetAddress[]{realIpv4MappedV6});
        assertThatThrownBy(() -> mappedV6Validator.validate("https://www.feishu.cn/flow/api/trigger-webhook/abc"))
                .isInstanceOf(BadRequestException.class);

        // P2-2: 紧急禁用 PUT {"enabled": false} 时不应对既有 URL 触发在线 DNS 解析
        TaskExternalOutboundConfigMapper cfgMapper = Mockito.mock(TaskExternalOutboundConfigMapper.class);
        VaultCryptoService crypto = new VaultCryptoService(Base64.getEncoder().encodeToString(new byte[32]));
        VaultCryptoService.Encrypted encUrl = crypto.encrypt("https://www.feishu.cn/flow/api/trigger-webhook/existing_1234");
        TaskExternalOutboundConfigEntity existing = new TaskExternalOutboundConfigEntity();
        existing.setId("eos_1");
        existing.setProjectId("p1");
        existing.setSourceType("feishu_bitable");
        existing.setSourceTableId("tbl1");
        existing.setEnabled(true);
        existing.setWebhookUrlCiphertext(encUrl.ciphertext());
        existing.setWebhookUrlNonce(encUrl.nonce());
        existing.setTimeoutMs(8000);
        existing.setMaxRetries(3);
        Mockito.when(cfgMapper.findByProjectAndSource("p1", "feishu_bitable")).thenReturn(existing);

        AtomicInteger dnsCalls = new AtomicInteger();
        TaskExternalOutboundUrlValidator failingDnsValidator = new TaskExternalOutboundUrlValidator(
                prodProps, host -> {
                    dnsCalls.incrementAndGet();
                    throw new UnknownHostException("simulated DNS outage");
                });
        TaskExternalOutboundConfigService cfgService = new TaskExternalOutboundConfigService(
                cfgMapper, crypto, failingDnsValidator,
                Mockito.mock(TaskExternalOutboundHttpClient.class), prodProps, new ObjectMapper());
        TaskExternalOutboundConfigDto disabledDto = cfgService.save("p1",
                new SaveTaskExternalOutboundConfigRequest(null, null, false, null, null, null, null, null));
        assertThat(disabledDto.enabled()).isFalse();
        assertThat(dnsCalls.get()).isZero();

        // 测试开关仅放行本机回环，仍拒绝私网/非白名单外部地址
        TaskExternalOutboundProperties testProps = new TaskExternalOutboundProperties(
                true, 0, 3000, 8000, 3, 10, "feishu.cn,larksuite.com", true);
        TaskExternalOutboundUrlValidator testValidator = new TaskExternalOutboundUrlValidator(
                testProps, host -> new InetAddress[]{InetAddress.getByName("10.0.0.1")});
        assertThat(testValidator.validate("http://127.0.0.1:18080/mock").getHost()).isEqualTo("127.0.0.1");
        assertThatThrownBy(() -> testValidator.validate("http://10.0.0.1:8080/internal"))
                .isInstanceOf(BadRequestException.class);
        assertThatThrownBy(() -> testValidator.validate("https://evil.example.com/hook"))
                .isInstanceOf(BadRequestException.class);
    }

    @Test
    void httpClientRetries429And5xxStopsOn4xxAndRejectsRedirects() throws Exception {
        TaskExternalOutboundProperties props = new TaskExternalOutboundProperties(
                true, 0, 2000, 5000, 3, 5, "feishu.cn,larksuite.com", true);
        TaskExternalOutboundUrlValidator validator = new TaskExternalOutboundUrlValidator(props);
        List<Long> sleptMs = new CopyOnWriteArrayList<>();
        TaskExternalOutboundHttpClient client = new TaskExternalOutboundHttpClient(
                props, validator,
                java.net.http.HttpClient.newBuilder()
                        .connectTimeout(java.time.Duration.ofSeconds(2))
                        .followRedirects(java.net.http.HttpClient.Redirect.NEVER)
                        .build(),
                sleptMs::add);

        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        AtomicInteger retryHits = new AtomicInteger();
        AtomicInteger clientErrHits = new AtomicInteger();
        AtomicInteger redirectHits = new AtomicInteger();
        AtomicInteger redirectTargetHits = new AtomicInteger();
        List<String> receivedAuth = new CopyOnWriteArrayList<>();

        server.createContext("/retry-then-ok", ex -> {
            receivedAuth.add(ex.getRequestHeaders().getFirst("Authorization"));
            int n = retryHits.incrementAndGet();
            int code = n == 1 ? 429 : (n == 2 ? 503 : 200);
            byte[] body = ("{\"code\":" + code + "}").getBytes(StandardCharsets.UTF_8);
            ex.sendResponseHeaders(code, body.length);
            try (OutputStream out = ex.getResponseBody()) { out.write(body); }
        });
        server.createContext("/client-400", ex -> {
            clientErrHits.incrementAndGet();
            byte[] body = "{\"error\":\"bad\"}".getBytes(StandardCharsets.UTF_8);
            ex.sendResponseHeaders(400, body.length);
            try (OutputStream out = ex.getResponseBody()) { out.write(body); }
        });
        server.createContext("/redirect-302", ex -> {
            redirectHits.incrementAndGet();
            ex.getResponseHeaders().add("Location", "http://127.0.0.1:" + server.getAddress().getPort() + "/secret-target");
            ex.sendResponseHeaders(302, -1);
            ex.close();
        });
        server.createContext("/secret-target", ex -> {
            redirectTargetHits.incrementAndGet();
            ex.sendResponseHeaders(200, -1);
            ex.close();
        });
        server.start();

        try {
            int port = server.getAddress().getPort();
            // 1. 429 -> 503 -> 200 指数退避重试成功并携带 Bearer 头
            SendResult retryRes = client.postJson(
                    "http://127.0.0.1:" + port + "/retry-then-ok",
                    "my-secret-bearer",
                    "{\"ok\":true}",
                    3000,
                    3);
            assertThat(retryRes.success()).isTrue();
            assertThat(retryRes.httpStatus()).isEqualTo(200);
            assertThat(retryRes.attempts()).isEqualTo(3);
            assertThat(retryHits.get()).isEqualTo(3);
            assertThat(receivedAuth).containsOnly("Bearer my-secret-bearer");
            assertThat(sleptMs).containsExactly(5L, 10L);

            // 2. 400 客户端错误立即终止不重试
            SendResult badRes = client.postJson(
                    "http://127.0.0.1:" + port + "/client-400", null, "{}", 3000, 3);
            assertThat(badRes.success()).isFalse();
            assertThat(badRes.httpStatus()).isEqualTo(400);
            assertThat(badRes.attempts()).isEqualTo(1);
            assertThat(clientErrHits.get()).isEqualTo(1);

            // 3. 302 重定向被 Redirect.NEVER 阻断，不跟随跳转且不重试
            SendResult redirectRes = client.postJson(
                    "http://127.0.0.1:" + port + "/redirect-302", null, "{}", 3000, 3);
            assertThat(redirectRes.success()).isFalse();
            assertThat(redirectRes.httpStatus()).isEqualTo(302);
            assertThat(redirectRes.attempts()).isEqualTo(1);
            assertThat(redirectRes.errorSummary()).contains("http_redirect_rejected");
            assertThat(redirectHits.get()).isEqualTo(1);
            assertThat(redirectTargetHits.get()).isZero();
        } finally {
            server.stop(0);
        }

        // 4. 网络连接失败（服务已停）按指数退避重试至上限，且错误摘要仅含异常类名不泄露 URL/令牌
        int closedPort = server.getAddress().getPort();
        sleptMs.clear();
        SendResult netErr = client.postJson(
                "http://127.0.0.1:" + closedPort + "/secret-path-never-log",
                "secret-token-never-log",
                "{\"title\":\"secret-body\"}",
                2000,
                2);
        assertThat(netErr.success()).isFalse();
        assertThat(netErr.httpStatus()).isNull();
        assertThat(netErr.attempts()).isEqualTo(3);
        assertThat(sleptMs).containsExactly(5L, 10L);
        assertThat(netErr.errorSummary())
                .startsWith("network_error:")
                .doesNotContain("secret-path-never-log")
                .doesNotContain("secret-token-never-log")
                .doesNotContain("secret-body");
    }
}
