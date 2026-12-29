package cn.wayuwa.wao.dto;

import com.fasterxml.jackson.annotation.JsonInclude;
import java.util.List;

/**
 * 双人私聊伴随媒体的房间内存态快照。
 *
 * <p>{@code signalCursor} 是接收方信令信箱的当前游标：客户端在开启/观看时记下它，随后用
 * {@code GET /media/signals?after=游标} 补拉 SSE 不可达（Mac 原生协议、缓冲代理）时错过的信令。
 */
@JsonInclude(JsonInclude.Include.NON_NULL)
public record DirectMediaStateDto(String roomId, List<Participant> participants, List<IceServerDto> iceServers,
        Long signalCursor) {

    public DirectMediaStateDto(String roomId, List<Participant> participants, List<IceServerDto> iceServers) {
        this(roomId, participants, iceServers, null);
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
