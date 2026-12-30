package cn.wayuwa.wao.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.request;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.GlobalExceptionHandler;
import cn.wayuwa.wao.config.DirectMediaProperties;
import cn.wayuwa.wao.mapper.ConversationConversionMapper;
import cn.wayuwa.wao.mapper.ConversationMapper;
import cn.wayuwa.wao.mapper.ConversationMapper.Access;
import cn.wayuwa.wao.service.ConversationConversionChangedEvent;
import cn.wayuwa.wao.service.ConversationEventStream;
import cn.wayuwa.wao.service.DirectMediaSignalingService;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.converter.json.Jackson2ObjectMapperBuilder;
import org.springframework.http.converter.json.MappingJackson2HttpMessageConverter;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/** 真实 Service + 真实 ConversationEventStream + 真实 /api/conversations/events SSE 通道的端到端校验。 */
class DirectMediaControllerIntegrationTest {
    private static final String ROOM = "dm-1";

    private final ObjectMapper json = Jackson2ObjectMapperBuilder.json().build();
    private final ConversationMapper rooms = mock(ConversationMapper.class);
    private final ConversationConversionMapper conversions = mock(ConversationConversionMapper.class);
    private final CurrentMember current = mock(CurrentMember.class);
    private final MutableClock clock = new MutableClock(1_735_460_000_000L);
    private ConversationEventStream stream;
    private DirectMediaSignalingService service;
    private MockMvc mvc;

    static final class MutableClock extends Clock {
        private long now;
        MutableClock(long now) { this.now = now; }
        void advance(long ms) { now += ms; }
        @Override public java.time.ZoneId getZone() { return ZoneOffset.UTC; }
        @Override public Clock withZone(java.time.ZoneId zone) { return this; }
        @Override public Instant instant() { return Instant.ofEpochMilli(now); }
        @Override public long millis() { return now; }
    }

    @BeforeEach
    void setUp() {
        stream = new ConversationEventStream(conversions, json);
        service = new DirectMediaSignalingService(rooms, stream, DirectMediaProperties.defaults(), json, clock);
        when(current.id(any())).thenAnswer(inv -> ((HttpServletRequest) inv.getArgument(0)).getHeader("X-Test-Member"));
        mvc = MockMvcBuilders.standaloneSetup(new DirectMediaController(current, service),
                        new ConversationEventController(current, stream))
                .setControllerAdvice(new GlobalExceptionHandler())
                .setMessageConverters(new MappingJackson2HttpMessageConverter(json))
                .build();
        when(rooms.roomActiveParticipants(ROOM)).thenReturn(List.of("alice", "bob"));
        when(rooms.access(ROOM, "alice")).thenReturn(new Access(0, 0, "alice", true, false, "direct", false));
        when(rooms.access(ROOM, "bob")).thenReturn(new Access(0, 0, "alice", true, false, "direct", false));
    }

    @AfterEach
    void tearDown() {
        stream.close();
    }

    // -------------------------------------------------------------- helpers

    private record Sse(String event, String data) {
        JsonNode body(ObjectMapper json) throws Exception { return json.readTree(data); }
    }

    private MvcResult subscribe(String member) throws Exception {
        return mvc.perform(get("/api/conversations/events").header("X-Test-Member", member))
                .andExpect(request().asyncStarted()).andReturn();
    }

    private List<Sse> events(MvcResult result, String name) throws Exception {
        String raw = result.getResponse().getContentAsString(StandardCharsets.UTF_8);
        List<Sse> found = new ArrayList<>();
        for (String block : raw.split("\n\n")) {
            String event = null;
            StringBuilder data = new StringBuilder();
            for (String line : block.split("\n")) {
                if (line.startsWith("event:")) event = line.substring(6).trim();
                else if (line.startsWith("data:")) data.append(line.substring(5));
            }
            if (name.equals(event)) found.add(new Sse(event, data.toString()));
        }
        return found;
    }

    private String presenceBody(String session, boolean cam, boolean screen, boolean audio, boolean watching, String extra) {
        return "{\"sessionId\":\"%s\",\"cameraOn\":%s,\"screenOn\":%s,\"audioOn\":%s,\"watching\":%s%s}"
                .formatted(session, cam, screen, audio, watching, extra);
    }

    private void presence(String member, String body, int status) throws Exception {
        mvc.perform(post("/api/conversations/{r}/media/presence", ROOM).header("X-Test-Member", member)
                .contentType("application/json").content(body)).andExpect(status().is(status));
    }

    private int signalStatus(String member, String room, String body) throws Exception {
        return mvc.perform(post("/api/conversations/{r}/media/signal", room).header("X-Test-Member", member)
                .contentType("application/json").content(body)).andReturn().getResponse().getStatus();
    }

    // ---------------------------------------------------------------- state

    @Test
    void stateReturnsLockedShapeWithCleanStunEntries() throws Exception {
        MvcResult res = mvc.perform(get("/api/conversations/{r}/media/state", ROOM).header("X-Test-Member", "alice"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data.roomId").value(ROOM))
                .andExpect(jsonPath("$.data.participants.length()").value(0))
                .andExpect(jsonPath("$.data.iceServers.length()").value(4))
                .andExpect(jsonPath("$.data.iceServers[0].urls").value("stun:stun.miwifi.com:3478"))
                .andExpect(jsonPath("$.data.iceServers[1].urls").value("stun:stun.qq.com:3478"))
                .andExpect(jsonPath("$.data.iceServers[2].urls").value("stun:stun.chat.bilibili.com:3478"))
                .andExpect(jsonPath("$.data.iceServers[3].urls").value("stun:stun.l.google.com:19302"))
                .andReturn();
        String raw = res.getResponse().getContentAsString(StandardCharsets.UTF_8);
        assertThat(raw).doesNotContain("username").doesNotContain("credential").doesNotContain("null\"");
    }

    @Test
    void unauthenticatedRequestsGet401() throws Exception {
        mvc.perform(get("/api/conversations/{r}/media/state", ROOM)).andExpect(status().isUnauthorized());
        mvc.perform(post("/api/conversations/{r}/media/presence", ROOM).contentType("application/json")
                .content(presenceBody("s", true, false, false, false, ""))).andExpect(status().isUnauthorized());
    }

    @Test
    void nonMemberAndUnknownRoomGet404OnAllThreeEndpoints() throws Exception {
        when(rooms.roomActiveParticipants("other")).thenReturn(List.of("carol", "dave"));
        for (String room : List.of("other", "missing")) {
            mvc.perform(get("/api/conversations/{r}/media/state", room).header("X-Test-Member", "alice"))
                    .andExpect(status().isNotFound());
            mvc.perform(post("/api/conversations/{r}/media/presence", room).header("X-Test-Member", "alice")
                    .contentType("application/json").content(presenceBody("s", true, false, false, false, "")))
                    .andExpect(status().isNotFound());
            assertThat(signalStatus("alice", room,
                    "{\"fromSessionId\":\"s\",\"toMemberId\":\"bob\",\"kind\":\"bye\",\"payload\":{}}")).isEqualTo(404);
        }
    }

    @Test
    void groupSelfChatAndTopicRoomsGet400() throws Exception {
        when(rooms.roomActiveParticipants("grp")).thenReturn(List.of("alice", "bob", "carol"));
        when(rooms.access("grp", "alice")).thenReturn(new Access(0, 0, "bob", false, false, "group", false));
        when(rooms.roomActiveParticipants("self")).thenReturn(List.of("alice"));
        when(rooms.access("self", "alice")).thenReturn(new Access(0, 0, "alice", true, false, "direct", true));
        when(rooms.roomActiveParticipants("topic")).thenReturn(List.of("alice", "bob"));
        when(rooms.access("topic", "alice")).thenReturn(new Access(0, 0, "alice", true, false, "topic", false));
        for (String room : List.of("grp", "self", "topic")) {
            mvc.perform(get("/api/conversations/{r}/media/state", room).header("X-Test-Member", "alice"))
                    .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value(40000));
            mvc.perform(post("/api/conversations/{r}/media/presence", room).header("X-Test-Member", "alice")
                    .contentType("application/json").content(presenceBody("s", true, false, false, false, "")))
                    .andExpect(status().isBadRequest());
            assertThat(signalStatus("alice", room,
                    "{\"fromSessionId\":\"s\",\"toMemberId\":\"bob\",\"kind\":\"bye\",\"payload\":{}}")).isEqualTo(400);
        }
    }

    // ------------------------------------------------- presence over real SSE

    @Test
    void presenceReachesBothMembersThroughRealEventsChannelAndKeepsExistingEvents() throws Exception {
        MvcResult alice = subscribe("alice");
        MvcResult bob = subscribe("bob");
        assertThat(events(alice, "ready")).hasSize(1);

        mvc.perform(post("/api/conversations/{r}/media/presence", ROOM).header("X-Test-Member", "alice")
                        .contentType("application/json").content(presenceBody("a-web", true, false, false, false, "")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.participants[0].memberId").value("alice"))
                .andExpect(jsonPath("$.data.participants[0].sessionId").value("a-web"))
                .andExpect(jsonPath("$.data.participants[0].cameraOn").value(true))
                .andExpect(jsonPath("$.data.participants[0].screenOn").value(false))
                .andExpect(jsonPath("$.data.participants[0].audioOn").value(false))
                .andExpect(jsonPath("$.data.participants[0].watching").value(false))
                .andExpect(jsonPath("$.data.participants[0].updatedAt").value(clock.millis()))
                .andExpect(jsonPath("$.data.iceServers.length()").value(4));

        for (MvcResult r : List.of(alice, bob)) {
            List<Sse> states = events(r, "direct-media");
            assertThat(states).hasSize(1);
            JsonNode body = states.get(0).body(json);
            assertThat(body.get("roomId").asText()).isEqualTo(ROOM);
            assertThat(body.get("event").asText()).isEqualTo("state");
            assertThat(body.get("data").get("roomId").asText()).isEqualTo(ROOM);
            assertThat(body.get("data").get("participants").get(0).get("cameraOn").asBoolean()).isTrue();
            assertThat(body.get("data").get("iceServers")).hasSize(4);
            assertThat(states.get(0).data()).doesNotContain("\"username\"").doesNotContain("\"credential\"");
        }

        // 不破坏既有 SSE 事件：心跳与聊天转存失效信号依旧可达。
        stream.heartbeat();
        when(conversions.eligibleRecipients(ROOM, 7L)).thenReturn(List.of("bob"));
        stream.onConversionChanged(new ConversationConversionChangedEvent(ROOM, List.of(7L), "upsert", null, 3));
        assertThat(events(bob, "heartbeat")).hasSize(1);
        assertThat(events(bob, "conversion_changed")).hasSize(1);
        assertThat(events(alice, "conversion_changed")).isEmpty();
        assertThat(events(bob, "direct-media")).hasSize(1);
    }

    @Test
    void multiDeviceTakeoverGoesOnlyToOwnerAndStaleOfflineIsIgnored() throws Exception {
        MvcResult alice = subscribe("alice");
        MvcResult bob = subscribe("bob");
        presence("alice", presenceBody("old", true, false, false, false, ""), 200);
        presence("alice", presenceBody("new", true, false, true, false, ""), 200);

        List<Sse> toAlice = events(alice, "direct-media");
        JsonNode takeover = toAlice.stream().map(e -> {
            try { return e.body(json); } catch (Exception ex) { throw new IllegalStateException(ex); }
        }).filter(b -> "takeover".equals(b.get("event").asText())).findFirst().orElseThrow();
        assertThat(takeover.get("roomId").asText()).isEqualTo(ROOM);
        assertThat(takeover.get("data").get("memberId").asText()).isEqualTo("alice");
        assertThat(takeover.get("data").get("oldSessionId").asText()).isEqualTo("old");
        assertThat(takeover.get("data").get("newSessionId").asText()).isEqualTo("new");
        assertThat(takeover.get("data").get("reason").asText()).isEqualTo("another_device_active");
        assertThat(events(bob, "direct-media")).allSatisfy(e -> assertThat(e.data()).doesNotContain("takeover"));

        presence("alice", presenceBody("old", false, false, false, false, ""), 200);
        mvc.perform(get("/api/conversations/{r}/media/state", ROOM).header("X-Test-Member", "bob"))
                .andExpect(jsonPath("$.data.participants[0].sessionId").value("new"));
    }

    @Test
    void screenConflictReturns409ThenForceTakeoverBroadcastsNewState() throws Exception {
        MvcResult bobSse = subscribe("bob");
        presence("bob", presenceBody("b1", true, true, false, false, ""), 200);

        mvc.perform(post("/api/conversations/{r}/media/presence", ROOM).header("X-Test-Member", "alice")
                        .contentType("application/json").content(presenceBody("a1", false, true, false, false, "")))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value(40900))
                .andExpect(jsonPath("$.message").value(org.hamcrest.Matchers.containsString("对方正在共享屏幕")));
        mvc.perform(get("/api/conversations/{r}/media/state", ROOM).header("X-Test-Member", "alice"))
                .andExpect(jsonPath("$.data.participants.length()").value(1))
                .andExpect(jsonPath("$.data.participants[0].screenOn").value(true));

        int before = events(bobSse, "direct-media").size();
        presence("alice", presenceBody("a1", false, true, false, false, ",\"forceTakeoverScreen\":true"), 200);
        List<Sse> after = events(bobSse, "direct-media");
        assertThat(after).hasSize(before + 1);
        JsonNode participants = after.get(after.size() - 1).body(json).get("data").get("participants");
        assertThat(participants).hasSize(2);
        for (JsonNode p : participants) {
            assertThat(p.get("screenOn").asBoolean()).isEqualTo("alice".equals(p.get("memberId").asText()));
        }
    }

    @Test
    void ttlSweepPushesStateThroughSseAndFreesTheRoom() throws Exception {
        MvcResult bobSse = subscribe("bob");
        presence("alice", presenceBody("a1", true, false, false, false, ""), 200);
        int before = events(bobSse, "direct-media").size();
        clock.advance(30_001);
        service.sweepExpired();
        List<Sse> after = events(bobSse, "direct-media");
        assertThat(after).hasSize(before + 1);
        JsonNode last = after.get(after.size() - 1).body(json);
        assertThat(last.get("event").asText()).isEqualTo("state");
        assertThat(last.get("data").get("participants")).isEmpty();
        mvc.perform(get("/api/conversations/{r}/media/state", ROOM).header("X-Test-Member", "bob"))
                .andExpect(jsonPath("$.data.participants.length()").value(0));
    }

    // -------------------------------------------------------------- signal

    @Test
    void signalIsDeliveredOnlyToPeerOverDirectMediaEvent() throws Exception {
        MvcResult alice = subscribe("alice");
        MvcResult bob = subscribe("bob");
        mvc.perform(post("/api/conversations/{r}/media/signal", ROOM).header("X-Test-Member", "alice")
                        .contentType("application/json")
                        .content("{\"fromSessionId\":\"a1\",\"toMemberId\":\"bob\",\"toSessionId\":\"b1\","
                                + "\"kind\":\"offer\",\"payload\":{\"sdp\":\"v=0\",\"type\":\"offer\"}}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data.accepted").value(true))
                .andExpect(jsonPath("$.data.sentAt").value(clock.millis()));

        assertThat(events(alice, "direct-media")).isEmpty();
        List<Sse> got = events(bob, "direct-media");
        assertThat(got).hasSize(1);
        JsonNode body = got.get(0).body(json);
        assertThat(body.get("roomId").asText()).isEqualTo(ROOM);
        assertThat(body.get("event").asText()).isEqualTo("signal");
        JsonNode data = body.get("data");
        assertThat(data.get("fromMemberId").asText()).isEqualTo("alice");
        assertThat(data.get("fromSessionId").asText()).isEqualTo("a1");
        assertThat(data.get("toMemberId").asText()).isEqualTo("bob");
        assertThat(data.get("toSessionId").asText()).isEqualTo("b1");
        assertThat(data.get("kind").asText()).isEqualTo("offer");
        assertThat(data.get("payload").get("sdp").asText()).isEqualTo("v=0");
        assertThat(data.get("sentAt").asLong()).isEqualTo(clock.millis());
    }

    @Test
    void signalValidationOverHttp() throws Exception {
        String p = "\"payload\":{}";
        assertThat(signalStatus("alice", ROOM, "{\"fromSessionId\":\"a\",\"toMemberId\":\"alice\",\"kind\":\"bye\"," + p + "}")).isEqualTo(400);
        assertThat(signalStatus("alice", ROOM, "{\"fromSessionId\":\"a\",\"toMemberId\":\"eve\",\"kind\":\"bye\"," + p + "}")).isEqualTo(403);
        assertThat(signalStatus("alice", ROOM, "{\"fromSessionId\":\"a\",\"toMemberId\":\"bob\",\"kind\":\"hack\"," + p + "}")).isEqualTo(400);
        assertThat(signalStatus("alice", ROOM, "{\"fromSessionId\":\"\",\"toMemberId\":\"bob\",\"kind\":\"bye\"," + p + "}")).isEqualTo(400);
        assertThat(signalStatus("alice", ROOM, "{\"fromSessionId\":\"a\",\"toMemberId\":\"bob\",\"kind\":\"bye\"}")).isEqualTo(400);
        assertThat(signalStatus("alice", ROOM, "{\"fromSessionId\":\"a\",\"toMemberId\":\"bob\",\"kind\":\"bye\",\"payload\":[1]}")).isEqualTo(400);
        assertThat(signalStatus("alice", ROOM, "not json")).isEqualTo(400);
        String big = "{\"fromSessionId\":\"a\",\"toMemberId\":\"bob\",\"kind\":\"offer\",\"payload\":{\"sdp\":\""
                + "x".repeat(65_600) + "\"}}";
        assertThat(signalStatus("alice", ROOM, big)).isEqualTo(400);
        assertThat(signalStatus("alice", ROOM, "{\"fromSessionId\":\"a\",\"toMemberId\":\"bob\",\"kind\":\"reaction\",\"payload\":{\"emoji\":\"\uD83D\uDC4D\"}}")).isEqualTo(200);
        assertThat(signalStatus("alice", ROOM, "{\"fromSessionId\":\"a\",\"toMemberId\":\"bob\",\"kind\":\"reaction\",\"payload\":{\"emoji\":\"\uD83D\uDE08\"}}")).isEqualTo(400);
    }

    @Test
    void allFiveSignalKindsReachPeerAsDirectMediaEvents() throws Exception {
        MvcResult bob = subscribe("bob");
        for (String kind : List.of("offer", "answer", "ice", "reaction", "bye")) {
            String payload = "reaction".equals(kind) ? "{\"emoji\":\"\uD83C\uDF89\"}" : "{\"k\":1}";
            assertThat(signalStatus("alice", ROOM, "{\"fromSessionId\":\"a\",\"toMemberId\":\"bob\",\"kind\":\""
                    + kind + "\",\"payload\":" + payload + "}")).isEqualTo(200);
        }
        List<Sse> got = events(bob, "direct-media");
        assertThat(got).hasSize(5);
        List<String> kinds = new ArrayList<>();
        for (Sse e : got) kinds.add(e.body(json).get("data").get("kind").asText());
        assertThat(kinds).containsExactly("offer", "answer", "ice", "reaction", "bye");
    }

    // ------------------------------------------------------- inbox fallback

    @Test
    void clientsWithoutSseRecoverSignalsAndTakeoverFromInboxUsingPresenceCursor() throws Exception {
        // 娃弟（Mac 原生协议，没有 SSE）先观看：响应携带信箱游标。
        MvcResult watch = mvc.perform(post("/api/conversations/{r}/media/presence", ROOM).header("X-Test-Member", "bob")
                        .contentType("application/json").content(presenceBody("b1", false, false, false, true, "")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.signalCursor").isNumber())
                .andReturn();
        long cursor = json.readTree(watch.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .get("data").get("signalCursor").asLong();

        // 娃哥发来 offer + ice，另一间私聊的信令不得串房。
        when(rooms.roomActiveParticipants("dm-2")).thenReturn(List.of("alice", "bob"));
        when(rooms.access("dm-2", "alice")).thenReturn(new Access(0, 0, "alice", true, false, "direct", false));
        when(rooms.access("dm-2", "bob")).thenReturn(new Access(0, 0, "alice", true, false, "direct", false));
        for (String kind : List.of("offer", "ice")) {
            assertThat(signalStatus("alice", ROOM, "{\"fromSessionId\":\"a1\",\"toMemberId\":\"bob\",\"toSessionId\":\"b1\","
                    + "\"kind\":\"" + kind + "\",\"payload\":{\"cid\":\"c1\"}}")).isEqualTo(200);
        }
        assertThat(signalStatus("alice", "dm-2", "{\"fromSessionId\":\"a1\",\"toMemberId\":\"bob\",\"kind\":\"bye\",\"payload\":{}}"))
                .isEqualTo(200);

        MvcResult pulled = mvc.perform(get("/api/conversations/{r}/media/signals", ROOM).param("after", String.valueOf(cursor))
                        .header("X-Test-Member", "bob"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data.roomId").value(ROOM))
                .andExpect(jsonPath("$.data.events.length()").value(2))
                .andExpect(jsonPath("$.data.events[0].event").value("signal"))
                .andExpect(jsonPath("$.data.events[0].data.kind").value("offer"))
                .andExpect(jsonPath("$.data.events[0].data.toSessionId").value("b1"))
                .andExpect(jsonPath("$.data.events[1].data.kind").value("ice"))
                .andExpect(jsonPath("$.data.state.participants[0].memberId").value("bob"))
                .andReturn();
        JsonNode inbox = json.readTree(pulled.getResponse().getContentAsString(StandardCharsets.UTF_8)).get("data");
        long first = inbox.get("events").get(0).get("data").get("seq").asLong();
        long second = inbox.get("events").get(1).get("data").get("seq").asLong();
        assertThat(first).isGreaterThan(cursor);
        assertThat(second).isGreaterThan(first);
        long next = inbox.get("cursor").asLong();
        assertThat(next).isGreaterThanOrEqualTo(second);

        // 游标推进后不重复投递；缺省 after 只返回游标。
        mvc.perform(get("/api/conversations/{r}/media/signals", ROOM).param("after", String.valueOf(next))
                        .header("X-Test-Member", "bob"))
                .andExpect(jsonPath("$.data.events.length()").value(0));
        mvc.perform(get("/api/conversations/{r}/media/signals", ROOM).header("X-Test-Member", "bob"))
                .andExpect(jsonPath("$.data.events.length()").value(0))
                .andExpect(jsonPath("$.data.cursor").value(next));
        // 发送方自己的信箱里没有这些信令。
        mvc.perform(get("/api/conversations/{r}/media/signals", ROOM).param("after", "0").header("X-Test-Member", "alice"))
                .andExpect(jsonPath("$.data.events.length()").value(0));
        // 非成员 404。
        when(rooms.roomActiveParticipants("other")).thenReturn(List.of("carol", "dave"));
        mvc.perform(get("/api/conversations/{r}/media/signals", "other").param("after", "0").header("X-Test-Member", "bob"))
                .andExpect(status().isNotFound());

        // 同成员新会话接管：takeover 同样进入信箱，旧会话无 SSE 也能收到并停流。
        presence("bob", presenceBody("b2", true, false, false, true, ""), 200);
        mvc.perform(get("/api/conversations/{r}/media/signals", ROOM).param("after", String.valueOf(next))
                        .header("X-Test-Member", "bob"))
                .andExpect(jsonPath("$.data.events.length()").value(1))
                .andExpect(jsonPath("$.data.events[0].event").value("takeover"))
                .andExpect(jsonPath("$.data.events[0].data.oldSessionId").value("b1"))
                .andExpect(jsonPath("$.data.events[0].data.seq").isNumber());

        // 60 秒后信箱过期清理，不会把陈旧 offer 重放给新会话。
        clock.advance(60_001);
        mvc.perform(get("/api/conversations/{r}/media/signals", ROOM).param("after", String.valueOf(cursor))
                        .header("X-Test-Member", "bob"))
                .andExpect(jsonPath("$.data.events.length()").value(0));
    }

    @Test
    void sseSignalCarriesSameSeqAsInboxForClientDedup() throws Exception {
        MvcResult bob = subscribe("bob");
        assertThat(signalStatus("alice", ROOM, "{\"fromSessionId\":\"a1\",\"toMemberId\":\"bob\",\"kind\":\"answer\",\"payload\":{}}"))
                .isEqualTo(200);
        long sseSeq = events(bob, "direct-media").get(0).body(json).get("data").get("seq").asLong();
        MvcResult pulled = mvc.perform(get("/api/conversations/{r}/media/signals", ROOM).param("after", "0")
                .header("X-Test-Member", "bob")).andReturn();
        long inboxSeq = json.readTree(pulled.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .get("data").get("events").get(0).get("data").get("seq").asLong();
        assertThat(inboxSeq).isEqualTo(sseSeq).isPositive();
    }

    @Test
    void presenceBroadcastsCallIdAndStartedAtOverSseAndClearsAfterEnd() throws Exception {
        MvcResult bob = subscribe("bob");
        long t0 = clock.millis();

        MvcResult startedRes = mvc.perform(post("/api/conversations/{r}/media/presence", ROOM)
                        .header("X-Test-Member", "alice")
                        .contentType("application/json")
                        .content(presenceBody("a1", true, false, false, true, "")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.callId").isString())
                .andExpect(jsonPath("$.data.startedAt").value(t0))
                .andReturn();
        String callId = json.readTree(startedRes.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .get("data").get("callId").asText();

        List<Sse> bobEvents = events(bob, "direct-media");
        assertThat(bobEvents).hasSize(1);
        JsonNode sseData = bobEvents.get(0).body(json).get("data");
        assertThat(sseData.get("callId").asText()).isEqualTo(callId);
        assertThat(sseData.get("startedAt").asLong()).isEqualTo(t0);

        // 结束后状态快照与 SSE 均不再包含 callId
        presence("alice", presenceBody("a1", false, false, false, false, ""), 200);
        mvc.perform(get("/api/conversations/{r}/media/state", ROOM).header("X-Test-Member", "bob"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.callId").doesNotExist())
                .andExpect(jsonPath("$.data.startedAt").doesNotExist());
    }
}