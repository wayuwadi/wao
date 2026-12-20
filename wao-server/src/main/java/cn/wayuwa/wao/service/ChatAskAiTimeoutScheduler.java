package cn.wayuwa.wao.service;

import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/** 聊天「问 AI」定时对账与超时回收调度器，防止进程重启或子进程卡死导致占位消息永久停留。 */
@Component
@ConditionalOnProperty(name = "wao.ai.chat-ask.reconcile-enabled", havingValue = "true", matchIfMissing = true)
public class ChatAskAiTimeoutScheduler {
    private final ChatAskAiService service;

    public ChatAskAiTimeoutScheduler(ChatAskAiService service) {
        this.service = service;
    }

    @Scheduled(
            fixedDelayString = "${wao.ai.chat-ask.reconcile-interval-ms:15000}",
            initialDelayString = "${wao.ai.chat-ask.reconcile-initial-delay-ms:15000}")
    public void reconcile() {
        service.reconcileActiveAsks();
    }
}
