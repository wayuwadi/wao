package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ConflictException;
import cn.wayuwa.wao.mapper.ConversationMapper.Person;
import cn.wayuwa.wao.mapper.ConversationMapper.Room;
import cn.wayuwa.wao.mapper.MemberPreferenceMapper;
import cn.wayuwa.wao.mapper.MemberPresenceMapper;
import cn.wayuwa.wao.mapper.MemberPresenceMapper.MemberPresenceRow;
import cn.wayuwa.wao.service.ConversationService.Inbox;
import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.dao.DataAccessException;
import org.springframework.data.redis.core.RedisCallback;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.script.DefaultRedisScript;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * Only the current state, active device categories, and session timestamps are shared with existing direct peers.
 * No input events or activity log are recorded.
 */
@Component
public class ConversationPresence {
    public static final String KEY = "im-presence-v1";
    /** Tightened stale heartbeat TTL (within 45–60s). */
    public static final Duration HEARTBEAT_TTL = Duration.ofSeconds(50);
    /** SSE disconnect grace period (within 10–15s) to absorb brief reconnects without flickering onlineSince. */
    public static final Duration SSE_DISCONNECT_GRACE = Duration.ofSeconds(12);
    private static final long DB_TOUCH_INTERVAL_MS = 30_000L;
    private static final String PREFIX = "wao:im:online:";
    private static final int MAX_WINDOWS = 32;
    private static final ZoneId SHANGHAI = ZoneId.of("Asia/Shanghai");
    private static final DateTimeFormatter ISO_OFFSET = DateTimeFormatter.ISO_OFFSET_DATE_TIME;
    private static final Pattern SAFE_DEVICE_ID = Pattern.compile("[^A-Za-z0-9._:-]");

    public enum Mode { FULL, WAO, ONLINE, HIDDEN }

    // Priority across live windows. A background tab must not mask an active desktop.
    public enum Activity { WAO, COMPUTER, MOBILE, IDLE, AWAY, ONLINE, OFFLINE }

    public enum Platform {
        IOS("ios", "iOS 手机", "手机", 0),
        ANDROID("android", "Android 手机", "手机", 1),
        MAC("mac", "Mac 电脑", "电脑", 2),
        WINDOWS("windows", "Windows 电脑", "电脑", 3),
        WEB("web", "网页", "网页", 4);

        private final String code;
        private final String label;
        private final String shortLabel;
        private final int order;

        Platform(String code, String label, String shortLabel, int order) {
            this.code = code;
            this.label = label;
            this.shortLabel = shortLabel;
            this.order = order;
        }

        @JsonValue
        public String code() {
            return code;
        }

        public String label() {
            return label;
        }

        public String shortLabel() {
            return shortLabel;
        }

        public int displayOrder() {
            return order;
        }

        public boolean isNative() {
            return this != WEB;
        }

        public static Platform sanitizeVisible(Platform platform) {
            return platform != null && platform.isNative() ? platform : null;
        }

        @JsonCreator
        public static Platform parse(String raw) {
            if (raw == null || raw.isBlank()) return null;
            String lower = raw.trim().toLowerCase(Locale.ROOT);
            return switch (lower) {
                case "ios", "iphone", "ipad", "ipod" -> IOS;
                case "android" -> ANDROID;
                case "mac", "macos", "darwin", "osx" -> MAC;
                case "windows", "win", "win32", "win64" -> WINDOWS;
                case "web", "browser" -> WEB;
                default -> null;
            };
        }

        public static Platform resolve(String headerPlatform, String bodyPlatform, String clientParam,
                String userAgent, Activity activity) {
            Platform fromHeader = parse(headerPlatform);
            if (fromHeader != null && fromHeader.isNative()) return fromHeader;
            if ("ios".equalsIgnoreCase(clientParam)) return IOS;
            if ("android".equalsIgnoreCase(clientParam)) return ANDROID;
            Platform fromBody = parse(bodyPlatform);
            if (fromBody != null) return fromBody;
            if (fromHeader != null) return fromHeader;
            if (userAgent != null && !userAgent.isBlank()) {
                String ua = userAgent.toLowerCase(Locale.ROOT);
                boolean looksLikeBrowser = ua.contains("mozilla/") || ua.contains("chrome/")
                        || ua.contains("safari/") || ua.contains("firefox/") || ua.contains("edg/");
                if (!looksLikeBrowser) {
                    if (ua.contains("iphone") || ua.contains("ipad") || ua.contains("ipod")
                            || (ua.contains("cfnetwork") && !ua.contains("mac os x"))
                            || (ua.contains("wao/") && ua.contains("darwin"))) {
                        return IOS;
                    }
                    if (ua.contains("android")) return ANDROID;
                    if (ua.contains("windows") || ua.contains("win32") || ua.contains("win64")) return WINDOWS;
                    if (ua.contains("macintosh") || ua.contains("mac os") || ua.contains("darwin")) return MAC;
                } else {
                    return WEB;
                }
            }
            if (activity == Activity.MOBILE) return IOS;
            if (activity == Activity.COMPUTER || activity == Activity.IDLE || activity == Activity.AWAY) return MAC;
            return WEB;
        }
    }

    public record Policy(Mode mode, String revision) {
        String activityKey(String member) { return "wao:im:activity:" + member + ":" + revision; }

        static Policy parse(String raw) {
            if (raw == null) return new Policy(Mode.FULL, "");
            String[] parts = raw.split(":", 2);
            if (parts.length == 2) {
                try { return new Policy(Mode.valueOf(parts[0]), parts[1]); }
                catch (IllegalArgumentException ignored) { }
            }
            return new Policy(Mode.HIDDEN, "");
        }
    }

    public record ClientContext(
            String deviceId,
            String headerPlatform,
            String bodyPlatform,
            String clientParam,
            String userAgent,
            String windowId) {
        public ClientContext(String deviceId, String headerPlatform, String bodyPlatform,
                String clientParam, String userAgent) {
            this(deviceId, headerPlatform, bodyPlatform, clientParam, userAgent, null);
        }
    }

    public record Heartbeat(String member, UUID window, Activity state, String revision,
            String deviceId, String platform) {
        public Heartbeat(String member, UUID window, Activity state, String revision) {
            this(member, window, state, revision, null, null);
        }
    }

    public record OfflineSignal(String member, UUID window, String deviceId, String platform, String reason) {
        public OfflineSignal(String member, UUID window, String deviceId, String platform) {
            this(member, window, deviceId, platform, null);
        }
    }

    public record Change(String member, Mode mode, String revision) {}

    public record DevicePresence(
            String deviceId,
            Platform platform,
            String label,
            Activity activity,
            String onlineSince,
            String lastSeenAt) {}

    public record MemberPresence(
            String memberId,
            boolean online,
            Activity activity,
            List<DevicePresence> devices,
            String onlineSince,
            String previousOnlineAt,
            String lastOnlineAt,
            Platform lastPlatform) {}

    private record SlotKey(String deviceId, String slotId) {}

    private static final class DeviceSlot {
        final String deviceId;
        Platform platform;
        Activity activity;
        String policyRevision;
        long onlineSince;
        long lastSeenAt;
        long expiresAt;
        boolean sseLive;
        boolean grace;

        DeviceSlot(String deviceId, Platform platform, Activity activity, String policyRevision,
                long onlineSince, long lastSeenAt, long expiresAt, boolean sseLive, boolean grace) {
            this.deviceId = deviceId;
            this.platform = platform;
            this.activity = activity;
            this.policyRevision = policyRevision;
            this.onlineSince = onlineSince;
            this.lastSeenAt = lastSeenAt;
            this.expiresAt = expiresAt;
            this.sseLive = sseLive;
            this.grace = grace;
        }

        boolean aliveAt(long now) {
            return sseLive || expiresAt > now;
        }
    }

    private static final class MemberState {
        final String memberId;
        final LinkedHashMap<SlotKey, DeviceSlot> slots = new LinkedHashMap<>();
        boolean loadedFromDb;
        boolean currentlyOnline;
        Long onlineSince;
        Long previousOnlineAt;
        Long lastOnlineAt;
        Platform lastPlatform;
        Long lastSeenAt;
        long lastDbTouchAt;
        // Preserved across process restart for brief reconnect window without flickering onlineSince.
        Long restorableOnlineSince;
        Long restorablePreviousOnlineAt;
        long restorableUntil;
        String lastPublishedSignature = "";

        MemberState(String memberId) {
            this.memberId = memberId;
        }
    }

    private final StringRedisTemplate redis;
    private final MemberPreferenceMapper preferences;
    private final MemberPresenceMapper presenceMapper;
    private final ApplicationEventPublisher events;
    private final Clock clock;
    private final Map<String, Long> local = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, MemberState> states = new ConcurrentHashMap<>();
    private final ThreadLocal<ClientContext> requestContext = new ThreadLocal<>();
    private final ThreadLocal<Map<String, MemberPresence>> lastSnapshot = new ThreadLocal<>();

    @Autowired
    public ConversationPresence(
            ObjectProvider<StringRedisTemplate> redis,
            MemberPreferenceMapper preferences,
            ObjectProvider<MemberPresenceMapper> presenceMapper,
            ObjectProvider<ApplicationEventPublisher> events) {
        this(redis.getIfAvailable(), Clock.systemUTC(), preferences,
                presenceMapper.getIfAvailable(), events.getIfAvailable());
    }

    ConversationPresence(StringRedisTemplate redis, Clock clock, MemberPreferenceMapper preferences) {
        this(redis, clock, preferences, null, null);
    }

    ConversationPresence(StringRedisTemplate redis, Clock clock, MemberPreferenceMapper preferences,
            MemberPresenceMapper presenceMapper, ApplicationEventPublisher events) {
        this.redis = redis;
        this.clock = clock;
        this.preferences = preferences;
        this.presenceMapper = presenceMapper;
        this.events = events;
    }

    public void bindClientContext(ClientContext context) {
        requestContext.set(context);
        lastSnapshot.remove();
    }

    public void clearClientContext() {
        requestContext.remove();
        lastSnapshot.remove();
    }

    public Policy policy(String me) { return Policy.parse(preferences.find(me, KEY)); }

    public Policy save(String me, Change change) {
        if (!me.equals(change.member()) || change.mode() == null)
            throw new BadRequestException("请确认当前账号与共享范围");
        String previous = preferences.find(me, KEY);
        Policy before = Policy.parse(previous);
        if (before.mode() == change.mode()) return before;
        if (before.revision().equals(change.revision())) {
            String next = change.mode() + ":" + UUID.randomUUID();
            int changed = previous == null ? preferences.insertIfAbsent(me, KEY, next)
                    : preferences.compareAndSet(me, KEY, previous, next);
            if (changed == 1) {
                Policy updated = Policy.parse(next);
                onPolicyChanged(me, updated);
                return updated;
            }
        }
        throw new ConflictException("在线状态设置已在其他窗口修改，请重新读取");
    }

    private void onPolicyChanged(String member, Policy updated) {
        long now = clock.millis();
        ConversationPresenceChangedEvent pendingEvent = null;
        MemberState state = states.computeIfAbsent(member, MemberState::new);
        synchronized (state) {
            ensureLoaded(state, now);
            if (updated.mode() == Mode.HIDDEN) {
                state.slots.clear();
                local.remove(member);
                if (state.currentlyOnline) {
                    state.currentlyOnline = false;
                }
                String sig = "HIDDEN";
                if (!sig.equals(state.lastPublishedSignature)) {
                    state.lastPublishedSignature = sig;
                    pendingEvent = new ConversationPresenceChangedEvent(member, true, null, now);
                }
            } else {
                // Old revision slots must not leak under the new privacy policy.
                state.slots.values().removeIf(slot -> !Objects.equals(slot.policyRevision, updated.revision()));
                reconcileTransitionsLocked(state, now, updated, null);
                MemberPresence dto = buildPresenceLocked(state, updated, now);
                String sig = visibleSignature(dto);
                if (!sig.equals(state.lastPublishedSignature)) {
                    state.lastPublishedSignature = sig;
                    pendingEvent = new ConversationPresenceChangedEvent(member, false, dto, now);
                }
            }
        }
        publish(pendingEvent);
    }

    // Scores are server-side expiry times. Replace the same window atomically and bound abandoned tabs.
    private static final DefaultRedisScript<Long> UPDATE = new DefaultRedisScript<>("""
        local key = KEYS[1]
        redis.call('ZREMRANGEBYSCORE', key, '-inf', ARGV[1])
        for i=6,#ARGV do redis.call('ZREM', key, ARGV[3] .. ARGV[i]) end
        redis.call('ZADD', key, ARGV[2], ARGV[3] .. ARGV[4])
        redis.call('ZREMRANGEBYRANK', key, 0, -tonumber(ARGV[5])-1)
        redis.call('PEXPIREAT', key, ARGV[2])
        return 1
        """, Long.class);

    public Policy heartbeat(String me, Heartbeat beat) {
        return heartbeat(me, beat, null);
    }

    public Policy heartbeat(String me, Heartbeat beat, ClientContext ctx) {
        if (beat == null || !me.equals(beat.member()) || beat.window() == null
                || beat.state() == null || beat.state() == Activity.OFFLINE)
            throw new BadRequestException("无效的在线状态");
        Policy policy = policy(me);
        if (policy.mode() == Mode.HIDDEN || !policy.revision().equals(beat.revision())) return policy;
        Activity state = maskActivity(policy.mode(), beat.state());
        ClientContext effectiveCtx = mergeContext(ctx, beat.deviceId(), beat.platform(), beat.window().toString());
        Platform platform = Platform.resolve(
                effectiveCtx.headerPlatform(),
                effectiveCtx.bodyPlatform(),
                effectiveCtx.clientParam(),
                effectiveCtx.userAgent(),
                beat.state());
        if (platform == null || !platform.isNative()) {
            return policy;
        }
        String deviceId = resolveDeviceId(effectiveCtx, platform);
        long now = clock.millis();
        recordWindow(me, policy, beat.window(), state, platform, deviceId, now);
        return policy;
    }

    public void offline(String me, OfflineSignal signal, ClientContext ctx) {
        if (signal != null && signal.member() != null && !signal.member().isBlank() && !me.equals(signal.member())) {
            throw new BadRequestException("请确认当前账号");
        }
        Policy policy = policy(me);
        ClientContext effectiveCtx = mergeContext(ctx,
                signal == null ? null : signal.deviceId(),
                signal == null ? null : signal.platform(),
                signal == null || signal.window() == null ? null : signal.window().toString());
        Platform hintedPlatform = Platform.resolve(
                effectiveCtx.headerPlatform(),
                effectiveCtx.bodyPlatform(),
                effectiveCtx.clientParam(),
                effectiveCtx.userAgent(),
                null);
        if (hintedPlatform == null || !hintedPlatform.isNative()) {
            return;
        }
        String targetDeviceId = resolveDeviceId(effectiveCtx, hintedPlatform);
        UUID window = signal == null ? parseUuid(effectiveCtx.windowId()) : signal.window();
        long now = clock.millis();

        ConversationPresenceChangedEvent pendingEvent = null;
        MemberState state = states.computeIfAbsent(me, MemberState::new);
        synchronized (state) {
            ensureLoaded(state, now);
            Platform departing = hintedPlatform;
            if (window != null) {
                SlotKey winKey = new SlotKey(targetDeviceId, "win:" + window);
                DeviceSlot removedWin = state.slots.remove(winKey);
                if (removedWin != null) departing = removedWin.platform;
                // Also remove any window-scoped slots with different deviceId fallback if window matches.
                Iterator<Map.Entry<SlotKey, DeviceSlot>> it = state.slots.entrySet().iterator();
                while (it.hasNext()) {
                    Map.Entry<SlotKey, DeviceSlot> entry = it.next();
                    if (entry.getKey().slotId().equals("win:" + window)) {
                        departing = entry.getValue().platform;
                        it.remove();
                    }
                }
                // If this device has no remaining active window slots, also drop its poll/sse slots immediately.
                boolean otherWindowAlive = state.slots.entrySet().stream()
                        .anyMatch(e -> e.getKey().deviceId().equals(targetDeviceId)
                                && e.getKey().slotId().startsWith("win:")
                                && e.getValue().aliveAt(now));
                if (!otherWindowAlive) {
                    Iterator<Map.Entry<SlotKey, DeviceSlot>> devIt = state.slots.entrySet().iterator();
                    while (devIt.hasNext()) {
                        Map.Entry<SlotKey, DeviceSlot> entry = devIt.next();
                        if (entry.getKey().deviceId().equals(targetDeviceId)) {
                            departing = entry.getValue().platform;
                            devIt.remove();
                        }
                    }
                }
            } else {
                // No window specified (e.g. native iOS or full-device offline): remove all slots for this device.
                Iterator<Map.Entry<SlotKey, DeviceSlot>> it = state.slots.entrySet().iterator();
                while (it.hasNext()) {
                    Map.Entry<SlotKey, DeviceSlot> entry = it.next();
                    if (entry.getKey().deviceId().equals(targetDeviceId)) {
                        departing = entry.getValue().platform;
                        it.remove();
                    }
                }
            }
            if (state.slots.isEmpty()) {
                local.remove(me);
                if (redis != null) {
                    try {
                        redis.delete(PREFIX + me);
                    } catch (DataAccessException ignored) { }
                }
            }
            if (redis != null && window != null) {
                removeWindowFromRedis(me, policy, window);
            }
            reconcileTransitionsLocked(state, now, policy, departing);
            if (policy.mode() != Mode.HIDDEN) {
                MemberPresence dto = buildPresenceLocked(state, policy, now);
                String sig = visibleSignature(dto);
                if (!sig.equals(state.lastPublishedSignature)) {
                    state.lastPublishedSignature = sig;
                    pendingEvent = new ConversationPresenceChangedEvent(me, false, dto, now);
                }
            }
        }
        publish(pendingEvent);
    }

    public void onSseConnected(String me, String connectionId, ClientContext ctx) {
        if (me == null || me.isBlank() || connectionId == null || connectionId.isBlank()) return;
        Policy policy = policy(me);
        if (policy.mode() == Mode.HIDDEN) return;
        ClientContext effectiveCtx = ctx == null ? new ClientContext(null, null, null, null, null, null) : ctx;
        Platform platform = Platform.resolve(
                effectiveCtx.headerPlatform(),
                effectiveCtx.bodyPlatform(),
                effectiveCtx.clientParam(),
                effectiveCtx.userAgent(),
                null);
        if (platform == null || !platform.isNative()) {
            return;
        }
        String deviceId = resolveDeviceId(effectiveCtx, platform);
        long now = clock.millis();
        Activity defaultActivity = platform == Platform.IOS || platform == Platform.ANDROID
                ? maskActivity(policy.mode(), Activity.MOBILE)
                : Activity.ONLINE;

        ConversationPresenceChangedEvent pendingEvent = null;
        MemberState state = states.computeIfAbsent(me, MemberState::new);
        synchronized (state) {
            ensureLoaded(state, now);
            pruneExpiredSlotsLocked(state, now, policy);
            // Absorb reconnect within grace period: preserve device's existing onlineSince if present.
            long deviceSince = earliestAliveDeviceSince(state, deviceId, now);
            // Clear any grace slots for this device now that SSE has reconnected.
            state.slots.values().removeIf(slot -> slot.deviceId.equals(deviceId) && slot.grace);
            SlotKey key = new SlotKey(deviceId, "sse:" + connectionId);
            state.slots.put(key, new DeviceSlot(deviceId, platform, defaultActivity, policy.revision(),
                    deviceSince, now, Long.MAX_VALUE, true, false));
            enforceMaxSlots(state);
            reconcileTransitionsLocked(state, now, policy, null);
            MemberPresence dto = buildPresenceLocked(state, policy, now);
            String sig = visibleSignature(dto);
            if (!sig.equals(state.lastPublishedSignature)) {
                state.lastPublishedSignature = sig;
                pendingEvent = new ConversationPresenceChangedEvent(me, false, dto, now);
            }
        }
        publish(pendingEvent);
    }

    public void onSseDisconnected(String me, String connectionId, boolean broken) {
        if (me == null || me.isBlank() || connectionId == null || connectionId.isBlank()) return;
        MemberState state = states.get(me);
        if (state == null) return;
        Policy policy = policy(me);
        long now = clock.millis();
        ConversationPresenceChangedEvent pendingEvent = null;
        synchronized (state) {
            ensureLoaded(state, now);
            String targetSlotId = "sse:" + connectionId;
            Platform departing = null;
            boolean found = false;
            Iterator<Map.Entry<SlotKey, DeviceSlot>> it = state.slots.entrySet().iterator();
            while (it.hasNext()) {
                Map.Entry<SlotKey, DeviceSlot> entry = it.next();
                if (entry.getKey().slotId().equals(targetSlotId)) {
                    found = true;
                    DeviceSlot slot = entry.getValue();
                    departing = slot.platform;
                    if (broken) {
                        // Write error / broken pipe: immediately evict zombie connection and recalculate!
                        it.remove();
                    } else {
                        // Normal close/timeout: keep in short grace period to absorb EventSource reconnect.
                        slot.sseLive = false;
                        slot.grace = true;
                        slot.expiresAt = now + SSE_DISCONNECT_GRACE.toMillis();
                    }
                    break;
                }
            }
            if (!found) {
                return;
            }
            reconcileTransitionsLocked(state, now, policy, departing);
            if (policy.mode() != Mode.HIDDEN) {
                MemberPresence dto = buildPresenceLocked(state, policy, now);
                String sig = visibleSignature(dto);
                if (!sig.equals(state.lastPublishedSignature)) {
                    state.lastPublishedSignature = sig;
                    pendingEvent = new ConversationPresenceChangedEvent(me, false, dto, now);
                }
            }
        }
        publish(pendingEvent);
    }

    /** Periodically evicts expired heartbeats and expired SSE grace windows and pushes offline events via SSE. */
    @Scheduled(fixedDelay = 5_000L)
    public void sweep() {
        if (states.isEmpty()) return;
        long now = clock.millis();
        local.values().removeIf(expiry -> expiry <= now);
        List<ConversationPresenceChangedEvent> pending = new ArrayList<>();
        for (MemberState state : states.values()) {
            synchronized (state) {
                if (!state.currentlyOnline && state.slots.isEmpty()) continue;
                Policy policy = safePolicy(state.memberId);
                Platform departing = pruneExpiredSlotsLocked(state, now, policy);
                reconcileTransitionsLocked(state, now, policy, departing);
                if (policy.mode() != Mode.HIDDEN) {
                    MemberPresence dto = buildPresenceLocked(state, policy, now);
                    String sig = visibleSignature(dto);
                    if (!sig.equals(state.lastPublishedSignature)) {
                        state.lastPublishedSignature = sig;
                        pending.add(new ConversationPresenceChangedEvent(state.memberId, false, dto, now));
                    }
                }
            }
        }
        for (ConversationPresenceChangedEvent event : pending) {
            publish(event);
        }
    }

    private void recordWindow(String me, Policy policy, UUID window, Activity activity,
            Platform platform, String deviceId, long now) {
        long expires = now + HEARTBEAT_TTL.toMillis();
        ConversationPresenceChangedEvent pendingEvent = null;
        MemberState state = states.computeIfAbsent(me, MemberState::new);
        synchronized (state) {
            ensureLoaded(state, now);
            pruneExpiredSlotsLocked(state, now, policy);
            SlotKey key = new SlotKey(deviceId, "win:" + window);
            DeviceSlot existing = state.slots.remove(key);
            long since = existing != null ? existing.onlineSince : earliestAliveDeviceSince(state, deviceId, now);
            // Clear any grace slots for this device since it just proved alive.
            state.slots.values().removeIf(slot -> slot.deviceId.equals(deviceId) && slot.grace);
            state.slots.put(key, new DeviceSlot(deviceId, platform, activity, policy.revision(),
                    since, now, expires, false, false));
            enforceMaxSlots(state);
            reconcileTransitionsLocked(state, now, policy, null);
            MemberPresence dto = buildPresenceLocked(state, policy, now);
            String sig = visibleSignature(dto);
            if (!sig.equals(state.lastPublishedSignature)) {
                state.lastPublishedSignature = sig;
                pendingEvent = new ConversationPresenceChangedEvent(me, false, dto, now);
            }
        }
        if (redis != null) {
            String key = policy.activityKey(me);
            List<String> args = new ArrayList<>(List.of(Long.toString(now), Long.toString(expires),
                    window + ":", activity.name(), Integer.toString(MAX_WINDOWS)));
            for (Activity value : Activity.values()) args.add(value.name());
            redis.execute(UPDATE, List.of(key), args.toArray());
        }
        publish(pendingEvent);
    }

    private void recordPoll(String me, Policy policy, boolean phone, ClientContext ctx, long now) {
        if (policy.mode() == Mode.HIDDEN) return;
        Platform platform = Platform.resolve(
                ctx == null ? null : ctx.headerPlatform(),
                ctx == null ? null : ctx.bodyPlatform(),
                phone ? "ios" : (ctx == null ? null : ctx.clientParam()),
                ctx == null ? null : ctx.userAgent(),
                phone ? Activity.MOBILE : Activity.ONLINE);
        if (platform == null || !platform.isNative()) return;
        String deviceId = resolveDeviceId(ctx, platform);
        Activity activity = phone && policy.mode() == Mode.FULL ? Activity.MOBILE : Activity.ONLINE;
        long expires = now + HEARTBEAT_TTL.toMillis();

        ConversationPresenceChangedEvent pendingEvent = null;
        MemberState state = states.computeIfAbsent(me, MemberState::new);
        synchronized (state) {
            ensureLoaded(state, now);
            pruneExpiredSlotsLocked(state, now, policy);
            boolean hasLiveWindowForDevice = state.slots.entrySet().stream()
                    .anyMatch(e -> e.getKey().deviceId().equals(deviceId)
                            && e.getKey().slotId().startsWith("win:")
                            && e.getValue().aliveAt(now));
            if (phone || !hasLiveWindowForDevice) {
                String slotId = phone ? "poll:ios" : "poll";
                SlotKey key = new SlotKey(deviceId, slotId);
                DeviceSlot existing = state.slots.remove(key);
                long since = existing != null ? existing.onlineSince : earliestAliveDeviceSince(state, deviceId, now);
                state.slots.values().removeIf(slot -> slot.deviceId.equals(deviceId) && slot.grace);
                state.slots.put(key, new DeviceSlot(deviceId, platform, activity, policy.revision(),
                        since, now, expires, false, false));
                enforceMaxSlots(state);
            } else {
                // Device already has active heartbeat window slots; just refresh their lastSeenAt without creating a ghost poll slot.
                for (DeviceSlot slot : state.slots.values()) {
                    if (slot.deviceId.equals(deviceId) && slot.aliveAt(now)) {
                        slot.lastSeenAt = now;
                        if (!slot.sseLive) slot.expiresAt = Math.max(slot.expiresAt, expires);
                    }
                }
            }
            reconcileTransitionsLocked(state, now, policy, null);
            MemberPresence dto = buildPresenceLocked(state, policy, now);
            String sig = visibleSignature(dto);
            if (!sig.equals(state.lastPublishedSignature)) {
                state.lastPublishedSignature = sig;
                pendingEvent = new ConversationPresenceChangedEvent(me, false, dto, now);
            }
        }
        if (phone && policy.mode() == Mode.FULL && redis != null) {
            String key = policy.activityKey(me);
            List<String> args = new ArrayList<>(List.of(Long.toString(now), Long.toString(expires),
                    new UUID(0, 0) + ":", Activity.MOBILE.name(), Integer.toString(MAX_WINDOWS)));
            for (Activity value : Activity.values()) args.add(value.name());
            redis.execute(UPDATE, List.of(key), args.toArray());
        }
        publish(pendingEvent);
    }

    public Map<String, Activity> refresh(String me, Inbox inbox, boolean phone) {
        Set<String> direct = inbox.rooms().stream().filter(Room::direct).map(Room::id).collect(Collectors.toSet());
        List<String> peers = inbox.people().stream().filter(p -> direct.contains(p.roomId()))
                .map(Person::memberId).filter(id -> !me.equals(id)).distinct().toList();
        return refresh(me, peers, phone);
    }

    public Map<String, Activity> refresh(String me, List<String> directPeers, boolean phone) {
        List<String> peers = directPeers == null ? List.of() : directPeers.stream()
                .filter(id -> id != null && !me.equals(id)).distinct().toList();
        try {
            Map<String, Policy> policies = new HashMap<>();
            var members = new ArrayList<>(peers);
            members.add(me);
            members.forEach(id -> policies.put(id, Policy.parse(null)));
            for (var pref : preferences.findForMembers(KEY, members))
                policies.put(pref.getMemberId(), Policy.parse(pref.getPrefValue()));
            var visible = peers.stream().filter(id -> policies.get(id).mode() != Mode.HIDDEN).toList();
            var keys = visible.stream().map(id -> policies.get(id).activityKey(id)).toList();
            Policy mine = policies.get(me);
            boolean share = mine.mode() != Mode.HIDDEN;
            long now = clock.millis();
            ClientContext pollCtx = requestContext.get();
            Platform pollPlatform = Platform.resolve(
                    pollCtx == null ? null : pollCtx.headerPlatform(),
                    pollCtx == null ? null : pollCtx.bodyPlatform(),
                    phone ? "ios" : (pollCtx == null ? null : pollCtx.clientParam()),
                    pollCtx == null ? null : pollCtx.userAgent(),
                    phone ? Activity.MOBILE : Activity.ONLINE);
            boolean trackSelfOnline = share && pollPlatform != null && pollPlatform.isNative();

            // Batch preload DB presence rows for peers not yet in memory (avoids N+1 queries).
            preloadMissingFromDb(visible, now);

            if (trackSelfOnline) {
                recordPoll(me, mine, phone, pollCtx, now);
            }

            Map<String, Activity> result = new HashMap<>();
            Map<String, MemberPresence> details = new HashMap<>();

            if (redis == null) {
                if (trackSelfOnline) local.put(me, now + HEARTBEAT_TTL.toMillis());
                local.values().removeIf(expiry -> expiry <= now);
                for (String id : visible) {
                    Policy peerPolicy = policies.get(id);
                    MemberPresence dto = evaluateMember(id, peerPolicy, now, local.containsKey(id), null);
                    result.put(id, dto.activity());
                    details.put(id, dto);
                }
                lastSnapshot.set(details);
                return result;
            }

            var values = redis.opsForValue();
            if (trackSelfOnline) values.set(PREFIX + me, "1", HEARTBEAT_TTL);
            if (visible.isEmpty()) {
                lastSnapshot.set(details);
                return result;
            }
            var online = values.multiGet(visible.stream().map(id -> PREFIX + id).toList());
            if (online == null || online.size() != visible.size()) {
                lastSnapshot.set(Map.of());
                return Map.of();
            }
            var live = redis.executePipelined((RedisCallback<Object>) connection -> {
                for (String key : keys) connection.zSetCommands().zRangeByScore(
                        key.getBytes(StandardCharsets.UTF_8), now + 1, Double.POSITIVE_INFINITY);
                return null;
            });
            if (live.size() != visible.size()) {
                lastSnapshot.set(Map.of());
                return Map.of();
            }
            for (int i = 0; i < visible.size(); i++) {
                String id = visible.get(i);
                Policy peerPolicy = policies.get(id);
                boolean redisOnline = online.get(i) != null;
                Activity redisBest = redisOnline ? Activity.ONLINE : Activity.OFFLINE;
                if (live.get(i) instanceof Collection<?> samples) {
                    for (Object sample : samples) {
                        String value = (String) sample;
                        Activity s = Activity.valueOf(value.substring(value.indexOf(':') + 1));
                        if (s.compareTo(redisBest) < 0) redisBest = s;
                    }
                }
                MemberPresence dto = evaluateMember(id, peerPolicy, now, redisOnline, redisBest);
                result.put(id, dto.activity());
                details.put(id, dto);
            }
            lastSnapshot.set(details);
            return result;
        } catch (DataAccessException | IllegalArgumentException unavailable) {
            // Unknown is different from offline. Do not expose presence when visibility cannot be checked.
            lastSnapshot.set(Map.of());
            return Map.of();
        }
    }

    /** Returns the detailed MemberPresence map computed during the preceding refresh() call, or computes on demand. */
    public Map<String, MemberPresence> snapshot(String me, List<String> directPeers) {
        Map<String, MemberPresence> cached = lastSnapshot.get();
        if (cached != null) return cached;
        if (directPeers == null || directPeers.isEmpty()) return Map.of();
        List<String> peers = directPeers.stream().filter(id -> id != null && !me.equals(id)).distinct().toList();
        if (peers.isEmpty()) return Map.of();
        try {
            Map<String, Policy> policies = new HashMap<>();
            peers.forEach(id -> policies.put(id, Policy.parse(null)));
            for (var pref : preferences.findForMembers(KEY, peers))
                policies.put(pref.getMemberId(), Policy.parse(pref.getPrefValue()));
            var visible = peers.stream().filter(id -> policies.get(id).mode() != Mode.HIDDEN).toList();
            long now = clock.millis();
            preloadMissingFromDb(visible, now);
            Map<String, MemberPresence> result = new HashMap<>();
            for (String id : visible) {
                result.put(id, evaluateMember(id, policies.get(id), now, local.containsKey(id), null));
            }
            return result;
        } catch (DataAccessException unavailable) {
            return Map.of();
        }
    }

    public MemberPresence memberPresence(String memberId) {
        Policy policy = policy(memberId);
        if (policy.mode() == Mode.HIDDEN) return null;
        long now = clock.millis();
        return evaluateMember(memberId, policy, now, local.containsKey(memberId), null);
    }

    private MemberPresence evaluateMember(String id, Policy policy, long now,
            boolean legacyOnline, Activity redisBest) {
        ConversationPresenceChangedEvent pendingEvent = null;
        MemberPresence dto;
        MemberState state = states.computeIfAbsent(id, MemberState::new);
        synchronized (state) {
            ensureLoaded(state, now);
            Platform departing = pruneExpiredSlotsLocked(state, now, policy);
            reconcileTransitionsLocked(state, now, policy, departing);
            dto = buildPresenceLocked(state, policy, now);
            // Merge remote-node Redis signal if another node owns the active device slots.
            if (!dto.online() && (legacyOnline || (redisBest != null && redisBest != Activity.OFFLINE))) {
                Activity effective = redisBest != null && redisBest != Activity.OFFLINE ? redisBest : Activity.ONLINE;
                Platform inferred = Platform.sanitizeVisible(Platform.resolve(null, null, null, null, effective));
                String sinceIso = formatIso(state.onlineSince != null ? state.onlineSince : now);
                List<DevicePresence> remoteDevices = inferred == null
                        ? List.of()
                        : List.of(new DevicePresence(
                                maskDeviceId("remote:" + inferred.code(), inferred),
                                inferred,
                                inferred.label(),
                                effective,
                                sinceIso,
                                formatIso(now)));
                dto = new MemberPresence(
                        id,
                        true,
                        effective,
                        remoteDevices,
                        sinceIso,
                        formatIso(state.previousOnlineAt != null ? state.previousOnlineAt : state.lastOnlineAt),
                        formatIso(state.lastOnlineAt),
                        Platform.sanitizeVisible(state.lastPlatform));
            } else if (dto.online() && redisBest != null && redisBest.compareTo(dto.activity()) < 0) {
                dto = new MemberPresence(
                        dto.memberId(),
                        true,
                        redisBest,
                        dto.devices(),
                        dto.onlineSince(),
                        dto.previousOnlineAt(),
                        dto.lastOnlineAt(),
                        dto.lastPlatform());
            }
            String sig = visibleSignature(dto);
            if (!sig.equals(state.lastPublishedSignature) && state.slots.isEmpty() && departing != null) {
                state.lastPublishedSignature = sig;
                pendingEvent = new ConversationPresenceChangedEvent(id, false, dto, now);
            }
        }
        publish(pendingEvent);
        return dto;
    }

    private Platform pruneExpiredSlotsLocked(MemberState state, long now, Policy policy) {
        Platform lastDeparting = null;
        long latestDeparture = Long.MIN_VALUE;
        Iterator<Map.Entry<SlotKey, DeviceSlot>> it = state.slots.entrySet().iterator();
        while (it.hasNext()) {
            DeviceSlot slot = it.next().getValue();
            boolean policyMismatch = policy != null && !Objects.equals(slot.policyRevision, policy.revision());
            if (policyMismatch || !slot.aliveAt(now)) {
                long depTime = slot.sseLive ? slot.lastSeenAt : slot.expiresAt;
                if (depTime >= latestDeparture) {
                    latestDeparture = depTime;
                    lastDeparting = slot.platform;
                }
                it.remove();
            }
        }
        return lastDeparting;
    }

    private void reconcileTransitionsLocked(MemberState state, long now, Policy policy, Platform departingPlatform) {
        boolean aliveNow = policy.mode() != Mode.HIDDEN && hasAliveSlotLocked(state, now);
        if (aliveNow) {
            if (!state.currentlyOnline) {
                // Transition: offline -> online
                if (state.restorableOnlineSince != null && now <= state.restorableUntil) {
                    // Process restarted while user was online and user reconnected within TTL: keep original onlineSince!
                    state.onlineSince = state.restorableOnlineSince;
                    state.previousOnlineAt = state.restorablePreviousOnlineAt;
                } else {
                    state.previousOnlineAt = state.lastOnlineAt;
                    state.onlineSince = now;
                }
                state.restorableOnlineSince = null;
                state.restorablePreviousOnlineAt = null;
                state.restorableUntil = 0L;
                state.currentlyOnline = true;
                state.lastSeenAt = now;
                persistLocked(state, now, true);
            } else {
                // Continuously online: keep onlineSince and previousOnlineAt completely stable!
                state.lastSeenAt = now;
                if (now - state.lastDbTouchAt >= DB_TOUCH_INTERVAL_MS) {
                    persistLocked(state, now, false);
                }
            }
        } else {
            if (state.currentlyOnline) {
                // Transition: online -> offline
                state.currentlyOnline = false;
                state.lastOnlineAt = now;
                if (departingPlatform != null && departingPlatform.isNative()) {
                    state.lastPlatform = departingPlatform;
                }
                state.onlineSince = null;
                state.restorableOnlineSince = null;
                state.restorablePreviousOnlineAt = null;
                state.restorableUntil = 0L;
                persistLocked(state, now, true);
            } else if (state.restorableOnlineSince != null && now > state.restorableUntil) {
                // User was online prior to restart and never reconnected within TTL -> finalize offline timestamp.
                if (state.lastSeenAt != null && (state.lastOnlineAt == null || state.lastSeenAt > state.lastOnlineAt)) {
                    state.lastOnlineAt = state.lastSeenAt;
                }
                state.onlineSince = null;
                state.restorableOnlineSince = null;
                state.restorablePreviousOnlineAt = null;
                state.restorableUntil = 0L;
                persistLocked(state, now, true);
            }
        }
    }

    private MemberPresence buildPresenceLocked(MemberState state, Policy policy, long now) {
        if (policy.mode() == Mode.HIDDEN) {
            return new MemberPresence(state.memberId, false, Activity.OFFLINE, List.of(), null, null, null, null);
        }
        Map<String, DeviceAggregate> byDevice = new LinkedHashMap<>();
        Activity bestActivity = Activity.OFFLINE;
        for (DeviceSlot slot : state.slots.values()) {
            if (!slot.aliveAt(now) || !Objects.equals(slot.policyRevision, policy.revision())) continue;
            if (slot.platform == null || !slot.platform.isNative()) continue;
            Activity masked = maskActivity(policy.mode(), slot.activity);
            if (masked.compareTo(bestActivity) < 0) bestActivity = masked;
            DeviceAggregate agg = byDevice.get(slot.deviceId);
            if (agg == null) {
                byDevice.put(slot.deviceId, new DeviceAggregate(
                        slot.deviceId, slot.platform, masked, slot.onlineSince, slot.lastSeenAt));
            } else {
                agg.merge(slot.platform, masked, slot.onlineSince, slot.lastSeenAt);
            }
        }
        Platform visibleLastPlatform = Platform.sanitizeVisible(state.lastPlatform);
        if (byDevice.isEmpty()) {
            Long effectiveLastOnline = state.lastOnlineAt;
            if (effectiveLastOnline == null && state.restorableOnlineSince != null && state.lastSeenAt != null) {
                effectiveLastOnline = state.lastSeenAt;
            }
            return new MemberPresence(
                    state.memberId,
                    false,
                    Activity.OFFLINE,
                    List.of(),
                    null,
                    formatIso(state.previousOnlineAt),
                    formatIso(effectiveLastOnline),
                    visibleLastPlatform);
        }
        List<DevicePresence> devices = byDevice.values().stream()
                .sorted(Comparator.comparingInt((DeviceAggregate d) -> d.platform.displayOrder())
                        .thenComparingLong(d -> d.onlineSince)
                        .thenComparing(d -> d.deviceId))
                .map(d -> new DevicePresence(
                        maskDeviceId(d.deviceId, d.platform),
                        d.platform,
                        d.platform.label(),
                        d.activity,
                        formatIso(d.onlineSince),
                        formatIso(d.lastSeenAt)))
                .toList();
        return new MemberPresence(
                state.memberId,
                true,
                bestActivity,
                devices,
                formatIso(state.onlineSince),
                formatIso(state.previousOnlineAt),
                formatIso(state.lastOnlineAt),
                visibleLastPlatform);
    }

    private static final class DeviceAggregate {
        final String deviceId;
        Platform platform;
        Activity activity;
        long onlineSince;
        long lastSeenAt;

        DeviceAggregate(String deviceId, Platform platform, Activity activity, long onlineSince, long lastSeenAt) {
            this.deviceId = deviceId;
            this.platform = platform;
            this.activity = activity;
            this.onlineSince = onlineSince;
            this.lastSeenAt = lastSeenAt;
        }

        void merge(Platform otherPlatform, Activity otherActivity, long otherSince, long otherSeen) {
            if (otherPlatform.displayOrder() < this.platform.displayOrder()) {
                this.platform = otherPlatform;
            }
            if (otherActivity.compareTo(this.activity) < 0) {
                this.activity = otherActivity;
            }
            if (otherSince < this.onlineSince) {
                this.onlineSince = otherSince;
            }
            if (otherSeen > this.lastSeenAt) {
                this.lastSeenAt = otherSeen;
            }
        }
    }

    private void preloadMissingFromDb(List<String> memberIds, long now) {
        if (presenceMapper == null || memberIds == null || memberIds.isEmpty()) return;
        List<String> missing = new ArrayList<>();
        for (String id : memberIds) {
            MemberState st = states.computeIfAbsent(id, MemberState::new);
            if (!st.loadedFromDb) missing.add(id);
        }
        if (missing.isEmpty()) return;
        try {
            List<MemberPresenceRow> rows = presenceMapper.findForMembers(missing);
            Map<String, MemberPresenceRow> byId = new HashMap<>();
            if (rows != null) {
                for (MemberPresenceRow row : rows) {
                    if (row != null && row.memberId() != null) byId.put(row.memberId(), row);
                }
            }
            for (String id : missing) {
                MemberState st = states.computeIfAbsent(id, MemberState::new);
                synchronized (st) {
                    if (!st.loadedFromDb) {
                        applyDbRowLocked(st, byId.get(id), now);
                    }
                }
            }
        } catch (DataAccessException ignored) {
            // Table may not exist in lightweight standalone H2 tests; degrade gracefully.
            for (String id : missing) {
                MemberState st = states.computeIfAbsent(id, MemberState::new);
                synchronized (st) {
                    st.loadedFromDb = true;
                }
            }
        }
    }

    private void ensureLoaded(MemberState state, long now) {
        if (state.loadedFromDb) return;
        if (presenceMapper == null) {
            state.loadedFromDb = true;
            return;
        }
        try {
            MemberPresenceRow row = presenceMapper.findByMemberId(state.memberId);
            applyDbRowLocked(state, row, now);
        } catch (DataAccessException ignored) {
            state.loadedFromDb = true;
        }
    }

    private void applyDbRowLocked(MemberState state, MemberPresenceRow row, long now) {
        state.loadedFromDb = true;
        if (row == null) return;
        state.previousOnlineAt = row.previousOnlineAt();
        state.lastOnlineAt = row.lastOnlineAt();
        Platform rawLastPlatform = Platform.parse(row.lastPlatform());
        state.lastPlatform = Platform.sanitizeVisible(rawLastPlatform);
        state.lastSeenAt = row.lastSeenAt();
        if (rawLastPlatform != Platform.WEB
                && row.onlineSince() != null && row.lastSeenAt() != null
                && (row.lastOnlineAt() == null || row.lastSeenAt() > row.lastOnlineAt())) {
            long deadline = row.lastSeenAt() + HEARTBEAT_TTL.toMillis();
            if (now <= deadline) {
                state.restorableOnlineSince = row.onlineSince();
                state.restorablePreviousOnlineAt = row.previousOnlineAt();
                state.restorableUntil = deadline;
            } else {
                state.lastOnlineAt = row.lastSeenAt();
                state.onlineSince = null;
            }
        } else {
            state.onlineSince = null;
        }
    }

    private void persistLocked(MemberState state, long now, boolean force) {
        if (presenceMapper == null) return;
        if (!force && now - state.lastDbTouchAt < DB_TOUCH_INTERVAL_MS) return;
        Platform platformToPersist = Platform.sanitizeVisible(state.lastPlatform);
        if (state.currentlyOnline) {
            // Remember current primary platform so an unexpected crash still knows the last platform.
            Platform currentPrimary = state.slots.values().stream()
                    .filter(s -> s.aliveAt(now) && s.platform != null && s.platform.isNative())
                    .map(s -> s.platform)
                    .min(Comparator.comparingInt(Platform::displayOrder))
                    .orElse(platformToPersist);
            if (currentPrimary != null && currentPrimary.isNative()) platformToPersist = currentPrimary;
        }
        try {
            presenceMapper.upsert(
                    state.memberId,
                    state.currentlyOnline ? state.onlineSince : null,
                    state.previousOnlineAt,
                    state.lastOnlineAt,
                    platformToPersist == null ? null : platformToPersist.code(),
                    state.lastSeenAt);
            state.lastDbTouchAt = now;
        } catch (DataAccessException ignored) {
            // Do not break live presence path if DB is temporarily unavailable or table absent in minimal H2 tests.
        }
    }

    private void removeWindowFromRedis(String me, Policy policy, UUID window) {
        if (redis == null || policy.mode() == Mode.HIDDEN) return;
        try {
            String key = policy.activityKey(me);
            Object[] members = Arrays.stream(Activity.values()).map(v -> window + ":" + v.name()).toArray();
            redis.opsForZSet().remove(key, members);
        } catch (DataAccessException ignored) { }
    }

    private Policy safePolicy(String memberId) {
        try {
            return policy(memberId);
        } catch (RuntimeException ignored) {
            return Policy.parse(null);
        }
    }

    private void publish(ConversationPresenceChangedEvent event) {
        if (event == null || events == null) return;
        try {
            events.publishEvent(event);
        } catch (RuntimeException ignored) { }
    }

    private static boolean hasAliveSlotLocked(MemberState state, long now) {
        for (DeviceSlot slot : state.slots.values()) {
            if (slot.aliveAt(now) && slot.platform != null && slot.platform.isNative()) return true;
        }
        return false;
    }

    private static long earliestAliveDeviceSince(MemberState state, String deviceId, long now) {
        long earliest = now;
        for (DeviceSlot slot : state.slots.values()) {
            if (slot.deviceId.equals(deviceId) && slot.aliveAt(now) && slot.onlineSince < earliest) {
                earliest = slot.onlineSince;
            }
        }
        return earliest;
    }

    private static void enforceMaxSlots(MemberState state) {
        while (state.slots.size() > MAX_WINDOWS) {
            Iterator<SlotKey> it = state.slots.keySet().iterator();
            if (it.hasNext()) {
                it.next();
                it.remove();
            } else {
                break;
            }
        }
    }

    private static Activity maskActivity(Mode mode, Activity raw) {
        if (raw == null || raw == Activity.OFFLINE) return Activity.OFFLINE;
        return switch (mode) {
            case FULL -> raw;
            case WAO -> raw == Activity.WAO ? Activity.WAO : Activity.ONLINE;
            case ONLINE -> Activity.ONLINE;
            case HIDDEN -> Activity.OFFLINE;
        };
    }

    private static ClientContext mergeContext(ClientContext base, String deviceId, String platform, String windowId) {
        return new ClientContext(
                firstNonBlank(deviceId, base == null ? null : base.deviceId()),
                base == null ? null : base.headerPlatform(),
                firstNonBlank(platform, base == null ? null : base.bodyPlatform()),
                base == null ? null : base.clientParam(),
                base == null ? null : base.userAgent(),
                firstNonBlank(windowId, base == null ? null : base.windowId()));
    }

    private static String firstNonBlank(String a, String b) {
        if (a != null && !a.isBlank()) return a;
        if (b != null && !b.isBlank()) return b;
        return null;
    }

    private static UUID parseUuid(String raw) {
        if (raw == null || raw.isBlank()) return null;
        try {
            return UUID.fromString(raw.trim());
        } catch (IllegalArgumentException ignored) {
            return null;
        }
    }

    static String resolveDeviceId(ClientContext ctx, Platform platform) {
        String raw = ctx == null ? null : ctx.deviceId();
        if (raw != null && !raw.isBlank()) {
            String cleaned = SAFE_DEVICE_ID.matcher(raw.trim()).replaceAll("");
            if (!cleaned.isEmpty()) {
                return cleaned.length() > 64 ? cleaned.substring(0, 64) : cleaned;
            }
        }
        String ua = ctx == null || ctx.userAgent() == null ? "" : ctx.userAgent().trim();
        String seed = platform.code() + "|" + (ua.isEmpty() ? "default" : ua);
        return "legacy-" + platform.code() + "-" + shortHash(seed);
    }

    static String maskDeviceId(String rawDeviceId, Platform platform) {
        return platform.code() + "-" + shortHash(rawDeviceId == null ? "" : rawDeviceId);
    }

    private static String shortHash(String input) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256")
                    .digest(input.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder(8);
            for (int i = 0; i < 4; i++) {
                sb.append(String.format("%02x", digest[i]));
            }
            return sb.toString();
        } catch (NoSuchAlgorithmException e) {
            return Integer.toHexString(input.hashCode());
        }
    }

    static String formatIso(Long epochMillis) {
        if (epochMillis == null) return null;
        return Instant.ofEpochMilli(epochMillis).atZone(SHANGHAI).format(ISO_OFFSET);
    }

    /** Stable signature excluding volatile lastSeenAt so ETag and SSE don't churn on steady heartbeats. */
    public static String visibleSignature(MemberPresence dto) {
        if (dto == null) return "null";
        StringBuilder sb = new StringBuilder();
        sb.append(dto.memberId()).append('|')
                .append(dto.online()).append('|')
                .append(dto.activity()).append('|')
                .append(dto.onlineSince()).append('|')
                .append(dto.previousOnlineAt()).append('|')
                .append(dto.lastOnlineAt()).append('|')
                .append(dto.lastPlatform() == null ? "null" : dto.lastPlatform().code()).append('|');
        if (dto.devices() != null) {
            for (DevicePresence dev : dto.devices()) {
                sb.append(dev.deviceId()).append(':')
                        .append(dev.platform().code()).append(':')
                        .append(dev.activity()).append(':')
                        .append(dev.onlineSince()).append(',');
            }
        }
        return sb.toString();
    }
}
