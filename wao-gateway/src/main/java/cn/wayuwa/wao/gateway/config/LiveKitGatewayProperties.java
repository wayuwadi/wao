package cn.wayuwa.wao.gateway.config;

import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * 网关层 LiveKit SFU WebSocket / HTTP 反向代理配置（{@code wao.media.livekit.*}）。
 *
 * <p>与业务服务端的 {@code wao.media.livekit.{enabled,url,api-key,api-secret,token-ttl-seconds}} 解耦：
 * 网关仅负责将 {@code /livekit-rtc/**} 剥离前缀后代理至上游自建 LiveKit Server（默认 {@code http://127.0.0.1:7880}）。
 */
@ConfigurationProperties("wao.media.livekit")
public record LiveKitGatewayProperties(
        String upstreamUrl,
        Integer connectTimeoutMs,
        Long responseTimeoutMs) {

    public static final String DEFAULT_UPSTREAM_URL = "http://127.0.0.1:7880";
    public static final int DEFAULT_CONNECT_TIMEOUT_MS = 10_000;
    public static final long DEFAULT_RESPONSE_TIMEOUT_MS = -1L;

    public LiveKitGatewayProperties {
        upstreamUrl = normalizeUpstreamUrl(upstreamUrl);
        if (connectTimeoutMs == null || connectTimeoutMs <= 0) {
            connectTimeoutMs = DEFAULT_CONNECT_TIMEOUT_MS;
        }
        if (responseTimeoutMs == null || responseTimeoutMs == 0L) {
            responseTimeoutMs = DEFAULT_RESPONSE_TIMEOUT_MS;
        }
    }

    public static LiveKitGatewayProperties defaults() {
        return new LiveKitGatewayProperties(
                DEFAULT_UPSTREAM_URL, DEFAULT_CONNECT_TIMEOUT_MS, DEFAULT_RESPONSE_TIMEOUT_MS);
    }

    private static String normalizeUpstreamUrl(String raw) {
        if (raw == null || raw.isBlank()) {
            return DEFAULT_UPSTREAM_URL;
        }
        String trimmed = raw.trim();
        while (trimmed.endsWith("/")) {
            trimmed = trimmed.substring(0, trimmed.length() - 1);
        }
        return trimmed.isEmpty() ? DEFAULT_UPSTREAM_URL : trimmed;
    }
}
