package cn.wayuwa.wao.config;

import cn.wayuwa.wao.service.ConversationDailyArchiveService;
import java.util.concurrent.ScheduledFuture;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.autoconfigure.condition.ConditionalOnExpression;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.concurrent.ThreadPoolTaskScheduler;
import org.springframework.scheduling.support.CronTrigger;

/** 关闭全局调度的节点可以只启用 WAO 私聊备份，无需启用飞书收集。 */
@Configuration(proxyBeanMethods = false)
@ConditionalOnExpression("!${wao.scheduling.enabled:true} && ${wao.conversations.archive-scheduling-enabled:false}")
public class ConversationArchiveSchedulingConfiguration {
    @Bean
    public ThreadPoolTaskScheduler conversationArchiveScheduler() {
        var scheduler = new ThreadPoolTaskScheduler();
        scheduler.setThreadNamePrefix("conversation-archive-");
        return scheduler;
    }

    @Bean
    public ScheduledFuture<?> conversationArchiveSchedule(
            @Qualifier("conversationArchiveScheduler") ThreadPoolTaskScheduler scheduler,
            ConversationDailyArchiveService archive) {
        return scheduler.schedule(archive::runMidnight,
                new CronTrigger(ConversationDailyArchiveService.CRON, ConversationDailyArchiveService.ZONE));
    }
}
