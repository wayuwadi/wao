package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.mapper.ConversationMapper;
import cn.wayuwa.wao.mapper.ConversationMapper.Access;
import cn.wayuwa.wao.service.ConversationTypingService.RoomTypingResponse;
import cn.wayuwa.wao.service.ConversationTypingService.TypingEventPayload;
import cn.wayuwa.wao.service.ConversationTypingService.TypingRequest;
import cn.wayuwa.wao.service.ConversationTypingService.TypingStatusResponse;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

class ConversationTypingServiceTest {
    private static final String DIRECT_ROOM = "dm-room-1";
    private static final String GROUP_ROOM = "grp-room-1";
    private static final String SELF_ROOM = "self-room-1";

    private ConversationMapper mapper;
    private ConversationEventStream stream;
    private MutableClock clock;
    private ConversationTypingService service;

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
        mapper = mock(ConversationMapper.class);
        stream = mock(ConversationEventStream.class);
        clock = new MutableClock(1_735_516_800_000L);
        service = new ConversationTypingService(mapper, stream, clock);

        when(mapper.access(DIRECT_ROOM, "alice")).thenReturn(new Access(0, 10, "alice", true, false, "direct", false));
        when(mapper.access(DIRECT_ROOM, "bob")).thenReturn(new Access(0, 10, "alice", true, false, "direct", false));
        when(mapper.roomActiveParticipants(DIRECT_ROOM)).thenReturn(List.of("alice", "bob"));

        when(mapper.access(GROUP_ROOM, "alice")).thenReturn(new Access(0, 20, "alice", false, false, "group", false));
        when(mapper.access(GROUP_ROOM, "bob")).thenReturn(new Access(0, 20, "alice", false, false, "group", false));
        when(mapper.access(GROUP_ROOM, "carol")).thenReturn(new Access(0, 20, "alice", false, false, "group", false));
        when(mapper.roomActiveParticipants(GROUP_ROOM)).thenReturn(List.of("alice", "bob", "carol"));

        when(mapper.access(SELF_ROOM, "alice")).thenReturn(new Access(0, 5, "alice", true, false, "direct", true));

        when(mapper.memberName("alice")).thenReturn("娃哥");
        when(mapper.memberName("bob")).thenReturn("娃弟");
        when(mapper.memberName("carol")).thenReturn("小助手");
    }

    @Test
    void typingTrueStoresWith6000msTtlAndBroadcastsOnlyToOtherMembers() {
        TypingStatusResponse res = service.updateTyping("alice", DIRECT_ROOM, new TypingRequest(true));
        assertThat(res.roomId()).isEqualTo(DIRECT_ROOM);
        assertThat(res.typing()).isTrue();
        assertThat(res.expiresAt()).isEqualTo(1_735_516_806_000L);

        ArgumentCaptor<TypingEventPayload> payloadCaptor = ArgumentCaptor.forClass(TypingEventPayload.class);
        verify(stream, times(1)).publishTyping(eq("bob"), payloadCaptor.capture());
        verify(stream, never()).publishTyping(eq("alice"), any());

        TypingEventPayload event = payloadCaptor.getValue();
        assertThat(event.roomId()).isEqualTo(DIRECT_ROOM);
        assertThat(event.memberId()).isEqualTo("alice");
        assertThat(event.memberName()).isEqualTo("娃哥");
        assertThat(event.typing()).isTrue();
        assertThat(event.expiresAt()).isEqualTo(1_735_516_806_000L);

        // Bob sees Alice; Alice strictly excludes herself
        RoomTypingResponse bobView = service.getRoomTyping("bob", DIRECT_ROOM);
        assertThat(bobView.typers()).hasSize(1);
        assertThat(bobView.typers().get(0).memberId()).isEqualTo("alice");
        assertThat(bobView.typers().get(0).memberName()).isEqualTo("娃哥");

        RoomTypingResponse aliceView = service.getRoomTyping("alice", DIRECT_ROOM);
        assertThat(aliceView.typers()).isEmpty();
    }

    @Test
    void expiredEntriesAreLazilyCleanedOnReadAndSweptPeriodically() {
        service.updateTyping("alice", DIRECT_ROOM, new TypingRequest(true));
        assertThat(service.activeRoomCount()).isEqualTo(1);

        clock.advance(5_999L);
        assertThat(service.getRoomTyping("bob", DIRECT_ROOM).typers()).hasSize(1);

        clock.advance(1L); // exactly 6000ms -> expired
        assertThat(service.getRoomTyping("bob", DIRECT_ROOM).typers()).isEmpty();
        assertThat(service.activeRoomCount()).isEqualTo(0);

        // Also test scheduled sweep on idle room
        service.updateTyping("bob", GROUP_ROOM, new TypingRequest(true));
        assertThat(service.activeRoomCount()).isEqualTo(1);
        clock.advance(6_500L);
        service.sweepExpired();
        assertThat(service.activeRoomCount()).isEqualTo(0);
    }

    @Test
    void selfChatSilentlyReturnsFalseWithoutStorageOrBroadcast() {
        TypingStatusResponse res = service.updateTyping("alice", SELF_ROOM, new TypingRequest(true));
        assertThat(res.roomId()).isEqualTo(SELF_ROOM);
        assertThat(res.typing()).isFalse();
        assertThat(res.expiresAt()).isEqualTo(0L);
        assertThat(service.activeRoomCount()).isEqualTo(0);
        verifyNoInteractions(stream);

        RoomTypingResponse read = service.getRoomTyping("alice", SELF_ROOM);
        assertThat(read.roomId()).isEqualTo(SELF_ROOM);
        assertThat(read.typers()).isEmpty();
    }

    @Test
    void clearOnMessageSentBroadcastsFalseOnlyWhenPreviouslyUnexpired() {
        // Not currently typing -> no broadcast
        service.clearOnMessageSent(DIRECT_ROOM, "alice");
        verifyNoInteractions(stream);

        // Active typing -> message sent clears and broadcasts typing=false, expiresAt=0
        service.updateTyping("alice", GROUP_ROOM, new TypingRequest(true));
        service.clearOnMessageSent(GROUP_ROOM, "alice");
        assertThat(service.activeRoomCount()).isEqualTo(0);

        ArgumentCaptor<TypingEventPayload> captor = ArgumentCaptor.forClass(TypingEventPayload.class);
        verify(stream, times(2)).publishTyping(eq("bob"), captor.capture());
        verify(stream, times(2)).publishTyping(eq("carol"), any());
        verify(stream, never()).publishTyping(eq("alice"), any());
        TypingEventPayload stopEvent = captor.getAllValues().get(1);
        assertThat(stopEvent.typing()).isFalse();
        assertThat(stopEvent.expiresAt()).isEqualTo(0L);
        assertThat(stopEvent.memberId()).isEqualTo("alice");
        assertThat(stopEvent.memberName()).isEqualTo("娃哥");

        // Expired typing -> message sent cleans up silently without spurious false broadcast
        service.updateTyping("bob", DIRECT_ROOM, new TypingRequest(true));
        clock.advance(6_001L);
        service.clearOnMessageSent(DIRECT_ROOM, "bob");
        assertThat(service.activeRoomCount()).isEqualTo(0);
        verify(stream, times(1)).publishTyping(eq("alice"), any()); // only the initial typing=true
    }

    @Test
    void snapshotForMemberExcludesSelfAndOnlyReturnsRoomsWithActiveTypers() {
        assertThat(service.snapshotForMember("alice")).isEmpty();

        service.updateTyping("alice", DIRECT_ROOM, new TypingRequest(true));
        service.updateTyping("bob", GROUP_ROOM, new TypingRequest(true));
        clock.advance(100L);
        service.updateTyping("carol", GROUP_ROOM, new TypingRequest(true));

        // Alice sees Bob & Carol in GROUP_ROOM (in typing order), NOT herself in DIRECT_ROOM
        Map<String, List<ConversationTypingService.TyperDto>> aliceSnap = service.snapshotForMember("alice");
        assertThat(aliceSnap).containsOnlyKeys(GROUP_ROOM);
        assertThat(aliceSnap.get(GROUP_ROOM))
                .extracting(ConversationTypingService.TyperDto::memberId)
                .containsExactly("bob", "carol");

        // Bob sees Alice in DIRECT_ROOM and Carol in GROUP_ROOM
        Map<String, List<ConversationTypingService.TyperDto>> bobSnap = service.snapshotForMember("bob");
        assertThat(bobSnap).containsOnlyKeys(DIRECT_ROOM, GROUP_ROOM);
        assertThat(bobSnap.get(DIRECT_ROOM))
                .extracting(ConversationTypingService.TyperDto::memberId)
                .containsExactly("alice");
        assertThat(bobSnap.get(GROUP_ROOM))
                .extracting(ConversationTypingService.TyperDto::memberId)
                .containsExactly("carol");
    }

    @Test
    void validatesDtoAndMembershipAccess() {
        assertThatThrownBy(() -> service.updateTyping("alice", DIRECT_ROOM, null))
                .isInstanceOf(BadRequestException.class);
        assertThatThrownBy(() -> service.updateTyping("alice", DIRECT_ROOM, new TypingRequest(null)))
                .isInstanceOf(BadRequestException.class);
        assertThatThrownBy(() -> service.updateTyping("outsider", DIRECT_ROOM, new TypingRequest(true)))
                .isInstanceOf(NotFoundException.class);
        assertThatThrownBy(() -> service.getRoomTyping("outsider", DIRECT_ROOM))
                .isInstanceOf(NotFoundException.class);
        assertThatThrownBy(() -> service.getRoomTyping("alice", "missing-room"))
                .isInstanceOf(NotFoundException.class);
    }
}
