package cn.wayuwa.wao.service;

import cn.wayuwa.wao.mapper.ConversationTopicMapper;
import cn.wayuwa.wao.mapper.MemberOrcaRelayMapper;
import cn.wayuwa.wao.mapper.MemberOrcaRelayMapper.MessageRow;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.annotation.PreDestroy;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.event.TransactionPhase;
import org.springframework.transaction.event.TransactionalEventListener;
import org.springframework.util.StringUtils;

/**
 * 可选 Orca Cloud Webhook 兜底发送器：
 * 当某话题触发 topic_turn 派发、但属主当前无在线 Mac Relay 节点且已为该 Bot 配置启用的 Webhook URL 时，异步投递轻量通知。
 */
@Service
public class OrcaWebhookSender {
    private static final Logger log = LoggerFactory.getLogger(OrcaWebhookSender.class);
    private static final Duration TIMEOUT = Duration.ofSeconds(10);

    private final OrcaConnectorTokenService tokenService;
    private final MemberOrcaRelayService relayService;
    private final MemberOrcaRelayMapper relayMapper;
    private final ConversationTopicMapper topicMapper;
    private final ObjectMapper json;
    private final HttpClient http = HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(5))
            .followRedirects(HttpClient.Redirect.NEVER)
            .build();
    private final ThreadPoolExecutor executor = new ThreadPoolExecutor(
            1, 2, 30, TimeUnit.SECONDS,
            new ArrayBlockingQueue<>(128),
            r -> {
                Thread t = new Thread(r, "orca-webhook-fallback");
                t.setDaemon(true);
                return t;
            });

    public OrcaWebhookSender(
            OrcaConnectorTokenService tokenService,
            MemberOrcaRelayService relayService,
            MemberOrcaRelayMapper relayMapper,
            ConversationTopicMapper topicMapper,
            ObjectMapper json) {
        this.tokenService = tokenService;
        this.relayService = relayService;
        this.relayMapper = relayMapper;
        this.topicMapper = topicMapper;
        this.json = json;
    }

    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT, fallbackExecution = true)
    public void onDispatchQueued(OrcaDispatchQueuedEvent event) {
        if (event == null || !"topic_turn".equals(event.dispatchKind())) return;
        if (!StringUtils.hasText(event.memberId()) || !StringUtils.hasText(event.botId())) return;
        try {
            executor.execute(() -> deliverFallbackIfNeeded(event));
        } catch (RejectedExecutionException ignored) {
            log.warn("Orca Webhook 兜底队列已满，已跳过 dispatch={}", event.dispatchId());
        }
    }

    void deliverFallbackIfNeeded(OrcaDispatchQueuedEvent event) {
        try {
            if (relayService.hasOnlineNodeForBot(event.memberId(), event.botId())) {
                return;
            }
            String url = tokenService.decryptEnabledWebhookUrl(event.memberId(), event.botId());
            if (!StringUtils.hasText(url)) {
                return;
            }
            String title = topicMapper.roomTitle(event.roomId());
            List<MessageRow> messages = event.seqs() == null || event.seqs().isEmpty()
                    ? List.of()
                    : relayMapper.selectActiveMessagesBySeqs(event.roomId(), event.memberId(), event.seqs());
            MessageRow latest = messages.isEmpty() ? null : messages.get(messages.size() - 1);

            Map<String, Object> payload = new LinkedHashMap<>();
            payload.put("topicId", event.roomId());
            payload.put("topicTitle", title == null ? "话题" : title);
            payload.put("botId", event.botId());
            payload.put("botName", event.botName());
            payload.put("seqs", event.seqs() == null ? List.of() : event.seqs());
            payload.put("seq", latest == null ? 0L : latest.seq());
            payload.put("sender", latest == null ? "" : latest.author());
            payload.put("body", latest == null ? "" : truncate(latest.body(), 2000));
            payload.put("hasAttachments", messages.stream().anyMatch(m -> StringUtils.hasText(m.fileName())));

            String bodyJson = json.writeValueAsString(payload);
            HttpRequest request = HttpRequest.newBuilder(URI.create(url))
                    .timeout(TIMEOUT)
                    .header("Content-Type", "application/json; charset=utf-8")
                    .POST(HttpRequest.BodyPublishers.ofString(bodyJson, StandardCharsets.UTF_8))
                    .build();
            HttpResponse<Void> resp = http.send(request, HttpResponse.BodyHandlers.discarding());
            if (resp.statusCode() >= 200 && resp.statusCode() < 300) {
                tokenService.recordWebhookDelivery(event.memberId(), event.botId(), true, null);
            } else {
                tokenService.recordWebhookDelivery(event.memberId(), event.botId(), false,
                        "Webhook 返回状态码 " + resp.statusCode());
            }
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
        } catch (Exception ex) {
            // 绝不记录完整异常消息中的敏感 URL。
            log.warn("Orca Webhook 兜底投递失败：botId={}, type={}", event.botId(), ex.getClass().getSimpleName());
            try {
                tokenService.recordWebhookDelivery(event.memberId(), event.botId(), false,
                        "投递失败：" + ex.getClass().getSimpleName());
            } catch (Exception ignored) {
                /* ignore */
            }
        }
    }

    private static String truncate(String raw, int max) {
        if (raw == null) return "";
        return raw.length() <= max ? raw : raw.substring(0, max);
    }

    @PreDestroy
    public void close() {
        executor.shutdownNow();
    }
}
