package cn.wayuwa.wao.dto;

import java.time.LocalDateTime;
import java.util.Map;

/** 聊天消息共享转存标识 DTO；无权限查看目标时，targetId/targetTitle/targetStatus/targetRoute/meta 均为 null。 */
public record MessageConversionDto(
        String id,
        long seq,
        String kind,
        String status,
        String creatorId,
        String creatorName,
        boolean mine,
        boolean accessible,
        String targetId,
        String targetTitle,
        String targetStatus,
        String targetRoute,
        Map<String, Object> meta,
        LocalDateTime createdAt,
        LocalDateTime updatedAt) {}
