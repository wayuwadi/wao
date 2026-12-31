package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import cn.wayuwa.wao.domain.AccountEntity;
import cn.wayuwa.wao.domain.AccountIdentityEntity;
import cn.wayuwa.wao.domain.WorkdayRhythmChecklistOccurrenceEntity;
import cn.wayuwa.wao.domain.WorkdayRhythmReminderDeliveryEntity;
import cn.wayuwa.wao.feishu.FeishuAppLinks;
import cn.wayuwa.wao.feishu.FeishuOpenApiClient;
import cn.wayuwa.wao.feishu.FeishuWebhookNotifier;
import cn.wayuwa.wao.mapper.AccountIdentityMapper;
import cn.wayuwa.wao.mapper.AccountMapper;
import cn.wayuwa.wao.mapper.WorkdayRhythmChecklistItemMapper;
import cn.wayuwa.wao.mapper.WorkdayRhythmChecklistOccurrenceMapper;
import cn.wayuwa.wao.mapper.WorkdayRhythmReminderDeliveryMapper;
import com.baomidou.mybatisplus.core.MybatisConfiguration;
import com.baomidou.mybatisplus.core.conditions.Wrapper;
import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.metadata.TableInfoHelper;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.util.ArrayList;
import java.util.List;
import org.apache.ibatis.builder.MapperBuilderAssistant;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.dao.DuplicateKeyException;

class WorkdayRhythmReminderServiceTest {

    @BeforeAll
    static void initTableInfo() {
        MapperBuilderAssistant assistant = new MapperBuilderAssistant(new MybatisConfiguration(), "");
        TableInfoHelper.initTableInfo(assistant, WorkdayRhythmChecklistOccurrenceEntity.class);
        TableInfoHelper.initTableInfo(assistant, WorkdayRhythmReminderDeliveryEntity.class);
    }
    @Test
    void sendsIncompleteDirectReminderOnlyOnceAcrossRepeatedScans() {
        var items = mock(WorkdayRhythmChecklistItemMapper.class);
        var occurrences = mock(WorkdayRhythmChecklistOccurrenceMapper.class);
        var deliveries = mock(WorkdayRhythmReminderDeliveryMapper.class);
        var dashboard = mock(WorkdayRhythmDashboardService.class);
        var accounts = mock(AccountMapper.class);
        var identities = mock(AccountIdentityMapper.class);
        var settings = mock(SettingService.class);
        var feishu = mock(FeishuOpenApiClient.class);
        var links = mock(FeishuAppLinks.class);

        LocalDate date = LocalDate.parse("2026-08-23");
        LocalDateTime now = date.atTime(8, 45);
        WorkdayRhythmChecklistOccurrenceEntity occurrence = new WorkdayRhythmChecklistOccurrenceEntity();
        occurrence.setId("occ1"); occurrence.setMemberId("m1"); occurrence.setOccurrenceDate(date);
        occurrence.setTitle("上班打卡"); occurrence.setDueTime(LocalTime.of(9, 0)); occurrence.setDueNextDay(false);
        occurrence.setReminderTime(LocalTime.of(8, 30)); occurrence.setReminderNextDay(false);
        occurrence.setNotifyDirect(true); occurrence.setNotifyChat(false); occurrence.setNotifyWebhook(false);
        when(items.reminderMembers()).thenReturn(List.of("m1"));
        when(occurrences.selectList(any(Wrapper.class))).thenReturn(List.of(occurrence));

        WorkdayRhythmReminderDeliveryEntity sent = new WorkdayRhythmReminderDeliveryEntity();
        sent.setId("delivery1"); sent.setOccurrenceId("occ1"); sent.setChannel("DIRECT");
        sent.setStatus("SENT"); sent.setAttempts(1); sent.setAttemptedAt(now); sent.setSentAt(now);
        when(deliveries.selectList(any(Wrapper.class))).thenReturn(List.of(), List.of(sent));

        AccountEntity account = new AccountEntity(); account.setId("a1"); account.setMemberId("m1");
        AccountIdentityEntity identity = new AccountIdentityEntity(); identity.setProviderSubject("ou_member");
        when(accounts.findByMemberId("m1")).thenReturn(account);
        when(identities.findByAccountProvider("a1", "feishu")).thenReturn(identity);
        when(settings.get(SettingService.CHAT_SYNC_APP_ID, "")).thenReturn("app");
        when(settings.get(SettingService.CHAT_SYNC_APP_SECRET, "")).thenReturn("secret");
        when(feishu.tenantAccessToken("app", "secret")).thenReturn("token");
        when(links.open("/workday-rhythm")).thenReturn("https://wao.example/workday-rhythm");

        WorkdayRhythmReminderService service = new WorkdayRhythmReminderService(items, occurrences, deliveries,
                dashboard, accounts, identities, settings, feishu, mock(FeishuWebhookConfigService.class),
                mock(FeishuWebhookNotifier.class), links, mock(NotificationSettingsService.class));
        service.sendDue(now);
        service.sendDue(now.plusMinutes(1));

        verify(feishu, times(1)).sendDirectCard(eq("token"), eq("ou_member"), eq("今日必做 · 上班打卡"),
                anyString(), anyString(), anyString());
        verify(deliveries, times(1)).insert(any(WorkdayRhythmReminderDeliveryEntity.class));
        verify(deliveries, never()).selectOne(any(Wrapper.class));
    }

    @Test
    @SuppressWarnings("unchecked")
    void prefetchesDeliveriesInChunksOf500WithMinimalProjectionsAndPreservesIdempotency() {
        var items = mock(WorkdayRhythmChecklistItemMapper.class);
        var occurrences = mock(WorkdayRhythmChecklistOccurrenceMapper.class);
        var deliveries = mock(WorkdayRhythmReminderDeliveryMapper.class);
        var dashboard = mock(WorkdayRhythmDashboardService.class);
        var accounts = mock(AccountMapper.class);
        var identities = mock(AccountIdentityMapper.class);
        var settings = mock(SettingService.class);
        var feishu = mock(FeishuOpenApiClient.class);
        var links = mock(FeishuAppLinks.class);
        var notificationSettings = mock(NotificationSettingsService.class);

        LocalDate date = LocalDate.parse("2026-08-23");
        LocalDateTime now = date.atTime(8, 45);
        List<WorkdayRhythmChecklistOccurrenceEntity> dueList = new ArrayList<>();
        List<WorkdayRhythmReminderDeliveryEntity> alreadySentFirstBatch = new ArrayList<>();
        List<WorkdayRhythmReminderDeliveryEntity> alreadySentSecondBatch = new ArrayList<>();

        for (int i = 0; i < 505; i++) {
            String occId = "occ-" + i;
            WorkdayRhythmChecklistOccurrenceEntity occ = new WorkdayRhythmChecklistOccurrenceEntity();
            occ.setId(occId); occ.setMemberId("m1"); occ.setOccurrenceDate(date);
            occ.setTitle("任务-" + i); occ.setDueTime(LocalTime.of(9, 0)); occ.setDueNextDay(false);
            occ.setReminderTime(LocalTime.of(8, 30)); occ.setReminderNextDay(false);
            occ.setNotifyDirect(true); occ.setNotifyChat(i == 0); occ.setNotifyWebhook(false);
            dueList.add(occ);

            WorkdayRhythmReminderDeliveryEntity directSent = new WorkdayRhythmReminderDeliveryEntity();
            directSent.setId("del-d-" + i); directSent.setOccurrenceId(occId); directSent.setChannel("DIRECT");
            directSent.setStatus("SENT"); directSent.setAttempts(1); directSent.setAttemptedAt(now.minusMinutes(1));
            if (i < 500) alreadySentFirstBatch.add(directSent);
            else alreadySentSecondBatch.add(directSent);
        }
        // occ-0 CHAT channel is already skipped; should not trigger insert or selectOne
        WorkdayRhythmReminderDeliveryEntity chatSkipped = new WorkdayRhythmReminderDeliveryEntity();
        chatSkipped.setId("del-c-0"); chatSkipped.setOccurrenceId("occ-0"); chatSkipped.setChannel("CHAT");
        chatSkipped.setStatus("SKIPPED"); chatSkipped.setAttempts(0); chatSkipped.setAttemptedAt(now.minusMinutes(2));
        alreadySentFirstBatch.add(chatSkipped);

        when(items.reminderMembers()).thenReturn(List.of());
        when(occurrences.selectList(any(Wrapper.class))).thenReturn(dueList);
        when(deliveries.selectList(any(Wrapper.class)))
                .thenReturn(alreadySentFirstBatch, alreadySentSecondBatch);
        when(notificationSettings.allowsReminders()).thenReturn(false);
        when(notificationSettings.blockedReason()).thenReturn("提醒已关闭");

        WorkdayRhythmReminderService service = new WorkdayRhythmReminderService(items, occurrences, deliveries,
                dashboard, accounts, identities, settings, feishu, mock(FeishuWebhookConfigService.class),
                mock(FeishuWebhookNotifier.class), links, notificationSettings);
        service.sendDue(now);

        verify(deliveries, never()).selectOne(any(Wrapper.class));
        verify(deliveries, never()).insert(any(WorkdayRhythmReminderDeliveryEntity.class));
        verify(feishu, never()).sendDirectCard(anyString(), anyString(), anyString(), anyString(), anyString(), anyString());

        ArgumentCaptor<LambdaQueryWrapper<WorkdayRhythmChecklistOccurrenceEntity>> occCaptor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(occurrences).selectList(occCaptor.capture());
        assertThat(occCaptor.getValue().getSqlSelect())
                .isEqualTo("id,member_id,occurrence_date,kind,title,due_time,due_next_day,"
                        + "reminder_time,reminder_next_day,notify_direct,notify_chat,notify_webhook,completed_at")
                .doesNotContain("item_id", "chat_id", "webhook_id", "created_at", "updated_at");

        ArgumentCaptor<LambdaQueryWrapper<WorkdayRhythmReminderDeliveryEntity>> deliveryCaptor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(deliveries, times(2)).selectList(deliveryCaptor.capture());
        for (LambdaQueryWrapper<WorkdayRhythmReminderDeliveryEntity> wrapper : deliveryCaptor.getAllValues()) {
            assertThat(wrapper.getSqlSelect())
                    .isEqualTo("id,occurrence_id,channel,status,attempts,attempted_at")
                    .doesNotContain("error_message", "sent_at");
        }
    }

    @Test
    void respectsDuplicateKeyAndAtomicClaimRetryForConcurrentSafety() {
        var items = mock(WorkdayRhythmChecklistItemMapper.class);
        var occurrences = mock(WorkdayRhythmChecklistOccurrenceMapper.class);
        var deliveries = mock(WorkdayRhythmReminderDeliveryMapper.class);
        var dashboard = mock(WorkdayRhythmDashboardService.class);
        var accounts = mock(AccountMapper.class);
        var identities = mock(AccountIdentityMapper.class);
        var settings = mock(SettingService.class);
        var feishu = mock(FeishuOpenApiClient.class);
        var links = mock(FeishuAppLinks.class);

        LocalDate date = LocalDate.parse("2026-08-23");
        LocalDateTime now = date.atTime(8, 45);

        WorkdayRhythmChecklistOccurrenceEntity occNew = new WorkdayRhythmChecklistOccurrenceEntity();
        occNew.setId("occ-new"); occNew.setMemberId("m1"); occNew.setOccurrenceDate(date);
        occNew.setTitle("并发抢占"); occNew.setDueTime(LocalTime.of(9, 0)); occNew.setDueNextDay(false);
        occNew.setReminderTime(LocalTime.of(8, 30)); occNew.setReminderNextDay(false);
        occNew.setNotifyDirect(true);

        WorkdayRhythmChecklistOccurrenceEntity occRetry = new WorkdayRhythmChecklistOccurrenceEntity();
        occRetry.setId("occ-retry"); occRetry.setMemberId("m1"); occRetry.setOccurrenceDate(date);
        occRetry.setTitle("重试抢占"); occRetry.setDueTime(LocalTime.of(9, 0)); occRetry.setDueNextDay(false);
        occRetry.setReminderTime(LocalTime.of(8, 30)); occRetry.setReminderNextDay(false);
        occRetry.setNotifyDirect(true);

        WorkdayRhythmReminderDeliveryEntity failed = new WorkdayRhythmReminderDeliveryEntity();
        failed.setId("del-retry"); failed.setOccurrenceId("occ-retry"); failed.setChannel("DIRECT");
        failed.setStatus("FAILED"); failed.setAttempts(1); failed.setAttemptedAt(now.minusMinutes(6));

        when(items.reminderMembers()).thenReturn(List.of());
        when(occurrences.selectList(any(Wrapper.class))).thenReturn(List.of(occNew, occRetry));
        when(deliveries.selectList(any(Wrapper.class))).thenReturn(List.of(failed));
        when(deliveries.insert(any(WorkdayRhythmReminderDeliveryEntity.class)))
                .thenThrow(new DuplicateKeyException("duplicate"));
        when(deliveries.claimRetry(eq("del-retry"), eq(now.minusMinutes(6)), eq(now), eq(2))).thenReturn(0);

        WorkdayRhythmReminderService service = new WorkdayRhythmReminderService(items, occurrences, deliveries,
                dashboard, accounts, identities, settings, feishu, mock(FeishuWebhookConfigService.class),
                mock(FeishuWebhookNotifier.class), links, mock(NotificationSettingsService.class));
        service.sendDue(now);

        verify(deliveries, times(1)).insert(any(WorkdayRhythmReminderDeliveryEntity.class));
        verify(deliveries, times(1)).claimRetry(eq("del-retry"), eq(now.minusMinutes(6)), eq(now), eq(2));
        verify(deliveries, never()).updateById(any(WorkdayRhythmReminderDeliveryEntity.class));
        verify(feishu, never()).sendDirectCard(anyString(), anyString(), anyString(), anyString(), anyString(), anyString());
    }
}
