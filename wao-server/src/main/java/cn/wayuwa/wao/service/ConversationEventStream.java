package cn.wayuwa.wao.service;

import cn.wayuwa.wao.mapper.ConversationConversionMapper;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.annotation.PreDestroy;
import java.io.IOException;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.event.TransactionPhase;
import org.springframework.transaction.event.TransactionalEventListener;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

/** 会话级轻量事件推送流（复用 TaskChangeStream 模式）：仅推送失效信号，绝不含正文/标题/目标 ID。 */
@Service
public class ConversationEventStream {
    private static final Logger log = LoggerFactory.getLogger(ConversationEventStream.class);
    private static final int MAX_CONNECTIONS_PER_MEMBER = 12;
    private final ConcurrentHashMap<String, Set<SseEmitter>> clients = new ConcurrentHashMap<>();
    private final ConversationConversionMapper conversions;
    private final ObjectMapper json;
    private final ScheduledExecutorService heartbeat = Executors.newSingleThreadScheduledExecutor(r -> {
        Thread thread = new Thread(r, "conversation-event-heartbeat");
        thread.setDaemon(true);
        return thread;
    });

    public ConversationEventStream(ConversationConversionMapper conversions, ObjectMapper json) {
        this.conversions = conversions;
        this.json = json;
        heartbeat.scheduleWithFixedDelay(this::heartbeat, 15, 15, TimeUnit.SECONDS);
    }

    @PreDestroy
    public void close() {
        heartbeat.shutdownNow();
        clients.values().forEach(group -> group.forEach(ConversationEventStream::completeQuietly));
        clients.clear();
    }

    public SseEmitter subscribe(String member) {
        SseEmitter emitter = new SseEmitter(60_000L);
        AtomicReference<SseEmitter> evicted = new AtomicReference<>();
        clients.compute(member, (ignored, existing) -> {
            Set<SseEmitter> group = existing != null ? existing : ConcurrentHashMap.newKeySet();
            if (group.size() >= MAX_CONNECTIONS_PER_MEMBER) {
                Iterator<SseEmitter> it = group.iterator();
                if (it.hasNext()) {
                    SseEmitter oldest = it.next();
                    it.remove();
                    evicted.set(oldest);
                }
            }
            group.add(emitter);
            return group;
        });
        if (evicted.get() != null) {
            completeQuietly(evicted.get());
        }
        Runnable cleanup = () -> removeEmitter(member, emitter);
        emitter.onCompletion(cleanup);
        emitter.onTimeout(() -> {
            cleanup.run();
            completeQuietly(emitter);
        });
        emitter.onError(error -> cleanup.run());
        send(member, emitter, "ready", "ok");
        return emitter;
    }

    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT, fallbackExecution = true)
    public void onConversionChanged(ConversationConversionChangedEvent event) {
        if (event == null || event.roomId() == null || event.seqs() == null || event.seqs().isEmpty()) return;
        if (clients.isEmpty()) return;
        long minSeq = event.seqs().stream().mapToLong(Long::longValue).min().orElse(0);
        if (minSeq <= 0) return;
        long maxSeq = event.seqs().stream().mapToLong(Long::longValue).max().orElse(0);
        // 用 maxSeq 拉取可能可见的成员；对批量事件再按各成员实际边界在客户端回读时二次过滤。
        List<String> recipients = conversions.eligibleRecipients(event.roomId(), maxSeq);
        if (recipients == null || recipients.isEmpty()) return;
        String payload = encodePayload(event);
        for (String member : recipients) {
            Set<SseEmitter> group = clients.get(member);
            if (group == null || group.isEmpty()) continue;
            for (SseEmitter emitter : group) {
                send(member, emitter, "conversion_changed", payload);
            }
        }
    }

    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT, fallbackExecution = true)
    public void onMessageUpdated(ConversationMessageUpdatedEvent event) {
        if (event == null || event.roomId() == null || event.seqs() == null || event.seqs().isEmpty()) return;
        if (clients.isEmpty()) return;
        long maxSeq = event.seqs().stream().mapToLong(Long::longValue).max().orElse(0);
        if (maxSeq <= 0) return;
        List<String> recipients = conversions.eligibleRecipients(event.roomId(), maxSeq);
        if (recipients == null || recipients.isEmpty()) return;
        String payload = encodeMessageUpdatedPayload(event);
        for (String member : recipients) {
            Set<SseEmitter> group = clients.get(member);
            if (group == null || group.isEmpty()) continue;
            for (SseEmitter emitter : group) {
                send(member, emitter, "message_updated", payload);
            }
        }
    }

    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT, fallbackExecution = true)
    public void onOrcaDispatchQueued(OrcaDispatchQueuedEvent event) {
        if (event == null || event.memberId() == null || event.dispatchId() == null) return;
        Set<SseEmitter> group = clients.get(event.memberId());
        if (group == null || group.isEmpty()) return;
        String payload = encodeOrcaDispatchPayload(event);
        for (SseEmitter emitter : group) {
            send(event.memberId(), emitter, "orca_dispatch_queued", payload);
        }
    }

    public void heartbeat() {
        try {
            clients.forEach((member, group) -> {
                for (SseEmitter emitter : group) {
                    send(member, emitter, "heartbeat", "ok");
                }
            });
        } catch (RuntimeException ex) {
            log.warn("Conversation SSE heartbeat iteration failed: {}", ex.getMessage(), ex);
        }
    }

    int activeMemberCount() {
        return clients.size();
    }

    private String encodeMessageUpdatedPayload(ConversationMessageUpdatedEvent event) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("roomId", event.roomId());
        body.put("seqs", event.seqs());
        if (event.seqs().size() == 1) {
            body.put("seq", event.seqs().get(0));
        }
        body.put("action", event.action() == null ? "updated" : event.action());
        body.put("version", event.version());
        try {
            return json.writeValueAsString(body);
        } catch (Exception ex) {
            return "{\"roomId\":\"" + event.roomId() + "\",\"action\":\"updated\"}";
        }
    }

    private String encodePayload(ConversationConversionChangedEvent event) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("roomId", event.roomId());
        body.put("seqs", event.seqs());
        if (event.seqs().size() == 1) {
            body.put("seq", event.seqs().get(0));
        }
        body.put("action", event.action() == null ? "upsert" : event.action());
        if (event.kind() != null) {
            body.put("kind", event.kind());
        }
        body.put("version", event.version());
        try {
            return json.writeValueAsString(body);
        } catch (Exception ex) {
            return "{\"roomId\":\"" + event.roomId() + "\",\"action\":\"refresh\"}";
        }
    }

    private String encodeOrcaDispatchPayload(OrcaDispatchQueuedEvent event) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("dispatchId", event.dispatchId());
        if (event.targetNodeId() != null) body.put("targetNodeId", event.targetNodeId());
        body.put("dispatchKind", event.dispatchKind() == null ? "handoff" : event.dispatchKind());
        body.put("version", event.version());
        try {
            return json.writeValueAsString(body);
        } catch (Exception ex) {
            return "{\"dispatchId\":\"" + event.dispatchId() + "\"}";
        }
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
        clients.computeIfPresent(member, (ignored, group) -> {
            group.remove(emitter);
            return group.isEmpty() ? null : group;
        });
    }

    private static void completeQuietly(SseEmitter emitter) {
        try {
            emitter.complete();
        } catch (RuntimeException ignored) {
            // Already completed or disconnected by servlet container.
        }
    }
}
