package cn.wayuwa.wao.service;

import java.io.IOException;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import jakarta.annotation.PreDestroy;
import org.springframework.stereotype.Service;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

/** Member-scoped invalidations only: snapshots still pass through normal authorization. */
@Service
public class TaskChangeStream {
    private final ConcurrentHashMap<String, Set<SseEmitter>> clients = new ConcurrentHashMap<>();

    private final java.util.concurrent.ScheduledExecutorService heartbeat = java.util.concurrent.Executors.newSingleThreadScheduledExecutor(r -> {
        Thread thread = new Thread(r, "task-change-heartbeat"); thread.setDaemon(true); return thread;
    });
    public TaskChangeStream() { heartbeat.scheduleWithFixedDelay(this::heartbeat, 15, 15, java.util.concurrent.TimeUnit.SECONDS); }
    @PreDestroy public void close() { heartbeat.shutdownNow(); clients.values().forEach(group -> group.forEach(SseEmitter::complete)); clients.clear(); }

    public SseEmitter subscribe(String member) {
        var emitter = new SseEmitter(60_000L);
        var group = clients.computeIfAbsent(member, key -> ConcurrentHashMap.newKeySet());
        // Bound open connections; each minute requires a freshly authenticated request.
        if (group.size() >= 12) {
            var oldest = group.iterator().next();
            group.remove(oldest);
            oldest.complete();
        }
        group.add(emitter);
        Runnable cleanup = () -> group.remove(emitter);
        emitter.onCompletion(cleanup);
        emitter.onTimeout(() -> { cleanup.run(); emitter.complete(); });
        emitter.onError(error -> cleanup.run());
        send(group, emitter, "ready", "refresh");
        return emitter;
    }

    public void changed(String member) {
        changed(member, null, null);
    }

    /** 发送成员级任务变更事件；单任务变更携带 taskId 与 action，其余回退全量 refresh。 */
    public void changed(String member, String taskId, String action) {
        var group = member == null ? null : clients.get(member);
        if (group == null) return;
        String payload = payload(taskId, action);
        for (var emitter : group) send(group, emitter, "changed", payload);
    }

    public void heartbeat() {
        clients.values().forEach(group -> group.forEach(emitter -> send(group, emitter, "heartbeat", "refresh")));
    }

    private static String payload(String taskId, String action) {
        if (taskId == null || !taskId.matches("[A-Za-z0-9_-]{1,64}")) return "refresh";
        String normalizedAction = "delete".equals(action) ? "delete" : "upsert";
        return "{\"taskId\":\"" + taskId + "\",\"action\":\"" + normalizedAction + "\"}";
    }

    private void send(Set<SseEmitter> group, SseEmitter emitter, String event, String data) {
        try { emitter.send(SseEmitter.event().name(event).data(data)); }
        catch (IOException | RuntimeException error) { group.remove(emitter); emitter.complete(); }
    }
}
