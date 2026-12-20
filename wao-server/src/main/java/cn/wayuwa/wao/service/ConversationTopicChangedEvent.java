package cn.wayuwa.wao.service;

import java.util.List;

/** 话题元数据或状态变更后的轻量事件（仅含房间 ID 与动作，绝不含正文/密钥）。 */
public record ConversationTopicChangedEvent(
        String roomId,
        String parentRoomId,
        List<String> recipients,
        String action,
        long version) {}
