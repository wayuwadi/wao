package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ConflictException;
import cn.wayuwa.wao.common.ForbiddenException;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.common.ServiceUnavailableException;
import cn.wayuwa.wao.config.DirectMediaProperties;
import cn.wayuwa.wao.config.LiveKitMediaProperties;
import cn.wayuwa.wao.domain.MemberEntity;
import cn.wayuwa.wao.dto.DirectMediaInboxDto;
import cn.wayuwa.wao.dto.DirectMediaPresenceRequest;
import cn.wayuwa.wao.dto.DirectMediaSignalReceipt;
import cn.wayuwa.wao.dto.DirectMediaSignalRequest;
import cn.wayuwa.wao.dto.DirectMediaStateDto;
import cn.wayuwa.wao.dto.IceServerDto;
import cn.wayuwa.wao.dto.LiveKitTokenDto;
import cn.wayuwa.wao.mapper.ConversationMapper;
import cn.wayuwa.wao.mapper.MemberMapper;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

/**
 * 双人私聊伴随摄像头/共享屏幕的内存态信令服务：0 数据库新表，经 {@link ConversationEventStream} 的
 * {@code /api/conversations/events} SSE 通道下发 {@code direct-media} 事件（state / signal / takeover）。
 *
 * <p>房间状态按 roomId 存放在 {@link ConcurrentHashMap}，所有变更都在 {@code compute} 内原子完成，
 * SSE 推送在锁外进行；空房间立即移除，避免内存泄漏。
 *
 * <p>Mac 原生自定义协议（tauri:/wao:）与会缓冲响应体的代理收不到 SSE：发给对方的 signal / takeover
 * 同时写入接收方的内存信箱（带全局单调 {@code seq}，限量且 60 秒过期），客户端经
 * {@code GET /media/signals?after=} 补拉，并按 {@code seq} 与 SSE 去重。
 */
@Service
public class DirectMediaSignalingService {
    private static final Logger log = LoggerFactory.getLogger(DirectMediaSignalingService.class);

    static final int MAX_ID_LENGTH = 128;
    static final int MAX_PAYLOAD_BYTES = 64 * 1024;
    static final Set<String> SIGNAL_KINDS = Set.of("offer", "answer", "ice", "reaction", "bye");
    /** 👍 ❤️（含无变体选择符的 ❤） 😂 🎉 */
    static final Set<String> REACTION_EMOJIS = Set.of(
            "\uD83D\uDC4D", "\u2764\uFE0F", "\u2764", "\uD83D\uDE02", "\uD83C\uDF89");

    public static final String EVENT_NAME = "direct-media";
    /** 信箱保留时长：足够覆盖一次完整协商与 ICE trickle，又不会把陈旧 offer 重放给新会话。 */
    static final long INBOX_TTL_MS = 60_000L;
    /** 单成员信箱上限，防止异常客户端刷爆内存。 */
    static final int INBOX_CAPACITY = 200;

    private final ConversationMapper conversations;
    private final ConversationEventStream stream;
    private final DirectMediaProperties properties;
    private final LiveKitMediaProperties liveKitProperties;
    private final MemberMapper memberMapper;
    private final ConversationService conversationService;
    private final ObjectMapper json;
    private final Clock clock;
    private final ConcurrentHashMap<String, RoomState> rooms = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, ArrayDeque<InboxItem>> inboxes = new ConcurrentHashMap<>();
    private final AtomicLong signalSeq = new AtomicLong();

    static final String CALL_META_KIND = "direct_call";
    static final int CALL_META_VERSION = 1;
    static final long CANCELED_THRESHOLD_SEC = 5L;

    @Autowired
    public DirectMediaSignalingService(ConversationMapper conversations, ConversationEventStream stream,
            DirectMediaProperties properties, LiveKitMediaProperties liveKitProperties,
            MemberMapper memberMapper, ConversationService conversationService, ObjectMapper json) {
        this(conversations, stream, properties, liveKitProperties, memberMapper, conversationService, json,
                Clock.systemUTC());
    }

    public DirectMediaSignalingService(ConversationMapper conversations, ConversationEventStream stream,
            DirectMediaProperties properties, LiveKitMediaProperties liveKitProperties,
            MemberMapper memberMapper, ObjectMapper json) {
        this(conversations, stream, properties, liveKitProperties, memberMapper, null, json, Clock.systemUTC());
    }

    public DirectMediaSignalingService(ConversationMapper conversations, ConversationEventStream stream,
            DirectMediaProperties properties, ObjectMapper json) {
        this(conversations, stream, properties, LiveKitMediaProperties.defaults(), null, null, json, Clock.systemUTC());
    }

    public DirectMediaSignalingService(ConversationMapper conversations, ConversationEventStream stream,
            DirectMediaProperties properties, ObjectMapper json, Clock clock) {
        this(conversations, stream, properties, LiveKitMediaProperties.defaults(), null, null, json, clock);
    }

    public DirectMediaSignalingService(ConversationMapper conversations, ConversationEventStream stream,
            DirectMediaProperties properties, ConversationService conversationService, ObjectMapper json, Clock clock) {
        this(conversations, stream, properties, LiveKitMediaProperties.defaults(), null, conversationService, json,
                clock);
    }

    public DirectMediaSignalingService(ConversationMapper conversations, ConversationEventStream stream,
            DirectMediaProperties properties, LiveKitMediaProperties liveKitProperties,
            MemberMapper memberMapper, ObjectMapper json, Clock clock) {
        this(conversations, stream, properties, liveKitProperties, memberMapper, null, json, clock);
    }

    public DirectMediaSignalingService(ConversationMapper conversations, ConversationEventStream stream,
            DirectMediaProperties properties, LiveKitMediaProperties liveKitProperties,
            MemberMapper memberMapper, ConversationService conversationService, ObjectMapper json, Clock clock) {
        this.conversations = conversations;
        this.stream = stream;
        this.properties = properties == null ? DirectMediaProperties.defaults() : properties;
        this.liveKitProperties = liveKitProperties == null ? LiveKitMediaProperties.defaults() : liveKitProperties;
        this.memberMapper = memberMapper;
        this.conversationService = conversationService;
        this.json = json;
        this.clock = clock == null ? Clock.systemUTC() : clock;
    }

    /** 当前生效的媒体传输模式：{@code "livekit"} 或 {@code "p2p"}。 */
    public String transportMode() {
        return liveKitProperties.transportMode();
    }

    // --------------------------------------------------------- livekit token

    /**
     * 为当前双人私聊签发短期 LiveKit SFU AccessToken（HS256 JWT）。
     * 严格校验登录态与会话成员资格（非成员返回 403，防 IDOR）；未启用或配置不全时返回 503 清晰语义码。
     */
    public LiveKitTokenDto issueLiveKitToken(String me, String conversationId) {
        verifyForLiveKitToken(me, conversationId);
        if (!liveKitProperties.enabled()) {
            throw new ServiceUnavailableException("livekit_disabled", "LiveKit 媒体服务未启用，当前使用 P2P 模式");
        }
        if (!liveKitProperties.isConfigured()) {
            log.warn("LiveKit media is enabled but configuration is incomplete; falling back to p2p ({})",
                    liveKitProperties);
            throw new ServiceUnavailableException("livekit_not_configured", "LiveKit 媒体服务配置不完整，已回退 P2P 模式");
        }
        String displayName = resolveDisplayName(me);
        return LiveKitTokenService.issueToken(liveKitProperties, json, clock, conversationId, me, displayName);
    }

    // ---------------------------------------------------------------- state

    public DirectMediaStateDto state(String me, String roomId) {
        RoomContext ctx = verify(me, roomId);
        long now = clock.millis();
        Mutation m = new Mutation();
        rooms.computeIfPresent(roomId, (id, room) -> {
            room.members = ctx.members();
            m.changed = expire(room, now);
            maybeFinalizeExpiredCall(room, now, m);
            captureRoomSnapshot(room, m);
            return room.entries.isEmpty() ? null : room;
        });
        persistCallMutations(roomId, m);
        if (m.changed) broadcastState(roomId, m.members, m.participants, m.callId, m.startedAt);
        return new DirectMediaStateDto(roomId, m.participants, iceServersFor(me), signalCursor(me), transportMode(),
                m.callId, m.startedAt);
    }

    // ---------------------------------------------------------------- inbox

    /**
     * 补拉发给当前成员、属于该私聊且 {@code seq > after} 的信令；{@code after} 缺省时只返回当前游标。
     * 读取不删除（同一成员的多个窗口各自补拉），条目按 TTL 与容量自然淘汰。
     */
    public DirectMediaInboxDto inbox(String me, String roomId, Long after) {
        DirectMediaStateDto state = state(me, roomId);
        long now = clock.millis();
        List<Map<String, Object>> events = new ArrayList<>();
        long[] cursor = {0L};
        inboxes.compute(me, (key, box) -> {
            cursor[0] = signalSeq.get();
            if (box == null) return null;
            prune(box, now);
            if (after != null) {
                for (InboxItem item : box) {
                    if (item.seq() > after && item.roomId().equals(roomId)) events.add(item.envelope());
                }
            }
            return box.isEmpty() ? null : box;
        });
        return new DirectMediaInboxDto(roomId, cursor[0], events, state);
    }

    // ------------------------------------------------------------- presence

    public DirectMediaStateDto presence(String me, String roomId, DirectMediaPresenceRequest request) {
        RoomContext ctx = verify(me, roomId);
        if (request == null) throw new BadRequestException("请求体不能为空");
        String sessionId = requireId(request.sessionId(), "sessionId");
        boolean offline = !(request.cameraOn() || request.screenOn() || request.audioOn() || request.watching());
        boolean force = Boolean.TRUE.equals(request.forceTakeoverScreen());
        long now = clock.millis();
        Mutation m = new Mutation();

        rooms.compute(roomId, (id, existing) -> {
            RoomState room = existing == null ? new RoomState() : existing;
            room.members = ctx.members();
            m.changed = expire(room, now);
            maybeFinalizeExpiredCall(room, now, m);
            Entry mine = room.entries.get(me);
            Entry theirs = room.entries.get(ctx.peer());
            if (offline) {
                // 旧会话的下线不得误踢同成员已接管的新会话。
                if (mine != null && mine.sessionId().equals(sessionId)) {
                    room.entries.remove(me);
                    m.changed = true;
                }
            } else if (request.screenOn() && theirs != null && theirs.screenOn() && !force) {
                m.screenBusy = true;
            } else {
                if (request.screenOn() && theirs != null && theirs.screenOn()) {
                    Entry cut = theirs.withScreenOff(now);
                    if (cut.idle()) room.entries.remove(ctx.peer());
                    else room.entries.put(ctx.peer(), cut);
                }
                if (mine != null && !mine.sessionId().equals(sessionId)) m.replacedSessionId = mine.sessionId();
                room.entries.put(me, new Entry(me, sessionId, request.cameraOn(), request.screenOn(),
                        request.audioOn(), request.watching(), now));
                m.changed = true;
            }
            reconcileCallState(room, me, now, m);
            captureRoomSnapshot(room, m);
            return room.entries.isEmpty() ? null : room;
        });

        persistCallMutations(roomId, m);
        if (m.replacedSessionId != null) {
            Map<String, Object> data = new LinkedHashMap<>();
            data.put("memberId", me);
            data.put("oldSessionId", m.replacedSessionId);
            data.put("newSessionId", sessionId);
            data.put("reason", "another_device_active");
            stream.publishDirectMedia(me, enqueue(me, roomId, "takeover", data));
        }
        // 游标必须在广播之前读取：对方收到本次状态后才会发起协商，其信令 seq 必然大于该游标。
        long cursor = signalCursor(me);
        if (m.changed) broadcastState(roomId, m.members, m.participants, m.callId, m.startedAt);
        if (m.screenBusy) {
            throw new ConflictException("direct_media_screen_busy", "对方正在共享屏幕，可确认接管共享");
        }
        return new DirectMediaStateDto(roomId, m.participants, iceServersFor(me), cursor, transportMode(),
                m.callId, m.startedAt);
    }

    // --------------------------------------------------------------- signal

    public DirectMediaSignalReceipt signal(String me, String roomId, DirectMediaSignalRequest request) {
        RoomContext ctx = verify(me, roomId);
        if (request == null) throw new BadRequestException("请求体不能为空");
        String fromSessionId = requireId(request.fromSessionId(), "fromSessionId");
        String toMemberId = request.toMemberId();
        if (toMemberId == null || toMemberId.isBlank()) throw new BadRequestException("toMemberId 不能为空");
        if (toMemberId.equals(me)) throw new BadRequestException("不能向自己发送信令");
        if (!toMemberId.equals(ctx.peer())) throw new ForbiddenException("只能向同一私聊中的对方发送信令");
        String toSessionId = null;
        if (request.toSessionId() != null && !request.toSessionId().isBlank()) {
            toSessionId = requireId(request.toSessionId(), "toSessionId");
        }
        String kind = request.kind();
        if (kind == null || !SIGNAL_KINDS.contains(kind)) {
            throw new BadRequestException("kind 仅支持 offer、answer、ice、reaction、bye");
        }
        JsonNode payload = request.payload();
        if (payload == null || !payload.isObject()) throw new BadRequestException("payload 必须是 JSON 对象");
        byte[] encoded;
        try {
            encoded = json.writeValueAsBytes(payload);
        } catch (Exception ex) {
            throw new BadRequestException("payload 不是合法 JSON 对象");
        }
        if (encoded.length > MAX_PAYLOAD_BYTES) throw new BadRequestException("payload 不能超过 64KB");
        if ("reaction".equals(kind)) {
            JsonNode emoji = payload.get("emoji");
            if (emoji != null && !emoji.isNull() && !(emoji.isTextual() && REACTION_EMOJIS.contains(emoji.asText()))) {
                throw new BadRequestException("reaction 仅支持 \uD83D\uDC4D \u2764\uFE0F \uD83D\uDE02 \uD83C\uDF89");
            }
        }

        long sentAt = clock.millis();
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("fromMemberId", me);
        data.put("fromSessionId", fromSessionId);
        data.put("toMemberId", toMemberId);
        if (toSessionId != null) data.put("toSessionId", toSessionId);
        data.put("kind", kind);
        data.put("payload", payload);
        data.put("sentAt", sentAt);
        stream.publishDirectMedia(toMemberId, enqueue(toMemberId, roomId, "signal", data));
        return new DirectMediaSignalReceipt(true, sentAt);
    }

    // ---------------------------------------------------------------- sweep

    /** 定时清理超过心跳 TTL 的参与者并通知双方，房间空后释放内存。 */
    @Scheduled(fixedDelayString = "${wao.webrtc.sweep-interval-ms:5000}", initialDelayString = "${wao.webrtc.sweep-interval-ms:5000}")
    public void sweepExpired() {
        long now = clock.millis();
        for (String roomId : List.copyOf(rooms.keySet())) {
            try {
                Mutation m = new Mutation();
                rooms.computeIfPresent(roomId, (id, room) -> {
                    m.changed = expire(room, now);
                    maybeFinalizeExpiredCall(room, now, m);
                    captureRoomSnapshot(room, m);
                    return room.entries.isEmpty() ? null : room;
                });
                persistCallMutations(roomId, m);
                if (m.changed) broadcastState(roomId, m.members, m.participants, m.callId, m.startedAt);
            } catch (RuntimeException ex) {
                log.warn("Direct media sweep failed for room {}: {}", roomId, ex.getMessage());
            }
        }
        for (String member : List.copyOf(inboxes.keySet())) {
            inboxes.computeIfPresent(member, (key, box) -> {
                prune(box, now);
                return box.isEmpty() ? null : box;
            });
        }
    }

    /** 仅供测试观察：当前仍占用内存的房间数。 */
    int roomCount() {
        return rooms.size();
    }

    /** 仅供测试观察：当前仍占用内存的信箱数。 */
    int inboxCount() {
        return inboxes.size();
    }

    // ------------------------------------------------------------- internals

    private record RoomContext(String peer, List<String> members) {}

    private record Entry(String memberId, String sessionId, boolean cameraOn, boolean screenOn, boolean audioOn,
            boolean watching, long updatedAt) {
        boolean idle() {
            return !(cameraOn || screenOn || audioOn || watching);
        }

        Entry withScreenOff(long now) {
            return new Entry(memberId, sessionId, cameraOn, false, audioOn, watching, now);
        }
    }

    private record InboxItem(long seq, String roomId, long createdAt, Map<String, Object> envelope) {}

    /** 写入接收方信箱并返回带 {@code seq} 的信封；seq 在接收方锁内分配，保证信箱内严格递增。 */
    private Map<String, Object> enqueue(String member, String roomId, String event, Map<String, Object> data) {
        long now = clock.millis();
        AtomicReference<Map<String, Object>> out = new AtomicReference<>();
        inboxes.compute(member, (key, existing) -> {
            ArrayDeque<InboxItem> box = existing == null ? new ArrayDeque<>() : existing;
            prune(box, now);
            long seq = signalSeq.incrementAndGet();
            data.put("seq", seq);
            Map<String, Object> body = envelope(roomId, event, data);
            box.addLast(new InboxItem(seq, roomId, now, body));
            while (box.size() > INBOX_CAPACITY) box.removeFirst();
            out.set(body);
            return box;
        });
        return out.get();
    }

    private long signalCursor(String member) {
        long[] cursor = {0L};
        inboxes.compute(member, (key, box) -> {
            cursor[0] = signalSeq.get();
            return box;
        });
        return cursor[0];
    }

    private static void prune(ArrayDeque<InboxItem> box, long now) {
        while (!box.isEmpty() && now - box.peekFirst().createdAt() > INBOX_TTL_MS) box.removeFirst();
    }

    private static final class CallSession {
        private final String callId;
        private final String initiatorId;
        private final long startedAt;
        private String mode;
        private boolean peerJoined;
        private long stateVersion;
        private final Object persistLock = new Object();
        private Long messageSeq;
        private long persistedVersion;
        private boolean finalized;

        CallSession(String callId, String initiatorId, long startedAt, String mode, boolean peerJoined) {
            this.callId = callId;
            this.initiatorId = initiatorId;
            this.startedAt = startedAt;
            this.mode = mode;
            this.peerJoined = peerJoined;
            this.stateVersion = 1L;
        }
    }

    private record CallSnapshot(
            CallSession session,
            long version,
            String mode,
            String status,
            long startedAt,
            Long endedAt,
            long durationSec,
            boolean peerJoined,
            String initiatorId) {}

    private static final class RoomState {
        private List<String> members = List.of();
        private final Map<String, Entry> entries = new LinkedHashMap<>();
        private CallSession activeCall;
    }

    /** 单次 compute 的结果载体，在锁外用于广播、持久化通话消息与响应。 */
    private static final class Mutation {
        private boolean changed;
        private boolean screenBusy;
        private String replacedSessionId;
        private List<String> members = List.of();
        private List<DirectMediaStateDto.Participant> participants = List.of();
        private String callId;
        private Long startedAt;
        private CallSnapshot endedCall;
        private CallSnapshot upsertCall;
    }

    private static void captureRoomSnapshot(RoomState room, Mutation m) {
        m.members = room.members;
        m.participants = snapshot(room);
        if (room.activeCall != null) {
            m.callId = room.activeCall.callId;
            m.startedAt = room.activeCall.startedAt;
        } else {
            m.callId = null;
            m.startedAt = null;
        }
    }

    private static int modeRank(String mode) {
        if ("screen".equals(mode)) return 3;
        if ("video".equals(mode)) return 2;
        if ("audio".equals(mode)) return 1;
        return 0;
    }

    private static String highestMode(RoomState room) {
        String best = null;
        int bestRank = 0;
        for (Entry entry : room.entries.values()) {
            String candidate = entry.screenOn() ? "screen"
                    : entry.cameraOn() ? "video"
                    : entry.audioOn() ? "audio"
                    : null;
            int rank = modeRank(candidate);
            if (rank > bestRank) {
                best = candidate;
                bestRank = rank;
            }
        }
        return best;
    }

    private static String resolveInitiator(RoomState room, String actor) {
        Entry actorEntry = room.entries.get(actor);
        if (actorEntry != null && (actorEntry.screenOn() || actorEntry.cameraOn() || actorEntry.audioOn())) {
            return actor;
        }
        for (Entry entry : room.entries.values()) {
            if (entry.screenOn() || entry.cameraOn() || entry.audioOn()) {
                return entry.memberId();
            }
        }
        return actor;
    }

    private static boolean hasOtherMember(RoomState room, String initiatorId) {
        for (String memberId : room.entries.keySet()) {
            if (!memberId.equals(initiatorId)) return true;
        }
        return false;
    }

    private static CallSnapshot activeSnapshot(CallSession call) {
        return new CallSnapshot(call, call.stateVersion, call.mode, "active", call.startedAt, null, 0L,
                call.peerJoined, call.initiatorId);
    }

    private static CallSnapshot finalizeCall(RoomState room, long now) {
        CallSession call = room.activeCall;
        if (call == null) return null;
        room.activeCall = null;
        long endedAt = Math.max(now, call.startedAt);
        long durationSec = Math.max(0L, (endedAt - call.startedAt) / 1000L);
        String status = (!call.peerJoined && durationSec < CANCELED_THRESHOLD_SEC) ? "canceled" : "ended";
        call.stateVersion++;
        return new CallSnapshot(call, call.stateVersion, call.mode, status, call.startedAt, endedAt, durationSec,
                call.peerJoined, call.initiatorId);
    }

    private static void maybeFinalizeExpiredCall(RoomState room, long now, Mutation m) {
        if (room.activeCall != null && room.entries.isEmpty()) {
            m.endedCall = finalizeCall(room, now);
        }
    }

    private static void reconcileCallState(RoomState room, String actor, long now, Mutation m) {
        if (room.entries.isEmpty()) {
            if (room.activeCall != null) {
                m.endedCall = finalizeCall(room, now);
            }
            return;
        }
        if (room.activeCall == null) {
            String initialMode = highestMode(room);
            if (initialMode == null) return;
            String initiator = resolveInitiator(room, actor);
            boolean peerJoined = hasOtherMember(room, initiator);
            CallSession call = new CallSession(UUID.randomUUID().toString(), initiator, now, initialMode, peerJoined);
            room.activeCall = call;
            m.upsertCall = activeSnapshot(call);
            return;
        }
        CallSession call = room.activeCall;
        boolean dirty = false;
        String observed = highestMode(room);
        // 优先级 screen > video > audio；兼容 PR #397：关摄像头切回纯语音或仍有成员在线时绝不降级。
        if (observed != null && modeRank(observed) > modeRank(call.mode)) {
            call.mode = observed;
            dirty = true;
        }
        if (!call.peerJoined && hasOtherMember(room, call.initiatorId)) {
            call.peerJoined = true;
            dirty = true;
        }
        if (dirty) {
            call.stateVersion++;
            m.upsertCall = activeSnapshot(call);
        }
    }

    private void persistCallMutations(String roomId, Mutation m) {
        if (m.endedCall != null) persistCallSnapshot(roomId, m.endedCall);
        if (m.upsertCall != null) persistCallSnapshot(roomId, m.upsertCall);
    }

    private void persistCallSnapshot(String roomId, CallSnapshot snap) {
        if (conversationService == null || snap == null) return;
        CallSession session = snap.session();
        synchronized (session.persistLock) {
            if (session.finalized || snap.version() <= session.persistedVersion) return;
            boolean terminal = !"active".equals(snap.status());
            String body = formatCallBody(snap);
            String metaJson = encodeCallMeta(snap);
            try {
                if (session.messageSeq == null) {
                    session.messageSeq = conversationService.createDirectCallMessage(
                            snap.initiatorId(), roomId, session.callId, body, metaJson);
                } else {
                    conversationService.updateDirectCallMessage(
                            snap.initiatorId(), roomId, session.messageSeq, body, metaJson);
                }
                session.persistedVersion = snap.version();
                if (terminal) session.finalized = true;
            } catch (RuntimeException ex) {
                log.warn("Failed to persist direct_call message for room {} call {}: {}",
                        roomId, session.callId, ex.getMessage());
            }
        }
    }

    static String formatDuration(long durationSec) {
        long safe = Math.max(0L, durationSec);
        long minutes = safe / 60L;
        long seconds = safe % 60L;
        return String.format("%02d:%02d", minutes, seconds);
    }

    static String formatCallBody(CallSnapshot snap) {
        if ("active".equals(snap.status())) {
            if ("screen".equals(snap.mode())) return "共享屏幕中";
            if ("video".equals(snap.mode())) return "视频通话中";
            return "语音通话中";
        }
        if ("canceled".equals(snap.status())) {
            return "已取消";
        }
        String mmss = formatDuration(snap.durationSec());
        if ("screen".equals(snap.mode())) return "共享屏幕 " + mmss;
        if (snap.peerJoined()) return "通话时长 " + mmss;
        if ("video".equals(snap.mode())) return "伴随视频 " + mmss;
        return "伴随语音 " + mmss;
    }

    private String encodeCallMeta(CallSnapshot snap) {
        Map<String, Object> meta = new LinkedHashMap<>();
        meta.put("kind", CALL_META_KIND);
        meta.put("version", CALL_META_VERSION);
        meta.put("callId", snap.session().callId);
        meta.put("mode", snap.mode());
        meta.put("status", snap.status());
        meta.put("startedAt", snap.startedAt());
        meta.put("endedAt", snap.endedAt());
        meta.put("durationSec", snap.durationSec());
        meta.put("peerJoined", snap.peerJoined());
        meta.put("initiatorId", snap.initiatorId());
        try {
            return json.writeValueAsString(meta);
        } catch (Exception ex) {
            throw new IllegalStateException("无法序列化 direct_call 元数据", ex);
        }
    }

    private boolean expire(RoomState room, long now) {
        long ttl = properties.presenceTtlMs();
        return room.entries.values().removeIf(entry -> now - entry.updatedAt() > ttl);
    }

    private static List<DirectMediaStateDto.Participant> snapshot(RoomState room) {
        return room.entries.values().stream()
                .sorted(Comparator.comparing(Entry::memberId))
                .map(e -> new DirectMediaStateDto.Participant(e.memberId(), e.sessionId(), e.cameraOn(), e.screenOn(),
                        e.audioOn(), e.watching(), e.updatedAt()))
                .toList();
    }

    private void broadcastState(String roomId, List<String> members, List<DirectMediaStateDto.Participant> participants,
            String callId, Long startedAt) {
        String mode = transportMode();
        for (String member : members) {
            DirectMediaStateDto state = new DirectMediaStateDto(roomId, participants, iceServersFor(member),
                    signalCursor(member), mode, callId, startedAt);
            stream.publishDirectMedia(member, envelope(roomId, "state", state));
        }
    }

    private static Map<String, Object> envelope(String roomId, String event, Object data) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("roomId", roomId);
        body.put("event", event);
        body.put("data", data);
        return body;
    }

    /** 校验未解散的双人私聊且当前成员属于该房；对非成员与不存在的房间统一返回 404，避免泄露房间信息。 */
    private RoomContext verify(String me, String roomId) {
        if (me == null || me.isBlank()) throw new ForbiddenException("请先登录");
        if (roomId == null || roomId.isBlank() || roomId.length() > MAX_ID_LENGTH) {
            throw new NotFoundException("会话不存在或无权访问");
        }
        List<String> active = conversations.roomActiveParticipants(roomId);
        if (active == null || !active.contains(me)) throw new NotFoundException("会话不存在或无权访问");
        ConversationMapper.Access access = conversations.access(roomId, me);
        if (access == null) throw new NotFoundException("会话不存在或无权访问");
        List<String> members = active.stream().distinct().sorted().toList();
        if (access.selfChat()) {
            throw new BadRequestException("自我对话不支持伴随摄像头与共享屏幕");
        }
        if (access.topic()) throw new BadRequestException("话题房不支持伴随摄像头与共享屏幕");
        if (!access.direct()) throw new BadRequestException("仅双人私聊支持伴随摄像头与共享屏幕，群聊暂不支持");
        if (members.size() != 2) throw new BadRequestException("该私聊成员异常，暂时无法使用伴随摄像头与共享屏幕");
        String peer = members.get(0).equals(me) ? members.get(1) : members.get(0);
        return new RoomContext(peer, members);
    }

    /** 校验 LiveKit 令牌签发权限：非成员或无效会话统一返回 403，严格防 IDOR。 */
    private RoomContext verifyForLiveKitToken(String me, String conversationId) {
        if (me == null || me.isBlank()) throw new ForbiddenException("livekit_forbidden", "请先登录");
        if (conversationId == null || conversationId.isBlank() || conversationId.length() > MAX_ID_LENGTH) {
            throw new ForbiddenException("livekit_forbidden", "无权访问该会话的媒体房间");
        }
        List<String> active = conversations.roomActiveParticipants(conversationId);
        if (active == null || !active.contains(me)) {
            throw new ForbiddenException("livekit_forbidden", "无权访问该会话的媒体房间");
        }
        ConversationMapper.Access access = conversations.access(conversationId, me);
        if (access == null) {
            throw new ForbiddenException("livekit_forbidden", "无权访问该会话的媒体房间");
        }
        List<String> members = active.stream().distinct().sorted().toList();
        if (access.selfChat()) {
            throw new BadRequestException("自我对话不支持伴随摄像头与共享屏幕");
        }
        if (access.topic()) throw new BadRequestException("话题房不支持伴随摄像头与共享屏幕");
        if (!access.direct()) throw new BadRequestException("仅双人私聊支持伴随摄像头与共享屏幕，群聊暂不支持");
        if (members.size() != 2) throw new BadRequestException("该私聊成员异常，暂时无法使用伴随摄像头与共享屏幕");
        String peer = members.get(0).equals(me) ? members.get(1) : members.get(0);
        return new RoomContext(peer, members);
    }

    private String resolveDisplayName(String memberId) {
        if (memberMapper == null) return memberId;
        try {
            MemberEntity entity = memberMapper.selectById(memberId);
            if (entity != null && entity.getName() != null && !entity.getName().isBlank()) {
                return entity.getName().trim();
            }
        } catch (RuntimeException ex) {
            log.debug("Failed to resolve member display name for {}: {}", memberId, ex.getMessage());
        }
        return memberId;
    }

    private static String requireId(String value, String field) {
        if (value == null || value.isBlank()) throw new BadRequestException(field + " 不能为空");
        if (value.length() > MAX_ID_LENGTH) throw new BadRequestException(field + " 过长");
        for (int i = 0; i < value.length(); i++) {
            if (Character.isISOControl(value.charAt(i))) throw new BadRequestException(field + " 含非法字符");
        }
        return value;
    }

    List<IceServerDto> iceServersFor(String memberId) {
        List<IceServerDto> servers = new ArrayList<>();
        properties.stunUrls().forEach(url -> servers.add(IceServerDto.stun(url)));
        if (properties.turnUrls().isEmpty()) return servers;
        String username;
        String credential;
        if (properties.turnSharedSecret() != null) {
            long expiry = clock.millis() / 1000 + properties.turnTtlSeconds();
            username = expiry + ":wao-" + memberId;
            credential = hmacSha1Base64(properties.turnSharedSecret(), username);
        } else {
            username = properties.turnUsername();
            credential = properties.turnCredential();
        }
        if (username == null || credential == null) {
            log.warn("wao.webrtc.turn-urls 已配置但缺少 TURN 凭据，已忽略 TURN 条目");
            return servers;
        }
        properties.turnUrls().forEach(url -> servers.add(IceServerDto.turn(url, username, credential)));
        return servers;
    }

    static String hmacSha1Base64(String secret, String message) {
        try {
            Mac mac = Mac.getInstance("HmacSHA1");
            mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA1"));
            return Base64.getEncoder().encodeToString(mac.doFinal(message.getBytes(StandardCharsets.UTF_8)));
        } catch (java.security.GeneralSecurityException ex) {
            throw new IllegalStateException("无法生成 TURN 临时凭据", ex);
        }
    }
}