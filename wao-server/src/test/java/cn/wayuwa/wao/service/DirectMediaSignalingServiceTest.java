package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ConflictException;
import cn.wayuwa.wao.common.ForbiddenException;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.config.DirectMediaProperties;
import cn.wayuwa.wao.dto.DirectMediaPresenceRequest;
import cn.wayuwa.wao.dto.DirectMediaSignalRequest;
import cn.wayuwa.wao.dto.DirectMediaStateDto;
import cn.wayuwa.wao.mapper.ConversationMapper;
import cn.wayuwa.wao.mapper.ConversationMapper.Access;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.boot.context.properties.bind.Binder;
import org.springframework.boot.context.properties.source.MapConfigurationPropertySource;

class DirectMediaSignalingServiceTest {
    private static final String ROOM = "room-1";
    private static final String HEART = "\u2764\uFE0F";

    private final ObjectMapper json = new ObjectMapper();
    private final ConversationMapper mapper = mock(ConversationMapper.class);
    private final ConversationEventStream stream = mock(ConversationEventStream.class);
    private final MutableClock clock = new MutableClock(1_735_460_000_000L);
    private DirectMediaSignalingService service;

    /** 记录推送：member -> envelope(JSON)。 */
    private final List<Sent> sent = new ArrayList<>();

    private record Sent(String member, JsonNode body) {
        String event() { return body.get("event").asText(); }
    }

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
        service = newService(DirectMediaProperties.defaults());
        directRoom(ROOM, "alice", "bob");
        when(stream.publishDirectMedia(any(), any())).thenAnswer(inv -> {
            sent.add(new Sent(inv.getArgument(0), json.valueToTree(inv.getArgument(1))));
            return 1;
        });
    }

    private DirectMediaSignalingService newService(DirectMediaProperties props) {
        return new DirectMediaSignalingService(mapper, stream, props, json, clock);
    }

    private void directRoom(String room, String a, String b) {
        when(mapper.roomActiveParticipants(room)).thenReturn(List.of(a, b));
        when(mapper.access(room, a)).thenReturn(new Access(0, 0, a, true, false, "direct", false));
        when(mapper.access(room, b)).thenReturn(new Access(0, 0, a, true, false, "direct", false));
    }

    private static DirectMediaPresenceRequest req(String session, boolean cam, boolean screen, boolean audio,
            boolean watching, Boolean force) {
        return new DirectMediaPresenceRequest(session, cam, screen, audio, watching, force);
    }

    private List<Sent> sentTo(String member, String event) {
        return sent.stream().filter(s -> s.member().equals(member) && s.event().equals(event)).toList();
    }

    // ------------------------------------------------------------ access

    @Test
    void nonMemberAndUnknownRoomAreNotFoundOnAllEndpoints() {
        when(mapper.roomActiveParticipants("other")).thenReturn(List.of("carol", "dave"));
        when(mapper.roomActiveParticipants("ghost")).thenReturn(List.of());
        var sig = new DirectMediaSignalRequest("s1", "bob", null, "bye", json.createObjectNode());
        for (String room : List.of("other", "ghost")) {
            assertThatThrownBy(() -> service.state("alice", room)).isInstanceOf(NotFoundException.class);
            assertThatThrownBy(() -> service.presence("alice", room, req("s1", true, false, false, false, null)))
                    .isInstanceOf(NotFoundException.class);
            assertThatThrownBy(() -> service.signal("alice", room, sig)).isInstanceOf(NotFoundException.class);
        }
        verify(stream, never()).publishDirectMedia(any(), any());
    }

    @Test
    void groupSelfChatAndTopicRoomsAreRejectedWithChineseMessage() {
        when(mapper.roomActiveParticipants("grp")).thenReturn(List.of("alice", "bob", "carol"));
        when(mapper.access("grp", "alice")).thenReturn(new Access(0, 0, "bob", false, false, "group", false));
        when(mapper.roomActiveParticipants("self")).thenReturn(List.of("alice"));
        when(mapper.access("self", "alice")).thenReturn(new Access(0, 0, "alice", true, false, "direct", true));
        when(mapper.roomActiveParticipants("topic")).thenReturn(List.of("alice", "bob"));
        when(mapper.access("topic", "alice")).thenReturn(new Access(0, 0, "alice", true, false, "topic", false));
        var sig = new DirectMediaSignalRequest("s1", "bob", null, "bye", json.createObjectNode());
        for (String room : List.of("grp", "self", "topic")) {
            assertThatThrownBy(() -> service.state("alice", room)).isInstanceOf(BadRequestException.class)
                    .hasMessageContaining("支持");
            assertThatThrownBy(() -> service.presence("alice", room, req("s1", true, false, false, false, null)))
                    .isInstanceOf(BadRequestException.class);
            assertThatThrownBy(() -> service.signal("alice", room, sig)).isInstanceOf(BadRequestException.class);
        }
    }

    // --------------------------------------------------------------- ICE

    @Test
    void stunEntriesSerializeWithoutNullUsernameOrCredential() throws Exception {
        DirectMediaStateDto state = service.state("alice", ROOM);
        String body = json.writeValueAsString(state);
        assertThat(body).doesNotContain("username").doesNotContain("credential").doesNotContain("null");
        JsonNode servers = json.readTree(body).get("iceServers");
        assertThat(servers).hasSize(4);
        assertThat(servers.get(0).get("urls").asText()).isEqualTo("stun:stun.miwifi.com:3478");
        assertThat(servers.get(1).get("urls").asText()).isEqualTo("stun:stun.qq.com:3478");
        assertThat(servers.get(2).get("urls").asText()).isEqualTo("stun:stun.chat.bilibili.com:3478");
        assertThat(servers.get(3).get("urls").asText()).isEqualTo("stun:stun.l.google.com:19302");
        assertThat(state.participants()).isEmpty();
    }

    @Test
    void staticTurnCredentialsAreAppendedAfterStun() throws Exception {
        service = newService(new DirectMediaProperties(List.of("stun:s.example:3478"),
                List.of("turn:t.example:3478?transport=udp", "turns:t.example:5349"), "wao", "pw", null, 0, 0));
        JsonNode servers = json.readTree(json.writeValueAsString(service.state("alice", ROOM))).get("iceServers");
        assertThat(servers).hasSize(3);
        assertThat(servers.get(0).has("username")).isFalse();
        assertThat(servers.get(1).get("urls").asText()).isEqualTo("turn:t.example:3478?transport=udp");
        assertThat(servers.get(1).get("username").asText()).isEqualTo("wao");
        assertThat(servers.get(2).get("credential").asText()).isEqualTo("pw");
    }

    @Test
    void sharedSecretProducesCoturnRestTemporaryCredentials() throws Exception {
        service = newService(new DirectMediaProperties(null, List.of("turn:t.example:3478"), "ignored", "ignored",
                "s3cret", 600, 0));
        JsonNode turn = json.readTree(json.writeValueAsString(service.state("alice", ROOM))).get("iceServers").get(4);
        long expiry = clock.millis() / 1000 + 600;
        String username = expiry + ":wao-alice";
        Mac mac = Mac.getInstance("HmacSHA1");
        mac.init(new SecretKeySpec("s3cret".getBytes(StandardCharsets.UTF_8), "HmacSHA1"));
        String expected = Base64.getEncoder().encodeToString(mac.doFinal(username.getBytes(StandardCharsets.UTF_8)));
        assertThat(turn.get("urls").asText()).isEqualTo("turn:t.example:3478");
        assertThat(turn.get("username").asText()).isEqualTo(username);
        assertThat(turn.get("credential").asText()).isEqualTo(expected);
    }

    @Test
    void defaultTurnTtlIsOneHourAndBroadcastCarriesRecipientOwnCredentials() throws Exception {
        service = newService(new DirectMediaProperties(null, List.of("turn:t.example:3478"), null, null, "k", 0, 0));
        assertThat(service.presence("alice", ROOM, req("s1", true, false, false, false, null)).iceServers()).hasSize(5);
        long expiry = clock.millis() / 1000 + 3600;
        JsonNode toBob = sentTo("bob", "state").get(0).body().get("data").get("iceServers").get(4);
        JsonNode toAlice = sentTo("alice", "state").get(0).body().get("data").get("iceServers").get(4);
        assertThat(toBob.get("username").asText()).isEqualTo(expiry + ":wao-bob");
        assertThat(toAlice.get("username").asText()).isEqualTo(expiry + ":wao-alice");
    }

    @Test
    void turnWithoutCredentialsIsIgnored() {
        service = newService(new DirectMediaProperties(null, List.of("turn:t.example:3478"), null, null, null, 0, 0));
        assertThat(service.state("alice", ROOM).iceServers()).hasSize(4);
    }

    @Test
    void webrtcPropertiesBindFromSpringKeysAndApplyDefaults() {
        var source = new MapConfigurationPropertySource(Map.of(
                "wao.webrtc.stun-urls", "stun:a:1, stun:b:2",
                "wao.webrtc.turn-urls", "turn:x:3478",
                "wao.webrtc.turn-shared-secret", "sec",
                "wao.webrtc.turn-ttl-seconds", "120",
                "wao.webrtc.presence-ttl-ms", "9000"));
        var bound = new Binder(source).bind("wao.webrtc", DirectMediaProperties.class).get();
        assertThat(bound.stunUrls()).containsExactly("stun:a:1", "stun:b:2");
        assertThat(bound.turnUrls()).containsExactly("turn:x:3478");
        assertThat(bound.turnTtlSeconds()).isEqualTo(120);
        assertThat(bound.presenceTtlMs()).isEqualTo(9000);
        var blank = new Binder(new MapConfigurationPropertySource(Map.of("wao.webrtc.stun-urls", "")))
                .bind("wao.webrtc", DirectMediaProperties.class).orElse(DirectMediaProperties.defaults());
        assertThat(blank.stunUrls()).hasSize(4);
        assertThat(blank.presenceTtlMs()).isEqualTo(30_000);
        assertThat(blank.turnTtlSeconds()).isEqualTo(3600);
    }

    // ---------------------------------------------------------- presence

    @Test
    void presenceStoresStateAndBroadcastsToBothMembers() {
        var state = service.presence("alice", ROOM, req("s1", true, false, true, false, null));
        assertThat(state.roomId()).isEqualTo(ROOM);
        assertThat(state.participants()).singleElement().satisfies(p -> {
            assertThat(p.memberId()).isEqualTo("alice");
            assertThat(p.sessionId()).isEqualTo("s1");
            assertThat(p.cameraOn()).isTrue();
            assertThat(p.audioOn()).isTrue();
            assertThat(p.screenOn()).isFalse();
            assertThat(p.updatedAt()).isEqualTo(clock.millis());
        });
        assertThat(sentTo("alice", "state")).hasSize(1);
        assertThat(sentTo("bob", "state")).hasSize(1);
        assertThat(sentTo("bob", "state").get(0).body().get("roomId").asText()).isEqualTo(ROOM);
        assertThat(sentTo("bob", "state").get(0).body().get("data").get("participants")).hasSize(1);
        assertThat(service.state("bob", ROOM).participants()).hasSize(1);
    }

    @Test
    void presenceValidatesSessionId() {
        assertThatThrownBy(() -> service.presence("alice", ROOM, req(" ", true, false, false, false, null)))
                .isInstanceOf(BadRequestException.class);
        assertThatThrownBy(() -> service.presence("alice", ROOM, req(null, true, false, false, false, null)))
                .isInstanceOf(BadRequestException.class);
        assertThatThrownBy(() -> service.presence("alice", ROOM, req("x".repeat(129), true, false, false, false, null)))
                .isInstanceOf(BadRequestException.class);
        assertThatThrownBy(() -> service.presence("alice", ROOM, null)).isInstanceOf(BadRequestException.class);
    }

    @Test
    void pureOfflineRemovesMemberBroadcastsAndFreesRoom() {
        service.presence("alice", ROOM, req("s1", true, false, false, false, null));
        sent.clear();
        var state = service.presence("alice", ROOM, req("s1", false, false, false, false, null));
        assertThat(state.participants()).isEmpty();
        assertThat(sentTo("bob", "state")).hasSize(1);
        assertThat(sentTo("bob", "state").get(0).body().get("data").get("participants")).isEmpty();
        assertThat(service.roomCount()).isZero();
    }

    @Test
    void offlineWithoutExistingEntryIsIgnoredQuietly() {
        var state = service.presence("alice", ROOM, req("s1", false, false, false, false, null));
        assertThat(state.participants()).isEmpty();
        assertThat(sent).isEmpty();
    }

    @Test
    void newSessionTakesOverAndOldSessionOfflineDoesNotKickIt() {
        service.presence("alice", ROOM, req("old", true, false, false, false, null));
        sent.clear();
        var taken = service.presence("alice", ROOM, req("new", true, false, true, false, null));
        assertThat(taken.participants()).singleElement().satisfies(p -> assertThat(p.sessionId()).isEqualTo("new"));

        List<Sent> takeovers = sentTo("alice", "takeover");
        assertThat(takeovers).hasSize(1);
        assertThat(sentTo("bob", "takeover")).isEmpty();
        JsonNode data = takeovers.get(0).body().get("data");
        assertThat(takeovers.get(0).body().get("roomId").asText()).isEqualTo(ROOM);
        assertThat(data.get("memberId").asText()).isEqualTo("alice");
        assertThat(data.get("oldSessionId").asText()).isEqualTo("old");
        assertThat(data.get("newSessionId").asText()).isEqualTo("new");
        assertThat(data.get("reason").asText()).isEqualTo("another_device_active");
        assertThat(sentTo("bob", "state")).hasSize(1);

        sent.clear();
        var afterStaleOffline = service.presence("alice", ROOM, req("old", false, false, false, false, null));
        assertThat(afterStaleOffline.participants()).singleElement()
                .satisfies(p -> assertThat(p.sessionId()).isEqualTo("new"));
        assertThat(sent).isEmpty();
        assertThat(service.state("bob", ROOM).participants()).hasSize(1);
    }

    @Test
    void sameSessionHeartbeatDoesNotTriggerTakeover() {
        service.presence("alice", ROOM, req("s1", true, false, false, false, null));
        clock.advance(10_000);
        service.presence("alice", ROOM, req("s1", true, false, false, false, null));
        assertThat(sentTo("alice", "takeover")).isEmpty();
        assertThat(service.state("alice", ROOM).participants().get(0).updatedAt()).isEqualTo(clock.millis());
    }

    @Test
    void screenBusyReturnsConflictWithoutTouchingPeerState() {
        service.presence("bob", ROOM, req("b1", true, true, true, true, null));
        sent.clear();
        assertThatThrownBy(() -> service.presence("alice", ROOM, req("a1", false, true, false, false, null)))
                .isInstanceOfSatisfying(ConflictException.class, ex -> {
                    assertThat(ex.getMessage()).contains("对方正在共享屏幕");
                    assertThat(ex.errorCode()).isEqualTo("direct_media_screen_busy");
                });
        assertThatThrownBy(() -> service.presence("alice", ROOM, req("a1", false, true, false, false, false)))
                .isInstanceOf(ConflictException.class);
        var state = service.state("alice", ROOM);
        assertThat(state.participants()).singleElement().satisfies(p -> {
            assertThat(p.memberId()).isEqualTo("bob");
            assertThat(p.screenOn()).isTrue();
        });
        assertThat(sent).isEmpty();
    }

    @Test
    void cameraOnlyIsAllowedWhilePeerSharesScreen() {
        service.presence("bob", ROOM, req("b1", false, true, false, false, null));
        var state = service.presence("alice", ROOM, req("a1", true, false, false, true, null));
        assertThat(state.participants()).hasSize(2);
    }

    @Test
    void forceTakeoverTurnsOffPeerScreenKeepsOtherFlagsAndBroadcasts() {
        service.presence("bob", ROOM, req("b1", true, true, true, true, null));
        sent.clear();
        var state = service.presence("alice", ROOM, req("a1", false, true, false, false, true));
        assertThat(state.participants()).hasSize(2);
        var bob = state.participants().stream().filter(p -> p.memberId().equals("bob")).findFirst().orElseThrow();
        var alice = state.participants().stream().filter(p -> p.memberId().equals("alice")).findFirst().orElseThrow();
        assertThat(bob.screenOn()).isFalse();
        assertThat(bob.cameraOn()).isTrue();
        assertThat(bob.audioOn()).isTrue();
        assertThat(bob.watching()).isTrue();
        assertThat(bob.sessionId()).isEqualTo("b1");
        assertThat(alice.screenOn()).isTrue();
        assertThat(sentTo("bob", "state")).hasSize(1);
        assertThat(sentTo("alice", "state")).hasSize(1);
        assertThat(sentTo("bob", "state").get(0).body().get("data").get("participants")).hasSize(2);
    }

    @Test
    void forceTakeoverDropsPeerEntryWhenNothingElseWasActive() {
        service.presence("bob", ROOM, req("b1", false, true, false, false, null));
        var state = service.presence("alice", ROOM, req("a1", false, true, false, false, true));
        assertThat(state.participants()).singleElement().satisfies(p -> assertThat(p.memberId()).isEqualTo("alice"));
    }

    // ---------------------------------------------------------------- TTL

    @Test
    void readPathLazilyExpiresStaleParticipantAndBroadcasts() {
        service.presence("alice", ROOM, req("s1", true, false, false, false, null));
        sent.clear();
        clock.advance(30_000);
        assertThat(service.state("bob", ROOM).participants()).hasSize(1);
        assertThat(sent).isEmpty();
        clock.advance(1);
        assertThat(service.state("bob", ROOM).participants()).isEmpty();
        assertThat(sentTo("alice", "state")).hasSize(1);
        assertThat(sentTo("bob", "state")).hasSize(1);
        assertThat(service.roomCount()).isZero();
    }

    @Test
    void writePathLazilyExpiresPeerSoScreenIsFreeAgain() {
        service.presence("bob", ROOM, req("b1", false, true, false, false, null));
        clock.advance(31_000);
        var state = service.presence("alice", ROOM, req("a1", false, true, false, false, null));
        assertThat(state.participants()).singleElement().satisfies(p -> assertThat(p.memberId()).isEqualTo("alice"));
    }

    @Test
    void staleSessionExpiredBeforeLoginDoesNotCauseTakeover() {
        service.presence("alice", ROOM, req("old", true, false, false, false, null));
        clock.advance(31_000);
        sent.clear();
        service.presence("alice", ROOM, req("new", true, false, false, false, null));
        assertThat(sentTo("alice", "takeover")).isEmpty();
    }

    @Test
    void scheduledSweepRemovesExpiredBroadcastsAndReleasesEmptyRooms() {
        service.presence("alice", ROOM, req("s1", true, false, false, false, null));
        clock.advance(20_000);
        service.presence("bob", ROOM, req("b1", false, false, false, true, null));
        assertThat(service.roomCount()).isEqualTo(1);
        sent.clear();

        clock.advance(11_000);
        service.sweepExpired();
        assertThat(sentTo("alice", "state")).hasSize(1);
        assertThat(sentTo("bob", "state")).hasSize(1);
        assertThat(sentTo("bob", "state").get(0).body().get("data").get("participants")).hasSize(1);
        assertThat(service.roomCount()).isEqualTo(1);

        sent.clear();
        service.sweepExpired();
        assertThat(sent).isEmpty();

        clock.advance(20_000);
        service.sweepExpired();
        assertThat(sentTo("bob", "state").get(0).body().get("data").get("participants")).isEmpty();
        assertThat(service.roomCount()).isZero();
    }

    @Test
    void customPresenceTtlIsHonoured() {
        service = newService(new DirectMediaProperties(null, null, null, null, null, 0, 5_000));
        service.presence("alice", ROOM, req("s1", true, false, false, false, null));
        clock.advance(5_001);
        service.sweepExpired();
        assertThat(service.roomCount()).isZero();
    }

    // ------------------------------------------------------------- signal

    private DirectMediaSignalRequest sig(String from, String to, String toSession, String kind, JsonNode payload) {
        return new DirectMediaSignalRequest(from, to, toSession, kind, payload);
    }

    private JsonNode obj(String raw) {
        try { return json.readTree(raw); } catch (Exception e) { throw new IllegalStateException(e); }
    }

    @Test
    void validSignalKindsAreDeliveredToPeerOnlyWithLockedEnvelope() {
        for (String kind : List.of("offer", "answer", "ice", "bye")) {
            sent.clear();
            var receipt = service.signal("alice", ROOM, sig("a1", "bob", "b1", kind, obj("{\"sdp\":\"v=0\"}")));
            assertThat(receipt.accepted()).isTrue();
            assertThat(receipt.sentAt()).isEqualTo(clock.millis());
            assertThat(sent).hasSize(1);
            Sent s = sent.get(0);
            assertThat(s.member()).isEqualTo("bob");
            assertThat(s.body().get("roomId").asText()).isEqualTo(ROOM);
            assertThat(s.event()).isEqualTo("signal");
            JsonNode data = s.body().get("data");
            assertThat(data.get("fromMemberId").asText()).isEqualTo("alice");
            assertThat(data.get("fromSessionId").asText()).isEqualTo("a1");
            assertThat(data.get("toMemberId").asText()).isEqualTo("bob");
            assertThat(data.get("toSessionId").asText()).isEqualTo("b1");
            assertThat(data.get("kind").asText()).isEqualTo(kind);
            assertThat(data.get("payload").get("sdp").asText()).isEqualTo("v=0");
            assertThat(data.get("sentAt").asLong()).isEqualTo(clock.millis());
        }
    }

    @Test
    void toSessionIdIsOptionalAndOmittedWhenAbsent() {
        service.signal("alice", ROOM, sig("a1", "bob", null, "offer", obj("{\"sdp\":\"x\"}")));
        assertThat(sent.get(0).body().get("data").has("toSessionId")).isFalse();
    }

    @Test
    void signalCannotTargetSelfOrThirdParty() {
        assertThatThrownBy(() -> service.signal("alice", ROOM, sig("a1", "alice", null, "offer", obj("{}"))))
                .isInstanceOf(BadRequestException.class);
        assertThatThrownBy(() -> service.signal("alice", ROOM, sig("a1", "mallory", null, "offer", obj("{}"))))
                .isInstanceOf(ForbiddenException.class);
        assertThatThrownBy(() -> service.signal("alice", ROOM, sig("a1", " ", null, "offer", obj("{}"))))
                .isInstanceOf(BadRequestException.class);
        assertThatThrownBy(() -> service.signal("alice", ROOM, sig(" ", "bob", null, "offer", obj("{}"))))
                .isInstanceOf(BadRequestException.class);
        verify(stream, never()).publishDirectMedia(any(), any());
    }

    @Test
    void signalRejectsUnknownKindAndBadPayload() {
        for (String kind : new String[] {null, "", "OFFER", "candidate", "state"}) {
            assertThatThrownBy(() -> service.signal("alice", ROOM, sig("a1", "bob", null, kind, obj("{}"))))
                    .isInstanceOf(BadRequestException.class);
        }
        for (JsonNode payload : new JsonNode[] {null, obj("null"), obj("[]"), obj("\"x\""), obj("1")}) {
            assertThatThrownBy(() -> service.signal("alice", ROOM, sig("a1", "bob", null, "offer", payload)))
                    .isInstanceOf(BadRequestException.class);
        }
        verify(stream, never()).publishDirectMedia(any(), any());
    }

    @Test
    void signalPayloadLimitIs64KbInclusive() throws Exception {
        String overhead = json.writeValueAsString(Map.of("sdp", ""));
        int room = 65_536 - overhead.length();
        var exact = json.createObjectNode().put("sdp", "a".repeat(room));
        assertThat(json.writeValueAsBytes(exact)).hasSize(65_536);
        assertThat(service.signal("alice", ROOM, sig("a1", "bob", null, "offer", exact)).accepted()).isTrue();
        var over = json.createObjectNode().put("sdp", "a".repeat(room + 1));
        assertThatThrownBy(() -> service.signal("alice", ROOM, sig("a1", "bob", null, "offer", over)))
                .isInstanceOf(BadRequestException.class).hasMessageContaining("64KB");
        verify(stream).publishDirectMedia(eq("bob"), any());
    }

    @Test
    void reactionAllowsOnlyWhitelistedEmoji() {
        for (String emoji : List.of("\uD83D\uDC4D", HEART, "\u2764", "\uD83D\uDE02", "\uD83C\uDF89")) {
            var ok = service.signal("alice", ROOM,
                    sig("a1", "bob", null, "reaction", json.createObjectNode().put("emoji", emoji)));
            assertThat(ok.accepted()).isTrue();
        }
        assertThat(sent).hasSize(5);
        for (String emoji : List.of("\uD83D\uDE08", "x", "")) {
            assertThatThrownBy(() -> service.signal("alice", ROOM,
                    sig("a1", "bob", null, "reaction", json.createObjectNode().put("emoji", emoji))))
                    .isInstanceOf(BadRequestException.class);
        }
        assertThatThrownBy(() -> service.signal("alice", ROOM,
                sig("a1", "bob", null, "reaction", json.createObjectNode().put("emoji", 5))))
                .isInstanceOf(BadRequestException.class);
        assertThat(sent).hasSize(5);
        // 未携带 emoji 的 reaction 不做表情校验；非 reaction 的 emoji 字段也不受限。
        service.signal("alice", ROOM, sig("a1", "bob", null, "reaction", obj("{}")));
        service.signal("alice", ROOM, sig("a1", "bob", null, "ice", json.createObjectNode().put("emoji", "x")));
        assertThat(sent).hasSize(7);
    }

    @Test
    void publishedEnvelopeIsCapturedByStreamPort() {
        service.signal("alice", ROOM, sig("a1", "bob", null, "bye", obj("{}")));
        ArgumentCaptor<Object> body = ArgumentCaptor.forClass(Object.class);
        verify(stream).publishDirectMedia(eq("bob"), body.capture());
        assertThat(body.getValue()).isInstanceOf(Map.class);
    }

    // ------------------------------------------------------------- inbox

    @Test
    void inboxIsCappedPrunedBySweepAndCursorPrecedesPeerSignals() {
        long cursor = service.presence("bob", ROOM, req("b1", false, false, false, true, null)).signalCursor();
        for (int i = 0; i < DirectMediaSignalingService.INBOX_CAPACITY + 5; i++) {
            service.signal("alice", ROOM, sig("a1", "bob", "b1", "ice", json.createObjectNode().put("i", i)));
        }
        var inbox = service.inbox("bob", ROOM, cursor);
        assertThat(inbox.events()).hasSize(DirectMediaSignalingService.INBOX_CAPACITY);
        // 超量时丢弃最旧条目，保留最新的连续 seq。
        JsonNode lastPayload = json.valueToTree(inbox.events().get(inbox.events().size() - 1)).get("data").get("payload");
        assertThat(lastPayload.get("i").asInt()).isEqualTo(DirectMediaSignalingService.INBOX_CAPACITY + 4);
        assertThat(inbox.cursor()).isGreaterThan(cursor);
        assertThat(service.inbox("alice", ROOM, 0L).events()).isEmpty();
        assertThat(service.inboxCount()).isEqualTo(1);

        clock.advance(DirectMediaSignalingService.INBOX_TTL_MS + 1);
        service.sweepExpired();
        assertThat(service.inboxCount()).isZero();
        assertThat(service.inbox("bob", ROOM, cursor).events()).isEmpty();
    }

    @Test
    void broadcastStateCarriesEachRecipientsOwnSignalCursor() {
        service.signal("alice", ROOM, sig("a1", "bob", null, "bye", obj("{}")));
        service.presence("alice", ROOM, req("a1", true, false, false, false, null));
        JsonNode toBob = sentTo("bob", "state").get(0).body().get("data");
        assertThat(toBob.get("signalCursor").asLong()).isPositive();
        assertThat(sentTo("bob", "signal").get(0).body().get("data").get("seq").asLong()).isPositive();
    }
}