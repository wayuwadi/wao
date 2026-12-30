package cn.wayuwa.wao.service;

import cn.wayuwa.wao.config.LiveKitMediaProperties;
import cn.wayuwa.wao.dto.LiveKitTokenDto;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.time.Clock;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.Map;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * 签发符合 LiveKit 协议规范的标准 HS256 JWT AccessToken。
 *
 * <p>纯 JDK {@code HmacSHA256} 实现，零额外传递依赖，且与 LiveKit Cloud / 自建开源 LiveKit Server 100% 兼容。
 * 任何异常路径均不透出 {@code apiSecret}。
 */
public final class LiveKitTokenService {
    public static final String ROOM_PREFIX = "wao-dm-";
    private static final String JWT_HEADER_JSON = "{\"alg\":\"HS256\",\"typ\":\"JWT\"}";
    private static final String JWT_HEADER_B64 = base64Url(JWT_HEADER_JSON.getBytes(StandardCharsets.UTF_8));

    private LiveKitTokenService() {
    }

    public static String roomNameFor(String conversationId) {
        return ROOM_PREFIX + conversationId;
    }

    public static LiveKitTokenDto issueToken(
            LiveKitMediaProperties properties,
            ObjectMapper json,
            Clock clock,
            String conversationId,
            String userId,
            String displayName) {
        if (properties == null || !properties.isConfigured()) {
            throw new IllegalStateException("LiveKit 媒体服务未就绪");
        }
        String roomName = roomNameFor(conversationId);
        String resolvedName = (displayName == null || displayName.isBlank()) ? userId : displayName.trim();
        long nowSeconds = clock.millis() / 1000L;
        long expSeconds = nowSeconds + properties.tokenTtlSeconds();

        Map<String, Object> videoGrant = new LinkedHashMap<>();
        videoGrant.put("roomJoin", true);
        videoGrant.put("room", roomName);
        videoGrant.put("canPublish", true);
        videoGrant.put("canSubscribe", true);
        videoGrant.put("canPublishData", true);

        Map<String, Object> claims = new LinkedHashMap<>();
        claims.put("iss", properties.apiKey());
        claims.put("sub", userId);
        claims.put("name", resolvedName);
        claims.put("iat", nowSeconds);
        claims.put("nbf", nowSeconds);
        claims.put("exp", expSeconds);
        claims.put("video", videoGrant);

        String payloadB64;
        try {
            payloadB64 = base64Url(json.writeValueAsBytes(claims));
        } catch (Exception ex) {
            throw new IllegalStateException("LiveKit 媒体令牌编码失败");
        }

        String signingInput = JWT_HEADER_B64 + "." + payloadB64;
        String signatureB64 = hmacSha256Base64Url(properties.apiSecret(), signingInput);
        String jwt = signingInput + "." + signatureB64;

        return new LiveKitTokenDto(properties.url(), jwt, roomName, userId, expSeconds * 1000L);
    }

    static String hmacSha256Base64Url(String secret, String message) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            return base64Url(mac.doFinal(message.getBytes(StandardCharsets.UTF_8)));
        } catch (GeneralSecurityException ex) {
            throw new IllegalStateException("LiveKit 媒体令牌签名失败");
        }
    }

    private static String base64Url(byte[] bytes) {
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
    }
}
