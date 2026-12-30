package cn.wayuwa.wao.dto;

import cn.wayuwa.wao.config.LiveKitMediaProperties;
import com.fasterxml.jackson.annotation.JsonInclude;
import java.util.List;

/**
 * 双人私聊伴随媒体的房间内存态快照。
 *
 * <p>{@code signalCursor} 是接收方信令信箱的当前游标：客户端在开启/观看时记下它，随后用
 * {@code GET /media/signals?after=游标} 补拉 SSE 不可达（Mac 原生协议、缓冲代理）时错过的信令。
 * {@code transportMode} 标识当前生效的媒体传输模式（{@code "livekit"} 或 {@code "p2p"}）。
 * {@code callId} 与 {@code startedAt} 标识当前活跃通话（无活跃通话时为 {@code null}）。
 */
@JsonInclude(JsonInclude.Include.NON_NULL)
public record DirectMediaStateDto(
        String roomId,
        List<Participant> participants,
        List<IceServerDto> iceServers,
        Long signalCursor,
        String transportMode,
        String callId,
        Long startedAt) {

    public DirectMediaStateDto {
        if (transportMode == null || transportMode.isBlank()) {
            transportMode = LiveKitMediaProperties.TRANSPORT_P2P;
        }
    }

    public DirectMediaStateDto(String roomId, List<Participant> participants, List<IceServerDto> iceServers,
            Long signalCursor, String transportMode) {
        this(roomId, participants, iceServers, signalCursor, transportMode, null, null);
    }

    public DirectMediaStateDto(String roomId, List<Participant> participants, List<IceServerDto> iceServers,
            Long signalCursor) {
        this(roomId, participants, iceServers, signalCursor, LiveKitMediaProperties.TRANSPORT_P2P, null, null);
    }

    public DirectMediaStateDto(String roomId, List<Participant> participants, List<IceServerDto> iceServers) {
        this(roomId, participants, iceServers, null, LiveKitMediaProperties.TRANSPORT_P2P, null, null);
    }

    /** 单个成员当前活跃会话的采集/观看状态。 */
    public record Participant(
            String memberId,
            String sessionId,
            boolean cameraOn,
            boolean screenOn,
            boolean audioOn,
            boolean watching,
            long updatedAt) {
    }
}
