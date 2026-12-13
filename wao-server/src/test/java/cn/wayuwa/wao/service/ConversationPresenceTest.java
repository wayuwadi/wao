package cn.wayuwa.wao.service;

import cn.wayuwa.wao.mapper.ConversationMapper.Person;
import cn.wayuwa.wao.mapper.ConversationMapper.Room;
import cn.wayuwa.wao.service.ConversationService.Inbox;
import java.time.Clock;
import java.time.Duration;
import java.util.Arrays;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.RedisConnectionFailureException;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ValueOperations;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;

class ConversationPresenceTest {
    private Person member(String room, String id) {
        return new Person(room, id, id, 0, 2, null, false, null, null, false);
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
        ConversationPresence status = new ConversationPresence(null, clock);
        Inbox inbox = inbox();
        when(clock.millis()).thenReturn(0L, 59_999L, 60_000L);
        status.refresh("b", new Inbox(List.of(), List.of(), List.of()));
        assertThat(status.refresh("me", inbox)).containsOnlyKeys("b", "c")
                .containsEntry("b", true).containsEntry("c", false);
        assertThat(status.refresh("me", inbox)).containsEntry("b", false);
    }

    @Test @SuppressWarnings("unchecked")
    void sharedExpiryAndUnknownWhenRedisFails() {
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        ValueOperations<String, String> values = mock(ValueOperations.class);
        when(redis.opsForValue()).thenReturn(values);
        var keys = List.of("wao:im:online:b", "wao:im:online:c");
        when(values.multiGet(keys)).thenReturn(Arrays.asList(null, "1"))
                .thenThrow(new RedisConnectionFailureException("unavailable"));
        ConversationPresence status = new ConversationPresence(redis, Clock.systemUTC());
        Inbox inbox = inbox();
        assertThat(status.refresh("me", inbox)).containsOnlyKeys("b", "c")
                .containsEntry("b", false).containsEntry("c", true);
        verify(values).set("wao:im:online:me", "1", Duration.ofSeconds(60));
        assertThat(status.refresh("me", inbox)).isEmpty();
    }
}
