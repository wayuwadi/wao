package cn.wayuwa.wao.service;

import cn.wayuwa.wao.mapper.ConversationConversionMapper;
import cn.wayuwa.wao.mapper.ConversationMapper;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.annotation.PreDestroy;
import java.io.IOException;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArraySet;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Service;
import org.springframework.transaction.event.TransactionPhase;
import org.springframework.transaction.event.TransactionalEventListener;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

/** 会话级轻量事件推送流（复用 TaskChangeStream 模式）：推送消息失效、转存及私聊在线态变化信号，绝不含正文/标题/目标 ID。 */
@Service
public class ConversationEventStream {
    private static final Logger log = LoggerFactory.getLogger(ConversationEventStream.class);
    public static final long DEFAULT_TIMEOUT_MS = 1_800_000L;
    private static final int MAX_CONNECTIONS_PER_MEMBER = 12;
    private final long timeoutMs;
    private final ConcurrentHashMap<String, Set<SseEmitter>> clients = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<SseEmitter, EmitterMeta> emitterMeta = new ConcurrentHashMap<>();
    private final ConversationConversionMapper conversions;
    private final ObjectMapper json;
    @Autowired(required = false)
    private ConversationMapper conversationMapper;
    @Autowired(required = false)
    private ObjectProvider<ConversationPresence> presenceProvider;
    @Autowired(required = false)
    private ObjectProvider<ConversationService> conversationServiceProvider;
    @Autowired(required = false)
    private ObjectProvider<ChatAskAiService> chatAskAiServiceProvider;
    private final ScheduledExecutorService heartbeat = Executors.newSingleThreadScheduledExecutor(r -> {
        Thread thread = new Thread(r, "conversation-event-heartbeat");
        thread.setDaemon(true);
        return thread;
    });

    private record EmitterMeta(String member, String connectionId, AtomicBoolean notified) {}

    public ConversationEventStream(ConversationConversionMapper conversions, ObjectMapper json) {
        this(conversions, json, DEFAULT_TIMEOUT_MS);
    }

    @Autowired
    public ConversationEventStream(ConversationConversionMapper conversions, ObjectMapper json,
            @Value("${wao.sse.timeout-ms:1800000}") long timeoutMs) {
        this.conversions = conversions;
        this.json = json;
        this.timeoutMs = timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS;
        heartbeat.scheduleWithFixedDelay(this::heartbeat, 15, 15, TimeUnit.SECONDS);
    }

    ConversationEventStream(ConversationConversionMapper conversions, ObjectMapper json,
            ConversationMapper conversationMapper, ConversationPresence presence) {
        this(conversions, json, DEFAULT_TIMEOUT_MS);
        this.conversationMapper = conversationMapper;
        this.presenceProvider = presence == null ? null : new SimpleObjectProvider<>(presence);
    }

    public long timeoutMs() {
        return timeoutMs;
    }

    private static final class SimpleObjectProvider<T> implements ObjectProvider<T> {
        private final T instance;

        SimpleObjectProvider(T instance) {
            this.instance = instance;
        }

        @Override public T getObject(Object... args) { return instance; }
        @Override public T getIfAvailable() { return instance; }
        @Override public T getIfUnique() { return instance; }
        @Override public T getObject() { return instance; }
    }

    @PreDestroy
    public void close() {
        heartbeat.shutdownNow();
        clients.values().forEach(group -> group.forEach(ConversationEventStream::completeQuietly));
        clients.clear();
        emitterMeta.clear();
    }

    public SseEmitter subscribe(String member) {
        return subscribe(member, null);
    }

    public SseEmitter subscribe(String member, ConversationPresence.ClientContext clientContext) {
        SseEmitter emitter = new SseEmitter(timeoutMs);
        String connectionId = UUID.randomUUID().toString();
        EmitterMeta meta = new EmitterMeta(member, connectionId, new AtomicBoolean(false));
        emitterMeta.put(emitter, meta);

        AtomicReference<SseEmitter> evicted = new AtomicReference<>();
        clients.compute(member, (ignored, existing) -> {
            Set<SseEmitter> group = existing != null ? existing : new CopyOnWriteArraySet<>();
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
            notifyDisconnected(evicted.get(), true);
            completeQuietly(evicted.get());
        }
        emitter.onCompletion(() -> removeEmitter(member, emitter, false));
        emitter.onTimeout(() -> {
            removeEmitter(member, emitter, false);
            completeQuietly(emitter);
        });
        emitter.onError(error -> {
            removeEmitter(member, emitter, true);
            completeQuietly(emitter);
        });

        ConversationPresence presence = presence();
        if (presence != null) {
            try {
                presence.onSseConnected(member, connectionId, clientContext);
            } catch (RuntimeException ex) {
                log.debug("Failed to record SSE presence connect for {}: {}", member, ex.getMessage());
            }
        }
        send(member, emitter, "ready", "ok");
        return emitter;
    }

    @EventListener
    public void onPresenceChanged(ConversationPresenceChangedEvent event) {
        if (event == null || event.memberId() == null || clients.isEmpty()) return;
        if (conversationMapper == null) return;
        List<String> peers = conversationMapper.directPeers(event.memberId());
        if (peers == null || peers.isEmpty()) return;
        String payload = encodePresencePayload(event);
        for (String peer : peers) {
            if (event.memberId().equals(peer)) continue;
            Set<SseEmitter> group = clients.get(peer);
            if (group == null || group.isEmpty()) continue;
            for (SseEmitter emitter : group) {
                send(peer, emitter, "presence_changed", payload);
            }
        }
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
    public void onThreadChanged(ConversationThreadChangedEvent event) {
        if (event == null || event.roomId() == null || event.rootSeq() <= 0 || clients.isEmpty()) return;
        List<String> recipients = conversions == null
                ? (conversationMapper == null
                        ? List.of()
                        : conversationMapper.roomActiveParticipantsForSeq(event.roomId(), event.rootSeq()))
                : conversions.eligibleRecipients(event.roomId(), event.rootSeq());
        if (recipients == null || recipients.isEmpty()) return;

        ConversationService convService = conversationServiceProvider == null
                ? null : conversationServiceProvider.getIfAvailable();
        ChatAskAiService askService = chatAskAiServiceProvider == null
                ? null : chatAskAiServiceProvider.getIfAvailable();

        for (String member : recipients) {
            Set<SseEmitter> group = clients.get(member);
            if (group == null || group.isEmpty()) continue;

            ConversationMapper.Access access = conversationMapper == null
                    ? null : conversationMapper.access(event.roomId(), member);
            long joinedSeq = access == null ? 0L : access.joinedSeq();

            if (event.messageSeq() != null && event.messageSeq() > 0 && conversationMapper != null) {
                ConversationMapper.Message message =
                        conversationMapper.messageBySeq(event.roomId(), member, event.messageSeq());
                if (message != null) {
                    cn.wayuwa.wao.dto.ChatAskAiDtos.AiAskDto aiAsk = null;
                    if (askService != null && ("bot:" + ChatAskAiService.BOT_ID).equals(message.senderId())) {
                        List<cn.wayuwa.wao.dto.ChatAskAiDtos.AiAskDto> hydrated =
                                askService.hydrateForPage(member, event.roomId(), List.of(message.seq()));
                        if (hydrated != null && !hydrated.isEmpty()) {
                            aiAsk = hydrated.get(0);
                        }
                    }
                    String msgPayload = encodeThreadMessagePayload(event, message, aiAsk);
                    for (SseEmitter emitter : group) {
                        send(member, emitter, "thread_message", msgPayload);
                    }
                }
            }

            cn.wayuwa.wao.dto.ChatBranchDtos.ThreadSummary summary = convService == null
                    ? null : convService.computeThreadSummary(event.roomId(), joinedSeq, event.rootSeq());
            String summaryPayload = encodeThreadSummaryPayload(event, summary);
            for (SseEmitter emitter : group) {
                send(member, emitter, "thread_summary", summaryPayload);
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

    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT, fallbackExecution = true)
    public void onAutoEvolveUpdated(AutoEvolveUpdatedEvent event) {
        if (event == null || event.memberId() == null || event.runId() == null) return;
        Set<SseEmitter> group = clients.get(event.memberId());
        if (group == null || group.isEmpty()) return;
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("runId", event.runId());
        body.put("status", event.status());
        body.put("stopReason", event.stopReason());
        body.put("currentRound", event.currentRound());
        body.put("maxRounds", event.maxRounds());
        body.put("deliveredPrCount", event.deliveredPrCount());
        body.put("ts", event.ts());
        String payload;
        try {
            payload = json.writeValueAsString(body);
        } catch (Exception ex) {
            payload = "{\"runId\":\"" + event.runId() + "\",\"status\":\"" + event.status() + "\"}";
        }
        for (SseEmitter emitter : group) {
            send(event.memberId(), emitter, "auto_evolve_updated", payload);
        }
    }

    /**
     * 向指定成员的全部 SSE 连接推送 {@code direct-media} 事件（双人私聊伴随媒体的 state/signal/takeover）。
     *
     * @param member   接收成员 id
     * @param envelope 事件载荷，序列化为 {@code {roomId,event,data}}
     * @return 已尝试投递的连接数；成员当前没有 SSE 连接或序列化失败时返回 0
     */
    public int publishDirectMedia(String member, Object envelope) {
        if (member == null || member.isBlank() || envelope == null) return 0;
        Set<SseEmitter> group = clients.get(member);
        if (group == null || group.isEmpty()) return 0;
        String payload;
        try {
            payload = json.writeValueAsString(envelope);
        } catch (Exception ex) {
            log.warn("Failed to encode direct-media event for {}: {}", member, ex.getMessage());
            return 0;
        }
        int delivered = 0;
        for (SseEmitter emitter : group) {
            send(member, emitter, "direct-media", payload);
            delivered++;
        }
        return delivered;
    }

    /**
     * 向指定成员的全部 SSE 连接推送 {@code typing} 事件（聊天「正在输入中」实时状态）。
     *
     * @param member  接收成员 id（调用方已排除发送者本人）
     * @param payload 事件载荷 {@code {roomId,memberId,memberName,typing,expiresAt}}
     * @return 已尝试投递的连接数；成员当前无 SSE 连接或序列化失败时返回 0
     */
    public int publishTyping(String member, Object payload) {
        if (member == null || member.isBlank() || payload == null) return 0;
        Set<SseEmitter> group = clients.get(member);
        if (group == null || group.isEmpty()) return 0;
        String encoded;
        try {
            encoded = json.writeValueAsString(payload);
        } catch (Exception ex) {
            log.warn("Failed to encode typing event for {}: {}", member, ex.getMessage());
            return 0;
        }
        int delivered = 0;
        for (SseEmitter emitter : group) {
            send(member, emitter, "typing", encoded);
            delivered++;
        }
        return delivered;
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

    /** 主动断开指定成员的全部会话 SSE 连接并清理空桶（如账号注销时）。 */
    public void disconnect(String member) {
        if (member == null || member.isBlank()) return;
        Set<SseEmitter> removed = clients.remove(member);
        if (removed == null || removed.isEmpty()) return;
        for (SseEmitter emitter : removed) {
            notifyDisconnected(emitter, true);
            completeQuietly(emitter);
        }
    }

    int activeMemberCount() {
        return clients.size();
    }

    private ConversationPresence presence() {
        return presenceProvider == null ? null : presenceProvider.getIfAvailable();
    }

    private String encodePresencePayload(ConversationPresenceChangedEvent event) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("memberId", event.memberId());
        body.put("hidden", event.hidden());
        body.put("presence", event.hidden() ? null : event.presence());
        body.put("version", event.version());
        try {
            return json.writeValueAsString(body);
        } catch (Exception ex) {
            return "{\"memberId\":\"" + event.memberId() + "\",\"hidden\":" + event.hidden() + "}";
        }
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

    private String encodeThreadMessagePayload(
            ConversationThreadChangedEvent event,
            ConversationMapper.Message message,
            cn.wayuwa.wao.dto.ChatAskAiDtos.AiAskDto aiAsk) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("roomId", event.roomId());
        body.put("rootSeq", event.rootSeq());
        body.put("message", message);
        if (aiAsk != null) {
            body.put("aiAsk", aiAsk);
        }
        body.put("action", event.action() == null ? "updated" : event.action());
        body.put("version", event.version());
        try {
            return json.writeValueAsString(body);
        } catch (Exception ex) {
            return "{\"roomId\":\"" + event.roomId() + "\",\"rootSeq\":" + event.rootSeq() + "}";
        }
    }

    private String encodeThreadSummaryPayload(
            ConversationThreadChangedEvent event,
            cn.wayuwa.wao.dto.ChatBranchDtos.ThreadSummary summary) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("roomId", event.roomId());
        body.put("rootSeq", event.rootSeq());
        body.put("threadSummary", summary);
        body.put("version", event.version());
        try {
            return json.writeValueAsString(body);
        } catch (Exception ex) {
            return "{\"roomId\":\"" + event.roomId() + "\",\"rootSeq\":" + event.rootSeq() + "}";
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
            removeEmitter(member, emitter, true);
            completeQuietly(emitter);
        }
    }

    private void removeEmitter(String member, SseEmitter emitter, boolean broken) {
        clients.computeIfPresent(member, (ignored, group) -> {
            group.remove(emitter);
            return group.isEmpty() ? null : group;
        });
        notifyDisconnected(emitter, broken);
    }

    private void notifyDisconnected(SseEmitter emitter, boolean broken) {
        EmitterMeta meta = emitterMeta.remove(emitter);
        if (meta == null || !meta.notified().compareAndSet(false, true)) return;
        ConversationPresence presence = presence();
        if (presence != null) {
            try {
                presence.onSseDisconnected(meta.member(), meta.connectionId(), broken);
            } catch (RuntimeException ex) {
                log.debug("Failed to notify SSE presence disconnect for {}: {}", meta.member(), ex.getMessage());
            }
        }
    }

    private static void completeQuietly(SseEmitter emitter) {
        try {
            emitter.complete();
        } catch (RuntimeException ignored) {
            // Already completed or disconnected by servlet container.
        }
    }
}
