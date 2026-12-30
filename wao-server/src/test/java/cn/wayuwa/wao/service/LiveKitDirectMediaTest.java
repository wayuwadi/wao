package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.GlobalExceptionHandler;
import cn.wayuwa.wao.config.DirectMediaProperties;
import cn.wayuwa.wao.config.LiveKitMediaProperties;
import cn.wayuwa.wao.controller.DirectMediaController;
import cn.wayuwa.wao.domain.MemberEntity;
import cn.wayuwa.wao.mapper.ConversationConversionMapper;
import cn.wayuwa.wao.mapper.ConversationMapper;
import cn.wayuwa.wao.mapper.ConversationMapper.Access;
import cn.wayuwa.wao.mapper.MemberMapper;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;
import org.springframework.boot.context.properties.bind.Binder;
import org.springframework.boot.context.properties.source.MapConfigurationPropertySource;
import org.springframework.http.converter.json.Jackson2ObjectMapperBuilder;
import org.springframework.http.converter.json.MappingJackson2HttpMessageConverter;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/**
 * LiveKit SFU 令牌签发、transportMode 回退、防 IDOR 与密钥零泄露验证。
 */
class LiveKitDirectMediaTest {
    private static final String ROOM = "dm-livekit-1";
    private static final String API_KEY = "APIwaoTestKey123";
    private static final String API_SECRET = "SUPER_SECRET_LIVEKIT_SIGNING_KEY_DO_NOT_LEAK_987654321";
    private static final String LIVEKIT_URL = "wss://wao.wayuwa.cn/livekit-rtc";
    private static final long FIXED_EPOCH_MS = 1_735_500_000_000L;

    private final ObjectMapper json = Jackson2ObjectMapperBuilder.json().build();
    private final ConversationMapper rooms = mock(ConversationMapper.class);
    private final ConversationConversionMapper conversions = mock(ConversationConversionMapper.class);
    private final MemberMapper members = mock(MemberMapper.class);
    private final CurrentMember current = mock(CurrentMember.class);
    private final Clock clock = Clock.fixed(Instant.ofEpochMilli(FIXED_EPOCH_MS), ZoneOffset.UTC);
    private ConversationEventStream stream;

    @BeforeEach
    void setUp() {
        stream = new ConversationEventStream(conversions, json);
        when(current.id(any())).thenAnswer(inv -> ((HttpServletRequest) inv.getArgument(0)).getHeader("X-Test-Member"));
        when(rooms.roomActiveParticipants(ROOM)).thenReturn(List.of("alice", "bob"));
        when(rooms.access(ROOM, "alice")).thenReturn(new Access(0, 0, "alice", true, false, "direct", false));
        when(rooms.access(ROOM, "bob")).thenReturn(new Access(0, 0, "alice", true, false, "direct", false));

        MemberEntity alice = new MemberEntity();
        alice.setId("alice");
        alice.setName("娃哥");
        when(members.selectById("alice")).thenReturn(alice);
    }

    @AfterEach
    void tearDown() {
        stream.close();
    }

    private MockMvc mvcWith(LiveKitMediaProperties liveKitProps) {
        DirectMediaSignalingService service = new DirectMediaSignalingService(
                rooms, stream, DirectMediaProperties.defaults(), liveKitProps, members, json, clock);
        return MockMvcBuilders.standaloneSetup(new DirectMediaController(current, service))
                .setControllerAdvice(new GlobalExceptionHandler())
                .setMessageConverters(new MappingJackson2HttpMessageConverter(json))
                .build();
    }

    @Test
    void issuesStandardLiveKitHs256JwtWithAllRequiredClaimsAndValidSignature() throws Exception {
        LiveKitMediaProperties props = new LiveKitMediaProperties(true, LIVEKIT_URL, API_KEY, API_SECRET, 900);
        MockMvc mvc = mvcWith(props);

        // /media/state 透出 transportMode = "livekit"
        mvc.perform(get("/api/conversations/{id}/media/state", ROOM).header("X-Test-Member", "alice"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data.transportMode").value("livekit"));

        MvcResult res = mvc.perform(post("/api/conversations/{id}/media/livekit-token", ROOM)
                        .header("X-Test-Member", "alice"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data.url").value(LIVEKIT_URL))
                .andExpect(jsonPath("$.data.roomName").value("wao-dm-" + ROOM))
                .andExpect(jsonPath("$.data.identity").value("alice"))
                .andExpect(jsonPath("$.data.expiresAt").value((FIXED_EPOCH_MS / 1000L + 900L) * 1000L))
                .andReturn();

        String rawBody = res.getResponse().getContentAsString(StandardCharsets.UTF_8);
        assertThat(rawBody).doesNotContain(API_SECRET);

        String token = json.readTree(rawBody).get("data").get("token").asText();
        String[] parts = token.split("\\.");
        assertThat(parts).hasSize(3);

        // 验证 JWT Header
        JsonNode header = json.readTree(Base64.getUrlDecoder().decode(parts[0]));
        assertThat(header.get("alg").asText()).isEqualTo("HS256");
        assertThat(header.get("typ").asText()).isEqualTo("JWT");

        // 验证 JWT Payload Claims
        JsonNode payload = json.readTree(Base64.getUrlDecoder().decode(parts[1]));
        long nowSec = FIXED_EPOCH_MS / 1000L;
        assertThat(payload.get("iss").asText()).isEqualTo(API_KEY);
        assertThat(payload.get("sub").asText()).isEqualTo("alice");
        assertThat(payload.get("name").asText()).isEqualTo("娃哥");
        assertThat(payload.get("nbf").asLong()).isEqualTo(nowSec);
        assertThat(payload.get("exp").asLong()).isEqualTo(nowSec + 900L);

        JsonNode video = payload.get("video");
        assertThat(video.get("roomJoin").asBoolean()).isTrue();
        assertThat(video.get("room").asText()).isEqualTo("wao-dm-" + ROOM);
        assertThat(video.get("canPublish").asBoolean()).isTrue();
        assertThat(video.get("canSubscribe").asBoolean()).isTrue();
        assertThat(video.get("canPublishData").asBoolean()).isTrue();

        // 独立重算 HS256 签名校验
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(API_SECRET.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
        String expectedSig = Base64.getUrlEncoder().withoutPadding()
                .encodeToString(mac.doFinal((parts[0] + "." + parts[1]).getBytes(StandardCharsets.UTF_8)));
        assertThat(parts[2]).isEqualTo(expectedSig);
    }

    @Test
    void fallsBackToUserIdAsDisplayNameWhenMemberRecordMissing() throws Exception {
        LiveKitMediaProperties props = new LiveKitMediaProperties(true, LIVEKIT_URL, API_KEY, API_SECRET, 600);
        MockMvc mvc = mvcWith(props);

        MvcResult res = mvc.perform(post("/api/conversations/{id}/media/livekit-token", ROOM)
                        .header("X-Test-Member", "bob"))
                .andExpect(status().isOk())
                .andReturn();
        String token = json.readTree(res.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .get("data").get("token").asText();
        JsonNode payload = json.readTree(Base64.getUrlDecoder().decode(token.split("\\.")[1]));
        assertThat(payload.get("sub").asText()).isEqualTo("bob");
        assertThat(payload.get("name").asText()).isEqualTo("bob");
    }

    @Test
    void enforcesAuthAndPreventsIdorWith403ForNonMembersAndUnknownRooms() throws Exception {
        LiveKitMediaProperties props = new LiveKitMediaProperties(true, LIVEKIT_URL, API_KEY, API_SECRET, 900);
        MockMvc mvc = mvcWith(props);

        // 未登录 → 401
        mvc.perform(post("/api/conversations/{id}/media/livekit-token", ROOM))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value(40100));

        // 他人私聊（非成员 IDOR 探测）→ 403
        when(rooms.roomActiveParticipants("other-dm")).thenReturn(List.of("carol", "dave"));
        mvc.perform(post("/api/conversations/{id}/media/livekit-token", "other-dm")
                        .header("X-Test-Member", "alice"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value(40300))
                .andExpect(jsonPath("$.data.errorCode").value("livekit_forbidden"));

        // 不存在的会话 → 403
        when(rooms.roomActiveParticipants("missing-dm")).thenReturn(List.of());
        mvc.perform(post("/api/conversations/{id}/media/livekit-token", "missing-dm")
                        .header("X-Test-Member", "alice"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value(40300));

        // 群聊/自我对话/话题房 → 400
        when(rooms.roomActiveParticipants("grp")).thenReturn(List.of("alice", "bob", "carol"));
        when(rooms.access("grp", "alice")).thenReturn(new Access(0, 0, "bob", false, false, "group", false));
        mvc.perform(post("/api/conversations/{id}/media/livekit-token", "grp")
                        .header("X-Test-Member", "alice"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value(40000));
    }

    @Test
    void degradesGracefullyToP2pWhenDisabledOrIncompleteWithoutLeakingSecret() throws Exception {
        Logger serviceLogger = (Logger) LoggerFactory.getLogger(DirectMediaSignalingService.class);
        ListAppender<ILoggingEvent> logAppender = new ListAppender<>();
        logAppender.start();
        serviceLogger.addAppender(logAppender);

        try {
            List<LiveKitMediaProperties> fallbackConfigs = List.of(
                    LiveKitMediaProperties.defaults(),
                    new LiveKitMediaProperties(false, LIVEKIT_URL, API_KEY, API_SECRET, 900),
                    new LiveKitMediaProperties(true, null, API_KEY, API_SECRET, 900),
                    new LiveKitMediaProperties(true, LIVEKIT_URL, null, API_SECRET, 900),
                    new LiveKitMediaProperties(true, LIVEKIT_URL, API_KEY, null, 900)
            );

            for (LiveKitMediaProperties cfg : fallbackConfigs) {
                assertThat(cfg.transportMode()).isEqualTo("p2p");
                assertThat(cfg.toString()).doesNotContain(API_SECRET);

                MockMvc mvc = mvcWith(cfg);
                MvcResult stateRes = mvc.perform(get("/api/conversations/{id}/media/state", ROOM)
                                .header("X-Test-Member", "alice"))
                        .andExpect(status().isOk())
                        .andExpect(jsonPath("$.data.transportMode").value("p2p"))
                        .andReturn();
                assertThat(stateRes.getResponse().getContentAsString(StandardCharsets.UTF_8))
                        .doesNotContain(API_SECRET);

                String expectedCode = cfg.enabled() ? "livekit_not_configured" : "livekit_disabled";
                MvcResult tokenRes = mvc.perform(post("/api/conversations/{id}/media/livekit-token", ROOM)
                                .header("X-Test-Member", "alice"))
                        .andExpect(status().isServiceUnavailable())
                        .andExpect(jsonPath("$.code").value(50300))
                        .andExpect(jsonPath("$.data.errorCode").value(expectedCode))
                        .andReturn();
                assertThat(tokenRes.getResponse().getContentAsString(StandardCharsets.UTF_8))
                        .doesNotContain(API_SECRET);
            }

            // 校验日志零密钥泄露
            for (ILoggingEvent event : logAppender.list) {
                assertThat(event.getFormattedMessage()).doesNotContain(API_SECRET);
            }
        } finally {
            serviceLogger.detachAppender(logAppender);
            logAppender.stop();
        }
    }

    @Test
    void bindsPropertiesWithDefaultsAndRedactsSecretInToString() {
        var source = new MapConfigurationPropertySource(Map.of(
                "wao.media.livekit.enabled", "true",
                "wao.media.livekit.url", "  " + LIVEKIT_URL + "  ",
                "wao.media.livekit.api-key", API_KEY,
                "wao.media.livekit.api-secret", API_SECRET,
                "wao.media.livekit.token-ttl-seconds", "1200"));
        var bound = new Binder(source).bind("wao.media.livekit", LiveKitMediaProperties.class).get();
        assertThat(bound.enabled()).isTrue();
        assertThat(bound.url()).isEqualTo(LIVEKIT_URL);
        assertThat(bound.apiKey()).isEqualTo(API_KEY);
        assertThat(bound.apiSecret()).isEqualTo(API_SECRET);
        assertThat(bound.tokenTtlSeconds()).isEqualTo(1200L);
        assertThat(bound.transportMode()).isEqualTo("livekit");
        assertThat(bound.toString()).doesNotContain(API_SECRET).contains("[REDACTED]");

        var defaults = new Binder(new MapConfigurationPropertySource(Map.of("wao.media.livekit.enabled", "false")))
                .bind("wao.media.livekit", LiveKitMediaProperties.class).get();
        assertThat(defaults.enabled()).isFalse();
        assertThat(defaults.tokenTtlSeconds()).isEqualTo(900L);
        assertThat(defaults.transportMode()).isEqualTo("p2p");
    }
}
