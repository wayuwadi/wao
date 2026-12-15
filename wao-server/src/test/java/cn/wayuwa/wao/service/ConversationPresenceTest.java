package cn.wayuwa.wao.service;

import cn.wayuwa.wao.mapper.ConversationMapper.Person;
import cn.wayuwa.wao.mapper.ConversationMapper.Room;
import cn.wayuwa.wao.service.ConversationService.Inbox;
import java.time.Clock;
import java.time.Duration;
import java.util.Arrays;
import java.util.UUID;
import java.util.Set;
import cn.wayuwa.wao.mapper.MemberPreferenceMapper;
import cn.wayuwa.wao.domain.MemberPreferenceEntity;
import cn.wayuwa.wao.common.ConflictException;
import cn.wayuwa.wao.common.BadRequestException;
import org.springframework.data.redis.core.RedisCallback;
import static cn.wayuwa.wao.service.ConversationPresence.*;
import static cn.wayuwa.wao.service.ConversationPresence.Activity.*;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.RedisConnectionFailureException;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ValueOperations;

import static org.assertj.core.api.Assertions.assertThat;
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
        when(clock.millis()).thenReturn(0L, 59_999L, 60_000L);
        status.refresh("b", new Inbox(List.of(), List.of(), List.of()), false);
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
        assertThat(status.refresh("me", inbox, false)).containsOnlyKeys("b", "c")
                .containsEntry("b", OFFLINE).containsEntry("c", ONLINE);
        verify(values).set("wao:im:online:me", "1", Duration.ofSeconds(60));
        assertThat(status.refresh("me", inbox, false)).isEmpty();
    }

    @Test void foregroundPhoneTakesPrecedenceOverAnIdleComputerAndExpiresIndependently() {
        Clock clock = mock(Clock.class);
        var presence = new ConversationPresence(null, clock, preferences);
        presence.refresh("b", inbox(), true);
        when(clock.millis()).thenReturn(10_000L);
        presence.heartbeat("b", new Heartbeat("b", UUID.randomUUID(), AWAY, ""));
        assertThat(presence.refresh("me", inbox(), false)).containsEntry("b", MOBILE);
        when(clock.millis()).thenReturn(60_000L);
        assertThat(presence.refresh("me", inbox(), false)).containsEntry("b", AWAY);
    }

    @Test void bestWindowWinsUntilItChangesOrExpires() {
        Clock clock = mock(Clock.class);
        var presence = new ConversationPresence(null, clock, preferences);
        var desktop = UUID.randomUUID();
        var tab = UUID.randomUUID();
        presence.heartbeat("b", new Heartbeat("b", desktop, COMPUTER, ""));
        presence.heartbeat("b", new Heartbeat("b", tab, WAO, ""));
        assertThat(presence.refresh("me", inbox(), false)).containsEntry("b", WAO);
        presence.heartbeat("b", new Heartbeat("b", tab, ONLINE, ""));
        assertThat(presence.refresh("me", inbox(), false)).containsEntry("b", COMPUTER);
        when(clock.millis()).thenReturn(20_000L);
        presence.heartbeat("b", new Heartbeat("b", desktop, AWAY, ""));
        assertThat(presence.refresh("me", inbox(), false)).containsEntry("b", AWAY);
        when(clock.millis()).thenReturn(80_000L);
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
}
