package cn.wayuwa.wao.service;

/** 分支消息或分支摘要变更事件：事务提交后通过 SSE 推送 thread_message 与 thread_summary。 */
public record ConversationThreadChangedEvent(
        String roomId,
        long rootSeq,
        Long messageSeq,
        String action,
        long version) {}
