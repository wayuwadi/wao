package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.mapper.ConversationMapper;
import cn.wayuwa.wao.mapper.ConversationMapper.Access;
import java.time.Clock;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.concurrent.ConcurrentHashMap;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

/**
 * 聊天「正在输入中」纯内存实时状态服务（typing-v1）：0 数据库写入，TTL 固定 6000ms。
 *
 * <p>状态按 roomId 存放在 {@link ConcurrentHashMap}，读写时惰性清理过期条目并辅以轻量定时清理，
 * SSE 广播严格在锁外执行且仅投递给同会话其他成员（排除发送者本人）。
 */
@Service
public class ConversationTypingService {
    private static final Logger log = LoggerFactory.getLogger(ConversationTypingService.class);

    public static final long TYPING_TTL_MS = 6_000L;
    private static final int MAX_ROOM_ID_LENGTH = 128;

    public record TypingRequest(Boolean typing) {}

    public record TypingStatusResponse(String roomId, boolean typing, long expiresAt) {}

    public record TyperDto(String memberId, String memberName, long expiresAt) {}

    public record RoomTypingResponse(String roomId, List<TyperDto> typers) {}

    public record TypingEventPayload(
            String roomId,
            String memberId,
            String memberName,
            boolean typing,
            long expiresAt) {}

    private record TypingEntry(String memberId, String memberName, long firstTypedAt, long expiresAt) {}

    private static final class RoomTypingState {
        private List<String> members = List.of();
        private final Map<String, TypingEntry> entries = new LinkedHashMap<>();
    }

    private final ConversationMapper conversations;
    private final ConversationEventStream stream;
    private final Clock clock;
    private final ConcurrentHashMap<String, RoomTypingState> rooms = new ConcurrentHashMap<>();

    @Autowired
    public ConversationTypingService(ConversationMapper conversations, ConversationEventStream stream) {
        this(conversations, stream, Clock.systemUTC());
    }

    public ConversationTypingService(ConversationMapper conversations, ConversationEventStream stream, Clock clock) {
        this.conversations = conversations;
        this.stream = stream;
        this.clock = clock == null ? Clock.systemUTC() : clock;
    }

    public TypingStatusResponse updateTyping(String me, String roomId, TypingRequest request) {
        if (request == null || request.typing() == null) {
            throw new BadRequestException("typing 不能为空");
        }
        RoomAccess ctx = verifyRoomAccess(me, roomId);
        if (ctx.selfChat()) {
            return new TypingStatusResponse(roomId, false, 0L);
        }
        long now = clock.millis();
        String memberName = resolveMemberName(me);
        boolean active = Boolean.TRUE.equals(request.typing());
        if (active) {
            long expiresAt = now + TYPING_TTL_MS;
            rooms.compute(roomId, (id, existing) -> {
                RoomTypingState state = existing == null ? new RoomTypingState() : existing;
                expireEntries(state, now);
                state.members = ctx.members();
                TypingEntry prev = state.entries.get(me);
                long firstTypedAt = prev != null ? prev.firstTypedAt() : now;
                state.entries.put(me, new TypingEntry(me, memberName, firstTypedAt, expiresAt));
                return state;
            });
            broadcast(roomId, me, memberName, true, expiresAt, ctx.members());
            return new TypingStatusResponse(roomId, true, expiresAt);
        }

        rooms.computeIfPresent(roomId, (id, state) -> {
            expireEntries(state, now);
            state.members = ctx.members();
            state.entries.remove(me);
            return state.entries.isEmpty() ? null : state;
        });
        broadcast(roomId, me, memberName, false, 0L, ctx.members());
        return new TypingStatusResponse(roomId, false, 0L);
    }

    public RoomTypingResponse getRoomTyping(String me, String roomId) {
        RoomAccess ctx = verifyRoomAccess(me, roomId);
        if (ctx.selfChat()) {
            return new RoomTypingResponse(roomId, List.of());
        }
        long now = clock.millis();
        @SuppressWarnings("unchecked")
        List<TyperDto>[] out = new List[] { List.of() };
        rooms.computeIfPresent(roomId, (id, state) -> {
            expireEntries(state, now);
            state.members = ctx.members();
            out[0] = snapshotExcluding(state, me);
            return state.entries.isEmpty() ? null : state;
        });
        return new RoomTypingResponse(roomId, out[0]);
    }

    /**
     * 当成员在非自聊会话成功发出新消息后立即清除其输入状态；
     * 若此前存在未过期的 typing 记录，立即向同会话其他成员广播 {@code typing: false, expiresAt: 0}。
     */
    public void clearOnMessageSent(String roomId, String senderId) {
        if (roomId == null || roomId.isBlank() || senderId == null || senderId.isBlank()) return;
        long now = clock.millis();
        TypingEntry[] removedRef = new TypingEntry[1];
        @SuppressWarnings("unchecked")
        List<String>[] cachedMembers = new List[] { List.of() };
        rooms.computeIfPresent(roomId, (id, state) -> {
            expireEntries(state, now);
            TypingEntry removed = state.entries.remove(senderId);
            if (removed != null) {
                removedRef[0] = removed;
                cachedMembers[0] = state.members;
            }
            return state.entries.isEmpty() ? null : state;
        });
        TypingEntry removed = removedRef[0];
        if (removed == null) return;
        List<String> recipients = conversations.roomActiveParticipants(roomId);
        if (recipients == null || recipients.isEmpty()) {
            recipients = cachedMembers[0];
        }
        broadcast(roomId, senderId, removed.memberName(), false, 0L, recipients);
    }

    /** 清理指定会话全部内存输入态（如群聊解散时）。 */
    public void clearRoom(String roomId) {
        if (roomId == null || roomId.isBlank()) return;
        rooms.remove(roomId);
    }

    /**
     * 返回当前成员所在会话的活跃输入态映射（严格排除本人，仅含当前有非本人活跃输入者的会话）。
     * 无任何活跃输入时零数据库访问、直接返回空 Map。
     */
    public Map<String, List<TyperDto>> snapshotForMember(String me) {
        return snapshotForMember(me, null);
    }

    public Map<String, List<TyperDto>> snapshotForMember(String me, Set<String> allowedRoomIds) {
        if (me == null || me.isBlank() || rooms.isEmpty()) return Map.of();
        long now = clock.millis();
        Map<String, List<TyperDto>> result = new TreeMap<>();
        for (String roomId : List.copyOf(rooms.keySet())) {
            if (allowedRoomIds != null && !allowedRoomIds.contains(roomId)) continue;
            @SuppressWarnings("unchecked")
            List<TyperDto>[] typersRef = new List[] { List.of() };
            boolean[] candidate = { false };
            rooms.computeIfPresent(roomId, (id, state) -> {
                expireEntries(state, now);
                if (state.entries.isEmpty()) return null;
                if (allowedRoomIds != null || state.members.contains(me)) {
                    List<TyperDto> list = snapshotExcluding(state, me);
                    if (!list.isEmpty()) {
                        typersRef[0] = list;
                        candidate[0] = true;
                    }
                }
                return state;
            });
            if (!candidate[0]) continue;
            if (allowedRoomIds == null) {
                Access access = conversations.access(roomId, me);
                if (access == null || access.topic() || access.selfChat() || conversations.dissolved(roomId)) {
                    continue;
                }
            }
            result.put(roomId, typersRef[0]);
        }
        return result.isEmpty() ? Map.of() : result;
    }

    @Scheduled(fixedDelayString = "${wao.typing.sweep-interval-ms:15000}",
               initialDelayString = "${wao.typing.sweep-interval-ms:15000}")
    public void sweepExpired() {
        if (rooms.isEmpty()) return;
        long now = clock.millis();
        for (String roomId : List.copyOf(rooms.keySet())) {
            try {
                rooms.computeIfPresent(roomId, (id, state) -> {
                    expireEntries(state, now);
                    return state.entries.isEmpty() ? null : state;
                });
            } catch (RuntimeException ex) {
                log.debug("Typing sweep failed for room {}: {}", roomId, ex.getMessage());
            }
        }
    }

    /** 仅供测试观察：当前仍占用内存的会话数。 */
    int activeRoomCount() {
        return rooms.size();
    }

    private record RoomAccess(boolean selfChat, List<String> members) {}

    private RoomAccess verifyRoomAccess(String me, String roomId) {
        if (roomId == null || roomId.isBlank() || roomId.length() > MAX_ROOM_ID_LENGTH) {
            throw new NotFoundException("会话不存在或已退出");
        }
        Access access = conversations.access(roomId, me);
        if (access == null || access.topic() || conversations.dissolved(roomId)) {
            throw new NotFoundException("会话不存在或已退出");
        }
        if (access.selfChat()) {
            return new RoomAccess(true, List.of(me));
        }
        List<String> active = conversations.roomActiveParticipants(roomId);
        if (active == null || !active.contains(me)) {
            throw new NotFoundException("会话不存在或已退出");
        }
        return new RoomAccess(false, List.copyOf(active));
    }

    private String resolveMemberName(String memberId) {
        String name = conversations.memberName(memberId);
        return (name == null || name.isBlank()) ? memberId : name.strip();
    }

    private void broadcast(String roomId, String senderId, String memberName, boolean typing, long expiresAt,
            List<String> participants) {
        if (stream == null || participants == null || participants.isEmpty()) return;
        TypingEventPayload payload = new TypingEventPayload(roomId, senderId, memberName, typing, expiresAt);
        for (String recipient : participants) {
            if (recipient == null || recipient.isBlank() || senderId.equals(recipient)) continue;
            stream.publishTyping(recipient, payload);
        }
    }

    private static void expireEntries(RoomTypingState state, long now) {
        state.entries.values().removeIf(entry -> entry.expiresAt() <= now);
    }

    private static List<TyperDto> snapshotExcluding(RoomTypingState state, String excludeMemberId) {
        return state.entries.values().stream()
                .filter(entry -> !excludeMemberId.equals(entry.memberId()))
                .sorted(Comparator.comparingLong(TypingEntry::firstTypedAt)
                        .thenComparing(TypingEntry::memberId))
                .map(entry -> new TyperDto(entry.memberId(), entry.memberName(), entry.expiresAt()))
                .toList();
    }
}
