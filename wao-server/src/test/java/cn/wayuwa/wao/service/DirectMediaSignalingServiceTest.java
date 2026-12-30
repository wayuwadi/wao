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

    // --------------------------------------------------- direct-call-v1 lifecycle

    private record CallWrite(String op, String initiator, String room, Long seq, String callId, String body, JsonNode meta) {}

    private DirectMediaSignalingService newServiceWithCallRecorder(List<CallWrite> writes) {
        ConversationService conv = mock(ConversationService.class);
        java.util.concurrent.atomic.AtomicLong seqGen = new java.util.concurrent.atomic.AtomicLong(100);
        when(conv.createDirectCallMessage(any(), any(), any(), any(), any())).thenAnswer(inv -> {
            long seq = seqGen.incrementAndGet();
            writes.add(new CallWrite("create", inv.getArgument(0), inv.getArgument(1), seq,
                    inv.getArgument(2), inv.getArgument(3), json.readTree((String) inv.getArgument(4))));
            return seq;
        });
        when(conv.updateDirectCallMessage(any(), any(), any(Long.class), any(), any())).thenAnswer(inv -> {
            writes.add(new CallWrite("update", inv.getArgument(0), inv.getArgument(1), inv.getArgument(2),
                    null, inv.getArgument(3), json.readTree((String) inv.getArgument(4))));
            return true;
        });
        return new DirectMediaSignalingService(mapper, stream, DirectMediaProperties.defaults(), conv, json, clock);
    }

    @Test
    void directCallCreatesOneMessageUpgradesInPlaceKeepsActiveOnCameraOffAndEndsWithDuration() {
        List<CallWrite> writes = new ArrayList<>();
        service = newServiceWithCallRecorder(writes);
        long t0 = clock.millis();

        // 1. 发起纯语音通话 -> 插入 1 条消息，SSE & REST 返回 callId / startedAt
        DirectMediaStateDto started = service.presence("alice", ROOM, req("a1", false, false, true, true, null));
        assertThat(started.callId()).isNotBlank();
        assertThat(started.startedAt()).isEqualTo(t0);
        String callId = started.callId();
        JsonNode sseStarted = sentTo("bob", "state").get(0).body().get("data");
        assertThat(sseStarted.get("callId").asText()).isEqualTo(callId);
        assertThat(sseStarted.get("startedAt").asLong()).isEqualTo(t0);
        assertThat(writes).hasSize(1);
        assertThat(writes.get(0).op()).isEqualTo("create");
        assertThat(writes.get(0).initiator()).isEqualTo("alice");
        assertThat(writes.get(0).body()).isEqualTo("语音通话中");
        assertThat(writes.get(0).meta().get("kind").asText()).isEqualTo("direct_call");
        assertThat(writes.get(0).meta().get("version").asInt()).isEqualTo(1);
        assertThat(writes.get(0).meta().get("callId").asText()).isEqualTo(callId);
        assertThat(writes.get(0).meta().get("mode").asText()).isEqualTo("audio");
        assertThat(writes.get(0).meta().get("status").asText()).isEqualTo("active");
        assertThat(writes.get(0).meta().get("peerJoined").asBoolean()).isFalse();
        assertThat(writes.get(0).meta().get("initiatorId").asText()).isEqualTo("alice");
        long msgSeq = writes.get(0).seq();

        // 2. 同模式心跳不重复写库
        clock.advance(5_000);
        service.presence("alice", ROOM, req("a1", false, false, true, true, null));
        assertThat(writes).hasSize(1);

        // 3. 对方加入（纯观看/接听） -> 原地更新同一条消息，peerJoined=true，不新增气泡
        clock.advance(5_000);
        DirectMediaStateDto joined = service.presence("bob", ROOM, req("b1", false, false, false, true, null));
        assertThat(joined.callId()).isEqualTo(callId);
        assertThat(writes).hasSize(2);
        assertThat(writes.get(1).op()).isEqualTo("update");
        assertThat(writes.get(1).seq()).isEqualTo(msgSeq);
        assertThat(writes.get(1).meta().get("peerJoined").asBoolean()).isTrue();
        assertThat(writes.get(1).meta().get("mode").asText()).isEqualTo("audio");

        // 4. 升级视频通话 -> 原地更新为 video
        clock.advance(5_000);
        service.presence("alice", ROOM, req("a1", true, false, true, true, null));
        assertThat(writes).hasSize(3);
        assertThat(writes.get(2).op()).isEqualTo("update");
        assertThat(writes.get(2).seq()).isEqualTo(msgSeq);
        assertThat(writes.get(2).body()).isEqualTo("视频通话中");
        assertThat(writes.get(2).meta().get("mode").asText()).isEqualTo("video");

        // 5. PR #397 兼容：本端关摄像头切回纯语音（甚至静音仅 watching）绝不降级 mode，也不误结束通话
        clock.advance(5_000);
        DirectMediaStateDto camOff = service.presence("alice", ROOM, req("a1", false, false, false, true, null));
        assertThat(camOff.callId()).isEqualTo(callId);
        assertThat(writes).hasSize(3); // mode 不降级、peerJoined 未变，无多余写库

        // 6. 双方持续保活后挂断（总时长 846s = 14:06） -> 原地定格 ended + 通话时长 14:06
        for (int i = 0; i < 41; i++) {
            clock.advance(20_000);
            service.presence("alice", ROOM, req("a1", false, false, false, true, null));
            service.presence("bob", ROOM, req("b1", false, false, false, true, null));
        }
        clock.advance(6_000);
        service.presence("alice", ROOM, req("a1", false, false, false, false, null));
        assertThat(writes).hasSize(3); // bob 仍在房内，不能提前结束
        DirectMediaStateDto ended = service.presence("bob", ROOM, req("b1", false, false, false, false, null));
        assertThat(ended.callId()).isNull();
        assertThat(ended.startedAt()).isNull();
        assertThat(writes).hasSize(4);
        CallWrite endWrite = writes.get(3);
        assertThat(endWrite.op()).isEqualTo("update");
        assertThat(endWrite.seq()).isEqualTo(msgSeq);
        assertThat(endWrite.body()).isEqualTo("通话时长 14:06");
        assertThat(endWrite.meta().get("status").asText()).isEqualTo("ended");
        assertThat(endWrite.meta().get("mode").asText()).isEqualTo("video");
        assertThat(endWrite.meta().get("durationSec").asLong()).isEqualTo(846L);
        assertThat(endWrite.meta().get("endedAt").asLong()).isEqualTo(t0 + 846_000L);
        assertThat(endWrite.meta().get("peerJoined").asBoolean()).isTrue();
    }

    @Test
    void directCallScreenUpgradeFormatsEndedBodyAsScreenShare() {
        List<CallWrite> writes = new ArrayList<>();
        service = newServiceWithCallRecorder(writes);
        service.presence("alice", ROOM, req("a1", true, false, false, true, null));
        clock.advance(3_000);
        service.presence("bob", ROOM, req("b1", false, false, false, true, null));
        clock.advance(5_000);
        // 升级到共享屏幕
        service.presence("alice", ROOM, req("a1", true, true, false, true, null));
        assertThat(writes.get(writes.size() - 1).body()).isEqualTo("共享屏幕中");
        assertThat(writes.get(writes.size() - 1).meta().get("mode").asText()).isEqualTo("screen");
        // 停止共享仅留摄像头：绝不降级
        clock.advance(10_000);
        service.presence("alice", ROOM, req("a1", true, false, false, true, null));
        for (int i = 0; i < 23; i++) {
            clock.advance(20_000);
            service.presence("alice", ROOM, req("a1", true, false, false, true, null));
            service.presence("bob", ROOM, req("b1", false, false, false, true, null));
        }
        clock.advance(17_000); // total 495s = 08:15
        service.presence("alice", ROOM, req("a1", false, false, false, false, null));
        service.presence("bob", ROOM, req("b1", false, false, false, false, null));
        CallWrite last = writes.get(writes.size() - 1);
        assertThat(last.body()).isEqualTo("共享屏幕 08:15");
        assertThat(last.meta().get("mode").asText()).isEqualTo("screen");
        assertThat(last.meta().get("status").asText()).isEqualTo("ended");
        assertThat(last.meta().get("durationSec").asLong()).isEqualTo(495L);
    }

    @Test
    void directCallSoloCompanionOver5SecFormatsCompanionLabelAndUnder5SecIsCanceled() {
        List<CallWrite> writes = new ArrayList<>();
        service = newServiceWithCallRecorder(writes);

        // 独自伴随视频 42s -> 伴随视频 00:42
        service.presence("alice", ROOM, req("a1", true, false, false, true, null));
        clock.advance(20_000);
        service.presence("alice", ROOM, req("a1", true, false, false, true, null));
        clock.advance(22_000);
        service.presence("alice", ROOM, req("a1", false, false, false, false, null));
        CallWrite soloVideo = writes.get(writes.size() - 1);
        assertThat(soloVideo.body()).isEqualTo("伴随视频 00:42");
        assertThat(soloVideo.meta().get("status").asText()).isEqualTo("ended");
        assertThat(soloVideo.meta().get("peerJoined").asBoolean()).isFalse();

        // 独自伴随语音 30s -> 伴随语音 00:30
        writes.clear();
        service.presence("alice", ROOM, req("a2", false, false, true, true, null));
        clock.advance(20_000);
        service.presence("alice", ROOM, req("a2", false, false, true, true, null));
        clock.advance(10_000);
        service.presence("alice", ROOM, req("a2", false, false, false, false, null));
        CallWrite soloAudio = writes.get(writes.size() - 1);
        assertThat(soloAudio.body()).isEqualTo("伴随语音 00:30");
        assertThat(soloAudio.meta().get("status").asText()).isEqualTo("ended");

        // 独自共享屏幕 70s -> 共享屏幕 01:10
        writes.clear();
        service.presence("alice", ROOM, req("a2b", false, true, false, true, null));
        for (int i = 0; i < 3; i++) {
            clock.advance(20_000);
            service.presence("alice", ROOM, req("a2b", false, true, false, true, null));
        }
        clock.advance(10_000);
        service.presence("alice", ROOM, req("a2b", false, false, false, false, null));
        CallWrite soloScreen = writes.get(writes.size() - 1);
        assertThat(soloScreen.body()).isEqualTo("共享屏幕 01:10");
        assertThat(soloScreen.meta().get("status").asText()).isEqualTo("ended");
        assertThat(soloScreen.meta().get("peerJoined").asBoolean()).isFalse();

        // 独自发起 < 5s 挂断 -> status=canceled, body=已取消
        writes.clear();
        service.presence("alice", ROOM, req("a3", true, false, false, true, null));
        clock.advance(4_000);
        service.presence("alice", ROOM, req("a3", false, false, false, false, null));
        CallWrite canceled = writes.get(writes.size() - 1);
        assertThat(canceled.body()).isEqualTo("已取消");
        assertThat(canceled.meta().get("status").asText()).isEqualTo("canceled");
        assertThat(canceled.meta().get("durationSec").asLong()).isEqualTo(4L);
        assertThat(canceled.meta().get("peerJoined").asBoolean()).isFalse();
    }

    @Test
    void sweepExpiredFinalizesDirectCallMessageAndClearsStateCallId() {
        List<CallWrite> writes = new ArrayList<>();
        service = newServiceWithCallRecorder(writes);
        long t0 = clock.millis();

        DirectMediaStateDto started = service.presence("alice", ROOM, req("a1", true, false, false, true, null));
        assertThat(started.callId()).isNotBlank();
        assertThat(writes).hasSize(1);
        long msgSeq = writes.get(0).seq();

        clock.advance(31_000);
        sent.clear();
        service.sweepExpired();

        assertThat(service.roomCount()).isZero();
        assertThat(writes).hasSize(2);
        CallWrite endWrite = writes.get(1);
        assertThat(endWrite.op()).isEqualTo("update");
        assertThat(endWrite.seq()).isEqualTo(msgSeq);
        assertThat(endWrite.body()).isEqualTo("伴随视频 00:31");
        assertThat(endWrite.meta().get("status").asText()).isEqualTo("ended");
        assertThat(endWrite.meta().get("endedAt").asLong()).isEqualTo(t0 + 31_000L);
        assertThat(endWrite.meta().get("durationSec").asLong()).isEqualTo(31L);
        assertThat(sentTo("bob", "state").get(0).body().get("data").has("callId")).isFalse();
        assertThat(service.state("bob", ROOM).callId()).isNull();
    }

    @Test
    void conversationServicePersistsAndBroadcastsMessageUpdatedForDirectCall() {
        List<Object> published = new ArrayList<>();
        ConversationService realConv = new ConversationService(mapper, null, null, null, published::add);
        when(mapper.access(ROOM, "alice")).thenReturn(new Access(0L, 10L, "alice", true, false, "direct", false));
        when(mapper.sent(ROOM, "alice", "dcall-call-uuid-1")).thenReturn(null);
        when(mapper.updateMemberMessageBodyAndMeta(eq(ROOM), eq(11L), eq("alice"), eq("通话时长 01:05"), any()))
                .thenReturn(1);

        long seq = realConv.createDirectCallMessage("alice", ROOM, "call-uuid-1", "视频通话中", "{\"kind\":\"direct_call\"}");
        assertThat(seq).isEqualTo(11L);
        verify(mapper).insertWithMeta(eq(ROOM), eq(11L), eq("alice"), eq("dcall-call-uuid-1"), eq("视频通话中"), any());
        assertThat(published).anySatisfy(ev -> {
            assertThat(ev).isInstanceOf(ConversationMessageUpdatedEvent.class);
            ConversationMessageUpdatedEvent updated = (ConversationMessageUpdatedEvent) ev;
            assertThat(updated.roomId()).isEqualTo(ROOM);
            assertThat(updated.seqs()).containsExactly(11L);
            assertThat(updated.action()).isEqualTo("direct_call");
        });

        published.clear();
        boolean ok = realConv.updateDirectCallMessage("alice", ROOM, 11L, "通话时长 01:05", "{\"kind\":\"direct_call\",\"status\":\"ended\"}");
        assertThat(ok).isTrue();
        verify(mapper).updateMemberMessageBodyAndMeta(eq(ROOM), eq(11L), eq("alice"), eq("通话时长 01:05"), any());
        assertThat(published).singleElement().isInstanceOfSatisfying(ConversationMessageUpdatedEvent.class, updated -> {
            assertThat(updated.roomId()).isEqualTo(ROOM);
            assertThat(updated.seqs()).containsExactly(11L);
            assertThat(updated.action()).isEqualTo("direct_call");
        });
    }
}