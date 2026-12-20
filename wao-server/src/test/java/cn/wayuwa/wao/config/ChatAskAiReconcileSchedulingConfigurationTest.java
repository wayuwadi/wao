package cn.wayuwa.wao.config;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.timeout;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;

import cn.wayuwa.wao.service.AttendanceSyncScheduler;
import cn.wayuwa.wao.service.ChatAskAiService;
import cn.wayuwa.wao.service.ChatAskAiTimeoutScheduler;
import java.util.concurrent.ScheduledFuture;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.scheduling.annotation.ScheduledAnnotationBeanPostProcessor;
import org.springframework.scheduling.concurrent.ThreadPoolTaskScheduler;

class ChatAskAiReconcileSchedulingConfigurationTest {
    private final ChatAskAiService chatAskAiService = mock(ChatAskAiService.class);
    private final ApplicationContextRunner context = new ApplicationContextRunner()
            .withUserConfiguration(
                    SchedulingConfiguration.class,
                    ChatAskAiTimeoutScheduler.class,
                    ChatAskAiReconcileSchedulingConfiguration.class)
            .withBean(ChatAskAiService.class, () -> chatAskAiService);

    @Test
    void globalSchedulingOffWithReconcileEnabledRunsIndependentSchedulerAndContinuesAfterFailure() {
        doThrow(new IllegalStateException("temporary failure")).doReturn(0).when(chatAskAiService).reconcileActiveAsks();
        context.withPropertyValues(
                        "wao.scheduling.enabled=false",
                        "wao.ai.chat-ask.reconcile-enabled=true",
                        "wao.ai.chat-ask.reconcile-initial-delay-ms=50",
                        "wao.ai.chat-ask.reconcile-interval-ms=50")
                .run(app -> {
                    assertThat(app).hasNotFailed()
                            .doesNotHaveBean(ScheduledAnnotationBeanPostProcessor.class)
                            .hasBean("chatAskAiReconcileTaskScheduler");
                    var scheduler = app.getBean("chatAskAiReconcileTaskScheduler", ThreadPoolTaskScheduler.class);
                    assertThat(scheduler.getScheduledThreadPoolExecutor().getCorePoolSize()).isEqualTo(1);
                    assertThat(scheduler.getThreadNamePrefix()).isEqualTo("chat-ask-reconcile-");
                    verify(chatAskAiService, timeout(3000).atLeast(2)).reconcileActiveAsks();
                    assertThat(app.getBean("chatAskAiReconcileSchedule", ScheduledFuture.class).isDone()).isFalse();
                });
    }

    @Test
    void globalSchedulingOffDefaultsToReconcileEnabled() {
        context.withPropertyValues(
                        "wao.scheduling.enabled=false",
                        "wao.ai.chat-ask.reconcile-initial-delay-ms=50",
                        "wao.ai.chat-ask.reconcile-interval-ms=50")
                .run(app -> {
                    assertThat(app).hasNotFailed()
                            .doesNotHaveBean(ScheduledAnnotationBeanPostProcessor.class)
                            .hasBean("chatAskAiReconcileTaskScheduler")
                            .hasBean("chatAskAiReconcileSchedule");
                    verify(chatAskAiService, timeout(3000).atLeastOnce()).reconcileActiveAsks();
                });
    }

    @Test
    void globalSchedulingOffWithReconcileDisabledDoesNotRegisterScheduler() {
        context.withPropertyValues(
                        "wao.scheduling.enabled=false",
                        "wao.ai.chat-ask.reconcile-enabled=false")
                .run(app -> {
                    assertThat(app).hasNotFailed()
                            .doesNotHaveBean(ChatAskAiTimeoutScheduler.class)
                            .doesNotHaveBean("chatAskAiReconcileTaskScheduler")
                            .doesNotHaveBean(ScheduledAnnotationBeanPostProcessor.class);
                    verifyNoInteractions(chatAskAiService);
                });
    }

    @Test
    void globalSchedulingOnDoesNotDoubleRegister() {
        context.withPropertyValues(
                        "wao.scheduling.enabled=true",
                        "wao.ai.chat-ask.reconcile-enabled=true")
                .run(app -> {
                    assertThat(app).hasNotFailed()
                            .hasSingleBean(ScheduledAnnotationBeanPostProcessor.class)
                            .hasSingleBean(ChatAskAiTimeoutScheduler.class)
                            .doesNotHaveBean("chatAskAiReconcileTaskScheduler")
                            .doesNotHaveBean("chatAskAiReconcileSchedule");
                });
    }

    @Test
    void rejectsNonPositiveIntervalOrNegativeInitialDelay() {
        context.withPropertyValues(
                        "wao.scheduling.enabled=false",
                        "wao.ai.chat-ask.reconcile-enabled=true",
                        "wao.ai.chat-ask.reconcile-interval-ms=0")
                .run(app -> assertThat(app).hasFailed()
                        .getFailure().rootCause().isInstanceOf(IllegalArgumentException.class));
        context.withPropertyValues(
                        "wao.scheduling.enabled=false",
                        "wao.ai.chat-ask.reconcile-enabled=true",
                        "wao.ai.chat-ask.reconcile-initial-delay-ms=-1")
                .run(app -> assertThat(app).hasFailed()
                        .getFailure().rootCause().isInstanceOf(IllegalArgumentException.class));
    }

    @Test
    void coexistsWithAttendanceIndependentScheduler() {
        context.withUserConfiguration(AttendanceSchedulingConfiguration.class)
                .withBean(AttendanceSyncScheduler.class, () -> mock(AttendanceSyncScheduler.class))
                .withPropertyValues(
                        "wao.scheduling.enabled=false",
                        "wao.attendance.scheduling-enabled=true",
                        "wao.ai.chat-ask.reconcile-enabled=true")
                .run(app -> {
                    assertThat(app).hasNotFailed()
                            .hasBean("attendanceTaskScheduler")
                            .hasBean("chatAskAiReconcileTaskScheduler")
                            .doesNotHaveBean(ScheduledAnnotationBeanPostProcessor.class);
                });
    }
}
