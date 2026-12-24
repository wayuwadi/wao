package cn.wayuwa.wao.service;

import java.time.LocalDateTime;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/** 群聊数字分身 30 分钟离线排队与执行租约超时定时收敛调度器，防止离线节点半夜延迟唤醒。 */
@Component
@ConditionalOnProperty(name = "wao.orca.group-twin.reconcile-enabled", havingValue = "true", matchIfMissing = true)
public class GroupOrcaTwinTimeoutScheduler {
    private static final Logger log = LoggerFactory.getLogger(GroupOrcaTwinTimeoutScheduler.class);
    private final GroupOrcaTwinService groupOrcaTwins;

    public GroupOrcaTwinTimeoutScheduler(GroupOrcaTwinService groupOrcaTwins) {
        this.groupOrcaTwins = groupOrcaTwins;
    }

    @Scheduled(
            fixedDelayString = "${wao.orca.group-twin.reconcile-interval-ms:30000}",
            initialDelayString = "${wao.orca.group-twin.reconcile-initial-delay-ms:30000}")
    public void reconcile() {
        try {
            groupOrcaTwins.reconcileExpiredGroupMentions(LocalDateTime.now());
        } catch (RuntimeException ex) {
            log.warn("Reconciling expired group Orca twin dispatches failed: {}", ex.getMessage(), ex);
        }
    }
}
