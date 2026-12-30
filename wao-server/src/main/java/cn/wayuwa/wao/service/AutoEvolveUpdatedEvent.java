package cn.wayuwa.wao.service;

/** 自进化会话状态更新事件，事务提交后通过 SSE 通道广播 {@code auto_evolve_updated} 给属主成员。 */
public record AutoEvolveUpdatedEvent(
        String memberId,
        String runId,
        String status,
        String stopReason,
        int currentRound,
        int maxRounds,
        int deliveredPrCount,
        long ts) {}
