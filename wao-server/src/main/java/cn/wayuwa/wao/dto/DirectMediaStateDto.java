package cn.wayuwa.wao.dto;

import java.util.List;

/** 双人私聊伴随媒体的房间内存态快照。 */
public record DirectMediaStateDto(String roomId, List<Participant> participants, List<IceServerDto> iceServers) {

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