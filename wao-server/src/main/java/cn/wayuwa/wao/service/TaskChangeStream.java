package cn.wayuwa.wao.service;

import jakarta.annotation.PreDestroy;
import jakarta.servlet.http.HttpServletRequest;
import java.io.IOException;
import java.util.HashSet;
import java.util.Iterator;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArraySet;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.web.context.request.RequestContextHolder;
import org.springframework.web.context.request.ServletRequestAttributes;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

/** Member-scoped invalidations only: snapshots still pass through normal authorization. */
@Service
public class TaskChangeStream {
    public static final long DEFAULT_TIMEOUT_MS = 1_800_000L;
    public static final String REQUEST_DEDUP_ATTR = "wao.sse.taskChange.sent";
    private static final int MAX_CONNECTIONS_PER_MEMBER = 12;

    private final long timeoutMs;
    private final ConcurrentHashMap<String, Set<SseEmitter>> clients = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<SseEmitter, String> emitterClientIds = new ConcurrentHashMap<>();

    private final ScheduledExecutorService heartbeat = Executors.newSingleThreadScheduledExecutor(r -> {
        Thread thread = new Thread(r, "task-change-heartbeat");
        thread.setDaemon(true);
        return thread;
    });

    public TaskChangeStream() {
        this(DEFAULT_TIMEOUT_MS);
    }

    @Autowired
    public TaskChangeStream(@Value("${wao.sse.timeout-ms:1800000}") long timeoutMs) {
        this.timeoutMs = timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS;
        heartbeat.scheduleWithFixedDelay(this::heartbeat, 15, 15, TimeUnit.SECONDS);
    }

    public long timeoutMs() {
        return timeoutMs;
    }

    @PreDestroy
    public void close() {
        heartbeat.shutdownNow();
        clients.values().forEach(group -> group.forEach(TaskChangeStream::completeQuietly));
        clients.clear();
        emitterClientIds.clear();
    }

    public SseEmitter subscribe(String member) {
        return subscribe(member, null);
    }

    public SseEmitter subscribe(String member, String clientId) {
        var emitter = new SseEmitter(timeoutMs);
        String normalizedClient = clientId == null || clientId.isBlank() ? null : clientId.trim();
        if (normalizedClient != null) {
            emitterClientIds.put(emitter, normalizedClient);
        }
        AtomicReference<SseEmitter> evicted = new AtomicReference<>();
        clients.compute(member, (ignored, existing) -> {
            Set<SseEmitter> group = existing != null ? existing : new CopyOnWriteArraySet<>();
            // Bound open connections per member with strict FIFO eviction of the oldest connection.
            if (group.size() >= MAX_CONNECTIONS_PER_MEMBER) {
                Iterator<SseEmitter> it = group.iterator();
                if (it.hasNext()) {
                    SseEmitter oldest = it.next();
                    group.remove(oldest);
                    evicted.set(oldest);
                }
            }
            group.add(emitter);
            return group;
        });
        if (evicted.get() != null) {
            emitterClientIds.remove(evicted.get());
            completeQuietly(evicted.get());
        }
        Runnable cleanup = () -> removeEmitter(member, emitter);
        emitter.onCompletion(cleanup);
        emitter.onTimeout(() -> {
            cleanup.run();
            completeQuietly(emitter);
        });
        emitter.onError(error -> {
            cleanup.run();
            completeQuietly(emitter);
        });
        send(member, emitter, "ready", "refresh");
        return emitter;
    }

    /** 主动断开指定成员的全部任务变更 SSE 连接并移除空桶（如账号注销时）。 */
    public void disconnect(String member) {
        if (member == null || member.isBlank()) return;
        Set<SseEmitter> removed = clients.remove(member);
        if (removed == null || removed.isEmpty()) return;
        for (SseEmitter emitter : removed) {
            emitterClientIds.remove(emitter);
            completeQuietly(emitter);
        }
    }

    public void changed(String member) {
        changed(member, null, null, null, currentHttpRequest());
    }

    /** 发送成员级任务变更事件；单任务变更携带 taskId 与 action，其余回退全量 refresh。 */
    public void changed(String member, String taskId, String action) {
        changed(member, taskId, action, null, currentHttpRequest());
    }

    /** 发送成员级任务变更事件；若携带与订阅端匹配的 excludeClientId 则仅跳过发起窗口回声，保留多端同步。 */
    public void changed(String member, String taskId, String action, String excludeClientId) {
        changed(member, taskId, action, excludeClientId, currentHttpRequest());
    }

    /** 在同一 HTTP 请求内按 member + payload 去重，防止服务层 afterCommit 与 advice 重复广播。 */
    public void changed(String member, String taskId, String action, String excludeClientId, HttpServletRequest request) {
        if (member == null || member.isBlank()) return;
        String payload = payload(taskId, action);
        if (!markSentInRequest(request, member, payload)) return;
        Set<SseEmitter> group = clients.get(member);
        if (group == null || group.isEmpty()) return;
        String skip = excludeClientId == null || excludeClientId.isBlank() ? null : excludeClientId.trim();
        for (SseEmitter emitter : group) {
            if (skip != null && skip.equals(emitterClientIds.get(emitter))) continue;
            send(member, emitter, "changed", payload);
        }
    }

    public void heartbeat() {
        clients.forEach((member, group) -> group.forEach(emitter -> send(member, emitter, "heartbeat", "refresh")));
    }

    int activeMemberCount() {
        return clients.size();
    }

    private static String payload(String taskId, String action) {
        if (taskId == null || !taskId.matches("[A-Za-z0-9_-]{1,64}")) return "refresh";
        String normalizedAction = "delete".equals(action) ? "delete" : "upsert";
        return "{\"taskId\":\"" + taskId + "\",\"action\":\"" + normalizedAction + "\"}";
    }

    private void send(String member, SseEmitter emitter, String event, String data) {
        try {
            emitter.send(SseEmitter.event().name(event).data(data));
        } catch (IOException | RuntimeException error) {
            removeEmitter(member, emitter);
            completeQuietly(emitter);
        }
    }

    private void removeEmitter(String member, SseEmitter emitter) {
        emitterClientIds.remove(emitter);
        if (member == null) return;
        clients.computeIfPresent(member, (ignored, group) -> {
            group.remove(emitter);
            return group.isEmpty() ? null : group;
        });
    }

    @SuppressWarnings("unchecked")
    private static boolean markSentInRequest(HttpServletRequest request, String member, String payload) {
        if (request == null) return true;
        String key = member + "|" + payload;
        synchronized (request) {
            Set<String> sent = (Set<String>) request.getAttribute(REQUEST_DEDUP_ATTR);
            if (sent == null) {
                sent = new HashSet<>();
                request.setAttribute(REQUEST_DEDUP_ATTR, sent);
            }
            return sent.add(key);
        }
    }

    private static HttpServletRequest currentHttpRequest() {
        var attrs = RequestContextHolder.getRequestAttributes();
        return attrs instanceof ServletRequestAttributes sra ? sra.getRequest() : null;
    }

    private static void completeQuietly(SseEmitter emitter) {
        try {
            emitter.complete();
        } catch (RuntimeException ignored) {
            // Already completed or disconnected by servlet container.
        }
    }
}
