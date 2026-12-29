package cn.wayuwa.wao.dto;

import com.fasterxml.jackson.databind.JsonNode;

/** 点对点 WebRTC 信令：offer/answer/ice/reaction/bye，经 SSE 转发给同房另一名成员。 */
public record DirectMediaSignalRequest(
        String fromSessionId,
        String toMemberId,
        String toSessionId,
        String kind,
        JsonNode payload) {
}