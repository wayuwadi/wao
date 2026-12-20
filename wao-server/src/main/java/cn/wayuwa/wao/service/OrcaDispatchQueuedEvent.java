package cn.wayuwa.wao.service;

import java.util.List;

/** 属主 Orca 派发任务入队后的轻量事件，供 SSE 实时唤醒本机 Mac Relay 与可选 Webhook 兜底发送。 */
public record OrcaDispatchQueuedEvent(
        String memberId,
        String dispatchId,
        String targetNodeId,
        String dispatchKind,
        String botId,
        String botName,
        String roomId,
        List<Long> seqs,
        long version) {}
