package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;
import cn.wayuwa.wao.domain.AutomationJobEntity;
import cn.wayuwa.wao.domain.FeishuNotificationEntity;
import cn.wayuwa.wao.domain.FeishuNotificationFeedbackEntity;
import cn.wayuwa.wao.feishu.FeishuOpenApiClient;
import cn.wayuwa.wao.feishu.FeishuApiException;
import cn.wayuwa.wao.mapper.*;
import com.baomidou.mybatisplus.core.MybatisConfiguration;
import com.baomidou.mybatisplus.core.metadata.TableInfoHelper;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import org.apache.ibatis.builder.MapperBuilderAssistant;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class NotificationFeedbackServiceTest {
    @BeforeAll
    static void initializeMapperMetadata() {
        var assistant = new MapperBuilderAssistant(new MybatisConfiguration(), "");
        TableInfoHelper.initTableInfo(assistant, FeishuNotificationFeedbackEntity.class);
        TableInfoHelper.initTableInfo(assistant, AutomationJobEntity.class);
    }
    private final FeishuNotificationFeedbackMapper mapper = mock(FeishuNotificationFeedbackMapper.class);
    private final AutomationJobMapper jobs = mock(AutomationJobMapper.class);
    private final FeishuNotificationMapper notifications = mock(FeishuNotificationMapper.class);
    private final FeishuReactionAuthorizationService authorization = mock(FeishuReactionAuthorizationService.class);
    private final FeishuOpenApiClient feishu = mock(FeishuOpenApiClient.class);
    private final NotificationFeedbackService service = new NotificationFeedbackService(mapper, jobs, notifications, authorization, feishu);
    private final ObjectMapper json = new ObjectMapper();
    private final FeishuNotificationEntity notification = new FeishuNotificationEntity();
    private final List<FeishuNotificationFeedbackEntity> rows = new ArrayList<>();

    @BeforeEach void setup() {
        notification.setId("n1"); notification.setJobId("job1"); notification.setSentAt(LocalDateTime.now());
        notification.setMessageId("om_original"); notification.setCardTitle("下班提醒");
        when(notifications.lockById("n1")).thenReturn(notification);
        when(authorization.accessToken("ou_brother")).thenReturn("user-brother-token");
        when(authorization.accessToken("ou_younger")).thenReturn("user-younger-token");
        when(mapper.insert(any(FeishuNotificationFeedbackEntity.class))).thenAnswer(call -> { rows.add(call.getArgument(0)); return 1; });
        when(feishu.addUserMessageReaction(any(), any(), any(), any())).thenAnswer(call -> "r-" + call.getArgument(3) + "-" + call.getArgument(2));
    }
    private JsonNode event(String who, String action, String message) throws Exception {
        var event = json.createObjectNode(); event.putObject("operator").put("open_id", who);
        event.putObject("context").put("open_message_id", message);
        event.putObject("action").putObject("value").put("kind", "automation-feedback")
                .put("notificationId", "n1").put("action", action).put("open_id", "ou_spoof");
        return event;
    }
    @Test void twoPeopleReactUsingTheirOwnCredentialsAndNeverSendMessages() throws Exception {
        assertThat(service.collect(event("ou_brother", "done", "om_original")).displayed()).isTrue();
        assertThat(service.collect(event("ou_younger", "done", "om_original")).displayed()).isTrue();
        verify(feishu).addUserMessageReaction("user-brother-token", "om_original", "CheckMark", "ou_brother");
        verify(feishu).addUserMessageReaction("user-younger-token", "om_original", "CheckMark", "ou_younger");
        verifyNoMoreInteractions(feishu);
        assertThat(rows).hasSize(2);
    }
    @Test void changingChoiceDeletesOnlyTheClickersPreviousReaction() throws Exception {
        service.collect(event("ou_brother", "done", "om_original"));
        service.collect(event("ou_younger", "done", "om_original"));
        when(mapper.selectOne(any())).thenReturn(rows.get(0));
        assertThat(service.collect(event("ou_brother", "missed", "om_original")).displayed()).isTrue();
        verify(feishu).deleteOwnFeedbackReaction("user-brother-token", "om_original", "r-ou_brother-CheckMark");
        verify(feishu).addUserMessageReaction("user-brother-token", "om_original", "CrossMark", "ou_brother");
        verify(feishu, never()).deleteOwnFeedbackReaction(eq("user-younger-token"), any(), any());
        assertThat(rows.get(1).getAction()).isEqualTo("done");
        assertThat(rows.get(0).getReactionAction()).isEqualTo("missed");
    }
    @Test void missingAuthorizationNeverBorrowsBotOrAnotherPersonsToken() throws Exception {
        when(authorization.accessToken("ou_brother")).thenReturn(null);
        var result = service.collect(event("ou_brother", "done", "om_original"));
        assertThat(result.displayed()).isFalse(); assertThat(result.hint()).contains("授权个人表情");
        assertThat(rows).hasSize(1); verifyNoInteractions(feishu);
    }
    @Test void oldSharedReplyButtonReactsToOriginalMessageWithoutMoreReplies() throws Exception {
        notification.setFeedbackMessageId("om_previous_reply");
        assertThat(service.collect(event("ou_brother", "done", "om_previous_reply")).displayed()).isTrue();
        verify(feishu).addUserMessageReaction("user-brother-token", "om_original", "CheckMark", "ou_brother");
        verifyNoMoreInteractions(feishu);
    }
    @Test void legacyNotificationBindsOriginalMessageEvenBeforeAuthorization() throws Exception {
        notification.setMessageId(null); notification.setCardTitle(null);
        when(authorization.accessToken("ou_brother")).thenReturn(null);
        service.collect(event("ou_brother", "done", "om_original"));
        assertThat(notification.getMessageId()).isEqualTo("om_original"); verify(notifications).updateById(notification);
        verifyNoInteractions(feishu);
    }
    @Test void failedApiKeepsChoiceAndAllowsSameUserToRetry() throws Exception {
        when(feishu.addUserMessageReaction(any(), any(), any(), any())).thenThrow(new FeishuApiException("失败"));
        assertThat(service.collect(event("ou_brother", "done", "om_original")).displayed()).isFalse();
        assertThat(rows).hasSize(1); when(mapper.selectOne(any())).thenReturn(rows.get(0));
        doReturn("r-retry").when(feishu).addUserMessageReaction(any(), any(), any(), any());
        assertThat(service.collect(event("ou_brother", "done", "om_original")).displayed()).isTrue();
        assertThat(rows).hasSize(1); assertThat(rows.get(0).getReactionId()).isEqualTo("r-retry");
    }
    @Test void invalidIdentityUnknownNotificationAndWrongMessageAreRejected() throws Exception {
        assertThat(service.collect(event("all", "done", "om_original"))).isNull();
        assertThat(service.collect(event("ou_brother", "unknown", "om_original"))).isNull();
        assertThat(service.collect(event("ou_brother", "done", "om_other"))).isNull();
        when(notifications.lockById("n1")).thenReturn(null);
        assertThat(service.collect(event("ou_brother", "done", "om_original"))).isNull();
        verifyNoInteractions(mapper, authorization, feishu);
    }

    @Test void reportBatchesJobLookupsWithoutSelectByIdAndPreservesFallback() {
        LocalDateTime t1 = LocalDateTime.of(2026, 8, 28, 18, 0);
        LocalDateTime t2 = LocalDateTime.of(2026, 8, 28, 18, 5);
        LocalDateTime t3 = LocalDateTime.of(2026, 8, 28, 18, 10);

        FeishuNotificationFeedbackEntity f1 = new FeishuNotificationFeedbackEntity();
        f1.setJobId("job1"); f1.setNotificationAt(t1); f1.setAction("done"); f1.setOperatorName("娃哥");
        FeishuNotificationFeedbackEntity f2 = new FeishuNotificationFeedbackEntity();
        f2.setJobId("job1"); f2.setNotificationAt(t2); f2.setAction("missed"); f2.setOperatorName("娃弟");
        FeishuNotificationFeedbackEntity f3 = new FeishuNotificationFeedbackEntity();
        f3.setJobId("job_missing"); f3.setNotificationAt(t3); f3.setAction("done"); f3.setOperatorName("娃哥");

        when(mapper.selectList(any())).thenReturn(List.of(f1, f2, f3));
        AutomationJobEntity job1 = new AutomationJobEntity();
        job1.setId("job1"); job1.setName("下班提醒");
        when(jobs.selectList(any())).thenReturn(List.of(job1));

        var report = service.report("week");

        assertThat(report.period()).isEqualTo("week");
        assertThat(report.doneCount()).isEqualTo(2);
        assertThat(report.missedCount()).isEqualTo(1);
        assertThat(report.totalCount()).isEqualTo(3);
        assertThat(report.rows()).hasSize(3);
        assertThat(report.rows().get(0).event()).isEqualTo("下班提醒");
        assertThat(report.rows().get(0).action()).isEqualTo("做到了");
        assertThat(report.rows().get(1).event()).isEqualTo("下班提醒");
        assertThat(report.rows().get(1).action()).isEqualTo("没做到");
        assertThat(report.rows().get(2).event()).isEqualTo("job_missing");
        assertThat(report.rows().get(2).action()).isEqualTo("做到了");
        verify(jobs, times(1)).selectList(any());
        verify(jobs, never()).selectById(any());
    }

    @Test void reportSkipsJobQueryWhenEmptyAndChunksOverFiveHundredJobs() {
        when(mapper.selectList(any())).thenReturn(List.of());
        var emptyReport = service.report("day");
        assertThat(emptyReport.totalCount()).isZero();
        verifyNoInteractions(jobs);

        List<FeishuNotificationFeedbackEntity> many = new ArrayList<>();
        LocalDateTime at = LocalDateTime.of(2026, 8, 28, 18, 0);
        for (int i = 0; i < 501; i++) {
            FeishuNotificationFeedbackEntity f = new FeishuNotificationFeedbackEntity();
            f.setJobId("job_" + i);
            f.setNotificationAt(at);
            f.setAction("done");
            f.setOperatorName("娃哥");
            many.add(f);
        }
        when(mapper.selectList(any())).thenReturn(many);
        when(jobs.selectList(any())).thenReturn(List.of());

        var report = service.report("all");

        assertThat(report.totalCount()).isEqualTo(501);
        verify(jobs, times(2)).selectList(any());
        verify(jobs, never()).selectById(any());
    }
}
