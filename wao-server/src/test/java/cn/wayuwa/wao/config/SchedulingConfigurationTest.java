package cn.wayuwa.wao.config;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.scheduling.annotation.ScheduledAnnotationBeanPostProcessor;
import org.springframework.scheduling.concurrent.ThreadPoolTaskScheduler;
import org.yaml.snakeyaml.Yaml;

import static org.assertj.core.api.Assertions.assertThat;

class SchedulingConfigurationTest {
    private final ApplicationContextRunner context = new ApplicationContextRunner()
            .withUserConfiguration(SchedulingConfiguration.class);

    @Test
    void deploymentKeepsSchedulingEnabledWithMultiThreadedNamedPoolByDefault() {
        context.run(application -> {
            assertThat(application)
                    .hasSingleBean(ScheduledAnnotationBeanPostProcessor.class)
                    .hasSingleBean(ThreadPoolTaskScheduler.class);
            var scheduler = application.getBean("taskScheduler", ThreadPoolTaskScheduler.class);
            assertThat(scheduler.getScheduledThreadPoolExecutor().getCorePoolSize()).isEqualTo(8);
            assertThat(scheduler.getThreadNamePrefix()).isEqualTo("wao-scheduling-");
            assertThat(scheduler.getScheduledThreadPoolExecutor().getRemoveOnCancelPolicy()).isTrue();
        });
    }

    @Test
    void schedulingPoolSizeCanBeCustomizedViaProperty() {
        context.withPropertyValues("spring.task.scheduling.pool.size=12")
                .run(application -> {
                    var scheduler = application.getBean("taskScheduler", ThreadPoolTaskScheduler.class);
                    assertThat(scheduler.getScheduledThreadPoolExecutor().getCorePoolSize()).isEqualTo(12);
                });
    }

    @Test
    void localCloudDisablesAllScheduledMethodRegistration() {
        context.withPropertyValues("wao.scheduling.enabled=false")
                .run(application -> assertThat(application)
                        .doesNotHaveBean(ScheduledAnnotationBeanPostProcessor.class)
                        .doesNotHaveBean(ThreadPoolTaskScheduler.class));
    }

    @Test
    @SuppressWarnings("unchecked")
    void applicationYmlConfiguresSchedulingPoolHikariAndMysqlJdbcParams() throws Exception {
        Map<String, Object> root = new Yaml().load(Files.readString(Path.of("src/main/resources/application.yml")));
        Map<String, Object> spring = (Map<String, Object>) root.get("spring");
        Map<String, Object> datasource = (Map<String, Object>) spring.get("datasource");
        String url = (String) datasource.get("url");
        assertThat(url)
                .contains("useUnicode=true")
                .contains("characterEncoding=utf8")
                .contains("serverTimezone=Asia/Shanghai")
                .contains("allowPublicKeyRetrieval=true")
                .contains("cachePrepStmts=true")
                .contains("prepStmtCacheSize=250")
                .contains("prepStmtCacheSqlLimit=2048")
                .contains("useServerPrepStmts=true")
                .contains("rewriteBatchedStatements=true");

        Map<String, Object> hikari = (Map<String, Object>) datasource.get("hikari");
        assertThat(hikari)
                .containsKey("maximum-pool-size")
                .containsKey("minimum-idle")
                .containsKey("connection-timeout")
                .containsKey("idle-timeout")
                .containsKey("max-lifetime");

        Map<String, Object> task = (Map<String, Object>) spring.get("task");
        Map<String, Object> scheduling = (Map<String, Object>) task.get("scheduling");
        Map<String, Object> pool = (Map<String, Object>) scheduling.get("pool");
        assertThat(String.valueOf(pool.get("size"))).contains("8");
    }
}
