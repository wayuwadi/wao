package cn.wayuwa.wao.service;

/** 分支已读游标推进事件，用于事务提交后向同会话在线成员广播 {@code thread_read} SSE。 */
public record ConversationThreadReadEvent(
        String roomId,
        long rootSeq,
        String memberId,
        long readSeq,
        long version) {}
