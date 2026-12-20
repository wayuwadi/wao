package cn.wayuwa.wao.config;

import cn.wayuwa.wao.service.ChatAskAiTimeoutScheduler;
import java.time.Duration;
import java.time.Instant;
import java.util.concurrent.ScheduledFuture;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnExpression;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.concurrent.ThreadPoolTaskScheduler;

/** 全局调度关闭时，仍为聊天「问 AI」保留独立的对账与超时回收调度器。 */
@Configuration(proxyBeanMethods = false)
@ConditionalOnProperty(name = "wao.ai.chat-ask.reconcile-enabled", havingValue = "true", matchIfMissing = true)
@ConditionalOnExpression("!${wao.scheduling.enabled:true}")
public class ChatAskAiReconcileSchedulingConfiguration {

    @Bean
    public ThreadPoolTaskScheduler chatAskAiReconcileTaskScheduler() {
        var scheduler = new ThreadPoolTaskScheduler();
        scheduler.setPoolSize(1);
        scheduler.setThreadNamePrefix("chat-ask-reconcile-");
        scheduler.setRemoveOnCancelPolicy(true);
        scheduler.setWaitForTasksToCompleteOnShutdown(true);
        scheduler.setAwaitTerminationSeconds(15);
        return scheduler;
    }

    @Bean
    public ScheduledFuture<?> chatAskAiReconcileSchedule(
            @Qualifier("chatAskAiReconcileTaskScheduler") ThreadPoolTaskScheduler scheduler,
            ChatAskAiTimeoutScheduler reconciler,
            @Value("${wao.ai.chat-ask.reconcile-initial-delay-ms:15000}") long initialDelayMs,
            @Value("${wao.ai.chat-ask.reconcile-interval-ms:15000}") long intervalMs) {
        if (initialDelayMs < 0 || intervalMs <= 0) {
            throw new IllegalArgumentException(
                    "Chat ask reconcile initial delay must be nonnegative and interval must be positive");
        }
        return scheduler.scheduleWithFixedDelay(reconciler::reconcile,
                Instant.now().plusMillis(initialDelayMs), Duration.ofMillis(intervalMs));
    }
}
