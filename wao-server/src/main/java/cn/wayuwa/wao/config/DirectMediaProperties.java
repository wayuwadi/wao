package cn.wayuwa.wao.config;

import java.util.List;
import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * 双人私聊伴随摄像头/共享屏幕的 WebRTC 配置（{@code wao.webrtc.*}）。
 *
 * <p>V1 仅 STUN 直连；TURN 为可选配置位。{@code turnSharedSecret} 存在时按 coturn REST 方式下发临时凭据，
 * 优先于静态 {@code turnUsername/turnCredential}。
 */
@ConfigurationProperties("wao.webrtc")
public record DirectMediaProperties(
        List<String> stunUrls,
        List<String> turnUrls,
        String turnUsername,
        String turnCredential,
        String turnSharedSecret,
        long turnTtlSeconds,
        long presenceTtlMs) {

    public static final List<String> DEFAULT_STUN_URLS = List.of(
            "stun:stun.miwifi.com:3478",
            "stun:stun.qq.com:3478",
            "stun:stun.l.google.com:19302");
    public static final long DEFAULT_TURN_TTL_SECONDS = 3600L;
    public static final long DEFAULT_PRESENCE_TTL_MS = 30_000L;

    public DirectMediaProperties {
        stunUrls = clean(stunUrls);
        if (stunUrls.isEmpty()) stunUrls = DEFAULT_STUN_URLS;
        turnUrls = clean(turnUrls);
        turnUsername = blankToNull(turnUsername);
        turnCredential = blankToNull(turnCredential);
        turnSharedSecret = blankToNull(turnSharedSecret);
        if (turnTtlSeconds <= 0) turnTtlSeconds = DEFAULT_TURN_TTL_SECONDS;
        if (presenceTtlMs <= 0) presenceTtlMs = DEFAULT_PRESENCE_TTL_MS;
    }

    public static DirectMediaProperties defaults() {
        return new DirectMediaProperties(null, null, null, null, null, 0, 0);
    }

    private static List<String> clean(List<String> values) {
        if (values == null) return List.of();
        return values.stream()
                .filter(v -> v != null && !v.isBlank())
                .map(String::trim)
                .distinct()
                .toList();
    }

    private static String blankToNull(String value) {
        return value == null || value.isBlank() ? null : value.trim();
    }
}