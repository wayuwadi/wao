package cn.wayuwa.wao.service;

/** 私聊在线态变化事件（由 ConversationEventStream 实时推送给直连对端）。 */
public record ConversationPresenceChangedEvent(
        String memberId,
        boolean hidden,
        ConversationPresence.MemberPresence presence,
        long version) {}
