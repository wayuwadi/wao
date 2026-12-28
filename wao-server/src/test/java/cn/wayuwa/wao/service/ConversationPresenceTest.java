package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ConflictException;
import cn.wayuwa.wao.domain.MemberPreferenceEntity;
import cn.wayuwa.wao.mapper.ConversationConversionMapper;
import cn.wayuwa.wao.mapper.ConversationMapper;
import cn.wayuwa.wao.mapper.ConversationMapper.Person;
import cn.wayuwa.wao.mapper.ConversationMapper.Room;
import cn.wayuwa.wao.mapper.MemberPreferenceMapper;
import cn.wayuwa.wao.mapper.MemberPresenceMapper;
import cn.wayuwa.wao.mapper.MemberPresenceMapper.MemberPresenceRow;
import cn.wayuwa.wao.service.ConversationService.Inbox;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.time.Clock;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.Test;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.data.redis.RedisConnectionFailureException;
import org.springframework.data.redis.core.RedisCallback;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ValueOperations;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import static cn.wayuwa.wao.service.ConversationPresence.*;
import static cn.wayuwa.wao.service.ConversationPresence.Activity.*;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.*;

class ConversationPresenceTest {
    private final MemberPreferenceMapper preferences = mock(MemberPreferenceMapper.class);

    private Person member(String room, String id) {
        return new Person(room, id, id, 0, 2, null, false, null, null, false, 0);
    }

    private Inbox inbox() {
        Room direct = mock(Room.class);
        when(direct.id()).thenReturn("direct");
        when(direct.direct()).thenReturn(true);
        Room other = mock(Room.class);
        when(other.id()).thenReturn("other");
        when(other.direct()).thenReturn(true);
        return new Inbox(List.of(direct, other), List.of(member("direct", "me"), member("direct", "b"),
                member("other", "c"), member("group", "d"), member("hidden", "e")), List.of());
    }

    @Test void expireWithoutAnotherPollAndReturnOnlyDirectPeers() {
        Clock clock = mock(Clock.class);
        ConversationPresence status = new ConversationPresence(null, clock, preferences);
        Inbox inbox = inbox();
        long ttl = HEARTBEAT_TTL.toMillis();
        when(clock.millis()).thenReturn(0L, ttl - 1, ttl);
        status.bindClientContext(new ClientContext("mac-b", "mac", null, null, null));
        status.refresh("b", new Inbox(List.of(), List.of(), List.of()), false);
        status.clearClientContext();
        assertThat(status.refresh("me", inbox, false)).containsOnlyKeys("b", "c")
                .containsEntry("b", ONLINE).containsEntry("c", OFFLINE);
        assertThat(status.refresh("me", inbox, false)).containsEntry("b", OFFLINE);
    }

    @Test @SuppressWarnings("unchecked")
    void sharedExpiryAndUnknownWhenRedisFails() {
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        ValueOperations<String, String> values = mock(ValueOperations.class);
        when(redis.opsForValue()).thenReturn(values);
        when(redis.executePipelined(any(RedisCallback.class))).thenReturn(List.of(Set.of(), Set.of()));
        var keys = List.of("wao:im:online:b", "wao:im:online:c");
        when(values.multiGet(keys)).thenReturn(Arrays.asList(null, "1"))
                .thenThrow(new RedisConnectionFailureException("unavailable"));
        ConversationPresence status = new ConversationPresence(redis, Clock.systemUTC(), preferences);
        Inbox inbox = inbox();
        status.bindClientContext(new ClientContext("mac-me", "mac", null, null, null));
        try {
            assertThat(status.refresh("me", inbox, false)).containsOnlyKeys("b", "c")
                    .containsEntry("b", OFFLINE).containsEntry("c", ONLINE);
            verify(values).set("wao:im:online:me", "1", HEARTBEAT_TTL);
            assertThat(status.snapshot("me", List.of("b", "c")).get("c").devices()).isEmpty();
            assertThat(status.refresh("me", inbox, false)).isEmpty();
        } finally {
            status.clearClientContext();
        }
    }

    @Test void foregroundPhoneTakesPrecedenceOverAnIdleComputerAndExpiresIndependently() {
        Clock clock = mock(Clock.class);
        var presence = new ConversationPresence(null, clock, preferences);
        when(clock.millis()).thenReturn(0L);
        presence.refresh("b", inbox(), true);
        when(clock.millis()).thenReturn(10_000L);
        presence.heartbeat("b", new Heartbeat("b", UUID.randomUUID(), AWAY, "", "mac-1", "mac"));
        assertThat(presence.refresh("me", inbox(), false)).containsEntry("b", MOBILE);
        when(clock.millis()).thenReturn(HEARTBEAT_TTL.toMillis());
        assertThat(presence.refresh("me", inbox(), false)).containsEntry("b", AWAY);
    }

    @Test void bestWindowWinsUntilItChangesOrExpires() {
        Clock clock = mock(Clock.class);
        var presence = new ConversationPresence(null, clock, preferences);
        var desktop = UUID.randomUUID();
        var secondWindow = UUID.randomUUID();
        when(clock.millis()).thenReturn(0L);
        presence.heartbeat("b", new Heartbeat("b", desktop, COMPUTER, "", "mac-1", "mac"));
        presence.heartbeat("b", new Heartbeat("b", secondWindow, WAO, "", "mac-1", "mac"));
        assertThat(presence.refresh("me", inbox(), false)).containsEntry("b", WAO);
        presence.heartbeat("b", new Heartbeat("b", secondWindow, ONLINE, "", "mac-1", "mac"));
        assertThat(presence.refresh("me", inbox(), false)).containsEntry("b", COMPUTER);
        when(clock.millis()).thenReturn(20_000L);
        presence.heartbeat("b", new Heartbeat("b", desktop, AWAY, "", "mac-1", "mac"));
        presence.heartbeat("b", new Heartbeat("b", secondWindow, AWAY, "", "mac-1", "mac"));
        assertThat(presence.refresh("me", inbox(), false)).containsEntry("b", AWAY);
        when(clock.millis()).thenReturn(20_000L + HEARTBEAT_TTL.toMillis());
        assertThat(presence.refresh("me", inbox(), false)).containsEntry("b", OFFLINE);
    }

    @Test void privacyChangeImmediatelyMasksOldActivityAndLegacyOnline() {
        var presence = new ConversationPresence(null, Clock.systemUTC(), preferences);
        var beat = new Heartbeat("b", UUID.randomUUID(), COMPUTER, "");
        presence.heartbeat("b", beat);
        presence.refresh("b", inbox(), false);
        var pref = new MemberPreferenceEntity();
        pref.setMemberId("b");
        pref.setPrefValue("HIDDEN:changed");
        when(preferences.findForMembers(eq(KEY), anyList())).thenReturn(List.of(pref));
        when(preferences.find("b", KEY)).thenReturn("HIDDEN:changed");
        assertThat(presence.heartbeat("b", beat).mode()).isEqualTo(Mode.HIDDEN);
        assertThat(presence.refresh("me", inbox(), false)).doesNotContainKey("b");
        assertThatThrownBy(() -> presence.heartbeat("c", beat)).isInstanceOf(BadRequestException.class);
        assertThatThrownBy(() -> presence.save("b", new Change("b", Mode.FULL, ""))).isInstanceOf(ConflictException.class);
        pref.setPrefValue("WAO:new");
        when(preferences.find("b", KEY)).thenReturn("WAO:new");
        presence.heartbeat("b", new Heartbeat("b", beat.window(), COMPUTER, "new"));
        assertThat(presence.refresh("me", inbox(), false)).containsEntry("b", ONLINE);
    }

    @Test void exactDualTimestampSemanticsAcrossMultiDeviceAndTransitions() {
        Clock clock = mock(Clock.class);
        List<ConversationPresenceChangedEvent> published = new CopyOnWriteArrayList<>();
        ApplicationEventPublisher publisher = event -> {
            if (event instanceof ConversationPresenceChangedEvent e) published.add(e);
        };
        var presence = new ConversationPresence(null, clock, preferences, null, publisher);
        UUID macWin = UUID.randomUUID();
        UUID iosWin = UUID.randomUUID();

        long t1 = 1_766_700_000_000L; // First online
        when(clock.millis()).thenReturn(t1);
        presence.heartbeat("b", new Heartbeat("b", macWin, COMPUTER, "", "mac-studio", "mac"));
        MemberPresence p1 = presence.memberPresence("b");
        assertThat(p1.online()).isTrue();
        assertThat(p1.onlineSince()).isEqualTo(formatIso(t1));
        assertThat(p1.previousOnlineAt()).isNull();
        assertThat(p1.lastOnlineAt()).isNull();
        assertThat(p1.devices()).hasSize(1);
        assertThat(p1.devices().get(0).platform()).isEqualTo(Platform.MAC);
        assertThat(p1.devices().get(0).label()).isEqualTo("Mac 电脑");

        // Heartbeat renewal + second device online: onlineSince and previousOnlineAt must NOT jitter!
        long t2 = t1 + 20_000L;
        when(clock.millis()).thenReturn(t2);
        presence.heartbeat("b", new Heartbeat("b", macWin, WAO, "", "mac-studio", "mac"));
        presence.heartbeat("b", new Heartbeat("b", iosWin, MOBILE, "", "iphone-16", "ios"));
        MemberPresence p2 = presence.memberPresence("b");
        assertThat(p2.online()).isTrue();
        assertThat(p2.onlineSince()).isEqualTo(formatIso(t1));
        assertThat(p2.previousOnlineAt()).isNull();
        assertThat(p2.devices()).extracting(DevicePresence::platform).containsExactly(Platform.IOS, Platform.MAC);

        // First device leaves explicitly while second device stays online: still online, timestamps unchanged!
        long t3 = t2 + 10_000L;
        when(clock.millis()).thenReturn(t3);
        presence.offline("b", new OfflineSignal("b", macWin, "mac-studio", "mac"), null);
        MemberPresence p3 = presence.memberPresence("b");
        assertThat(p3.online()).isTrue();
        assertThat(p3.onlineSince()).isEqualTo(formatIso(t1));
        assertThat(p3.previousOnlineAt()).isNull();
        assertThat(p3.devices()).extracting(DevicePresence::platform).containsExactly(Platform.IOS);

        // Last device leaves explicitly: immediate online -> offline with lastOnlineAt & lastPlatform!
        long t4 = t3 + 15_000L;
        when(clock.millis()).thenReturn(t4);
        presence.offline("b", new OfflineSignal("b", iosWin, "iphone-16", "ios"), null);
        MemberPresence p4 = presence.memberPresence("b");
        assertThat(p4.online()).isFalse();
        assertThat(p4.onlineSince()).isNull();
        assertThat(p4.lastOnlineAt()).isEqualTo(formatIso(t4));
        assertThat(p4.lastPlatform()).isEqualTo(Platform.IOS);
        assertThat(p4.devices()).isEmpty();

        // Next session offline -> online on Windows desktop: solidifies previousOnlineAt = t4 and sets onlineSince = t5!
        long t5 = t4 + 120_000L;
        when(clock.millis()).thenReturn(t5);
        UUID winWin = UUID.randomUUID();
        presence.heartbeat("b", new Heartbeat("b", winWin, ONLINE, "", "win-workstation", "windows"));
        MemberPresence p5 = presence.memberPresence("b");
        assertThat(p5.online()).isTrue();
        assertThat(p5.onlineSince()).isEqualTo(formatIso(t5));
        assertThat(p5.previousOnlineAt()).isEqualTo(formatIso(t4));
        assertThat(p5.lastPlatform()).isEqualTo(Platform.IOS);
        assertThat(p5.devices()).extracting(DevicePresence::platform).containsExactly(Platform.WINDOWS);

        // Timeout expiry transitions online -> offline and records lastOnlineAt & lastPlatform = WINDOWS.
        long t6 = t5 + HEARTBEAT_TTL.toMillis();
        when(clock.millis()).thenReturn(t6);
        presence.sweep();
        MemberPresence p6 = presence.memberPresence("b");
        assertThat(p6.online()).isFalse();
        assertThat(p6.onlineSince()).isNull();
        assertThat(p6.lastOnlineAt()).isEqualTo(formatIso(t6));
        assertThat(p6.lastPlatform()).isEqualTo(Platform.WINDOWS);

        assertThat(published).isNotEmpty();
        assertThat(published.get(published.size() - 1).presence().online()).isFalse();
    }

    @Test void multiTabSameDeviceIdAggregatesAndClosingOneTabKeepsOtherAlive() {
        Clock clock = mock(Clock.class);
        var presence = new ConversationPresence(null, clock, preferences);
        UUID win1 = UUID.randomUUID();
        UUID win2 = UUID.randomUUID();
        long t0 = 1_766_710_000_000L;
        when(clock.millis()).thenReturn(t0);
        presence.heartbeat("b", new Heartbeat("b", win1, WAO, "", "mac-abc", "mac"));
        presence.heartbeat("b", new Heartbeat("b", win2, ONLINE, "", "mac-abc", "mac"));

        MemberPresence p1 = presence.memberPresence("b");
        assertThat(p1.devices()).hasSize(1);
        assertThat(p1.devices().get(0).platform()).isEqualTo(Platform.MAC);

        // Close win1 -> win2 keeps mac-abc online!
        long t1 = t0 + 5_000L;
        when(clock.millis()).thenReturn(t1);
        presence.offline("b", new OfflineSignal("b", win1, "mac-abc", "mac"), null);
        assertThat(presence.memberPresence("b").online()).isTrue();

        // Close win2 -> now immediately offline!
        long t2 = t1 + 5_000L;
        when(clock.millis()).thenReturn(t2);
        presence.offline("b", new OfflineSignal("b", win2, "mac-abc", "mac"), null);
        MemberPresence p3 = presence.memberPresence("b");
        assertThat(p3.online()).isFalse();
        assertThat(p3.lastOnlineAt()).isEqualTo(formatIso(t2));
    }

    @Test void webSignalsAreSilentlyIgnoredAndNeverPullOnlineSinceEarlyOrBreakSse() {
        Clock clock = mock(Clock.class);
        List<ConversationPresenceChangedEvent> events = new CopyOnWriteArrayList<>();
        var presence = new ConversationPresence(null, clock, preferences, null,
                e -> { if (e instanceof ConversationPresenceChangedEvent ce) events.add(ce); });
        ConversationConversionMapper conversions = mock(ConversationConversionMapper.class);
        ConversationMapper conversationMapper = mock(ConversationMapper.class);
        ConversationEventStream stream = new ConversationEventStream(conversions, new ObjectMapper(), conversationMapper, presence);
        try {
            long tWeb = 1_766_750_000_000L; // 08:58 browser open
            when(clock.millis()).thenReturn(tWeb);
            ClientContext browserCtx = new ClientContext(
                    "web-tab-1", "web", "web", null,
                    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/131.0.0.0 Safari/537.36");

            // Browser SSE connects normally for real-time messages, but does NOT mark user online.
            stream.subscribe("b", browserCtx);
            assertThat(stream.activeMemberCount()).isEqualTo(1);
            assertThat(presence.memberPresence("b").online()).isFalse();

            // Legacy browser heartbeat & poll & offline are silently ignored (return policy, no error, no event).
            Policy reply = presence.heartbeat("b", new Heartbeat("b", UUID.randomUUID(), WAO, "", "web-tab-1", "web"), browserCtx);
            assertThat(reply.mode()).isEqualTo(Mode.FULL);
            presence.bindClientContext(browserCtx);
            presence.refresh("b", new Inbox(List.of(), List.of(), List.of()), false);
            presence.clearClientContext();
            presence.offline("b", new OfflineSignal("b", UUID.randomUUID(), "web-tab-1", "web"), browserCtx);
            assertThat(presence.memberPresence("b").online()).isFalse();
            assertThat(presence.memberPresence("b").devices()).isEmpty();
            assertThat(presence.memberPresence("b").lastPlatform()).isNull();
            assertThat(events).isEmpty();

            // Mac desktop comes online later at 09:11 -> onlineSince is 09:11, NOT 08:58!
            long tMac = tWeb + 13 * 60_000L;
            when(clock.millis()).thenReturn(tMac);
            presence.heartbeat("b", new Heartbeat("b", UUID.randomUUID(), COMPUTER, "", "mac-1", "mac"));
            // Another web heartbeat while Mac is active does NOT add a web device or override activity.
            presence.heartbeat("b", new Heartbeat("b", UUID.randomUUID(), WAO, "", "web-tab-1", "web"), browserCtx);

            MemberPresence snapshot = presence.memberPresence("b");
            assertThat(snapshot.online()).isTrue();
            assertThat(snapshot.activity()).isEqualTo(COMPUTER);
            assertThat(snapshot.onlineSince()).isEqualTo(formatIso(tMac));
            assertThat(snapshot.devices()).hasSize(1);
            assertThat(snapshot.devices().get(0).platform()).isEqualTo(Platform.MAC);
            assertThat(events).hasSize(1);
        } finally {
            stream.close();
        }
    }

    @Test void legacyWebDbRowSanitizesLastPlatformAndDoesNotRestoreWebOnlineSince() {
        Clock clock = mock(Clock.class);
        MemberPresenceMapper mapper = mock(MemberPresenceMapper.class);
        long tWebSince = 1_766_760_000_000L;
        long tWebSeen = tWebSince + 5_000L;
        when(mapper.findByMemberId("legacy-web")).thenReturn(
                new MemberPresenceRow("legacy-web", tWebSince, null, tWebSince - 60_000L, "web", tWebSeen));
        var presence = new ConversationPresence(null, clock, preferences, mapper, null);
        long tMacLogin = tWebSeen + 10_000L;
        when(clock.millis()).thenReturn(tMacLogin);

        MemberPresence before = presence.memberPresence("legacy-web");
        assertThat(before.online()).isFalse();
        assertThat(before.lastPlatform()).isNull();

        presence.heartbeat("legacy-web", new Heartbeat("legacy-web", UUID.randomUUID(), COMPUTER, "", "mac-1", "mac"));
        MemberPresence after = presence.memberPresence("legacy-web");
        assertThat(after.online()).isTrue();
        assertThat(after.onlineSince()).isEqualTo(formatIso(tMacLogin));
        assertThat(after.lastPlatform()).isNull();
    }

    @Test void sseGracePeriodAbsorbsBriefReconnectAndExpiresOnSilence() {
        Clock clock = mock(Clock.class);
        List<ConversationPresenceChangedEvent> events = new CopyOnWriteArrayList<>();
        var presence = new ConversationPresence(null, clock, preferences, null,
                e -> { if (e instanceof ConversationPresenceChangedEvent ce) events.add(ce); });

        long t0 = 1_766_720_000_000L;
        when(clock.millis()).thenReturn(t0);
        ClientContext ctx = new ClientContext("iphone-1", "ios", null, "ios", "WAO/1.0 CFNetwork/1496 Darwin/23.5");
        presence.onSseConnected("b", "conn-1", ctx);
        assertThat(presence.memberPresence("b").onlineSince()).isEqualTo(formatIso(t0));

        // Normal SSE timeout/close enters 12s grace period without dropping offline.
        long t1 = t0 + 30_000L;
        when(clock.millis()).thenReturn(t1);
        presence.onSseDisconnected("b", "conn-1", false);
        assertThat(presence.memberPresence("b").online()).isTrue();
        assertThat(presence.memberPresence("b").onlineSince()).isEqualTo(formatIso(t0));

        // Reconnect within grace (t1 + 8s): no flicker, onlineSince unchanged!
        long t2 = t1 + 8_000L;
        when(clock.millis()).thenReturn(t2);
        presence.onSseConnected("b", "conn-2", ctx);
        assertThat(presence.memberPresence("b").online()).isTrue();
        assertThat(presence.memberPresence("b").onlineSince()).isEqualTo(formatIso(t0));
        assertThat(events).hasSize(1); // Only initial online event!

        // Disconnect again and do NOT reconnect past 12s grace -> sweep marks offline & emits event!
        long t3 = t2 + 10_000L;
        when(clock.millis()).thenReturn(t3);
        presence.onSseDisconnected("b", "conn-2", false);
        long t4 = t3 + SSE_DISCONNECT_GRACE.toMillis();
        when(clock.millis()).thenReturn(t4);
        presence.sweep();
        MemberPresence after = presence.memberPresence("b");
        assertThat(after.online()).isFalse();
        assertThat(after.lastOnlineAt()).isEqualTo(formatIso(t4));
        assertThat(after.lastPlatform()).isEqualTo(Platform.IOS);
        assertThat(events).hasSize(2);
    }

    @Test void brokenSseEmitterEvictsImmediatelyAndPushesOfflineToDirectPeer() throws Exception {
        Clock clock = mock(Clock.class);
        ConversationConversionMapper conversions = mock(ConversationConversionMapper.class);
        ConversationMapper conversationMapper = mock(ConversationMapper.class);
        when(conversationMapper.directPeers("alice")).thenReturn(List.of("bob"));
        ObjectMapper json = new ObjectMapper();

        AtomicReference<ConversationEventStream> streamRef = new AtomicReference<>();
        var presence = new ConversationPresence(null, clock, preferences, null, event -> {
            if (event instanceof ConversationPresenceChangedEvent ce && streamRef.get() != null) {
                streamRef.get().onPresenceChanged(ce);
            }
        });
        ConversationEventStream stream = new ConversationEventStream(conversions, json, conversationMapper, presence);
        streamRef.set(stream);
        try {
            List<String> bobReceived = new CopyOnWriteArrayList<>();
            SseEmitter bobEmitter = new SseEmitter(60_000L) {
                @Override
                public void send(SseEventBuilder builder) {
                    bobReceived.add(builder.build().toString());
                }
            };
            @SuppressWarnings("unchecked")
            var clients = (java.util.concurrent.ConcurrentHashMap<String, Set<SseEmitter>>)
                    ReflectionTestUtils.getField(stream, "clients");
            Set<SseEmitter> bobSet = java.util.concurrent.ConcurrentHashMap.newKeySet();
            bobSet.add(bobEmitter);
            clients.put("bob", bobSet);

            long t0 = 1_766_730_000_000L;
            when(clock.millis()).thenReturn(t0);
            SseEmitter aliceEmitter = stream.subscribe("alice",
                    new ClientContext("win-1", "windows", null, null, null));
            assertThat(presence.memberPresence("alice").online()).isTrue();
            assertThat(bobReceived).isNotEmpty();

            // Replace alice's emitter with a broken one carrying the same metadata and trigger heartbeat -> IOException!
            SseEmitter brokenAlice = new SseEmitter(60_000L) {
                @Override
                public void send(SseEventBuilder builder) throws IOException {
                    throw new IOException("broken pipe");
                }
            };
            @SuppressWarnings("unchecked")
            var metaMap = (java.util.concurrent.ConcurrentHashMap<SseEmitter, Object>)
                    ReflectionTestUtils.getField(stream, "emitterMeta");
            Object meta = metaMap.remove(aliceEmitter);
            metaMap.put(brokenAlice, meta);
            clients.get("alice").clear();
            clients.get("alice").add(brokenAlice);

            long t1 = t0 + 5_000L;
            when(clock.millis()).thenReturn(t1);
            int beforeCount = bobReceived.size();
            stream.heartbeat();

            // Zombie emitter must be evicted immediately AND alice recalculated offline without waiting for 12s grace!
            assertThat(clients.containsKey("alice")).isFalse();
            assertThat(presence.memberPresence("alice").online()).isFalse();
            assertThat(presence.memberPresence("alice").lastPlatform()).isEqualTo(Platform.WINDOWS);
            assertThat(bobReceived.size()).isGreaterThan(beforeCount);
        } finally {
            stream.close();
        }
    }

    @Test void processRestartRecoversOfflineHistoryAndAbsorbsFastReconnect() {
        Clock clock = mock(Clock.class);
        MemberPresenceMapper mapper = mock(MemberPresenceMapper.class);
        long tPrevOffline = 1_766_600_000_000L;
        long tSessionStart = 1_766_740_000_000L;
        long tLastSeen = tSessionStart + 10_000L;

        // Scenario 1: member was offline before restart -> restores lastOnlineAt & lastPlatform, next login fills previousOnlineAt
        when(mapper.findByMemberId("offline-user")).thenReturn(
                new MemberPresenceRow("offline-user", null, null, tPrevOffline, "ios", tPrevOffline));
        var restarted1 = new ConversationPresence(null, clock, preferences, mapper, null);
        when(clock.millis()).thenReturn(tSessionStart);
        MemberPresence beforeLogin = restarted1.memberPresence("offline-user");
        assertThat(beforeLogin.online()).isFalse();
        assertThat(beforeLogin.lastOnlineAt()).isEqualTo(formatIso(tPrevOffline));
        assertThat(beforeLogin.lastPlatform()).isEqualTo(Platform.IOS);

        restarted1.heartbeat("offline-user", new Heartbeat("offline-user", UUID.randomUUID(), WAO, "", "mac-1", "mac"));
        MemberPresence afterLogin = restarted1.memberPresence("offline-user");
        assertThat(afterLogin.online()).isTrue();
        assertThat(afterLogin.onlineSince()).isEqualTo(formatIso(tSessionStart));
        assertThat(afterLogin.previousOnlineAt()).isEqualTo(formatIso(tPrevOffline));

        // Scenario 2: member was online before restart and reconnects within TTL -> keeps original onlineSince!
        when(mapper.findByMemberId("fast-user")).thenReturn(
                new MemberPresenceRow("fast-user", tSessionStart, tPrevOffline, tPrevOffline, "mac", tLastSeen));
        var restarted2 = new ConversationPresence(null, clock, preferences, mapper, null);
        when(clock.millis()).thenReturn(tLastSeen + 10_000L);
        restarted2.heartbeat("fast-user", new Heartbeat("fast-user", UUID.randomUUID(), WAO, "", "mac-1", "mac"));
        MemberPresence restored = restarted2.memberPresence("fast-user");
        assertThat(restored.online()).isTrue();
        assertThat(restored.onlineSince()).isEqualTo(formatIso(tSessionStart));
        assertThat(restored.previousOnlineAt()).isEqualTo(formatIso(tPrevOffline));
    }

    @Test void platformInferenceRemainsBackwardCompatibleForLegacyClients() {
        assertThat(Platform.resolve("mac", "web", null, "Mozilla/5.0", ONLINE)).isEqualTo(Platform.MAC);
        assertThat(Platform.resolve("windows", "web", null, "Mozilla/5.0", ONLINE)).isEqualTo(Platform.WINDOWS);
        assertThat(Platform.resolve(null, null, "ios", null, MOBILE)).isEqualTo(Platform.IOS);
        assertThat(Platform.resolve(null, null, null, "WAO/1.2 CFNetwork/1496 Darwin/23.5.0", ONLINE)).isEqualTo(Platform.IOS);
        assertThat(Platform.resolve(null, null, null, "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", ONLINE)).isEqualTo(Platform.WEB);
        assertThat(Platform.resolve(null, "android", null, null, MOBILE)).isEqualTo(Platform.ANDROID);
        assertThat(Platform.resolve(null, null, null, null, COMPUTER)).isEqualTo(Platform.MAC);
    }
}
