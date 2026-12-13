package cn.wayuwa.wao.service;

import cn.wayuwa.wao.mapper.ConversationMapper.Person;
import cn.wayuwa.wao.mapper.ConversationMapper.Room;
import cn.wayuwa.wao.service.ConversationService.Inbox;
import java.time.Clock;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import java.util.stream.Collectors;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.DataAccessException;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Component;

/** 复用会话列表轮询。仅报告已有私聊的对方，不公开活动时间和设备。 */
@Component
public class ConversationPresence {
    private static final Duration TTL = Duration.ofSeconds(60);
    private static final String PREFIX = "wao:im:online:";
    private final StringRedisTemplate redis;
    private final Clock clock;
    private final Map<String, Long> local = new ConcurrentHashMap<>();

    @Autowired
    public ConversationPresence(ObjectProvider<StringRedisTemplate> redis) {
        this(redis.getIfAvailable(), Clock.systemUTC());
    }

    ConversationPresence(StringRedisTemplate redis, Clock clock) {
        this.redis = redis;
        this.clock = clock;
    }

    public Map<String, Boolean> refresh(String me, Inbox inbox) {
        Set<String> direct = inbox.rooms().stream().filter(Room::direct).map(Room::id).collect(Collectors.toSet());
        List<String> peers = inbox.people().stream().filter(p -> direct.contains(p.roomId()))
                .map(Person::memberId).filter(id -> !me.equals(id)).distinct().toList();
        Map<String, Boolean> result = new HashMap<>();
        if (redis == null) {
            // 本地单进程配置不启用 Redis。
            long now = clock.millis();
            local.put(me, now + TTL.toMillis());
            local.values().removeIf(expiry -> expiry <= now);
            peers.forEach(id -> result.put(id, local.containsKey(id)));
            return result;
        }
        try {
            var values = redis.opsForValue();
            values.set(PREFIX + me, "1", TTL);
            if (peers.isEmpty()) return result;
            var states = values.multiGet(peers.stream().map(id -> PREFIX + id).toList());
            if (states == null || states.size() != peers.size()) return Map.of();
            for (int i = 0; i < peers.size(); i++) result.put(peers.get(i), states.get(i) != null);
            return result;
        } catch (DataAccessException unavailable) {
            // 缺失的状态表示未知，不能把服务异常当成所有人离线。
            return Map.of();
        }
    }
}
