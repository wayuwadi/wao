package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.BadRequestException;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;

/**
 * 外部任务同步出站 HTTP 客户端。
 *
 * <p>特性：固定 {@code Redirect.NEVER}、每次发送前重做 SSRF 校验、仅对网络异常 / 429 / 5xx 做指数退避重试、
 * 其他 4xx 与 3xx 立即终止，且严禁在日志或错误摘要中打印完整 URL、Bearer Token 或工单正文。
 */
@Component
public class TaskExternalOutboundHttpClient {

    private static final Logger log = LoggerFactory.getLogger(TaskExternalOutboundHttpClient.class);
    private static final int MAX_ERROR_CHARS = 512;

    @FunctionalInterface
    interface Sleeper {
        void sleep(long millis) throws InterruptedException;
    }

    public record SendResult(boolean success, Integer httpStatus, int attempts, String errorSummary) {}

    private final TaskExternalOutboundProperties properties;
    private final TaskExternalOutboundUrlValidator urlValidator;
    private final HttpClient httpClient;
    private final Sleeper sleeper;

    @Autowired
    public TaskExternalOutboundHttpClient(
            TaskExternalOutboundProperties properties,
            TaskExternalOutboundUrlValidator urlValidator) {
        this(properties, urlValidator,
                HttpClient.newBuilder()
                        .connectTimeout(Duration.ofMillis(properties.connectTimeoutMs()))
                        .followRedirects(HttpClient.Redirect.NEVER)
                        .build(),
                Thread::sleep);
    }

    TaskExternalOutboundHttpClient(
            TaskExternalOutboundProperties properties,
            TaskExternalOutboundUrlValidator urlValidator,
            HttpClient httpClient,
            Sleeper sleeper) {
        this.properties = properties;
        this.urlValidator = urlValidator;
        this.httpClient = httpClient;
        this.sleeper = sleeper;
    }

    /**
     * 发送 JSON POST 到外部 Webhook，按策略执行超时保护与有限退避重试。
     */
    public SendResult postJson(String rawUrl, String bearerToken, String jsonBody, int timeoutMs, int maxRetries) {
        URI uri;
        try {
            uri = urlValidator.validate(rawUrl);
        } catch (BadRequestException ex) {
            return new SendResult(false, null, 0, truncateError("ssrf_blocked: " + ex.getMessage()));
        }

        int boundedRetries = Math.max(0, Math.min(5, maxRetries));
        int boundedTimeoutMs = Math.max(1000, Math.min(30_000, timeoutMs));
        int totalAttempts = boundedRetries + 1;

        Integer lastStatus = null;
        String lastError = null;
        for (int attempt = 1; attempt <= totalAttempts; attempt++) {
            // 每次重试前再次执行域名解析与 SSRF 校验，防 DNS Rebinding。
            if (attempt > 1) {
                try {
                    uri = urlValidator.validate(rawUrl);
                } catch (BadRequestException ex) {
                    return new SendResult(false, lastStatus, attempt - 1,
                            truncateError("ssrf_blocked: " + ex.getMessage()));
                }
            }

            HttpRequest.Builder reqBuilder = HttpRequest.newBuilder(uri)
                    .timeout(Duration.ofMillis(boundedTimeoutMs))
                    .header("Content-Type", "application/json; charset=utf-8")
                    .header("Accept", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString(jsonBody, StandardCharsets.UTF_8));
            if (bearerToken != null && !bearerToken.isBlank()) {
                reqBuilder.header("Authorization", "Bearer " + bearerToken.trim());
            }

            try {
                HttpResponse<String> response = httpClient.send(
                        reqBuilder.build(),
                        HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
                int code = response.statusCode();
                lastStatus = code;
                if (code >= 200 && code < 300) {
                    return new SendResult(true, code, attempt, null);
                }
                if (code >= 300 && code < 400) {
                    // 严格禁止重定向绕过 SSRF，直接终止不重试。
                    return new SendResult(false, code, attempt, "http_redirect_rejected: HTTP " + code);
                }
                if (code == 429 || code >= 500) {
                    lastError = "http_retryable_error: HTTP " + code;
                    if (attempt < totalAttempts) {
                        backoffSleep(attempt);
                        continue;
                    }
                    return new SendResult(false, code, attempt, truncateError(lastError));
                }
                // 其余 4xx 属于客户端鉴权/参数错误，立即终止不重试。
                return new SendResult(false, code, attempt, "http_client_error: HTTP " + code);
            } catch (InterruptedException ex) {
                Thread.currentThread().interrupt();
                return new SendResult(false, lastStatus, attempt, "interrupted");
            } catch (IOException | RuntimeException ex) {
                // 只记异常类名，严禁记录异常 message 以防泄露含密钥的 URL 或响应体。
                lastError = "network_error: " + ex.getClass().getSimpleName();
                log.warn("外部任务同步出站 HTTP 请求异常：attempt={}/{} type={}",
                        attempt, totalAttempts, ex.getClass().getSimpleName());
                if (attempt < totalAttempts) {
                    try {
                        backoffSleep(attempt);
                    } catch (InterruptedException ie) {
                        Thread.currentThread().interrupt();
                        return new SendResult(false, lastStatus, attempt, "interrupted");
                    }
                    continue;
                }
                return new SendResult(false, lastStatus, attempt, truncateError(lastError));
            }
        }
        return new SendResult(false, lastStatus, totalAttempts, truncateError(lastError));
    }

    private void backoffSleep(int failedAttempt) throws InterruptedException {
        long base = properties.retryBaseDelayMs();
        if (base <= 0) {
            return;
        }
        long delayMs = Math.min(30_000L, base * (1L << Math.min(4, failedAttempt - 1)));
        sleeper.sleep(delayMs);
    }

    private static String truncateError(String raw) {
        if (raw == null) return null;
        String clean = raw.replace('\r', ' ').replace('\n', ' ').trim();
        return clean.length() <= MAX_ERROR_CHARS ? clean : clean.substring(0, MAX_ERROR_CHARS);
    }
}
