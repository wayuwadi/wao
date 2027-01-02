package cn.wayuwa.wao.service;

/** 分支个人整理状态变更事件（完成/归档/置顶/免打扰/标记/手动未读），仅推给操作人本人多端 SSE。 */
public record ConversationThreadOrganizedEvent(
        String roomId,
        long rootSeq,
        String memberId,
        boolean completed,
        boolean archived,
        boolean pinned,
        boolean muted,
        boolean flagged,
        boolean manualUnread,
        long readSeq,
        long version) {}
