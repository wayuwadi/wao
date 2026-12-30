package cn.wayuwa.wao.config;

import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * 双人私聊伴随屏幕共享与摄像头的 LiveKit SFU 配置（{@code wao.media.livekit.*}）。
 *
 * <p>默认关闭（{@code enabled = false}），平滑回退原有 P2P 传输模式；仅当 {@code enabled == true}
 * 且 {@code url}、{@code apiKey}、{@code apiSecret} 均非空时对外宣告 {@code transportMode = "livekit"}。
 * {@code apiSecret} 仅用于服务端签发 HS256 JWT，严禁出现在 {@link #toString()}、日志、异常或响应中。
 */
@ConfigurationProperties("wao.media.livekit")
public record LiveKitMediaProperties(
        boolean enabled,
        String url,
        String apiKey,
        String apiSecret,
        long tokenTtlSeconds) {

    public static final long DEFAULT_TOKEN_TTL_SECONDS = 900L;
    public static final String TRANSPORT_LIVEKIT = "livekit";
    public static final String TRANSPORT_P2P = "p2p";

    public LiveKitMediaProperties {
        url = blankToNull(url);
        apiKey = blankToNull(apiKey);
        apiSecret = blankToNull(apiSecret);
        if (tokenTtlSeconds <= 0) tokenTtlSeconds = DEFAULT_TOKEN_TTL_SECONDS;
    }

    public static LiveKitMediaProperties defaults() {
        return new LiveKitMediaProperties(false, null, null, null, DEFAULT_TOKEN_TTL_SECONDS);
    }

    /** 仅在启用且三大核心项均非空时认为 LiveKit SFU 已就绪。 */
    public boolean isConfigured() {
        return enabled && url != null && apiKey != null && apiSecret != null;
    }

    /** 返回对外透出的媒体传输模式：{@code "livekit"} 或 {@code "p2p"}。 */
    public String transportMode() {
        return isConfigured() ? TRANSPORT_LIVEKIT : TRANSPORT_P2P;
    }

    @Override
    public String toString() {
        return "LiveKitMediaProperties[enabled=" + enabled
                + ", url=" + url
                + ", apiKeyConfigured=" + (apiKey != null)
                + ", apiSecret=[REDACTED]"
                + ", tokenTtlSeconds=" + tokenTtlSeconds
                + "]";
    }

    private static String blankToNull(String value) {
        return value == null || value.isBlank() ? null : value.trim();
    }
}
