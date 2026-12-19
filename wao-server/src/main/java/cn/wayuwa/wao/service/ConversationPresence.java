package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ConflictException;
import cn.wayuwa.wao.mapper.ConversationMapper.Person;
import cn.wayuwa.wao.mapper.ConversationMapper.Room;
import cn.wayuwa.wao.mapper.MemberPreferenceMapper;
import cn.wayuwa.wao.service.ConversationService.Inbox;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import java.util.stream.Collectors;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.DataAccessException;
import org.springframework.data.redis.core.RedisCallback;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.script.DefaultRedisScript;
import org.springframework.stereotype.Component;

/** Only the current state is shared with existing direct peers. No input events or activity log. */
@Component
public class ConversationPresence {
    public static final String KEY = "im-presence-v1";
    private static final Duration TTL = Duration.ofSeconds(60);
    private static final String PREFIX = "wao:im:online:";
    private static final int MAX_WINDOWS = 32;
    public enum Mode { FULL, WAO, ONLINE, HIDDEN }
    // Priority across live windows. A background tab must not mask an active desktop.
    public enum Activity { WAO, COMPUTER, MOBILE, IDLE, AWAY, ONLINE, OFFLINE }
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
    public record Heartbeat(String member, UUID window, Activity state, String revision) {}
    public record Change(String member, Mode mode, String revision) {}
    private final StringRedisTemplate redis;
    private final MemberPreferenceMapper preferences;
    private final Clock clock;
    private final Map<String, Long> local = new ConcurrentHashMap<>();
    private record Sample(Activity state, long expires) {}
    private final Map<String, LinkedHashMap<UUID, Sample>> windows = new HashMap<>();

    @Autowired
    public ConversationPresence(ObjectProvider<StringRedisTemplate> redis, MemberPreferenceMapper preferences) {
        this(redis.getIfAvailable(), Clock.systemUTC(), preferences);
    }

    ConversationPresence(StringRedisTemplate redis, Clock clock, MemberPreferenceMapper preferences) {
        this.redis = redis;
        this.clock = clock;
        this.preferences = preferences;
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
            if (changed == 1) return Policy.parse(next);
        }
        throw new ConflictException("在线状态设置已在其他窗口修改，请重新读取");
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
        if (!me.equals(beat.member()) || beat.window() == null || beat.state() == null || beat.state() == Activity.OFFLINE)
            throw new BadRequestException("无效的在线状态");
        Policy policy = policy(me);
        if (policy.mode() == Mode.HIDDEN || !policy.revision().equals(beat.revision())) return policy;
        Activity state = switch (policy.mode()) {
            case FULL -> beat.state();
            case WAO -> beat.state() == Activity.WAO ? Activity.WAO : Activity.ONLINE;
            default -> Activity.ONLINE;
        };
        recordWindow(me, policy, beat.window(), state);
        return policy;
    }

    private void recordWindow(String me, Policy policy, UUID window, Activity state) {
        long now = clock.millis(), expires = now + TTL.toMillis();
        String key = policy.activityKey(me);
        if (redis == null) {
            synchronized (windows) {
                prune(now);
                var group = windows.computeIfAbsent(key, ignored -> new LinkedHashMap<>());
                group.remove(window);
                group.put(window, new Sample(state, expires));
                if (group.size() > MAX_WINDOWS) group.remove(group.keySet().iterator().next());
            }
        } else {
            List<String> args = new ArrayList<>(List.of(Long.toString(now), Long.toString(expires),
                    window + ":", state.name(), Integer.toString(MAX_WINDOWS)));
            for (Activity value : Activity.values()) args.add(value.name());
            redis.execute(UPDATE, List.of(key), args.toArray());
        }
    }

    private void prune(long now) {
        windows.values().removeIf(group -> {
            group.values().removeIf(sample -> sample.expires() <= now);
            return group.isEmpty();
        });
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
            // A foreground inbox poll is the phone's only signal. One expiring slot per member.
            if (phone && mine.mode() == Mode.FULL) recordWindow(me, mine, new UUID(0, 0), Activity.MOBILE);
            long now = clock.millis();
            Map<String, Activity> result = new HashMap<>();
            if (redis == null) {
                if (share) local.put(me, now + TTL.toMillis());
                local.values().removeIf(expiry -> expiry <= now);
                synchronized (windows) {
                    prune(now);
                    for (int i = 0; i < visible.size(); i++) {
                        String id = visible.get(i);
                        var group = windows.get(keys.get(i));
                        Activity best = local.containsKey(id) ? Activity.ONLINE : Activity.OFFLINE;
                        if (group != null) for (Sample sample : group.values())
                            if (sample.state().compareTo(best) < 0) best = sample.state();
                        result.put(id, best);
                    }
                }
                return result;
            }
            var values = redis.opsForValue();
            if (share) values.set(PREFIX + me, "1", TTL);
            if (visible.isEmpty()) return result;
            var online = values.multiGet(visible.stream().map(id -> PREFIX + id).toList());
            if (online == null || online.size() != visible.size()) return Map.of();
            var live = redis.executePipelined((RedisCallback<Object>) connection -> {
                for (String key : keys) connection.zSetCommands().zRangeByScore(
                        key.getBytes(StandardCharsets.UTF_8), now + 1, Double.POSITIVE_INFINITY);
                return null;
            });
            if (live.size() != visible.size()) return Map.of();
            for (int i = 0; i < visible.size(); i++) {
                Activity best = online.get(i) == null ? Activity.OFFLINE : Activity.ONLINE;
                if (!(live.get(i) instanceof Collection<?> samples)) continue;
                for (Object sample : samples) {
                    String value = (String) sample;
                    Activity state = Activity.valueOf(value.substring(value.indexOf(':') + 1));
                    if (state.compareTo(best) < 0) best = state;
                }
                result.put(visible.get(i), best);
            }
            return result;
        } catch (DataAccessException | IllegalArgumentException unavailable) {
            // Unknown is different from offline. Do not expose presence when visibility cannot be checked.
            return Map.of();
        }
    }
}
