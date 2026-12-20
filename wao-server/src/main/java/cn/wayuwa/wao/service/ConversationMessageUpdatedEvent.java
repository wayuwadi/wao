package cn.wayuwa.wao.service;

import java.util.List;

/** 聊天消息原位更新事件（如 AI 问答状态流转/回答落库）；事务提交后推送轻量失效信号，不含正文。 */
public record ConversationMessageUpdatedEvent(
        String roomId,
        List<Long> seqs,
        String action,
        long version) {}
