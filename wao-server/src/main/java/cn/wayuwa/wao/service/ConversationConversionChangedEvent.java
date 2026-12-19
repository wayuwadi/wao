package cn.wayuwa.wao.service;

import java.util.List;

/** 聊天消息转存变更事件；事务提交后由 ConversationEventStream 推送轻量失效信号。 */
public record ConversationConversionChangedEvent(
        String roomId,
        List<Long> seqs,
        String action,
        String kind,
        long version) {}
