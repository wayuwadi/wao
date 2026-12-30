package cn.wayuwa.wao.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.request;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.GlobalExceptionHandler;
import cn.wayuwa.wao.common.VaultCryptoService;
import cn.wayuwa.wao.mapper.CallMapper;
import cn.wayuwa.wao.mapper.ConversationConversionMapper;
import cn.wayuwa.wao.mapper.ConversationMapper;
import cn.wayuwa.wao.mapper.ConversationMapper.Access;
import cn.wayuwa.wao.mapper.ConversationMapper.Person;
import cn.wayuwa.wao.mapper.ConversationMapper.Room;
import cn.wayuwa.wao.service.ConversationEventStream;
import cn.wayuwa.wao.service.ConversationPresence;
import cn.wayuwa.wao.service.ConversationService;
import cn.wayuwa.wao.service.ConversationService.Send;
import cn.wayuwa.wao.service.ConversationTypingService;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.http.converter.json.Jackson2ObjectMapperBuilder;
import org.springframework.http.converter.json.MappingJackson2HttpMessageConverter;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/** 真实 Controller + ConversationService + ConversationTypingService + ConversationEventStream 端到端校验。 */
class ConversationTypingIntegrationTest {
    private static final String DIRECT_ROOM = "dm-typing-1";
    private static final String SELF_ROOM = "self-typing-1";

    private final ObjectMapper json = Jackson2ObjectMapperBuilder.json().build();
    private final ConversationMapper mapper = mock(ConversationMapper.class);
    private final CallMapper calls = mock(CallMapper.class);
    private final ConversationConversionMapper conversions = mock(ConversationConversionMapper.class);
    private final ConversationPresence presence = mock(ConversationPresence.class);
    private final CurrentMember current = mock(CurrentMember.class);
    private final MutableClock clock = new MutableClock(1_735_516_800_000L);

    private ConversationEventStream stream;
    private ConversationTypingService typingService;
    private ConversationService conversationService;
    private MockMvc mvc;

    private static final class MutableClock extends Clock {
        private long now;
        MutableClock(long now) { this.now = now; }
        void advance(long ms) { now += ms; }
        @Override public ZoneId getZone() { return ZoneOffset.UTC; }
        @Override public Clock withZone(ZoneId zone) { return this; }
        @Override public Instant instant() { return Instant.ofEpochMilli(now); }
        @Override public long millis() { return now; }
    }

    @BeforeEach
    void setUp() {
        stream = new ConversationEventStream(conversions, json);
        typingService = new ConversationTypingService(mapper, stream, clock);
        conversationService = new ConversationService(mapper, calls, mock(VaultCryptoService.class));
        // Wire typing service into ConversationService via reflection-free package-private or constructor?
        // ConversationTypingIntegrationTest is in controller package, so use Spring ReflectionTestUtils.
        org.springframework.test.util.ReflectionTestUtils.setField(conversationService, "typingService", typingService);

        ConversationController controller = new ConversationController(conversationService, current, null, null, presence);
        controller.setTypingService(typingService);

        when(current.id(any())).thenAnswer(inv -> ((HttpServletRequest) inv.getArgument(0)).getHeader("X-Test-Member"));
        when(presence.refresh(anyString(), anyList(), anyBoolean())).thenReturn(Map.of());
        when(presence.refresh(anyString(), any(ConversationService.Inbox.class), anyBoolean())).thenReturn(Map.of());
        when(presence.snapshot(anyString(), anyList())).thenReturn(Map.of());

        when(mapper.access(DIRECT_ROOM, "alice")).thenReturn(new Access(0, 10, "alice", true, false, "direct", false));
        when(mapper.access(DIRECT_ROOM, "bob")).thenReturn(new Access(0, 10, "alice", true, false, "direct", false));
        when(mapper.roomActiveParticipants(DIRECT_ROOM)).thenReturn(List.of("alice", "bob"));
        when(mapper.access(SELF_ROOM, "alice")).thenReturn(new Access(0, 3, "alice", true, false, "direct", true));
        when(mapper.memberName("alice")).thenReturn("娃哥");
        when(mapper.memberName("bob")).thenReturn("娃弟");

        Room dmRoom = new Room(DIRECT_ROOM, true, "", "alice", 10, LocalDateTime.of(2026, 12, 30, 8, 0),
                0, 10, false, false, "hi", 0, null, null, false, null, false, false, null, null, null, false, 0,
                "direct", false);
        Person alicePerson = new Person(DIRECT_ROOM, "alice", "娃哥", 0, 10, null, false, null, null, false, 0);
        Person bobPerson = new Person(DIRECT_ROOM, "bob", "娃弟", 0, 10, null, false, null, null, false, 0);
        when(mapper.rooms("bob")).thenReturn(List.of(dmRoom));
        when(mapper.people("bob")).thenReturn(List.of(alicePerson, bobPerson));
        when(mapper.rooms("alice")).thenReturn(List.of(dmRoom));
        when(mapper.people("alice")).thenReturn(List.of(alicePerson, bobPerson));
        when(mapper.pendingUrgent(anyString())).thenReturn(List.of());
        when(mapper.sent(anyString(), anyString(), anyString())).thenReturn(null);
        when(calls.rings(anyString())).thenReturn(List.of());

        mvc = MockMvcBuilders.standaloneSetup(controller, new ConversationEventController(current, stream))
                .setControllerAdvice(new GlobalExceptionHandler())
                .setMessageConverters(new MappingJackson2HttpMessageConverter(json))
                .build();
    }

    @AfterEach
    void tearDown() {
        stream.close();
    }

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

    @Test
    void enforcesAuthMembershipAndValidation() throws Exception {
        // 401 when unauthenticated
        mvc.perform(post("/api/conversations/{id}/typing", DIRECT_ROOM)
                        .contentType("application/json")
                        .content("{\"typing\":true}"))
                .andExpect(status().isUnauthorized());
        mvc.perform(get("/api/conversations/{id}/typing", DIRECT_ROOM))
                .andExpect(status().isUnauthorized());

        // 400 when typing field missing
        mvc.perform(post("/api/conversations/{id}/typing", DIRECT_ROOM)
                        .header("X-Test-Member", "alice")
                        .contentType("application/json")
                        .content("{}"))
                .andExpect(status().isBadRequest());

        // 404 when outsider or room does not exist
        mvc.perform(post("/api/conversations/{id}/typing", DIRECT_ROOM)
                        .header("X-Test-Member", "outsider")
                        .contentType("application/json")
                        .content("{\"typing\":true}"))
                .andExpect(status().isNotFound());
        mvc.perform(get("/api/conversations/{id}/typing", "unknown-room")
                        .header("X-Test-Member", "alice"))
                .andExpect(status().isNotFound());
    }

    @Test
    void selfChatReturnsSilent200WithoutBroadcast() throws Exception {
        MvcResult aliceSse = subscribe("alice");
        mvc.perform(post("/api/conversations/{id}/typing", SELF_ROOM)
                        .header("X-Test-Member", "alice")
                        .contentType("application/json")
                        .content("{\"typing\":true}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.roomId").value(SELF_ROOM))
                .andExpect(jsonPath("$.data.typing").value(false))
                .andExpect(jsonPath("$.data.expiresAt").value(0));

        mvc.perform(get("/api/conversations/{id}/typing", SELF_ROOM)
                        .header("X-Test-Member", "alice"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.roomId").value(SELF_ROOM))
                .andExpect(jsonPath("$.data.typers.length()").value(0));

        assertThat(events(aliceSse, "typing")).isEmpty();
    }

    @Test
    void typingLifecycleSsePollingInboxHydrationAndInstantClearOnSendMessage() throws Exception {
        MvcResult aliceSse = subscribe("alice");
        MvcResult bobSse = subscribe("bob");

        // 0. Baseline inbox has empty typingByRoom {} and stable ETag
        MvcResult baselineInbox = mvc.perform(get("/api/conversations").header("X-Test-Member", "bob"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.typingByRoom").isEmpty())
                .andReturn();
        String baselineEtag = baselineInbox.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(baselineEtag).isNotBlank();

        // 1. Alice starts typing -> Bob receives SSE typing=true; Alice does NOT receive her own SSE
        mvc.perform(post("/api/conversations/{id}/typing", DIRECT_ROOM)
                        .header("X-Test-Member", "alice")
                        .contentType("application/json")
                        .content("{\"typing\":true}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.roomId").value(DIRECT_ROOM))
                .andExpect(jsonPath("$.data.typing").value(true))
                .andExpect(jsonPath("$.data.expiresAt").value(1_735_516_806_000L));

        assertThat(events(aliceSse, "typing")).isEmpty();
        List<Sse> bobTypingEvents = events(bobSse, "typing");
        assertThat(bobTypingEvents).hasSize(1);
        JsonNode startPayload = bobTypingEvents.get(0).body(json);
        assertThat(startPayload.get("roomId").asText()).isEqualTo(DIRECT_ROOM);
        assertThat(startPayload.get("memberId").asText()).isEqualTo("alice");
        assertThat(startPayload.get("memberName").asText()).isEqualTo("娃哥");
        assertThat(startPayload.get("typing").asBoolean()).isTrue();
        assertThat(startPayload.get("expiresAt").asLong()).isEqualTo(1_735_516_806_000L);

        // 2. GET /api/conversations/{id}/typing returns Alice for Bob, empty for Alice
        mvc.perform(get("/api/conversations/{id}/typing", DIRECT_ROOM).header("X-Test-Member", "bob"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.roomId").value(DIRECT_ROOM))
                .andExpect(jsonPath("$.data.typers.length()").value(1))
                .andExpect(jsonPath("$.data.typers[0].memberId").value("alice"))
                .andExpect(jsonPath("$.data.typers[0].memberName").value("娃哥"))
                .andExpect(jsonPath("$.data.typers[0].expiresAt").value(1_735_516_806_000L));

        mvc.perform(get("/api/conversations/{id}/typing", DIRECT_ROOM).header("X-Test-Member", "alice"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.typers.length()").value(0));

        // 3. GET /api/conversations includes typingByRoom for Bob (and busts ETag), excludes self for Alice
        MvcResult activeInbox = mvc.perform(get("/api/conversations")
                        .header("X-Test-Member", "bob")
                        .header(HttpHeaders.IF_NONE_MATCH, baselineEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.typingByRoom['" + DIRECT_ROOM + "'].length()").value(1))
                .andExpect(jsonPath("$.data.typingByRoom['" + DIRECT_ROOM + "'][0].memberId").value("alice"))
                .andExpect(jsonPath("$.data.typingByRoom['" + DIRECT_ROOM + "'][0].memberName").value("娃哥"))
                .andReturn();
        assertThat(activeInbox.getResponse().getHeader(HttpHeaders.ETAG)).isNotEqualTo(baselineEtag);

        mvc.perform(get("/api/conversations").header("X-Test-Member", "alice"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.typingByRoom").isEmpty());

        // 4. Alice sends a message -> typing immediately cleared + SSE typing=false broadcast to Bob!
        clock.advance(1_500L);
        long seq = conversationService.send("alice", DIRECT_ROOM, new Send("nonce12345678", "你好呀", null), List.of());
        assertThat(seq).isEqualTo(11L);

        bobTypingEvents = events(bobSse, "typing");
        assertThat(bobTypingEvents).hasSize(2);
        JsonNode stopPayload = bobTypingEvents.get(1).body(json);
        assertThat(stopPayload.get("roomId").asText()).isEqualTo(DIRECT_ROOM);
        assertThat(stopPayload.get("memberId").asText()).isEqualTo("alice");
        assertThat(stopPayload.get("typing").asBoolean()).isFalse();
        assertThat(stopPayload.get("expiresAt").asLong()).isEqualTo(0L);

        mvc.perform(get("/api/conversations/{id}/typing", DIRECT_ROOM).header("X-Test-Member", "bob"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.typers.length()").value(0));

        // 5. sendWithMeta also immediately clears active typing
        mvc.perform(post("/api/conversations/{id}/typing", DIRECT_ROOM)
                        .header("X-Test-Member", "alice")
                        .contentType("application/json")
                        .content("{\"typing\":true}"))
                .andExpect(status().isOk());
        conversationService.sendWithMeta("alice", DIRECT_ROOM, "金句分享", "{\"kind\":\"weread_quote\"}");
        assertThat(events(bobSse, "typing")).hasSize(4);
        assertThat(events(bobSse, "typing").get(3).body(json).get("typing").asBoolean()).isFalse();
        mvc.perform(get("/api/conversations/{id}/typing", DIRECT_ROOM).header("X-Test-Member", "bob"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.typers.length()").value(0));
    }
}
