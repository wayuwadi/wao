package cn.wayuwa.wao.config;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.scheduling.concurrent.ThreadPoolTaskScheduler;

/**
 * 本地连接共享数据库时可统一关闭定时任务，部署节点默认保持启用。
 * 显式配置多线程调度池，避免单线程调度器中 1s 高频轮询被耗时定时任务阻塞。
 */
@Configuration(proxyBeanMethods = false)
@EnableScheduling
@ConditionalOnProperty(name = "wao.scheduling.enabled", havingValue = "true", matchIfMissing = true)
public class SchedulingConfiguration {

    @Bean(name = "taskScheduler")
    public ThreadPoolTaskScheduler taskScheduler(
            @Value("${spring.task.scheduling.pool.size:8}") int poolSize,
            @Value("${spring.task.scheduling.thread-name-prefix:wao-scheduling-}") String threadNamePrefix) {
        if (poolSize < 1 || poolSize > 64) {
            throw new IllegalArgumentException("Scheduling pool size must be between 1 and 64");
        }
        var scheduler = new ThreadPoolTaskScheduler();
        scheduler.setPoolSize(poolSize);
        scheduler.setThreadNamePrefix(threadNamePrefix);
        scheduler.setRemoveOnCancelPolicy(true);
        scheduler.setWaitForTasksToCompleteOnShutdown(true);
        scheduler.setAwaitTerminationSeconds(30);
        return scheduler;
    }
}
