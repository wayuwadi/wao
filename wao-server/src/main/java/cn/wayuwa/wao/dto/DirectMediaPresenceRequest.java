package cn.wayuwa.wao.dto;

/** 上报本会话的采集/观看状态（心跳、上线、更新、纯下线）。 */
public record DirectMediaPresenceRequest(
        String sessionId,
        boolean cameraOn,
        boolean screenOn,
        boolean audioOn,
        boolean watching,
        Boolean forceTakeoverScreen) {
}