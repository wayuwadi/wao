package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ConflictException;
import cn.wayuwa.wao.common.VaultCryptoService;
import cn.wayuwa.wao.common.ForbiddenException;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.dto.MemberDto;
import cn.wayuwa.wao.mapper.ConversationMapper;
import cn.wayuwa.wao.mapper.CallMapper;
import cn.wayuwa.wao.mapper.ConversationMapper.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Instant;
import java.time.ZoneId;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicLong;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

@Service
@Transactional(isolation = Isolation.READ_COMMITTED)
public class ConversationService {
    private static final Pattern CLIENT_VERSION = Pattern.compile("^[0-9A-Za-z.+-]{1,64}$");
    private static final Pattern NONCE_PATTERN = Pattern.compile("[a-zA-Z0-9_-]{8,64}");
    private static final Pattern PROFILE_COLOR_PATTERN = Pattern.compile("#[0-9a-fA-F]{6}");
    private static final Pattern CUSTOM_REACTION_PATTERN = Pattern.compile("fs\\|[a-zA-Z0-9_-]{1,64}\\|[^\\p{Cntrl}|]{1,48}");
    public static final ZoneId BUSINESS_ZONE = ZoneId.of("Asia/Shanghai");

    public enum DirectPresenceState {
        READY,
        OFFLINE,
        IDLE
    }

    private static Long validTimestamp(Long value) {
        return value != null && value > 0L ? value : null;
    }

    public static long shanghaiDayStartMillis(long nowMillis) {
        return Instant.ofEpochMilli(nowMillis)
                .atZone(BUSINESS_ZONE)
                .toLocalDate()
                .atStartOfDay(BUSINESS_ZONE)
                .toInstant()
                .toEpochMilli();
    }

    public static String shanghaiDayKey(long nowMillis) {
        return Instant.ofEpochMilli(nowMillis)
                .atZone(BUSINESS_ZONE)
                .toLocalDate()
                .toString();
    }

    /**
     * 按 Asia/Shanghai 自然日零点计算私聊成员当前就位/下线互斥状态：
     * - OFFLINE: 存在有效下线记录且 lastOfflineAt >= lastReadyAt（或无就位记录）；
     * - READY: 今日存在有效就位记录且 lastReadyAt > lastOfflineAt（或无下线记录）；
     * - IDLE: 首次无历史记录，或隔夜旧就位已过零点自动重置。
     */
    public static DirectPresenceState resolveDirectPresenceState(
            Long lastReadyAt, Long lastOfflineAt, long nowMillis) {
        Long readyAt = validTimestamp(lastReadyAt);
        Long offlineAt = validTimestamp(lastOfflineAt);
        if (offlineAt != null && (readyAt == null || offlineAt >= readyAt)) {
            return DirectPresenceState.OFFLINE;
        }
        if (readyAt != null && readyAt >= shanghaiDayStartMillis(nowMillis)) {
            return DirectPresenceState.READY;
        }
        return DirectPresenceState.IDLE;
    }

    private final ConversationMapper db;
    private final ApplicationEventPublisher events;
    private final CallMapper calls;
    private final VaultCryptoService crypto;
    private final DesktopReleaseVersionService releaseVersions;
    private final Map<String, String> seenClients = new ConcurrentHashMap<>();
    private final AtomicLong inboxMutationSeq = new AtomicLong();
    private final Map<String, AtomicLong> roomMutationSeq = new ConcurrentHashMap<>();
    @Autowired(required = false)
    private ImagePreviewCache previewCache;
    @Autowired(required = false)
    private ConversationConversionService conversions;
    @Autowired(required = false)
    private org.springframework.beans.factory.ObjectProvider<ChatAskAiService> chatAskAi;
    @Autowired(required = false)
    private GroupOrcaTwinService groupOrcaTwins;
    @Autowired(required = false)
    private ConversationTypingService typingService;
    @Autowired(required = false)
    private InternalNotificationService internalNotifications;
    @Autowired(required = false)
    private com.fasterxml.jackson.databind.ObjectMapper objectMapper;
    private static final com.fasterxml.jackson.databind.ObjectMapper FALLBACK_JSON =
            new com.fasterxml.jackson.databind.ObjectMapper();

    private com.fasterxml.jackson.databind.ObjectMapper json() {
        return objectMapper != null ? objectMapper : FALLBACK_JSON;
    }

    void setTypingService(ConversationTypingService typingService) {
        this.typingService = typingService;
    }

    private void clearTypingAfterCommit(String room, String senderId, boolean selfChat) {
        if (selfChat || typingService == null || room == null || senderId == null) return;
        ConversationTypingService target = typingService;
        if (org.springframework.transaction.support.TransactionSynchronizationManager.isSynchronizationActive()) {
            org.springframework.transaction.support.TransactionSynchronizationManager.registerSynchronization(
                    new org.springframework.transaction.support.TransactionSynchronization() {
                        @Override
                        public void afterCommit() {
                            target.clearOnMessageSent(room, senderId);
                        }
                    });
        } else {
            target.clearOnMessageSent(room, senderId);
        }
    }

    private void clearRoomTypingAfterCommit(String room) {
        if (typingService == null || room == null) return;
        ConversationTypingService target = typingService;
        if (org.springframework.transaction.support.TransactionSynchronizationManager.isSynchronizationActive()) {
            org.springframework.transaction.support.TransactionSynchronizationManager.registerSynchronization(
                    new org.springframework.transaction.support.TransactionSynchronization() {
                        @Override
                        public void afterCommit() {
                            target.clearRoom(room);
                        }
                    });
        } else {
            target.clearRoom(room);
        }
    }

    @org.springframework.transaction.event.TransactionalEventListener(
            phase = org.springframework.transaction.event.TransactionPhase.AFTER_COMMIT,
            fallbackExecution = true)
    void onConversionChanged(ConversationConversionChangedEvent event) {
        if (event != null && event.roomId() != null) {
            touchRoom(event.roomId());
        }
    }

    @org.springframework.transaction.event.TransactionalEventListener(
            phase = org.springframework.transaction.event.TransactionPhase.AFTER_COMMIT,
            fallbackExecution = true)
    void onMessageUpdated(ConversationMessageUpdatedEvent event) {
        if (event != null && event.roomId() != null) {
            touchRoom(event.roomId());
        }
    }

    @org.springframework.context.event.EventListener
    void syncThreadStateOnEvent(ConversationThreadChangedEvent event) {
        if (event != null && event.roomId() != null && event.rootSeq() > 0
                && !"meta_updated".equals(event.action())) {
            syncThreadState(event.roomId(), event.rootSeq());
        }
    }

    @org.springframework.transaction.event.TransactionalEventListener(
            phase = org.springframework.transaction.event.TransactionPhase.AFTER_COMMIT,
            fallbackExecution = true)
    void onThreadChanged(ConversationThreadChangedEvent event) {
        if (event != null && event.roomId() != null) {
            touchRoom(event.roomId());
        }
    }

    void syncThreadState(String room, long rootSeq) {
        if (room == null || rootSeq <= 0) return;
        ThreadStateAgg agg = db.computeThreadStateAgg(room, rootSeq);
        if (agg == null || agg.replyCount() <= 0 || agg.lastSeq() <= 0) {
            db.resetThreadStateEmpty(room, rootSeq);
        } else {
            db.upsertThreadState(
                    room,
                    rootSeq,
                    agg.lastSeq(),
                    agg.replyCount(),
                    agg.lastSenderId(),
                    agg.lastPreview() == null ? "" : agg.lastPreview(),
                    agg.updatedAt() == null ? java.time.LocalDateTime.now() : agg.updatedAt());
        }
    }

    private void touchInbox() {
        inboxMutationSeq.incrementAndGet();
    }

    private void touchRoom(String room) {
        inboxMutationSeq.incrementAndGet();
        if (room != null) {
            roomMutationSeq.computeIfAbsent(room, ignored -> new AtomicLong()).incrementAndGet();
        }
    }

    private long roomMutationVersion(String room) {
        AtomicLong counter = room == null ? null : roomMutationSeq.get(room);
        return counter == null ? 0L : counter.get();
    }

    public ImagePreviewCache previewCache() {
        return previewCache;
    }

    public ConversationService(ConversationMapper db, CallMapper calls, VaultCryptoService crypto) {
        this(db, calls, crypto, null);
    }

    public ConversationService(ConversationMapper db, CallMapper calls, VaultCryptoService crypto,
                               DesktopReleaseVersionService releaseVersions) {
        this(db, calls, crypto, releaseVersions, event -> {});
    }

    @Autowired
    public ConversationService(
            ConversationMapper db,
            CallMapper calls,
            VaultCryptoService crypto,
            DesktopReleaseVersionService releaseVersions,
            ApplicationEventPublisher events) {
        this.events = events;
        this.crypto = crypto;
        this.calls = calls;
        this.db = db;
        this.releaseVersions = releaseVersions;
    }

    private void advance(String room, long seq) {
        db.advance(room, seq);
        touchRoom(room);
        events.publishEvent(new IPhonePushService.Message(room, seq));
    }

    public Long avatarVersion(String me) { return db.avatarVersion(me); }
    public long setAvatar(String me, byte[] bytes) {
        db.setAvatar(me, normalizeAvatar(bytes));
        touchInbox();
        return db.avatarVersion(me);
    }
    private static byte[] normalizeAvatar(byte[] bytes) {
        // Verify the PNG header and dimensions before allocating decoded pixels.
        java.nio.ByteBuffer header = java.nio.ByteBuffer.wrap(bytes);
        if (bytes.length < 33 || bytes.length > 320000 || header.getLong() != 0x89504e470d0a1a0aL
            || header.getInt() != 13 || header.getInt() != 0x49484452
            || header.getInt() != 256 || header.getInt() != 256) throw new BadRequestException("头像需为 256 × 256 的 PNG 图片");
        try {
            var image = javax.imageio.ImageIO.read(new java.io.ByteArrayInputStream(bytes));
            if (image == null) throw new BadRequestException("图片不可用");
            var output = new java.io.ByteArrayOutputStream();
            javax.imageio.ImageIO.write(image,"png",output);
            return output.toByteArray();
        } catch (java.io.IOException error) { throw new BadRequestException("图片无法读取"); }
    }
    @Transactional(readOnly = true)
    public Long memberAvatarVersion(String me, String member) {
        Long version = db.memberAvatarVersion(me, member);
        if (version == null) throw new NotFoundException("头像不可用");
        return version;
    }

    public byte[] avatar(String me, String member) {
        Avatar image = db.avatar(me,member);
        if (image == null) throw new NotFoundException("头像不可用");
        return image.png();
    }

    public List<MemberDto> contacts(String me) {
        return db.contacts().stream().filter(m -> !m.id().equals(me)).toList();
    }

    public record Inbox(List<Room> rooms, List<Person> people, List<CallMapper.Ring> calls, String latestClientVersion,
                        List<UrgentNotice> urgent, Map<String, Boolean> onlineByMember,
                        Map<String, ConversationPresence.Activity> activityByMember,
                        Map<String, ConversationPresence.MemberPresence> presenceByMember,
                        Map<String, List<ConversationTypingService.TyperDto>> typingByRoom,
                        List<cn.wayuwa.wao.dto.ChatBranchDtos.ThreadInboxItem> threads) {
        public Inbox(List<Room> rooms, List<Person> people, List<CallMapper.Ring> calls, String latestClientVersion,
                     List<UrgentNotice> urgent, Map<String, Boolean> onlineByMember,
                     Map<String, ConversationPresence.Activity> activityByMember,
                     Map<String, ConversationPresence.MemberPresence> presenceByMember,
                     Map<String, List<ConversationTypingService.TyperDto>> typingByRoom) {
            this(rooms, people, calls, latestClientVersion, urgent, onlineByMember, activityByMember,
                    presenceByMember, typingByRoom, List.of());
        }
        public Inbox(List<Room> rooms, List<Person> people, List<CallMapper.Ring> calls, String latestClientVersion,
                     List<UrgentNotice> urgent, Map<String, Boolean> onlineByMember,
                     Map<String, ConversationPresence.Activity> activityByMember,
                     Map<String, ConversationPresence.MemberPresence> presenceByMember) {
            this(rooms, people, calls, latestClientVersion, urgent, onlineByMember, activityByMember,
                    presenceByMember, Map.of(), List.of());
        }
        public Inbox(List<Room> rooms, List<Person> people, List<CallMapper.Ring> calls, String latestClientVersion,
                     List<UrgentNotice> urgent, Map<String, Boolean> onlineByMember,
                     Map<String, ConversationPresence.Activity> activityByMember) {
            this(rooms, people, calls, latestClientVersion, urgent, onlineByMember, activityByMember,
                    Map.of(), Map.of(), List.of());
        }
        public Inbox withPresence(Map<String, ConversationPresence.Activity> activity) {
            return withPresence(activity, Map.of());
        }
        public Inbox withPresence(Map<String, ConversationPresence.Activity> activity,
                                  Map<String, ConversationPresence.MemberPresence> presenceByMember) {
            Map<String, Boolean> online = new HashMap<>();
            if (activity != null) {
                activity.forEach((id, state) -> online.put(id, state != ConversationPresence.Activity.OFFLINE));
            }
            Map<String, ConversationPresence.Activity> safeActivity = activity == null ? Map.of() : activity;
            Map<String, ConversationPresence.MemberPresence> safePresence = presenceByMember == null ? Map.of() : presenceByMember;
            Map<String, List<ConversationTypingService.TyperDto>> safeTyping = typingByRoom == null ? Map.of() : typingByRoom;
            List<cn.wayuwa.wao.dto.ChatBranchDtos.ThreadInboxItem> safeThreads = threads == null ? List.of() : threads;
            return new Inbox(rooms, people, calls, latestClientVersion, urgent, online, safeActivity,
                    safePresence, safeTyping, safeThreads);
        }
        public Inbox withTyping(Map<String, List<ConversationTypingService.TyperDto>> typingByRoom) {
            Map<String, List<ConversationTypingService.TyperDto>> safeTyping = typingByRoom == null ? Map.of() : typingByRoom;
            List<cn.wayuwa.wao.dto.ChatBranchDtos.ThreadInboxItem> safeThreads = threads == null ? List.of() : threads;
            return new Inbox(rooms, people, calls, latestClientVersion, urgent, onlineByMember, activityByMember,
                    presenceByMember, safeTyping, safeThreads);
        }
        public Inbox(List<Room> rooms, List<Person> people, List<CallMapper.Ring> calls) {
            this(rooms, people, calls, null, List.of(), Map.of(), Map.of(), Map.of(), Map.of(), List.of());
        }
    }
    public record Page(List<Message> messages, List<Reaction> reactions, List<AttachmentMeta> attachments,
                       List<cn.wayuwa.wao.dto.MessageConversionDto> conversions,
                       List<cn.wayuwa.wao.dto.ChatAskAiDtos.AiAskDto> aiAsks) {
        public Page(List<Message> messages, List<Reaction> reactions, List<AttachmentMeta> attachments,
                    List<cn.wayuwa.wao.dto.MessageConversionDto> conversions) {
            this(messages, reactions, attachments, conversions, List.of());
        }
        public Page(List<Message> messages, List<Reaction> reactions, List<AttachmentMeta> attachments) {
            this(messages, reactions, attachments, List.of(), List.of());
        }
        public Page(List<Message> messages, List<Reaction> reactions) {
            this(messages, reactions, List.of(), List.of(), List.of());
        }
    }
    public record Create(List<String> members, String title, String nonce, boolean group) {
        public Create(List<String> members, String title, String nonce) { this(members,title,nonce,false); }
    }
    public record WaterRecord(String member) {}
    public record MeditateRecord(String member) {}
    public record MeditateCheckInResult(long lastMeditateAt, int todayCount) {}
    public record ReadyRecord(String member) {}
    public record OfflineRecord(String member) {}
    public record Settings(Boolean pinned, Boolean muted, String title, List<String> invite, String remove) {}
    public record Send(
            String nonce,
            String body,
            Long reply,
            String richBody,
            List<String> urgentRecipients,
            Long threadRootSeq,
            String autoContinueTarget,
            String autoContinueTwinBotId,
            Boolean alsoSendToMain,
            Boolean includeRecentContext) {
        public Send(String nonce, String body, Long reply) {
            this(nonce, body, reply, null, null, null, null, null, null, null);
        }
        public Send(String nonce, String body, Long reply, String richBody) {
            this(nonce, body, reply, richBody, null, null, null, null, null, null);
        }
        public Send(String nonce, String body, Long reply, String richBody, List<String> urgentRecipients) {
            this(nonce, body, reply, richBody, urgentRecipients, null, null, null, null, null);
        }
        public Send(
                String nonce,
                String body,
                Long reply,
                String richBody,
                List<String> urgentRecipients,
                Long threadRootSeq,
                String autoContinueTarget,
                String autoContinueTwinBotId) {
            this(nonce, body, reply, richBody, urgentRecipients, threadRootSeq, autoContinueTarget,
                    autoContinueTwinBotId, null, null);
        }
    }
    public record Change(int revision, String body, boolean recall, String richBody, List<Integer> removeAttachments) {
        public Change(int revision, String body, boolean recall) { this(revision, body, recall, null, List.of()); }
        public Change(int revision, String body, boolean recall, String richBody) { this(revision, body, recall, richBody, List.of()); }
    }
    public record DeleteMessagesResult(
            String roomId,
            List<Long> deletedSeqs,
            List<Long> alreadyDeletedSeqs,
            long latestVisibleSeq) {}
    public record Upload(String name, String type, byte[] bytes) {}

    public record InboxStamp(String token, List<String> directPeers) {}

    public void recordClientVersion(String me, String rawVersion, String rawPlatform) {
        if (me == null || me.isBlank() || rawVersion == null) return;
        String version = rawVersion.trim();
        if (version.startsWith("v") || version.startsWith("V")) version = version.substring(1);
        if (!CLIENT_VERSION.matcher(version).matches()) return;
        String platform = DesktopReleaseVersionService.normalizePlatform(rawPlatform);
        String signature = platform + "\0" + version;
        if (signature.equals(seenClients.get(me))) return;
        db.upsertClientVersion(me, version, platform);
        seenClients.put(me, signature);
        touchInbox();
    }

    @Transactional(readOnly = true)
    public InboxStamp inboxStamp(String me) {
        InboxRoomStamp roomStamp = db.inboxRoomStamp(me);
        if (roomStamp == null) return null;
        InboxPeerStamp peerStamp = db.inboxPeerStamp(me);
        UrgentStamp urgentStamp = db.pendingUrgentStamp(me);
        InboxThreadStamp threadStamp = db.inboxThreadStamp(me);
        List<String> directPeers = db.directPeers(me);
        List<CallMapper.Ring> rings = calls == null ? List.of() : calls.rings(me);
        String globalLatest = releaseVersions == null ? "" : Objects.toString(releaseVersions.latestVersion(), "");
        String today = shanghaiDayKey(System.currentTimeMillis());
        String token = inboxMutationSeq.get() + "|" + today + "|" + globalLatest + "|" + roomStamp + "|"
                + peerStamp + "|" + urgentStamp + "|" + threadStamp + "|" + rings;
        return new InboxStamp(token, directPeers == null ? List.of() : directPeers);
    }

    @Transactional(readOnly = true)
    public String pageStamp(String me, String room, long before, String query) {
        Access a = access(me, room, false);
        String cleanedQuery = clean(query, 120);
        if (!cleanedQuery.isEmpty()) return null;
        PageStamp stamp = db.pageStamp(room, a.joinedSeq(), before);
        if (stamp == null) return null;
        return room + "|" + me + "|" + a.joinedSeq() + "|" + before + "|"
                + roomMutationVersion(room) + "|" + stamp;
    }

    @Transactional(readOnly = true)
    public Inbox inbox(String me) {
        return inboxAt(me, System.currentTimeMillis());
    }

    @Transactional(readOnly = true)
    public Inbox inboxAt(String me, long nowMillis) {
        String globalLatest = releaseVersions == null ? null : releaseVersions.latestVersion();
        String today = shanghaiDayKey(nowMillis);
        List<Person> people = db.people(me).stream().map(person -> {
            boolean outdated = person.clientOutdated();
            if (person.clientVersion() != null && releaseVersions != null) {
                String targetLatest = releaseVersions.latestVersion(person.clientPlatform());
                if (targetLatest == null) targetLatest = globalLatest;
                outdated = DesktopReleaseVersionService.isOutdated(person.clientVersion(), targetLatest);
            }
            int todayCount = today.equals(person.meditateDay()) && person.meditateTodayCount() != null
                    ? Math.max(0, person.meditateTodayCount())
                    : 0;
            return new Person(
                    person.roomId(),
                    person.memberId(),
                    person.name(),
                    person.joinedSeq(),
                    person.readSeq(),
                    person.avatarVersion(),
                    person.groupAdmin(),
                    person.clientVersion(),
                    person.clientPlatform(),
                    outdated,
                    person.lastWaterAt(),
                    person.lastReadyAt(),
                    person.lastOfflineAt(),
                    person.lastMeditateAt(),
                    person.meditateDay(),
                    todayCount);
        }).toList();
        List<Room> rooms = db.rooms(me);
        List<cn.wayuwa.wao.dto.ChatBranchDtos.ThreadInboxItem> threads = buildInboxThreads(me, rooms, people);
        return new Inbox(rooms, people, calls.rings(me), globalLatest, db.pendingUrgent(me),
                Map.of(), Map.of(), Map.of(), Map.of(), threads);
    }

    private List<cn.wayuwa.wao.dto.ChatBranchDtos.ThreadInboxItem> buildInboxThreads(
            String me, List<Room> rooms, List<Person> people) {
        List<ThreadInboxRow> rows = db.inboxThreadRows(me);
        if (rows == null || rows.isEmpty()) return List.of();

        String myName = people.stream()
                .filter(p -> p != null && me.equals(p.memberId()) && p.name() != null && !p.name().isBlank())
                .map(p -> p.name().trim())
                .findFirst()
                .orElse("");

        Map<String, String> directRoomTitleById = new HashMap<>();
        if (rooms != null) {
            for (Room room : rooms) {
                if (room == null || !room.direct()) continue;
                if (room.isSelfChat()) {
                    directRoomTitleById.put(room.id(),
                            room.title() != null && !room.title().isBlank() ? room.title() : "自己");
                } else {
                    String peerName = people.stream()
                            .filter(p -> p != null && room.id().equals(p.roomId()) && !me.equals(p.memberId()))
                            .map(Person::name)
                            .filter(n -> n != null && !n.isBlank())
                            .findFirst()
                            .orElse(Objects.toString(room.title(), ""));
                    directRoomTitleById.put(room.id(), peerName);
                }
            }
        }

        // 按 roomId 分组，批量查分支回复元信息与 @ 提及，避免 N+1
        Map<String, List<ThreadInboxRow>> byRoom = new LinkedHashMap<>();
        for (ThreadInboxRow row : rows) {
            byRoom.computeIfAbsent(row.roomId(), ignored -> new ArrayList<>()).add(row);
        }

        Map<String, Map<Long, List<ThreadInboxReplyRow>>> repliesByRoomAndRoot = new HashMap<>();
        Map<String, Set<Long>> activeAiByRoom = new HashMap<>();
        Map<String, List<String>> botNamesByRoom = new HashMap<>();

        for (var entry : byRoom.entrySet()) {
            String roomId = entry.getKey();
            List<ThreadInboxRow> roomRows = entry.getValue();
            long minJoinedSeq = roomRows.stream().mapToLong(ThreadInboxRow::joinedSeq).min().orElse(0L);
            List<Long> rootSeqs = roomRows.stream().map(ThreadInboxRow::rootSeq).distinct().toList();
            List<ThreadInboxReplyRow> replies = Objects.requireNonNullElse(
                    db.threadInboxRepliesForRoots(roomId, minJoinedSeq, rootSeqs), List.of());
            Map<Long, List<ThreadInboxReplyRow>> perRoot = new HashMap<>();
            boolean hasAi = roomRows.stream().anyMatch(r -> ChatAskAiService.BOT_ID.equals(r.rootBotId()));
            for (ThreadInboxReplyRow reply : replies) {
                perRoot.computeIfAbsent(reply.threadRootSeq(), ignored -> new ArrayList<>()).add(reply);
                if (ChatAskAiService.BOT_ID.equals(reply.botId())) {
                    hasAi = true;
                }
            }
            repliesByRoomAndRoot.put(roomId, perRoot);
            if (hasAi) {
                List<Long> active = db.activeAiAskThreadRoots(roomId, rootSeqs);
                activeAiByRoom.put(roomId, active == null ? Set.of() : new HashSet<>(active));
            } else {
                activeAiByRoom.put(roomId, Set.of());
            }
            boolean needsMentionScan = !myName.isBlank() && roomRows.stream().anyMatch(r ->
                    !me.equals(r.rootSenderId()) && !r.repliedByMe()
                            && !r.pinned() && !r.flagged() && !r.manualUnread());
            if (needsMentionScan) {
                List<Bot> roomBots = db.bots(roomId);
                List<String> botNames = roomBots == null ? List.of() : roomBots.stream()
                        .filter(b -> b != null && b.name() != null && !b.name().isBlank())
                        .map(b -> b.name().trim())
                        .toList();
                botNamesByRoom.put(roomId, botNames);
            }
        }

        List<cn.wayuwa.wao.dto.ChatBranchDtos.ThreadInboxItem> items = new ArrayList<>(rows.size());
        for (ThreadInboxRow row : rows) {
            String roomTitle = row.roomDirect() && (row.roomTitle() == null || row.roomTitle().isBlank())
                    ? directRoomTitleById.getOrDefault(row.roomId(), "")
                    : Objects.toString(row.roomTitle(), "");

            List<ThreadInboxReplyRow> replies = repliesByRoomAndRoot
                    .getOrDefault(row.roomId(), Map.of())
                    .getOrDefault(row.rootSeq(), List.of());

            boolean boundAi = ChatAskAiService.BOT_ID.equals(row.rootBotId());
            String boundTwinName = null;
            boolean generating = activeAiByRoom.getOrDefault(row.roomId(), Set.of()).contains(row.rootSeq());

            if (row.rootBotId() != null && !ChatAskAiService.BOT_ID.equals(row.rootBotId())) {
                Map<String, Object> rootMeta = parseMetaJson(row.rootMetaJson());
                if ("orca_twin".equals(rootMeta.get("kind"))) {
                    Object bName = rootMeta.get("botName");
                    boundTwinName = bName instanceof String s && !s.isBlank()
                            ? s.trim() : row.rootAuthor();
                }
            }

            boolean mentionedMe = false;
            boolean baseRelated = me.equals(row.rootSenderId())
                    || row.repliedByMe()
                    || row.pinned()
                    || row.flagged()
                    || row.manualUnread();
            List<String> excludedBotNames = botNamesByRoom.getOrDefault(row.roomId(), List.of());

            for (ThreadInboxReplyRow reply : replies) {
                if (reply.seq() <= row.joinedSeq()) continue;
                if (ChatAskAiService.BOT_ID.equals(reply.botId())) {
                    boundAi = true;
                }
                Map<String, Object> meta = parseMetaJson(reply.metaJson());
                if ("orca_twin".equals(meta.get("kind"))) {
                    Object bName = meta.get("botName");
                    if (bName instanceof String s && !s.isBlank()) {
                        boundTwinName = s.trim();
                    } else if (reply.botName() != null && !reply.botName().isBlank()) {
                        boundTwinName = reply.botName().trim();
                    }
                    Object st = meta.get("state");
                    if (st instanceof String s
                            && ("queued".equals(s) || "offline_queued".equals(s) || "running".equals(s))) {
                        generating = true;
                    }
                }
                if (!baseRelated && !mentionedMe && !myName.isBlank()
                        && reply.body() != null
                        && (reply.body().contains("@") || reply.body().contains("＠"))
                        && containsChatMention(reply.body(), myName, excludedBotNames)) {
                    mentionedMe = true;
                }
            }

            boolean relatedToMe = baseRelated || mentionedMe;
            items.add(new cn.wayuwa.wao.dto.ChatBranchDtos.ThreadInboxItem(
                    row.roomId(),
                    roomTitle,
                    row.roomDirect(),
                    row.rootSeq(),
                    Objects.toString(row.rootAuthor(), ""),
                    Objects.toString(row.rootPreview(), ""),
                    row.title(),
                    row.lastSeq(),
                    row.replyCount(),
                    Objects.toString(row.latestPreview(), ""),
                    Objects.toString(row.latestSenderName(), ""),
                    row.updatedAt(),
                    row.readSeq(),
                    row.unread(),
                    row.manualUnread(),
                    row.pinned(),
                    row.muted(),
                    row.flagged(),
                    row.completed(),
                    row.archived(),
                    relatedToMe,
                    boundTwinName,
                    boundAi,
                    generating));
        }
        return items;
    }

    @Transactional
    public long recordWater(String me, String room, WaterRecord input) {
        if (input == null || !me.equals(input.member())) throw new ForbiddenException("当前账号已切换");
        Access a = access(me, room, true);
        if (db.dissolved(room)) throw new NotFoundException("会话已结束");
        if (!a.direct() || a.selfChat()) throw new BadRequestException("仅私聊可记录喝水");
        long at = System.currentTimeMillis();
        if (db.recordWater(room, me, at, at - 5 * 60_000L) == 0) {
            throw new ConflictException("本次私聊已记录喝水，满 5 分钟后可再次记录");
        }
        touchInbox();
        return at;
    }

    @Transactional
    public MeditateCheckInResult recordMeditate(String me, String room, MeditateRecord input) {
        return recordMeditateAt(me, room, input, System.currentTimeMillis());
    }

    @Transactional
    public MeditateCheckInResult recordMeditateAt(String me, String room, MeditateRecord input, long nowMillis) {
        if (input == null || !me.equals(input.member())) throw new ForbiddenException("当前账号已切换");
        Access a = access(me, room, true);
        if (db.dissolved(room)) throw new NotFoundException("会话已结束");
        if (!a.direct() || a.selfChat()) throw new BadRequestException("仅私聊可记录冥想");
        String today = shanghaiDayKey(nowMillis);
        if (db.recordMeditate(room, me, nowMillis, nowMillis - 5 * 60_000L, today) == 0) {
            throw new ConflictException("本次私聊已记录冥想，满 5 分钟后可再次记录");
        }
        MeditateCheckIn current = db.meditateCheckIn(room, me);
        int todayCount = current != null && today.equals(current.meditateDay())
                ? Math.max(1, current.meditateCount())
                : 1;
        touchInbox();
        return new MeditateCheckInResult(nowMillis, todayCount);
    }

    @Transactional
    public long recordReady(String me, String room, ReadyRecord input) {
        return recordReadyAt(me, room, input, System.currentTimeMillis());
    }

    @Transactional
    public long recordReadyAt(String me, String room, ReadyRecord input, long nowMillis) {
        if (input == null || !me.equals(input.member())) throw new ForbiddenException("当前账号已切换");
        Access a = access(me, room, true);
        if (db.dissolved(room)) throw new NotFoundException("会话已结束");
        if (!a.direct() || a.selfChat()) throw new BadRequestException("仅私聊可记录就位状态");
        PresenceCheckIn current = db.presenceCheckIn(room, me);
        Long lastReadyAt = current == null ? null : current.lastReadyAt();
        Long lastOfflineAt = current == null ? null : current.lastOfflineAt();
        DirectPresenceState state = resolveDirectPresenceState(lastReadyAt, lastOfflineAt, nowMillis);
        if (state == DirectPresenceState.READY) {
            throw new ConflictException("当前已处于就位状态，请先下线后再重新就位");
        }
        long todayStart = shanghaiDayStartMillis(nowMillis);
        long at = nowMillis;
        Long validOfflineAt = validTimestamp(lastOfflineAt);
        if (validOfflineAt != null && at <= validOfflineAt) {
            at = validOfflineAt + 1L;
        }
        if (db.recordReady(room, me, at, todayStart) == 0) {
            throw new ConflictException("当前已处于就位状态，请先下线后再重新就位");
        }
        touchInbox();
        return at;
    }

    @Transactional
    public long recordOffline(String me, String room, OfflineRecord input) {
        return recordOfflineAt(me, room, input, System.currentTimeMillis());
    }

    @Transactional
    public long recordOfflineAt(String me, String room, OfflineRecord input, long nowMillis) {
        if (input == null || !me.equals(input.member())) throw new ForbiddenException("当前账号已切换");
        Access a = access(me, room, true);
        if (db.dissolved(room)) throw new NotFoundException("会话已结束");
        if (!a.direct() || a.selfChat()) throw new BadRequestException("仅私聊可记录下线状态");
        PresenceCheckIn current = db.presenceCheckIn(room, me);
        Long lastReadyAt = current == null ? null : current.lastReadyAt();
        Long lastOfflineAt = current == null ? null : current.lastOfflineAt();
        DirectPresenceState state = resolveDirectPresenceState(lastReadyAt, lastOfflineAt, nowMillis);
        if (state == DirectPresenceState.OFFLINE) {
            throw new ConflictException("当前已处于下线状态，请先就位后再下线");
        }
        if (state == DirectPresenceState.IDLE) {
            throw new ConflictException("今日尚未就位，请先就位后再下线");
        }
        long todayStart = shanghaiDayStartMillis(nowMillis);
        Long validReadyAt = validTimestamp(lastReadyAt);
        long at = validReadyAt != null && nowMillis < validReadyAt ? validReadyAt : nowMillis;
        if (db.recordOffline(room, me, at, todayStart) == 0) {
            throw new ConflictException("当前已处于下线状态，请先就位后再下线");
        }
        touchInbox();
        return at;
    }

    @Transactional(readOnly = true)
    public List<String> filteredRooms(String me, String group) {
        return switch (group) {
            case "mentions" -> db.mentionedRooms(me);
            case "documents" -> db.documentRooms(me);
            case "discussions", "topics" -> List.of();
            default -> throw new BadRequestException("未知消息分组");
        };
    }

    static String directKey(Set<String> members) {
        return digest(String.join("\0", new TreeSet<>(members)));
    }

    private static String digest(String text) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                    .digest(text.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    private static String clean(String s, int max) {
        String value = s == null ? "" : s.strip();
        if (value.length() > max) throw new BadRequestException("内容超过 " + max + " 字");
        return value;
    }

    private static String nonce(String s) {
        if (s == null || !NONCE_PATTERN.matcher(s).matches()) throw new BadRequestException("请求编号无效");
        return s;
    }

    private Set<String> directory(List<String> ids) {
        if (ids == null || ids.isEmpty() || ids.size() > 200) throw new BadRequestException("请选择成员");
        Set<String> selected = new TreeSet<>();
        Set<String> visible = db.contacts().stream().map(MemberDto::id).collect(Collectors.toSet());
        for (String id : ids) {
            if (id == null || !visible.contains(id)) throw new BadRequestException("成员不在通讯录中");
            selected.add(id);
        }
        return selected;
    }

    /**
     * 幂等创建或获取当前成员唯一的自我对话单人房（复用 {@code im_room} 与 {@code directKey([me])}）。
     *
     * <p>重复或并发调用始终返回同一房间，不破坏普通双人私聊 {@link #create(String, Create)} 的成员数校验。
     */
    public String ensureSelfConversation(String me) {
        if (me == null || me.isBlank()) throw new BadRequestException("缺少当前成员标识");
        String key = directKey(Set.of(me));
        String id = digest("direct:" + key).substring(0, 32);
        db.create(id, key, "", me);
        db.lock(id);
        if (db.dissolved(id)) throw new ConflictException("会话已解散");
        if (db.access(id, me) == null) {
            db.join(id, me, 0);
            touchRoom(id);
        }
        return id;
    }

    public String create(String me, Create input) {
        Set<String> ids = input.group() && input.members() != null && input.members().isEmpty()
                ? new TreeSet<>() : directory(input.members());
        ids.add(me);
        if (!input.group() && ids.size() < 2) throw new BadRequestException("请选择其他成员");
        boolean direct = !input.group() && ids.size() == 2;
        String title = direct ? "" : clean(input.title(), 80);
        String key = direct ? directKey(ids) : null;
        String id = digest(direct ? "direct:" + key : "group:" + me + ":" + nonce(input.nonce())).substring(0, 32);
        db.create(id, key, title.isBlank() ? (direct ? "" : "新群聊") : title, me);
        // 重放建群请求时不得把已退出或已被移除的成员重新加入。
        if (db.dissolved(id)) throw new ConflictException("群组已解散");
        if (db.access(id, me) == null) {
            for (String member : ids) db.join(id, member, 0);
            touchRoom(id);
        }
        return id;
    }

    private Access access(String me, String room, boolean lock) {
        if (lock) db.lock(room);
        Access a = db.access(room, me);
        if (a == null || a.topic()) throw new NotFoundException("会话不存在或已退出");
        return a;
    }

    private static void visible(Access a, long seq) {
        if (seq <= a.joinedSeq() || seq > a.lastSeq()) throw new NotFoundException("消息不可见");
    }

    public record GroupInfo(String announcement, List<GroupLink> links) {}
    private Access groupAccess(String me, String room, boolean lock) {
        Access a = access(me,room,lock);
        if (a.direct()) throw new BadRequestException("请选择群组");
        return a;
    }

    private Access twinRoomAccess(String me, String room, boolean lock) {
        return access(me, room, lock);
    }
    public GroupInfo groupInfo(String me,String room) {
        groupAccess(me,room,false);
        return new GroupInfo(db.announcement(room),db.links(room));
    }
    public void announcement(String me,String room,String text) {
        requireGroupManager(me,room);
        db.setAnnouncement(room,clean(text,12000));
    }
    public void addLink(String me,String room,GroupLink input) {
        requireGroupManager(me,room);
        String title = clean(input.title(),60), url = clean(input.url(),2000);
        if (title.isBlank()) throw new BadRequestException("请输入名称");
        try {
            var uri = java.net.URI.create(url);
            if (uri.getHost() == null || !Set.of("http","https").contains(uri.getScheme()) || uri.getUserInfo() != null)
                throw new IllegalArgumentException();
        } catch (IllegalArgumentException e) { throw new BadRequestException("请输入有效网页地址"); }
        db.addLink(room,new GroupLink(UUID.randomUUID().toString().replace("-",""),title,url,input.document()));
    }
    public void removeLink(String me,String room,String link) {
        requireGroupManager(me,room);
        db.removeLink(room,link);
    }
    public List<Entry> entries(String me,String room,boolean pins,long before) {
        groupAccess(me,room,false);
        return db.entries(room,me,pins,before);
    }
    public void pinMessage(String me,String room,long seq,boolean pin) {
        visible(groupAccess(me,room,true),seq);
        if (pin) db.pinMessage(room,seq); else db.unpinMessage(room,seq);
    }
    public record Organization(Boolean flagged, String label, Boolean unread, Boolean completed) {}
    public void organize(String me, String room, Organization input) {
        Access a = access(me, room, true);
        if (Boolean.TRUE.equals(input.completed()) || Boolean.FALSE.equals(input.unread())) db.read(room, me, a.lastSeq());
        db.organize(room, me, input.flagged(), input.label() == null ? null : clean(input.label(),40),
            Boolean.TRUE.equals(input.completed()) ? Boolean.FALSE : input.unread(), input.completed(), a.lastSeq());
        touchInbox();
    }

    private Access requireGroupOwner(String me, String room) {
        Access a = groupAccess(me, room, true);
        if (!me.equals(a.ownerId())) throw new ForbiddenException("仅群主可以执行此操作");
        return a;
    }

    private Access requireGroupManager(String me, String room) {
        Access a = groupAccess(me, room, true);
        if (!me.equals(a.ownerId()) && !a.groupAdmin()) throw new ForbiddenException("需要群主或群管理员权限");
        return a;
    }

    public void setGroupAdmin(String me, String room, String member, boolean admin) {
        Access a = requireGroupOwner(me, room);
        if (a.ownerId().equalsIgnoreCase(member.strip())) throw new BadRequestException("群主身份无需设置");
        access(member, room, false);
        db.setGroupAdmin(room, member, admin);
        touchInbox();
    }

    public void dissolve(String me, String room) {
        Access a = access(me, room, true);
        if (a.direct()) throw new BadRequestException("请选择群组");
        if (!me.equals(a.ownerId())) throw new ForbiddenException("仅创建人或群主可以执行此操作");
        db.removeBots(room);
        db.removeParticipants(room);
        db.dissolve(room);
        touchRoom(room);
        clearRoomTypingAfterCommit(room);
    }
    public List<Bot> bots(String me, String room) {
        Access a = access(me, room, false);
        if (groupOrcaTwins != null) {
            List<BotRow> rows = db.botRows(room);
            if (rows != null) {
                if (a.direct()) {
                    rows = rows.stream()
                            .filter(row -> row != null
                                    && GroupOrcaTwinService.BOT_KIND_ORCA_TWIN.equals(row.botKind()))
                            .toList();
                }
                return groupOrcaTwins.hydrateBots(me, rows);
            }
        }
        if (a.direct()) return List.of();
        return db.bots(room);
    }
    public record Profile(
            String name,
            String description,
            String avatarText,
            String avatarColor,
            boolean avatarOutline,
            String avatarImage,
            String botKind,
            String orcaBotId,
            String preferredNodeId,
            String invokePolicy,
            List<String> allowedMemberIds,
            Boolean paused) {
        public Profile(String name, String description, String avatarText, String avatarColor, boolean avatarOutline, String avatarImage) {
            this(name, description, avatarText, avatarColor, avatarOutline, avatarImage,
                    null, null, null, null, null, null);
        }
    }
    private static byte[] profileImage(String value) {
        if (value == null || value.isEmpty()) return null;
        if (value.length()>430000) throw new BadRequestException("头像太大");
        try { return normalizeAvatar(Base64.getDecoder().decode(value)); }
        catch (IllegalArgumentException e) { throw new BadRequestException("头像格式错误"); }
    }
    private static String profileColor(String color) {
        if (color == null || !PROFILE_COLOR_PATTERN.matcher(color).matches()) throw new BadRequestException("头像颜色无效");
        return color;
    }

    public void groupProfile(String me, String room, Profile input) {
        requireGroupManager(me, room);
        String name = clean(input.name(), 80);
        if (name.isEmpty()) throw new BadRequestException("请输入名称");
        String description = clean(input.description(), 256);
        String color = profileColor(input.avatarColor());
        byte[] png = profileImage(input.avatarImage());
        db.groupProfile(room, name, description, clean(input.avatarText(), 12), color,
                input.avatarOutline(), input.avatarImage() != null, png);
        touchInbox();
    }

    public Bot updateBot(String me, String room, String bot, Profile input) {
        Access a = twinRoomAccess(me, room, true);
        BotRow existing = groupOrcaTwins == null ? null : db.botRow(room, bot);
        if (existing != null && GroupOrcaTwinService.BOT_KIND_ORCA_TWIN.equals(existing.botKind())) {
            if (!me.equals(existing.ownerMemberId())) {
                throw new ForbiddenException("仅分身主人可修改该数字分身配置");
            }
            String name = input.name() == null ? existing.name() : clean(input.name(), 60);
            if (name.isEmpty()) throw new BadRequestException("请输入分身名称");
            for (BotRow sibling : Objects.requireNonNullElse(db.orcaTwinBotRows(room), List.<BotRow>of())) {
                if (!sibling.id().equals(bot) && sibling.name().equalsIgnoreCase(name)) {
                    throw new ConflictException("当前会话已存在同名的数字分身，请更换名称");
                }
            }
            String description = input.description() == null ? existing.description() : clean(input.description(), 256);
            String color = input.avatarColor() == null ? existing.avatarColor() : profileColor(input.avatarColor());
            byte[] png = profileImage(input.avatarImage());
            String preferredNodeId = input.preferredNodeId() == null
                    ? existing.preferredNodeId()
                    : (input.preferredNodeId().isBlank() ? null : input.preferredNodeId().trim());
            groupOrcaTwins.validateOwnedOrcaBot(me, existing.orcaBotId(), preferredNodeId);
            String policy = input.invokePolicy() == null
                    ? existing.invokePolicy()
                    : GroupOrcaTwinService.normalizePolicy(input.invokePolicy());
            String allowedJson = input.allowedMemberIds() == null
                    ? existing.allowedMemberIdsJson()
                    : encodeAllowedRoomMembers(room, me, input.allowedMemberIds());
            boolean paused = input.paused() == null ? existing.paused() : input.paused();
            db.updateOrcaTwinBot(room, bot, me, name, description, color,
                    input.avatarImage() != null, png, preferredNodeId, policy, allowedJson, paused);
            BotRow saved = db.botRow(room, bot);
            if (saved == null) throw new NotFoundException("数字分身不存在");
            return groupOrcaTwins.hydrateBots(me, List.of(saved)).get(0);
        }
        if (a.direct()) {
            throw new BadRequestException(a.selfChat() ? "自我对话空间不支持普通 Webhook 机器人" : "双人私聊不支持普通 Webhook 机器人");
        }
        requireGroupManager(me, room);
        String name = clean(input.name(), 60);
        if (name.isEmpty()) throw new BadRequestException("请输入名称");
        String description = clean(input.description(), 256);
        String color = profileColor(input.avatarColor());
        byte[] png = profileImage(input.avatarImage());
        db.botProfile(room, bot, name, description, color, input.avatarImage() != null, png);
        Bot saved = db.bot(room, bot);
        if (saved == null) throw new NotFoundException("机器人不存在");
        return saved;
    }

    @Transactional(readOnly = true)
    public Long profileAvatarVersion(String me, String room, String bot) {
        if (bot == null) groupAccess(me, room, false);
        else twinRoomAccess(me, room, false);
        Long version = bot == null ? db.roomAvatarVersion(room) : db.botAvatarVersion(room, bot);
        if (version == null) throw new NotFoundException("头像不可用");
        return version;
    }

    public byte[] profileAvatar(String me,String room,String bot) {
        if (bot == null) groupAccess(me,room,false);
        else twinRoomAccess(me, room, false);
        Avatar avatar = bot == null ? db.roomAvatar(room) : db.botAvatar(room,bot);
        if (avatar == null || avatar.png() == null) throw new NotFoundException("头像不可用");
        return avatar.png();
    }
    public NewBot botDetail(String me, String room, String bot) {
        requireGroupManager(me, room);
        BotRow existing = groupOrcaTwins == null ? null : db.botRow(room, bot);
        if (existing != null && GroupOrcaTwinService.BOT_KIND_ORCA_TWIN.equals(existing.botKind())) {
            throw new BadRequestException("Orca 数字分身不使用 Webhook 令牌");
        }
        BotSecret secret = db.botSecret(room, bot);
        if (secret == null) throw new NotFoundException("机器人不存在");
        String token = secret.ciphertext() == null ? null : crypto.decrypt(secret.ciphertext(), secret.nonce());
        return new NewBot(bot, token);
    }

    public NewBot resetBot(String me, String room, String bot) {
        requireGroupManager(me, room);
        BotRow existing = groupOrcaTwins == null ? null : db.botRow(room, bot);
        if (existing != null && GroupOrcaTwinService.BOT_KIND_ORCA_TWIN.equals(existing.botKind())) {
            throw new BadRequestException("Orca 数字分身不使用 Webhook 令牌");
        }
        String token = newToken();
        var encrypted = crypto.encrypt(token);
        if (db.setSecret(room, bot, digest(token), encrypted.ciphertext(), encrypted.nonce()) == 0) {
            throw new NotFoundException("机器人不存在");
        }
        return new NewBot(bot, token);
    }

    private String newToken() {
        byte[] secret = new byte[32];
        RANDOM.nextBytes(secret);
        return HexFormat.of().formatHex(secret);
    }

    public record NewBot(String id, String token) {}
    public record CreatedBot(String id, String token, Bot profile) {}

    public CreatedBot createBot(String me, String room, Profile input) {
        if (input != null && GroupOrcaTwinService.BOT_KIND_ORCA_TWIN.equalsIgnoreCase(input.botKind())) {
            if (groupOrcaTwins == null) throw new IllegalStateException("群聊数字分身服务未初始化");
            Access a = twinRoomAccess(me, room, true);
            String preferredNodeId = input.preferredNodeId() == null || input.preferredNodeId().isBlank()
                    ? null : input.preferredNodeId().trim();
            GroupOrcaTwinService.OwnedOrcaBotMatch owned =
                    groupOrcaTwins.validateOwnedOrcaBot(me, input.orcaBotId(), preferredNodeId);
            String name = clean(input.name(), 60);
            if (name.isEmpty()) name = clean(owned.botName(), 60);
            if (name.isEmpty()) throw new BadRequestException("请填写分身名称");
            for (BotRow existing : Objects.requireNonNullElse(db.orcaTwinBotRows(room), List.<BotRow>of())) {
                if (me.equals(existing.ownerMemberId()) && owned.botId().equals(existing.orcaBotId())) {
                    throw new ConflictException("该数字分身已加入当前会话");
                }
                if (existing.name().equalsIgnoreCase(name)) {
                    throw new ConflictException("当前会话已存在同名的数字分身，请更换名称");
                }
            }
            String description = input.description() == null || input.description().isBlank()
                    ? (a.direct() ? "Orca 数字分身 · 当前会话 @ 召唤" : "Orca 数字分身 · 群内 @ 召唤")
                    : clean(input.description(), 256);
            String color = input.avatarColor() == null ? "#14748a" : profileColor(input.avatarColor());
            byte[] png = profileImage(input.avatarImage());
            String policy = GroupOrcaTwinService.normalizePolicy(input.invokePolicy());
            String allowedJson = encodeAllowedRoomMembers(room, me, input.allowedMemberIds());
            boolean paused = Boolean.TRUE.equals(input.paused());
            String id = UUID.randomUUID().toString().replace("-", "");
            String placeholderHash = digest("orca-twin:" + id + ":" + newToken());
            db.addOrcaTwinBot(
                    room, id, name, description, color, png == null ? 0 : 1, png, placeholderHash,
                    me, owned.botId(), preferredNodeId, policy, allowedJson, paused);
            BotRow saved = db.botRow(room, id);
            Bot profile = saved != null
                    ? groupOrcaTwins.hydrateBots(me, List.of(saved)).get(0)
                    : new Bot(id, name, description, color, png == null ? 0 : 1,
                            GroupOrcaTwinService.BOT_KIND_ORCA_TWIN, me, null, owned.botId(),
                            preferredNodeId, owned.nodeLabel(), policy,
                            groupOrcaTwins.readStringList(allowedJson), paused, false, "offline", !paused);
            return new CreatedBot(id, null, profile);
        }
        Access a = access(me, room, true);
        if (a.direct()) {
            throw new BadRequestException(a.selfChat() ? "自我对话空间不支持普通 Webhook 机器人" : "双人私聊不支持普通 Webhook 机器人");
        }
        requireGroupManager(me, room);
        String name = clean(input.name(), 60);
        if (name.isEmpty()) throw new BadRequestException("请填写机器人名称");
        String id = UUID.randomUUID().toString().replace("-", "");
        Bot profile = new Bot(id, name, "", "#7957ed", 0);
        byte[] png = null;
        if (input.avatarColor() != null) {
            String description = clean(input.description(), 256);
            String color = profileColor(input.avatarColor());
            png = profileImage(input.avatarImage());
            profile = new Bot(id, name, description, color, png == null ? 0 : 1);
        }
        String token = newToken();
        var encrypted = crypto.encrypt(token);
        db.addBot(room, profile, png, digest(token), encrypted.ciphertext(), encrypted.nonce());
        return new CreatedBot(id, token, profile);
    }

    private String encodeAllowedRoomMembers(String room, String ownerId, List<String> rawIds) {
        if (rawIds == null || rawIds.isEmpty() || groupOrcaTwins == null) return null;
        Set<String> roomMembers = new HashSet<>(Objects.requireNonNullElse(db.roomActiveParticipants(room), List.of()));
        LinkedHashSet<String> clean = new LinkedHashSet<>();
        for (String id : rawIds) {
            if (id == null) continue;
            String trimmed = id.trim();
            if (trimmed.isEmpty() || trimmed.equals(ownerId)) continue;
            if (!roomMembers.contains(trimmed)) {
                throw new BadRequestException("白名单成员必须是当前会话中的成员");
            }
            clean.add(trimmed);
        }
        return groupOrcaTwins.writeStringList(clean);
    }

    private static final java.security.SecureRandom RANDOM = new java.security.SecureRandom();
    public void removeBot(String me, String room, String bot) {
        Access a = twinRoomAccess(me, room, true);
        BotRow existing = groupOrcaTwins == null ? null : db.botRow(room, bot);
        if (existing != null && GroupOrcaTwinService.BOT_KIND_ORCA_TWIN.equals(existing.botKind())) {
            boolean isTwinOwner = me.equals(existing.ownerMemberId());
            boolean isGroupManager = !a.direct() && (me.equals(a.ownerId()) || a.groupAdmin());
            if (!isTwinOwner && !isGroupManager) {
                throw new ForbiddenException(a.direct() ? "仅分身主人可移出该数字分身" : "仅分身主人或群主可移出该数字分身");
            }
            groupOrcaTwins.cancelActiveDispatchesForBot(room, bot);
            db.removeBot(room, bot);
            return;
        }
        if (a.direct()) {
            throw new BadRequestException(a.selfChat() ? "自我对话空间不支持普通 Webhook 机器人" : "双人私聊不支持普通 Webhook 机器人");
        }
        requireGroupManager(me,room);
        db.removeBot(room,bot);
    }
    public long notifyBot(String token, String text, String richBody) {
        String body = clean(text,12000);
        if (body.isBlank()) throw new BadRequestException("请填写通知文字");
        String hash = digest(token);
        Hook hook = db.hook(hash);
        if (hook == null) throw new NotFoundException("Webhook 不可用");
        db.lock(hook.roomId());
        Long last = db.lastSeq(hook.roomId());
        if (last == null || db.hook(hash) == null) throw new NotFoundException("Webhook 不可用");
        long seq = last + 1;
        String safeRichBody = ChatRichBodySanitizer.sanitize(richBody);
        db.insertNotification(hook.roomId(),seq,hook.id(),hook.name(),UUID.randomUUID().toString(),body,
                safeRichBody.isEmpty() ? null : safeRichBody);
        advance(hook.roomId(), seq);
        return seq;
    }

    public void removeMembers(String me,String room,List<String> members) {
        Access a = requireGroupManager(me,room);
        Set<String> selected = directory(members);
        for (String member : selected) checkRemoval(me, room, a, member);
        for (String member : selected) db.leave(room,member);
        touchRoom(room);
    }

    private void checkRemoval(String me, String room, Access actor, String member) {
        if (actor.ownerId().equalsIgnoreCase(member.strip())) throw new BadRequestException("不能移除群主");
        if (!me.equals(actor.ownerId()) && !me.equals(member)) {
            Access target = access(member, room, false);
            if (target.groupAdmin()) throw new ForbiddenException("仅群主可以移除管理员");
        }
    }

    public void settings(String me, String room, Settings input) {
        Access a = access(me, room, true);
        db.preferences(room, me, input.pinned(), input.muted());
        touchInbox();
        if (input.title() == null && input.invite() == null && input.remove() == null) return;
        if (a.direct()) throw new BadRequestException("请另建群聊，私聊历史不会带入群聊");
        if (!me.equals(a.ownerId()) && !a.groupAdmin() && (input.title() != null || input.invite() != null || !me.equals(input.remove())))
            throw new ForbiddenException("需要群主或群管理员权限");
        if (input.title() != null) {
            String title = clean(input.title(), 80);
            if (title.isEmpty()) throw new BadRequestException("请填写群名");
            db.rename(room, title);
        }
        if (input.invite() != null) {
            for (String id : directory(input.invite())) db.join(room, id, a.lastSeq());
        }
        if (input.remove() != null) {
            checkRemoval(me, room, a, input.remove());
            db.leave(room, input.remove());
        }
        touchRoom(room);
    }

    @Transactional(readOnly = true)
    public Page page(String me, String room, long before, String query) {
        Access a = access(me, room, false);
        List<Message> list = new ArrayList<>(db.messages(room, me, before, clean(query, 120)));
        Collections.reverse(list);
        if (list.isEmpty()) return new Page(list, List.of(), List.of(), List.of(), List.of());
        List<Long> seqs = list.stream().map(Message::seq).toList();
        Map<Long, cn.wayuwa.wao.dto.ChatBranchDtos.ThreadSummary> summaries =
                buildThreadSummaries(room, me, a.joinedSeq(), list, false);
        if (!summaries.isEmpty()) {
            list = list.stream()
                    .map(m -> {
                        var summary = summaries.get(m.seq());
                        return summary == null ? m : m.withThreadSummary(summary);
                    })
                    .toList();
        }
        List<AttachmentMeta> extras = db.messageAttachments(room, seqs);
        List<cn.wayuwa.wao.dto.MessageConversionDto> convs = conversions == null
                ? List.of() : conversions.hydrateForPage(me, room, seqs);
        ChatAskAiService askService = chatAskAi == null ? null : chatAskAi.getIfAvailable();
        List<cn.wayuwa.wao.dto.ChatAskAiDtos.AiAskDto> asks = askService == null
                ? List.of() : askService.hydrateForPage(me, room, seqs);
        return new Page(list, db.reactions(room, seqs), extras == null ? List.of() : extras,
                convs == null ? List.of() : convs, asks == null ? List.of() : asks);
    }

    /** 读取单条根消息的独立分支消息流（chat-branch-v1）。 */
    @Transactional(readOnly = true)
    public cn.wayuwa.wao.dto.ChatBranchDtos.ThreadPage threadMessages(
            String me, String room, long rootSeq, Long before, Integer limit) {
        Access a = access(me, room, false);
        visible(a, rootSeq);
        MessageBranchInfo rootInfo = db.messageBranchInfo(room, rootSeq);
        if (rootInfo == null) throw new NotFoundException("消息不可见");
        if (rootInfo.threadRootSeq() != null) {
            throw new BadRequestException("不支持二级子分支，请在当前分支内直接回复");
        }
        Message rootMessage = db.messageBySeq(room, me, rootSeq);
        if (rootMessage == null) throw new NotFoundException("消息不可见");

        Message originQuestion = null;
        if (rootMessage.replySeq() != null
                && rootMessage.replySeq() > a.joinedSeq()
                && rootMessage.senderId() != null
                && rootMessage.senderId().startsWith("bot:")) {
            originQuestion = db.messageBySeq(room, me, rootMessage.replySeq());
        }

        int pageSize = limit == null ? 50 : Math.max(1, Math.min(100, limit));
        long cursor = before == null || before <= 0 ? Long.MAX_VALUE : before;
        List<Message> fetched = new ArrayList<>(
                Objects.requireNonNullElse(db.threadMessages(room, me, rootSeq, cursor, pageSize + 1), List.of()));
        boolean hasMore = fetched.size() > pageSize;
        if (hasMore) {
            fetched = new ArrayList<>(fetched.subList(0, pageSize));
        }
        Collections.reverse(fetched);

        cn.wayuwa.wao.dto.ChatBranchDtos.ThreadSummary summary =
                buildThreadSummaries(room, me, a.joinedSeq(), List.of(rootMessage), true).get(rootSeq);
        Message rootWithSummary = summary != null && (summary.replyCount() > 0 || summary.generating())
                ? rootMessage.withThreadSummary(summary)
                : rootMessage;

        LinkedHashSet<Long> allSeqs = new LinkedHashSet<>();
        allSeqs.add(rootMessage.seq());
        if (originQuestion != null) allSeqs.add(originQuestion.seq());
        for (Message m : fetched) allSeqs.add(m.seq());
        List<Long> seqList = new ArrayList<>(allSeqs);

        List<Reaction> reactions = Objects.requireNonNullElse(db.reactions(room, seqList), List.of());
        List<AttachmentMeta> attachments = Objects.requireNonNullElse(db.messageAttachments(room, seqList), List.of());
        List<cn.wayuwa.wao.dto.MessageConversionDto> convs = conversions == null
                ? List.of() : Objects.requireNonNullElse(conversions.hydrateForPage(me, room, seqList), List.of());
        ChatAskAiService askService = chatAskAi == null ? null : chatAskAi.getIfAvailable();
        List<cn.wayuwa.wao.dto.ChatAskAiDtos.AiAskDto> asks = askService == null
                ? List.of() : Objects.requireNonNullElse(askService.hydrateForPage(me, room, seqList), List.of());

        String threadTitle = db.threadStateTitle(room, rootSeq);
        ThreadParticipantState tp = db.threadParticipantState(room, rootSeq, me);
        long latestSeq = summary == null ? 0L : summary.latestSeq();
        boolean completed = tp != null && tp.completedSeq() != null && latestSeq > 0 && tp.completedSeq() >= latestSeq;
        boolean archived = tp != null && tp.archived();
        boolean pinned = tp != null && tp.pinned();
        boolean muted = tp != null && tp.muted();
        boolean flagged = tp != null && tp.flagged();

        List<cn.wayuwa.wao.dto.ChatBranchDtos.ThreadParticipantReadDto> participants =
                buildThreadParticipants(room, a, rootInfo, rootSeq);

        return new cn.wayuwa.wao.dto.ChatBranchDtos.ThreadPage(
                rootWithSummary, originQuestion, fetched, hasMore, summary,
                reactions, attachments, convs, asks,
                threadTitle, participants, completed, archived, pinned, muted, flagged);
    }

    private List<cn.wayuwa.wao.dto.ChatBranchDtos.ThreadParticipantReadDto> buildThreadParticipants(
            String room, Access access, MessageBranchInfo rootInfo, long rootSeq) {
        List<ThreadParticipantReadRow> allReads = Objects.requireNonNullElse(
                db.threadParticipantReads(room, rootSeq), List.of());
        if (allReads.isEmpty()) return List.of();
        if (access.direct() && !access.selfChat()) {
            return allReads.stream()
                    .map(r -> new cn.wayuwa.wao.dto.ChatBranchDtos.ThreadParticipantReadDto(
                            r.memberId(), r.name(), r.joinedSeq(), r.readSeq()))
                    .toList();
        }
        Set<String> relevantIds = new HashSet<>();
        if (rootInfo.senderId() != null && !rootInfo.senderId().isBlank() && !rootInfo.senderId().startsWith("bot:")) {
            relevantIds.add(rootInfo.senderId());
        }
        List<ThreadReplyParticipantHint> hints = Objects.requireNonNullElse(
                db.threadReplyParticipantHints(room, rootSeq, access.joinedSeq()), List.of());
        boolean hasAnyAt = false;
        for (ThreadReplyParticipantHint hint : hints) {
            if (hint == null) continue;
            if (hint.senderId() != null && !hint.senderId().isBlank() && !hint.senderId().startsWith("bot:")) {
                relevantIds.add(hint.senderId());
            }
            if (hint.body() != null && (hint.body().contains("@") || hint.body().contains("＠"))) {
                hasAnyAt = true;
            }
        }
        if (hasAnyAt) {
            List<MentionMember> mentionCandidates = allReads.stream()
                    .map(r -> new MentionMember(r.memberId(), r.name()))
                    .toList();
            List<Bot> roomBots = db.bots(room);
            List<String> botNames = roomBots == null ? List.of() : roomBots.stream()
                    .filter(b -> b != null && b.name() != null && !b.name().isBlank())
                    .map(b -> b.name().trim())
                    .toList();
            for (ThreadReplyParticipantHint hint : hints) {
                if (hint == null || hint.body() == null
                        || (!hint.body().contains("@") && !hint.body().contains("＠"))) continue;
                for (MentionMember m : resolveMentionedMembers(hint.body(), null, mentionCandidates, botNames)) {
                    relevantIds.add(m.memberId());
                }
            }
        }
        return allReads.stream()
                .filter(r -> relevantIds.contains(r.memberId()))
                .map(r -> new cn.wayuwa.wao.dto.ChatBranchDtos.ThreadParticipantReadDto(
                        r.memberId(), r.name(), r.joinedSeq(), r.readSeq()))
                .toList();
    }

    /** 推进当前成员在指定分支的独立已读游标并广播 {@code thread_read} SSE。 */
    public void readThread(String me, String room, long rootSeq, long seq) {
        Access a = access(me, room, true);
        validateThreadRoot(room, a, rootSeq);
        visible(a, seq);
        db.upsertThreadRead(room, rootSeq, me, seq);
        ThreadParticipantState tp = db.threadParticipantState(room, rootSeq, me);
        long effectiveReadSeq = tp == null ? seq : Math.max(seq, tp.readSeq());
        touchRoom(room);
        events.publishEvent(new ConversationThreadReadEvent(
                room, rootSeq, me, effectiveReadSeq, roomMutationVersion(room)));
    }

    /** 更新当前成员对指定分支的完成/归档/置顶/免打扰/标记/手动未读状态，并推送 {@code thread_organized} SSE 给本人多端。 */
    public void organizeThread(
            String me, String room, long rootSeq,
            cn.wayuwa.wao.dto.ChatBranchDtos.ThreadOrganizationRequest input) {
        Access a = access(me, room, true);
        validateThreadRoot(room, a, rootSeq);
        ThreadStateRow ts = db.threadState(room, rootSeq);
        long threadLastSeq = ts != null && ts.lastSeq() > 0 ? ts.lastSeq() : rootSeq;
        Boolean completed = input == null ? null : input.completed();
        Boolean archived = input == null ? null : input.archived();
        Boolean pinned = input == null ? null : input.pinned();
        Boolean muted = input == null ? null : input.muted();
        Boolean flagged = input == null ? null : input.flagged();
        Boolean unread = input == null ? null : input.unread();

        boolean shouldAdvanceRead = Boolean.TRUE.equals(completed)
                || Boolean.TRUE.equals(archived)
                || Boolean.FALSE.equals(unread);
        long advanceReadSeq = shouldAdvanceRead ? threadLastSeq : a.joinedSeq();
        Boolean effectiveManualUnread = (Boolean.TRUE.equals(completed) || Boolean.TRUE.equals(archived))
                ? Boolean.FALSE : unread;
        Long insertCompletedSeq = Boolean.TRUE.equals(completed) ? threadLastSeq : null;

        db.upsertThreadOrganization(
                room, rootSeq, me,
                advanceReadSeq,
                completed, threadLastSeq, insertCompletedSeq,
                archived, pinned, muted, flagged, effectiveManualUnread);
        touchRoom(room);

        ThreadParticipantState tp = db.threadParticipantState(room, rootSeq, me);
        boolean isCompleted = tp != null && tp.completedSeq() != null && tp.completedSeq() >= threadLastSeq;
        boolean isArchived = tp != null && tp.archived();
        boolean isPinned = tp != null && tp.pinned();
        boolean isMuted = tp != null && tp.muted();
        boolean isFlagged = tp != null && tp.flagged();
        boolean isManualUnread = tp != null && tp.manualUnread();
        long currentReadSeq = tp == null ? advanceReadSeq : tp.readSeq();
        events.publishEvent(new ConversationThreadOrganizedEvent(
                room, rootSeq, me,
                isCompleted, isArchived, isPinned, isMuted, isFlagged, isManualUnread,
                currentReadSeq, roomMutationVersion(room)));
    }

    /** 更新指定分支的可选自定义标题（去首尾空格，≤40 字，空串清空为 null），并推送 {@code thread_summary} SSE。 */
    public void updateThreadMeta(
            String me, String room, long rootSeq,
            cn.wayuwa.wao.dto.ChatBranchDtos.ThreadMetaRequest input) {
        Access a = access(me, room, true);
        validateThreadRoot(room, a, rootSeq);
        String raw = input == null ? null : input.title();
        String cleaned = raw == null ? "" : raw.strip();
        if (cleaned.length() > 40) {
            throw new BadRequestException("分支标题不能超过 40 字");
        }
        String finalTitle = cleaned.isEmpty() ? null : cleaned;
        db.upsertThreadTitle(room, rootSeq, finalTitle);
        syncThreadState(room, rootSeq);
        touchRoom(room);
        events.publishEvent(new ConversationThreadChangedEvent(
                room, rootSeq, null, "meta_updated", System.nanoTime()));
    }

    private void validateThreadRoot(String room, Access a, long rootSeq) {
        visible(a, rootSeq);
        MessageBranchInfo rootInfo = db.messageBranchInfo(room, rootSeq);
        if (rootInfo == null) throw new NotFoundException("消息不可见");
        if (rootInfo.threadRootSeq() != null) {
            throw new BadRequestException("不支持二级子分支，请在当前分支内直接回复");
        }
    }

    /** 供 SSE 事件流与内部查询计算单条根消息的分支摘要。 */
    @Transactional(readOnly = true)
    public cn.wayuwa.wao.dto.ChatBranchDtos.ThreadSummary computeThreadSummary(String room, long joinedSeq, long rootSeq) {
        MessageBranchInfo rootInfo = db.messageBranchInfo(room, rootSeq);
        if (rootInfo == null || rootInfo.threadRootSeq() != null) return null;
        String rootSenderId = rootInfo.senderId() != null
                ? rootInfo.senderId()
                : (rootInfo.botId() != null ? "bot:" + rootInfo.botId() : "");
        String rootAuthor = rootInfo.botName() != null ? rootInfo.botName() : "";
        Message stub = new Message(
                rootInfo.seq(), rootSenderId, rootAuthor, "", rootInfo.replySeq(), null,
                null, null, null, 0, rootInfo.recalled(), null, null, null, null, null,
                false, false, 0, null, rootInfo.metaJson(), false, null, null);
        return buildThreadSummaries(room, joinedSeq, List.of(stub), true).get(rootSeq);
    }

    private Map<Long, cn.wayuwa.wao.dto.ChatBranchDtos.ThreadSummary> buildThreadSummaries(
            String room, long joinedSeq, List<Message> roots, boolean includeEmpty) {
        return buildThreadSummaries(room, null, joinedSeq, roots, includeEmpty);
    }

    private Map<Long, cn.wayuwa.wao.dto.ChatBranchDtos.ThreadSummary> buildThreadSummaries(
            String room, String me, long joinedSeq, List<Message> roots, boolean includeEmpty) {
        if (roots == null || roots.isEmpty()) return Map.of();
        List<Long> rootSeqs = roots.stream().map(Message::seq).distinct().toList();
        List<ThreadMetaRow> rows = Objects.requireNonNullElse(
                db.threadReplyMetaForRoots(room, joinedSeq, rootSeqs), List.of());
        Map<Long, List<ThreadMetaRow>> repliesByRoot = new HashMap<>();
        boolean hasAnyAiReply = false;
        for (ThreadMetaRow row : rows) {
            if (row == null || row.threadRootSeq() == null || row.recalled()) continue;
            repliesByRoot.computeIfAbsent(row.threadRootSeq(), ignored -> new ArrayList<>()).add(row);
            if (ChatAskAiService.BOT_ID.equals(row.botId())) {
                hasAnyAiReply = true;
            }
        }
        Set<Long> activeAiRoots = Set.of();
        if (hasAnyAiReply) {
            List<Long> active = db.activeAiAskThreadRoots(room, rootSeqs);
            if (active != null && !active.isEmpty()) {
                activeAiRoots = new HashSet<>(active);
            }
        }
        Map<Long, ThreadParticipantState> tpByRoot = new HashMap<>();
        if (me != null && !me.isBlank() && (!repliesByRoot.isEmpty() || includeEmpty)) {
            List<Long> queryRoots = includeEmpty ? rootSeqs : new ArrayList<>(repliesByRoot.keySet());
            if (!queryRoots.isEmpty()) {
                List<ThreadParticipantState> tpRows = db.threadParticipantStatesForRoots(room, me, queryRoots);
                if (tpRows != null) {
                    for (ThreadParticipantState tp : tpRows) {
                        if (tp != null) tpByRoot.put(tp.rootSeq(), tp);
                    }
                }
            }
        }
        Map<Long, cn.wayuwa.wao.dto.ChatBranchDtos.ThreadSummary> result = new HashMap<>();
        for (Message root : roots) {
            List<ThreadMetaRow> replies = repliesByRoot.getOrDefault(root.seq(), List.of());
            int replyCount = replies.size();
            boolean boundAi = false;
            String boundTwinBotId = null;
            String boundTwinName = null;
            boolean generating = activeAiRoots.contains(root.seq());

            if (("bot:" + ChatAskAiService.BOT_ID).equals(root.senderId())) {
                boundAi = true;
            } else if (root.senderId() != null && root.senderId().startsWith("bot:")) {
                Map<String, Object> rootMeta = parseMetaJson(root.metaJson());
                if ("orca_twin".equals(rootMeta.get("kind"))) {
                    Object gId = rootMeta.get("groupBotId");
                    boundTwinBotId = gId instanceof String s && !s.isBlank()
                            ? s.trim() : root.senderId().substring(4);
                    Object bName = rootMeta.get("botName");
                    boundTwinName = bName instanceof String s && !s.isBlank()
                            ? s.trim() : root.author();
                }
            }

            java.time.LocalDateTime latestReplyAt = null;
            long latestSeq = 0L;
            for (ThreadMetaRow reply : replies) {
                if (reply.seq() > latestSeq) {
                    latestSeq = reply.seq();
                }
                if (reply.createdAt() != null
                        && (latestReplyAt == null || reply.createdAt().isAfter(latestReplyAt))) {
                    latestReplyAt = reply.createdAt();
                }
                if (ChatAskAiService.BOT_ID.equals(reply.botId())) {
                    boundAi = true;
                }
                Map<String, Object> meta = parseMetaJson(reply.metaJson());
                if ("orca_twin".equals(meta.get("kind"))) {
                    Object gId = meta.get("groupBotId");
                    if (gId instanceof String s && !s.isBlank()) {
                        boundTwinBotId = s.trim();
                    } else if (reply.botId() != null && !reply.botId().isBlank()) {
                        boundTwinBotId = reply.botId().trim();
                    }
                    Object bName = meta.get("botName");
                    if (bName instanceof String s && !s.isBlank()) {
                        boundTwinName = s.trim();
                    } else if (reply.author() != null && !reply.author().isBlank()) {
                        boundTwinName = reply.author().trim();
                    }
                    Object st = meta.get("state");
                    if (st instanceof String s
                            && ("queued".equals(s) || "offline_queued".equals(s) || "running".equals(s))) {
                        generating = true;
                    }
                }
            }

            if (!includeEmpty && replyCount == 0 && !generating) continue;

            LinkedHashSet<String> names = new LinkedHashSet<>();
            for (int i = replies.size() - 1; i >= 0 && names.size() < 4; i--) {
                String author = replies.get(i).author();
                if (author != null && !author.isBlank()) {
                    names.add(author.trim());
                }
            }

            long unread = 0L;
            boolean completed = false;
            boolean archived = false;
            if (me != null && !me.isBlank()) {
                ThreadParticipantState tp = tpByRoot.get(root.seq());
                long effectiveReadSeq = tp == null ? joinedSeq : tp.readSeq();
                for (ThreadMetaRow reply : replies) {
                    if (reply.seq() > effectiveReadSeq
                            && (reply.senderId() == null || !me.equals(reply.senderId()))) {
                        unread++;
                    }
                }
                completed = tp != null && tp.completedSeq() != null && latestSeq > 0 && tp.completedSeq() >= latestSeq;
                archived = tp != null && tp.archived();
            }

            result.put(root.seq(), new cn.wayuwa.wao.dto.ChatBranchDtos.ThreadSummary(
                    root.seq(),
                    replyCount,
                    List.copyOf(names),
                    latestReplyAt,
                    boundTwinBotId,
                    boundTwinName,
                    boundAi,
                    generating,
                    latestSeq,
                    unread,
                    completed,
                    archived));
        }
        return result;
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> parseMetaJson(String raw) {
        if (raw == null || raw.isBlank()) return Map.of();
        try {
            Map<String, Object> parsed = json().readValue(raw, Map.class);
            return parsed == null ? Map.of() : parsed;
        } catch (Exception ignored) {
            return Map.of();
        }
    }

    private static String normalizeAutoContinueTarget(String raw) {
        if (raw == null || raw.isBlank()) return null;
        String value = raw.trim().toLowerCase(Locale.ROOT);
        return switch (value) {
            case "twin", "ai", "none" -> value;
            default -> throw new BadRequestException("不支持的自动续聊目标");
        };
    }

    public long send(String me, String room, Send input, Upload upload) {
        return send(me, room, input, upload == null ? List.of() : List.of(upload));
    }

    /** 发送带结构化 meta_json 的成员消息（如微信读书金句分享卡），校验会话成员权限并广播 SSE。 */
    public long sendWithMeta(String me, String room, String body, String metaJson) {
        Access a = access(me, room, true);
        String text = clean(body, 12000);
        if (text.isEmpty()) throw new BadRequestException("请填写消息");
        String token = "wrq-" + UUID.randomUUID().toString().replace("-", "");
        long seq = a.lastSeq() + 1;
        db.insertWithMeta(room, seq, me, token, text, metaJson);
        advance(room, seq);
        clearTypingAfterCommit(room, me, a.selfChat());
        return seq;
    }

    /**
     * 以发起人身份写入 1 条 {@code direct-call-v1} 通话状态消息（按 {@code callId} 幂等，0 新表），
     * 推进会话序号并通过 {@code message_updated} SSE 通知客户端立即刷新消息流。
     */
    public long createDirectCallMessage(String initiatorId, String room, String callId, String body, String metaJson) {
        Access a = access(initiatorId, room, true);
        String text = clean(body, 12000);
        if (text.isEmpty()) text = "通话中";
        String token = "dcall-" + callId;
        Long existing = db.sent(room, initiatorId, token);
        if (existing != null) return existing;
        long seq = a.lastSeq() + 1;
        db.insertWithMeta(room, seq, initiatorId, token, text, metaJson);
        advance(room, seq);
        clearTypingAfterCommit(room, initiatorId, a.selfChat());
        events.publishEvent(new ConversationMessageUpdatedEvent(
                room, List.of(seq), "direct_call", roomMutationVersion(room)));
        return seq;
    }

    /**
     * 原地更新同一条 {@code direct-call-v1} 通话消息的 {@code body} 与 {@code meta_json}，
     * 递增 {@code revision} 并通过 {@code message_updated} SSE 广播原位刷新，不新增刷屏气泡。
     */
    public boolean updateDirectCallMessage(String initiatorId, String room, long seq, String body, String metaJson) {
        db.lock(room);
        String text = clean(body, 12000);
        if (text.isEmpty()) text = "通话已结束";
        int updated = db.updateMemberMessageBodyAndMeta(room, seq, initiatorId, text, metaJson);
        if (updated != 1) return false;
        touchRoom(room);
        events.publishEvent(new ConversationMessageUpdatedEvent(
                room, List.of(seq), "direct_call", roomMutationVersion(room)));
        return true;
    }

    public void sendTaskCommentMention(String sender, String recipient, String task, String sub, String comment) {
        if (sender.equals(recipient)) throw new BadRequestException("不能提醒自己");
        String room = create(sender, new Create(List.of(recipient), null, null));
        String token = digest("task-comment-mention:" + task + ":" + comment);
        Access access = access(sender, room, true);
        if (db.sent(room, sender, token) != null) return;
        long seq = access.lastSeq() + 1;
        db.insert(room, seq, sender, token, "任务评论提及", null, null, null);
        db.setTaskCommentSource(room, seq, task, sub, comment);
        advance(room, seq);
        clearTypingAfterCommit(room, sender, access.selfChat());
    }

    @Transactional(readOnly = true)
    public TaskCommentSource taskCommentSource(String me, String room, long seq) {
        visible(access(me, room, false), seq);
        TaskCommentSource source = db.taskCommentSource(room, seq);
        if (source == null) throw new NotFoundException("评论提醒不可用");
        return source;
    }

    public long send(String me, String room, Send input, List<Upload> uploads) {
        List<Upload> files = uploads == null ? List.of() : uploads;
        Access a = access(me, room, true);
        String token = nonce(input.nonce());
        Long sent = db.sent(room, me, token);
        if (sent != null) {
            visible(a, sent);
            return sent;
        }
        String body = clean(input.body(), 12000);
        if (body.isEmpty() && files.isEmpty()) throw new BadRequestException("请填写消息");
        if (input.reply() != null) {
            visible(a, input.reply());
            if (db.isMessageDeleted(room, input.reply())) {
                throw new BadRequestException("原消息已删除，无法引用回复");
            }
        }
        Long threadRootSeq = input.threadRootSeq();
        String autoContinueTarget = normalizeAutoContinueTarget(input.autoContinueTarget());
        if (threadRootSeq != null) {
            if (threadRootSeq <= a.joinedSeq() || threadRootSeq > a.lastSeq()) {
                throw new BadRequestException("分支根消息不存在或不可见");
            }
            MessageBranchInfo rootInfo = db.messageBranchInfo(room, threadRootSeq);
            if (rootInfo == null || rootInfo.recalled()) {
                throw new BadRequestException("分支根消息不存在或已撤回");
            }
            if (rootInfo.threadRootSeq() != null) {
                throw new BadRequestException("不支持二级子分支，请在当前分支内直接回复");
            }
        }
        Set<String> urgent = input.urgentRecipients() == null || input.urgentRecipients().isEmpty()
                ? Set.of() : urgentRecipients(me, room, input.urgentRecipients());
        long seq = a.lastSeq() + 1;
        Upload primary = files.isEmpty() ? null : files.get(0);
        if (threadRootSeq != null) {
            db.insertInThread(room, seq, me, token, body, input.reply(),
                    primary == null ? null : primary.name(), primary == null ? null : primary.type(), threadRootSeq);
        } else {
            db.insert(room, seq, me, token, body, input.reply(),
                    primary == null ? null : primary.name(), primary == null ? null : primary.type());
        }
        String safeRichBody = ChatRichBodySanitizer.sanitize(input.richBody());
        if (!safeRichBody.isEmpty()) {
            db.setRichBody(room, seq, safeRichBody);
        }
        if (primary != null) {
            db.attach(room, seq, primary.bytes());
            for (int i = 1; i < files.size(); i++) {
                Upload extra = files.get(i);
                db.attachExtra(room, seq, i, extra.name(), extra.type(), extra.bytes());
            }
            db.setNextAttachmentIdx(room, seq, files.size());
        }
        for (String recipient : urgent) db.addUrgentRecipient(room, seq, recipient);
        if (threadRootSeq != null) {
            boolean alsoSendToMain = Boolean.TRUE.equals(input.alsoSendToMain());
            if (alsoSendToMain) {
                long mainSyncSeq = seq + 1;
                String mainSyncNonce = deriveMainSyncNonce(token);
                db.insert(room, mainSyncSeq, me, mainSyncNonce, body, threadRootSeq,
                        primary == null ? null : primary.name(), primary == null ? null : primary.type());
                if (!safeRichBody.isEmpty()) {
                    db.setRichBody(room, mainSyncSeq, safeRichBody);
                }
                if (primary != null) {
                    db.attach(room, mainSyncSeq, primary.bytes());
                    for (int i = 1; i < files.size(); i++) {
                        Upload extra = files.get(i);
                        db.attachExtra(room, mainSyncSeq, i, extra.name(), extra.type(), extra.bytes());
                    }
                    db.setNextAttachmentIdx(room, mainSyncSeq, files.size());
                }
                advance(room, mainSyncSeq);
            } else {
                db.advanceSeqOnly(room, seq);
                touchRoom(room);
            }
            syncThreadState(room, threadRootSeq);
            db.upsertThreadRead(room, threadRootSeq, me, seq);
            events.publishEvent(new ConversationThreadChangedEvent(
                    room, threadRootSeq, seq, "created", System.nanoTime()));
            dispatchThreadMentionNotifications(me, room, threadRootSeq, seq, body, a.selfChat());
            clearTypingAfterCommit(room, me, a.selfChat());
            boolean twinTriggered = false;
            if (!a.topic() && groupOrcaTwins != null) {
                twinTriggered = groupOrcaTwins.onHumanBranchMessage(
                        me, room, seq, threadRootSeq, body, input.reply(), a.joinedSeq(),
                        autoContinueTarget, input.autoContinueTwinBotId());
            }
            if (!twinTriggered && "ai".equals(autoContinueTarget)) {
                ChatAskAiService askService = chatAskAi == null ? null : chatAskAi.getIfAvailable();
                if (askService != null) {
                    askService.askInBranch(me, room, seq, threadRootSeq);
                }
            }
            return seq;
        }
        advance(room, seq);
        clearTypingAfterCommit(room, me, a.selfChat());
        if (!a.topic() && groupOrcaTwins != null) {
            groupOrcaTwins.onHumanGroupMessage(
                    me, room, seq, body, input.reply(), a.joinedSeq(),
                    Boolean.TRUE.equals(input.includeRecentContext()));
        }
        return seq;
    }

    private static String deriveMainSyncNonce(String token) {
        if (token.length() <= 58) return token + ":main";
        return "ms_" + token.substring(token.length() - 55) + ":main";
    }

    /**
     * 解析分支回复中的 @真实成员 并写入标准站内 @ 提及通知（0 DB 迁移，复用 internal_notification）。
     * 支持半角 @ 与全角 ＠，边界判定排除邮箱和更长分身名称误命中，自动跳过发送人自己与重复提及。
     */
    private void dispatchThreadMentionNotifications(
            String senderId, String room, long threadRootSeq, long messageSeq, String body, boolean selfChat) {
        if (selfChat || internalNotifications == null || body == null
                || (!body.contains("@") && !body.contains("＠"))) {
            return;
        }
        List<MentionMember> members = db.roomMentionMembers(room);
        if (members == null || members.isEmpty()) return;
        String senderName = members.stream()
                .filter(p -> p != null && senderId.equals(p.memberId()) && p.name() != null && !p.name().isBlank())
                .map(MentionMember::name)
                .findFirst()
                .orElse("成员");
        List<Bot> roomBots = db.bots(room);
        List<String> botNames = roomBots == null ? List.of() : roomBots.stream()
                .filter(b -> b != null && b.name() != null && !b.name().isBlank())
                .map(b -> b.name().trim())
                .toList();
        List<MentionMember> mentioned = resolveMentionedMembers(body, senderId, members, botNames);
        if (mentioned.isEmpty()) return;
        String targetPath = "/communication?room=" + room
                + "&message=" + threadRootSeq
                + "&threadRootSeq=" + threadRootSeq
                + "&rootSeq=" + threadRootSeq
                + "&messageSeq=" + messageSeq;
        String excerpt = body.replaceAll("\\s+", " ").trim();
        if (excerpt.length() > 160) {
            excerpt = excerpt.substring(0, 160) + "…";
        }
        String title = senderName + " 在分支回复中 @ 了你";
        for (MentionMember recipient : mentioned) {
            String eventId = "mention-thread:" + digest("thread-mention:" + room + ":" + threadRootSeq
                    + ":" + messageSeq + ":" + recipient.memberId()).substring(0, 32);
            internalNotifications.publishThreadMention(eventId, recipient.memberId(), title, excerpt, targetPath);
        }
    }

    static List<MentionMember> resolveMentionedMembers(
            String body, String senderId, List<MentionMember> participants, List<String> botNames) {
        if (body == null || body.isBlank() || participants == null || participants.isEmpty()) return List.of();
        List<String> longerBotNames = botNames == null ? List.of() : botNames.stream()
                .filter(n -> n != null && !n.isBlank())
                .sorted(Comparator.comparingInt(String::length).reversed())
                .toList();
        List<MentionMember> result = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        for (MentionMember person : participants) {
            if (person == null || person.memberId() == null || person.memberId().equals(senderId)) continue;
            if (person.name() == null || person.name().isBlank()) continue;
            if (!seen.contains(person.memberId()) && containsChatMention(body, person.name().trim(), longerBotNames)) {
                seen.add(person.memberId());
                result.add(person);
            }
        }
        return result;
    }

    static boolean containsChatMention(String text, String memberName, List<String> excludedLongerNames) {
        if (text == null || text.isBlank() || memberName == null || memberName.isBlank()) return false;
        for (char trigger : new char[] {'@', '＠'}) {
            String token = trigger + memberName;
            int from = 0;
            while (true) {
                int pos = text.indexOf(token, from);
                if (pos < 0) break;
                boolean validPrefix = pos == 0 || isMentionPrefixBoundary(text.charAt(pos - 1));
                int end = pos + token.length();
                boolean validSuffix = end >= text.length() || isMentionSuffixBoundary(text.charAt(end));
                if (validPrefix && validSuffix && !matchedByLongerExcludedName(text, pos, trigger, memberName, excludedLongerNames)) {
                    return true;
                }
                from = pos + 1;
            }
        }
        return false;
    }

    private static boolean matchedByLongerExcludedName(
            String text, int pos, char trigger, String memberName, List<String> excludedLongerNames) {
        if (excludedLongerNames == null || excludedLongerNames.isEmpty()) return false;
        for (String excluded : excludedLongerNames) {
            if (excluded.length() <= memberName.length()) continue;
            String excludedToken = trigger + excluded;
            if (text.startsWith(excludedToken, pos)) {
                int end = pos + excludedToken.length();
                if (end >= text.length() || isMentionSuffixBoundary(text.charAt(end))) {
                    return true;
                }
            }
        }
        return false;
    }

    private static boolean isMentionPrefixBoundary(char ch) {
        return !(Character.isLetterOrDigit(ch) && ch < 128)
                && ch != '.' && ch != '_' && ch != '%' && ch != '+' && ch != '-' && ch != '@' && ch != '＠';
    }

    private static boolean isMentionSuffixBoundary(char ch) {
        if (Character.isWhitespace(ch)) return true;
        int type = Character.getType(ch);
        return type == Character.CONNECTOR_PUNCTUATION
                || type == Character.DASH_PUNCTUATION
                || type == Character.START_PUNCTUATION
                || type == Character.END_PUNCTUATION
                || type == Character.INITIAL_QUOTE_PUNCTUATION
                || type == Character.FINAL_QUOTE_PUNCTUATION
                || type == Character.OTHER_PUNCTUATION
                || type == Character.MATH_SYMBOL
                || type == Character.CURRENCY_SYMBOL
                || type == Character.MODIFIER_SYMBOL
                || type == Character.OTHER_SYMBOL;
    }

    private Set<String> urgentRecipients(String me, String room, List<String> requested) {
        if (requested == null || requested.isEmpty()) throw new BadRequestException("请选择加急收件人");
        Set<String> recipients = new LinkedHashSet<>(requested);
        if (recipients.contains(null) || !new HashSet<>(db.urgentCandidates(room, me)).containsAll(recipients)) {
            throw new BadRequestException("加急收件人必须是当前会话中的其他成员");
        }
        return recipients;
    }

    public void makeUrgent(String me, String room, long seq, List<String> requested) {
        visible(access(me, room, true), seq);
        if (!db.canUrgentMessage(room, seq, me)) throw new ForbiddenException("只能加急自己发送的消息");
        for (String recipient : urgentRecipients(me, room, requested)) {
            db.addUrgentRecipient(room, seq, recipient);
        }
        touchRoom(room);
    }

    public void acknowledgeUrgent(String me, String room, long seq) {
        visible(access(me, room, true), seq);
        db.acknowledgeUrgent(room, seq, me);
        touchInbox();
    }

    public void read(String me, String room, long seq) {
        visible(access(me, room, true), seq);
        db.read(room, me, seq);
        touchInbox();
    }

    private static final Pattern IMAGE_INDEX = Pattern.compile("\\sdata-chat-attachment=\"([0-9]+)\"");
    private static final Pattern IMAGE_EXT = Pattern.compile("(?i).*\\.(?:png|jpe?g|gif|webp)$");
    private static List<Integer> inlineIndices(String html) {
        List<Integer> indices = new ArrayList<>();
        var matcher = IMAGE_INDEX.matcher(Objects.toString(html, ""));
        while (matcher.find()) {
            try {
                indices.add(Integer.parseInt(matcher.group(1)));
            } catch (NumberFormatException error) {
                throw new ConflictException("图片与原消息或上传内容不匹配，请核对后重试");
            }
        }
        return indices;
    }

    private static boolean isImageAttachment(String fileName, String mediaType) {
        return (mediaType != null && mediaType.startsWith("image/"))
                || (fileName != null && IMAGE_EXT.matcher(fileName.strip()).matches());
    }

    public void change(String me, String room, long seq, Change input) {
        change(me, room, seq, input, List.of());
    }

    public void change(String me, String room, long seq, Change input, List<Upload> images) {
        List<Upload> newImages = images == null ? List.of() : images;
        List<Integer> rawRemove = input.removeAttachments() == null ? List.of() : input.removeAttachments();
        if (input.recall() && (!newImages.isEmpty() || !rawRemove.isEmpty()))
            throw new BadRequestException("撤回时不能修改图片");
        visible(access(me, room, true), seq);
        if (!input.recall() && db.taskCommentSource(room, seq) != null)
            throw new BadRequestException("请到原任务编辑评论");
        String text = input.recall() ? "" : clean(input.body(), 12000);
        String html = input.recall() ? "" : ChatRichBodySanitizer.sanitize(input.richBody());
        int first = 0;
        int nextIdx = 0;
        Set<Integer> removeSet = new LinkedHashSet<>();
        if (!input.recall()) {
            OwnEditState state = db.ownEditState(room, seq, me);
            if (state == null)
                throw new ConflictException("仅能修改自己的消息，或原消息已变化，请核对后重试");
            List<ExistingAttachment> existing = Objects.requireNonNullElse(db.existingAttachments(room, seq), List.of());
            Map<Integer, ExistingAttachment> existingByIdx = new HashMap<>();
            int maxExistingIdx = -1;
            for (ExistingAttachment item : existing) {
                existingByIdx.put(item.idx(), item);
                if (item.idx() > maxExistingIdx) maxExistingIdx = item.idx();
            }
            nextIdx = Math.max(state.nextAttachmentIdx(), maxExistingIdx + 1);
            first = nextIdx;
            Set<Integer> originalInlineSet = new HashSet<>(inlineIndices(state.richBody()));
            for (Integer idx : rawRemove) {
                if (idx == null || idx < 0 || !removeSet.add(idx) || !existingByIdx.containsKey(idx))
                    throw new ConflictException("图片与原消息或上传内容不匹配，请核对后重试");
                ExistingAttachment target = existingByIdx.get(idx);
                if (!originalInlineSet.contains(idx) && !isImageAttachment(target.fileName(), target.mediaType()))
                    throw new BadRequestException("仅支持移除图片附件");
            }
            int keptCount = existing.size() - removeSet.size();
            long keptBytes = existing.stream()
                    .filter(item -> !removeSet.contains(item.idx()))
                    .mapToLong(ExistingAttachment::bytes)
                    .sum();
            Set<Integer> required = new HashSet<>(originalInlineSet);
            required.removeAll(removeSet);
            if (!newImages.isEmpty()) {
                if (keptCount + newImages.size() > 20)
                    throw new BadRequestException("单条消息最多添加 20 个附件");
                if (first + newImages.size() > 10000)
                    throw new BadRequestException("单条消息图片编辑次数已达上限");
                long total = keptBytes;
                for (int i = 0; i < newImages.size(); i++) {
                    Upload image = newImages.get(i);
                    if (!image.type().startsWith("image/"))
                        throw new BadRequestException("仅支持 PNG、JPEG、GIF 和 WebP 图片");
                    total += image.bytes().length;
                    required.add(first + i);
                }
                if (total > 60L * 1024 * 1024)
                    throw new BadRequestException("单条消息附件总大小不能超过 60 MB");
            }
            List<Integer> submitted = inlineIndices(html);
            Set<Integer> submittedSet = new HashSet<>(submitted);
            if (submittedSet.size() != submitted.size())
                throw new ConflictException("图片与原消息或上传内容不匹配，请核对后重试");
            Set<Integer> allowed = new HashSet<>(required);
            for (ExistingAttachment item : existing) {
                if (!removeSet.contains(item.idx()) && isImageAttachment(item.fileName(), item.mediaType()))
                    allowed.add(item.idx());
            }
            if (!submittedSet.containsAll(required) || !allowed.containsAll(submittedSet))
                throw new ConflictException("图片与原消息或上传内容不匹配，请核对后重试");
            if (text.isBlank() && keptCount + newImages.size() == 0)
                throw new BadRequestException("消息不能为空");
        }
        if (db.change(room, seq, me, input.revision(), text, input.recall()) != 1)
            throw new ConflictException("仅能修改自己的消息，或原消息已变化，请核对后重试");
        if (!html.isEmpty()) db.setRichBody(room, seq, html);
        if (!input.recall()) {
            if (!removeSet.isEmpty()) {
                if (removeSet.contains(0)) {
                    db.dropPrimaryAttachment(room, seq);
                    db.clearPrimaryFile(room, seq);
                }
                List<Integer> removedExtras = removeSet.stream().filter(idx -> idx > 0).toList();
                if (!removedExtras.isEmpty()) db.dropExtraAttachmentsByIndices(room, seq, removedExtras);
                db.dropMaterialChatReferences(room, seq, new ArrayList<>(removeSet));
                if (previewCache != null) {
                    for (Integer removedIdx : removeSet) {
                        previewCache.invalidateByPrefix("chat:" + room + ":" + seq + ":" + removedIdx + ":");
                    }
                }
            }
            for (int i = 0; i < newImages.size(); i++) {
                Upload image = newImages.get(i);
                int idx = first + i;
                if (idx == 0) {
                    db.setPrimaryFile(room, seq, image.name(), image.type());
                    db.attach(room, seq, image.bytes());
                } else {
                    db.attachExtra(room, seq, idx, image.name(), image.type(), image.bytes());
                }
            }
            if (!removeSet.isEmpty() || !newImages.isEmpty()) {
                db.setNextAttachmentIdx(room, seq, Math.max(nextIdx, first + newImages.size()));
            }
        }
        if (input.recall()) {
            db.dropMessageAttachments(room, seq);
            db.clearReactions(room, seq, null);
            if (conversions != null) conversions.clearForMessage(room, seq);
            if (previewCache != null) {
                previewCache.invalidateByPrefix("chat:" + room + ":" + seq + ":");
            }
        }
        Long branchRoot = db.messageThreadRootSeq(room, seq);
        if (branchRoot != null && branchRoot > 0) {
            syncThreadState(room, branchRoot);
            events.publishEvent(new ConversationThreadChangedEvent(
                    room, branchRoot, seq, input.recall() ? "recalled" : "edited", System.nanoTime()));
        }
        touchRoom(room);
    }

    private static final int MAX_DELETE_BATCH_SEQS = 100;

    /**
     * 软删除房间内一条或多条可见消息（私聊、自聊与群聊内所有活跃成员均可删除任意可见消息，不限时间，含已撤回占位行）。
     * 完整保留数据库原消息正文、附件、回应与转存记录，不回退 {@code im_room.last_seq}。
     */
    public DeleteMessagesResult deleteMessages(String me, String room, List<Long> rawSeqs) {
        if (rawSeqs == null || rawSeqs.isEmpty()) {
            throw new BadRequestException("请选择要删除的消息");
        }
        TreeSet<Long> unique = new TreeSet<>();
        for (Long seq : rawSeqs) {
            if (seq == null || seq <= 0) {
                throw new BadRequestException("请选择要删除的消息");
            }
            unique.add(seq);
        }
        if (unique.isEmpty() || unique.size() > MAX_DELETE_BATCH_SEQS) {
            throw new BadRequestException("单次最多删除 " + MAX_DELETE_BATCH_SEQS + " 条消息");
        }
        List<Long> seqs = List.copyOf(unique);
        db.lock(room);
        Access a = access(me, room, false);
        if (db.dissolved(room)) {
            throw new NotFoundException("会话不存在或已退出");
        }
        for (Long seq : seqs) {
            if (seq <= a.joinedSeq() || seq > a.lastSeq()) {
                throw new NotFoundException("部分消息不存在或不可见");
            }
        }
        List<DeleteCandidate> candidates = Objects.requireNonNullElse(
                db.findDeleteCandidates(room, seqs), List.of());
        if (candidates.size() != seqs.size()) {
            throw new NotFoundException("部分消息不存在或不可见");
        }
        List<Long> toDeleteSeqs = new ArrayList<>();
        List<Long> alreadyDeletedSeqs = new ArrayList<>();
        Map<Long, Long> deletedThreadLatestSeqByRoot = new LinkedHashMap<>();
        for (DeleteCandidate candidate : candidates) {
            if (candidate.deleted()) {
                alreadyDeletedSeqs.add(candidate.seq());
            } else {
                toDeleteSeqs.add(candidate.seq());
                if (candidate.threadRootSeq() != null && candidate.threadRootSeq() > 0) {
                    deletedThreadLatestSeqByRoot.put(candidate.threadRootSeq(), candidate.seq());
                }
            }
        }
        if (!toDeleteSeqs.isEmpty()) {
            db.softDeleteMessages(room, me, toDeleteSeqs);
            if (previewCache != null) {
                for (Long seq : toDeleteSeqs) {
                    previewCache.invalidateByPrefix("chat:" + room + ":" + seq + ":");
                }
            }
            for (var entry : deletedThreadLatestSeqByRoot.entrySet()) {
                syncThreadState(room, entry.getKey());
                events.publishEvent(new ConversationThreadChangedEvent(
                        room, entry.getKey(), entry.getValue(), "deleted", System.nanoTime()));
            }
            touchRoom(room);
            events.publishEvent(new ConversationMessageUpdatedEvent(
                    room, List.copyOf(toDeleteSeqs), "deleted", System.currentTimeMillis()));
        }
        long latestVisibleSeq = db.latestVisibleSeq(room, a.joinedSeq());
        return new DeleteMessagesResult(
                room, List.copyOf(toDeleteSeqs), List.copyOf(alreadyDeletedSeqs), latestVisibleSeq);
    }

    private static final int MAX_OWN_REACTIONS = 20;

    private static final Set<String> DEFAULT_REACTIONS = Set.of(
        "👌 👍 🙏 💪 🫰 👏 🤜 🙌 ✅ 😀 😊 😄 😁 😆 😅 😂 🤣 🥰 😜 😎 🤓 😏 🤪 🥺 😭 😳 🤫 🫡 😒 🤧 😚 🫢 🙄 🌚 🙂 🐱 🐶 🌹 ❤️ 🎉 😌 🤭 😋 🤩 😍 😘 🥳 😇 💯 🔥 👀 🤔 👋 ✨ 💡 🚀 🎊 🤝 ☕ 🍰 💙 🫶 🌟 🤗 😴 🥲 😮 😬 😱 💕".split(" "));

    public void react(String me, String room, long seq, String emoji) {
        react(me, room, seq, emoji, true);
    }

    public void react(String me, String room, long seq, String emoji, boolean active) {
        visible(access(me, room, true), seq);
        if (db.isMessageDeleted(room, seq)) {
            throw new ConflictException("消息已删除");
        }
        if (emoji.isEmpty()) {
            db.clearReactions(room, seq, me);
            touchRoom(room);
            return;
        }
        if (!active) {
            db.removeReaction(room, seq, me, emoji);
            touchRoom(room);
            return;
        }
        if (!DEFAULT_REACTIONS.contains(emoji) && !CUSTOM_REACTION_PATTERN.matcher(emoji).matches())
            throw new BadRequestException("不支持此表情");
        if (db.hasReaction(room, seq, me, emoji)) return;
        if (db.countOwnReactions(room, seq, me) >= MAX_OWN_REACTIONS)
            throw new BadRequestException("单条消息最多添加 20 个不同表情");
        if (db.react(room, seq, me, emoji) != 1 && !db.hasReaction(room, seq, me, emoji))
            throw new ConflictException("消息已撤回");
        touchRoom(room);
    }

    @Transactional(readOnly = true)
    public AttachmentInfo fileInfo(String me, String room, long seq, int idx) {
        if (idx < 0) throw new NotFoundException("附件不可用");
        AttachmentInfo info = idx == 0 ? db.attachmentInfo(room, me, seq) : db.attachmentExtraInfo(room, me, seq, idx);
        if (info == null) throw new NotFoundException("附件不可用");
        return info;
    }

    @Transactional(readOnly = true)
    public byte[] fileChunk(String me, String room, long seq, int idx, long start, int length) {
        if (idx < 0 || start < 0 || length < 0) throw new NotFoundException("附件不可用");
        if (length == 0) return new byte[0];
        Slice chunk = idx == 0
                ? db.attachmentSlice(room, me, seq, start + 1, length)
                : db.attachmentExtraSlice(room, me, seq, idx, start + 1, length);
        if (chunk == null || chunk.bytes() == null) throw new NotFoundException("附件不可用");
        return chunk.bytes();
    }

    @Transactional(readOnly = true)
    public Binary file(String me, String room, long seq) {
        return file(me, room, seq, 0);
    }

    @Transactional(readOnly = true)
    public Binary file(String me, String room, long seq, int idx) {
        if (idx < 0) throw new NotFoundException("附件不可用");
        Binary result = idx == 0 ? db.attachment(room, me, seq) : db.attachmentExtra(room, me, seq, idx);
        if (result == null) throw new NotFoundException("附件不可用");
        return result;
    }

    /**
     * 校验当前成员属于来源会话，并解析本次聊天转待办/素材应授予可见权限的会话参与成员。
     *
     * <p>若携带了来源消息序号，仅授予对所有来源消息均可见（{@code joined_seq < minSeq}）的在群成员，
     * 防止后入群成员借转待办读取入群前的历史消息。
     */
    @Transactional(readOnly = true)
    public List<String> resolveShareableParticipants(String actor, String roomId, List<Long> rawSeqs) {
        if (actor == null || actor.isBlank()) throw new ForbiddenException("请先登录");
        if (roomId == null || roomId.isBlank()) throw new BadRequestException("缺少来源会话标识");
        String room = roomId.trim();
        Access a = access(actor, room, false);
        if (db.dissolved(room)) throw new NotFoundException("会话不存在或已退出");
        List<Long> seqs = rawSeqs == null
                ? List.of()
                : rawSeqs.stream().filter(s -> s != null && s > 0).distinct().sorted().toList();
        if (seqs.size() > 60) throw new BadRequestException("单次最多关联 60 条来源消息");
        for (Long seq : seqs) {
            visible(a, seq);
        }
        if (!seqs.isEmpty() && db.countActiveMessages(room, seqs) != seqs.size()) {
            throw new NotFoundException("消息已撤回或不存在");
        }
        List<String> loaded = seqs.isEmpty()
                ? db.roomActiveParticipants(room)
                : db.roomActiveParticipantsForSeq(room, seqs.get(0));
        LinkedHashSet<String> members = new LinkedHashSet<>();
        if (loaded != null) {
            for (String member : loaded) {
                if (member != null && !member.isBlank()) members.add(member.trim());
            }
        }
        members.add(actor.trim());
        return List.copyOf(members);
    }
}
