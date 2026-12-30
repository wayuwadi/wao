package cn.wayuwa.wao.dto;

/**
 * LiveKit SFU 房间动态访问令牌响应。
 *
 * @param url       LiveKit 信令入口（例如 {@code wss://wao.wayuwa.cn/livekit-rtc} 或 LiveKit Cloud 地址）
 * @param token     HS256 签名的 LiveKit AccessToken JWT
 * @param roomName  房间名，固定格式 {@code wao-dm-<conversationId>}
 * @param identity  当前成员身份（userId）
 * @param expiresAt 令牌过期时间（UTC 毫秒时间戳）
 */
public record LiveKitTokenDto(
        String url,
        String token,
        String roomName,
        String identity,
        long expiresAt) {
}
