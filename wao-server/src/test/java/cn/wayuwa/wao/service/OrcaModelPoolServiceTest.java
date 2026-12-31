package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.GlobalExceptionHandler;
import cn.wayuwa.wao.controller.AskAiModelController;
import cn.wayuwa.wao.service.OrcaCliProcess.AgentModelsRaw;
import cn.wayuwa.wao.service.OrcaCliProcess.DiscoveredModelRaw;
import cn.wayuwa.wao.service.OrcaCliProcess.InstalledAgent;
import java.io.IOException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.BooleanSupplier;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.mock.env.MockEnvironment;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class OrcaModelPoolServiceTest {
    private static final String SECRET_PAIRING = "orca://pair?host=127.0.0.1&port=49999&token=TOP_SECRET_PAIRING_TOKEN";

    private MutableClock clock;
    private MockEnvironment env;
    private StubOrcaModelPoolService service;

    @BeforeEach
    void setup() {
        clock = new MutableClock(Instant.parse("2026-12-30T03:00:00Z"));
        env = new MockEnvironment()
                .withProperty("wao.ai.local-notes.provider", "orca")
                .withProperty("wao.ai.orca.pairing-code", SECRET_PAIRING)
                .withProperty("wao.ai.orca.model-cache-ttl-seconds", "300")
                .withProperty("wao.ai.orca.cooldown-seconds", "180")
                .withProperty("wao.ai.orca.auth-cooldown-seconds", "300");
        service = new StubOrcaModelPoolService(env, clock);
    }

    @Test
    void ttlCacheRefreshAndGracefulStaleDegradationWithoutLeakingSecrets() {
        var first = service.catalog();
        assertThat(first.healthy()).isTrue();
        assertThat(first.stale()).isFalse();
        assertThat(first.groups()).hasSize(2);
        assertThat(first.groups().get(0).agent()).isEqualTo("antigravity");
        assertThat(first.groups().get(1).agent()).isEqualTo("codex");
        assertThat(service.fetchCalls.get()).isEqualTo(1);

        // TTL 内命中缓存，不重复调用 CLI
        clock.advance(Duration.ofSeconds(120));
        assertThat(service.catalog().healthy()).isTrue();
        assertThat(service.fetchCalls.get()).isEqualTo(1);

        // 刷新失败（错误夹带配对码与本机路径）时保留旧快照、明确标出 stale/unhealthy 且绝不泄露敏感信息
        service.failDiscovery = new IOException("dial failed " + SECRET_PAIRING + " C:\\Users\\wobus\\secret.key");
        var degraded = service.refreshCatalog();
        assertThat(service.fetchCalls.get()).isEqualTo(2);
        assertThat(degraded.healthy()).isFalse();
        assertThat(degraded.stale()).isTrue();
        assertThat(degraded.groups()).hasSize(2);
        assertThat(degraded.statusMessage())
                .doesNotContain("TOP_SECRET_PAIRING_TOKEN")
                .doesNotContain("C:\\Users\\wobus");

        // 恢复后再次刷新回到健康态
        service.failDiscovery = null;
        var recovered = service.refreshCatalog();
        assertThat(recovered.healthy()).isTrue();
        assertThat(recovered.stale()).isFalse();
    }

    @Test
    void autoModeInterleavesPoolsAndFailsOverAcrossAntigravityAndCodexOnQuotaAuthTimeout() {
        // 1) auto 模式首推 antigravity 默认模型；模拟额度耗尽 → 自动冷却并跨池切换到 codex 默认模型
        service.scriptedFailures.put("antigravity:gemini-4-neon",
                new OrcaModelPoolService.ModelInvocationException(
                        OrcaModelPoolService.FailureKind.QUOTA_EXHAUSTED, "429 usage limit exceeded"));

        var res = service.executeWithFailover("run-1", "你好", "auto", "medium", Duration.ofSeconds(60), () -> false);
        assertThat(res.text()).isEqualTo("ok:codex:gpt-6-luna");
        assertThat(res.meta().requestedModel()).isEqualTo("auto");
        assertThat(res.meta().usedAgent()).isEqualTo("codex");
        assertThat(res.meta().usedModel()).isEqualTo("gpt-6-luna");
        assertThat(res.meta().usedModelLabel()).isEqualTo("GPT-6-Luna");
        assertThat(res.meta().fallbackTriggered()).isTrue();
        assertThat(res.meta().fallbackReason()).isEqualTo("quota_exhausted");
        assertThat(res.meta().fallbackNotice()).contains("已自动切换至 GPT-6-Luna").contains("额度受限");

        // 确认失败模型已进入冷却状态并在目录 API 中如实暴露
        var catalog = service.catalog();
        var neon = catalog.groups().get(0).models().stream()
                .filter(m -> m.modelId().equals("gemini-4-neon")).findFirst().orElseThrow();
        assertThat(neon.available()).isFalse();
        assertThat(neon.status()).isEqualTo("cooling_down");
        assertThat(neon.cooldownRemainingSeconds()).isGreaterThan(0);
        assertThat(neon.cooldownReason()).contains("额度受限");

        // 2) 下次请求显式选择正在冷却的模型，直接跳过冷却模型跨池切到健康模型
        service.attempted.clear();
        var res2 = service.executeWithFailover("run-2", "问题2", "antigravity:gemini-4-neon", "medium", Duration.ofSeconds(60), () -> false);
        assertThat(service.attempted).containsExactly("codex:gpt-6-luna");
        assertThat(res2.meta().fallbackTriggered()).isTrue();
        assertThat(res2.meta().usedAgent()).isEqualTo("codex");
        assertThat(res2.meta().fallbackNotice()).contains("冷却中");

        // 3) 冷却时间过后自动恢复可用
        clock.advance(Duration.ofSeconds(181));
        var afterCooldown = service.catalog().groups().get(0).models().stream()
                .filter(m -> m.modelId().equals("gemini-4-neon")).findFirst().orElseThrow();
        assertThat(afterCooldown.available()).isTrue();
        assertThat(afterCooldown.status()).isEqualTo("available");
    }

    @Test
    void explicitCodexAuthFailureFailsOverToAntigravityAndAllFailureProducesClearMultiModelMessage() {
        // 显式选择 codex:gpt-6-luna，返回登录失效 → 自动切到 antigravity:gemini-4-neon
        service.scriptedFailures.put("codex:gpt-6-luna",
                new OrcaModelPoolService.ModelInvocationException(
                        OrcaModelPoolService.FailureKind.AUTH_REQUIRED, "401 unauthorized login required"));

        var res = service.executeWithFailover("run-auth", "测试", "codex:gpt-6-luna", null, Duration.ofSeconds(60), () -> false);
        assertThat(res.meta().usedAgent()).isEqualTo("antigravity");
        assertThat(res.meta().usedModel()).isEqualTo("gemini-4-neon");
        assertThat(res.meta().fallbackTriggered()).isTrue();
        assertThat(res.meta().fallbackReason()).isEqualTo("auth_required");
        assertThat(res.meta().fallbackNotice()).contains("Gemini Neon").contains("登录状态异常");

        // 所有模型均超时或失败时给出清晰准确的多模型重试提示（不含旧 Codex 写死文案与任何凭据）
        service.scriptedFailures.put("antigravity:gemini-4-neon",
                new OrcaModelPoolService.ModelInvocationException(OrcaModelPoolService.FailureKind.TIMEOUT, "timed_out"));
        service.scriptedFailures.put("antigravity:gemini-4-carbon",
                new OrcaModelPoolService.ModelInvocationException(OrcaModelPoolService.FailureKind.QUOTA_EXHAUSTED, "quota"));
        service.scriptedFailures.put("codex:gpt-5.6-luna",
                new OrcaModelPoolService.ModelInvocationException(OrcaModelPoolService.FailureKind.EXECUTION_ERROR, "error " + SECRET_PAIRING));

        assertThatThrownBy(() -> service.executeWithFailover("run-all-fail", "测试", "auto", null, Duration.ofSeconds(60), () -> false))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("已依次尝试")
                .hasMessageContaining("模型选择器")
                .hasMessageNotContaining("ChatGPT 登录")
                .hasMessageNotContaining("TOP_SECRET_PAIRING_TOKEN");
    }

    @Test
    void providerRollbackSwitchRespectsCodexMode() {
        env.setProperty("wao.ai.local-notes.provider", "codex");
        assertThat(service.shouldUseOrca()).isFalse();

        env.setProperty("wao.ai.local-notes.provider", "orca");
        assertThat(service.shouldUseOrca()).isTrue();

        env.setProperty("wao.ai.local-notes.provider", "auto");
        assertThat(service.shouldUseOrca()).isTrue();
    }

    @Test
    void controllerRequiresAuthReturnsNoStoreAndNeverExposesPairingCode() throws Exception {
        CurrentMember member = mock(CurrentMember.class);
        when(member.id(any())).thenReturn(null).thenReturn("wg").thenReturn("wg");
        var mvc = MockMvcBuilders.standaloneSetup(new AskAiModelController(service, member))
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();

        mvc.perform(get("/api/assistant/ask-models"))
                .andExpect(status().isUnauthorized());

        var first = mvc.perform(get("/api/assistant/ask-models"))
                .andExpect(status().isOk())
                .andExpect(header().exists("ETag"))
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data.defaultSelection").value("auto"))
                .andExpect(jsonPath("$.data.groups[0].agent").value("antigravity"))
                .andReturn();
        assertThat(first.getResponse().getHeader("Cache-Control")).contains("private").contains("no-cache");
        String body = first.getResponse().getContentAsString();
        assertThat(body).doesNotContain("TOP_SECRET_PAIRING_TOKEN").doesNotContain("orca://pair");

        mvc.perform(post("/api/assistant/ask-models/refresh"))
                .andExpect(status().isOk())
                .andExpect(header().string("Cache-Control", "no-store"))
                .andExpect(jsonPath("$.data.healthy").value(true));
    }

    private static final class StubOrcaModelPoolService extends OrcaModelPoolService {
        final AtomicInteger fetchCalls = new AtomicInteger();
        final List<String> attempted = new ArrayList<>();
        final java.util.Map<String, ModelInvocationException> scriptedFailures = new java.util.HashMap<>();
        Exception failDiscovery;

        StubOrcaModelPoolService(MockEnvironment env, Clock clock) {
            super(env, clock);
        }

        @Override
        protected List<InstalledAgent> fetchInstalledAgents() throws Exception {
            fetchCalls.incrementAndGet();
            if (failDiscovery != null) throw failDiscovery;
            return List.of(
                    new InstalledAgent("codex", "Codex", true),
                    new InstalledAgent("antigravity", "Antigravity", false));
        }

        @Override
        protected List<AgentModelsRaw> fetchModelsCatalog() throws Exception {
            if (failDiscovery != null) throw failDiscovery;
            return List.of(
                    new AgentModelsRaw("codex", "probe", List.of(
                            new DiscoveredModelRaw("gpt-6-luna", "GPT-6-Luna", "Fast", true, "medium", List.of("low", "medium", "high")),
                            new DiscoveredModelRaw("gpt-5.6-luna", "GPT-5.6-Luna", "Legacy", false, "medium", List.of("low", "medium"))),
                            1798600959003L),
                    new AgentModelsRaw("antigravity", "live-session", List.of(
                            new DiscoveredModelRaw("gemini-4-neon", "Gemini Neon", "", true, "high", List.of("low", "medium", "high")),
                            new DiscoveredModelRaw("gemini-4-carbon", "Gemini Carbon", "", false, "medium", List.of("low", "medium", "high"))),
                            1798601071175L));
        }

        @Override
        protected String executeSingleModel(
                DiscoveredModel model,
                String prompt,
                String effort,
                Duration timeout,
                BooleanSupplier cancelled) throws Exception {
            attempted.add(model.key());
            ModelInvocationException fail = scriptedFailures.get(model.key());
            if (fail != null) throw fail;
            return "ok:" + model.key();
        }
    }

    private static final class MutableClock extends Clock {
        private final AtomicReference<Instant> current;

        MutableClock(Instant initial) {
            this.current = new AtomicReference<>(initial);
        }

        void advance(Duration delta) {
            current.updateAndGet(t -> t.plus(delta));
        }

        @Override public java.time.ZoneId getZone() { return ZoneOffset.UTC; }
        @Override public Clock withZone(java.time.ZoneId zone) { return this; }
        @Override public Instant instant() { return current.get(); }
    }
}
