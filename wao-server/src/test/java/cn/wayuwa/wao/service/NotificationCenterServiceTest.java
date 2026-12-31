package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import cn.wayuwa.wao.domain.MemberLoginUsageRow;
import cn.wayuwa.wao.domain.NotificationEventRow;
import cn.wayuwa.wao.mapper.MemberPreferenceMapper;
import cn.wayuwa.wao.mapper.NotificationCenterMapper;
import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

class NotificationCenterServiceTest {
    private final NotificationCenterMapper center = mock(NotificationCenterMapper.class);
    private final MemberPreferenceMapper preferences = mock(MemberPreferenceMapper.class);
    private final NotificationSettingsService notificationSettings = mock(NotificationSettingsService.class);
    private final NotificationCenterService service = new NotificationCenterService(
            center, preferences, notificationSettings);

    private cn.wayuwa.wao.dto.NotificationSettingsDto.PersonalPolicy allEvents() {
        return new cn.wayuwa.wao.dto.NotificationSettingsDto.PersonalPolicy(true, true, true, true, true, true);
    }

    @Test
    void returnsGroundedEventsUsageAndUsesSevenDayUnreadWindowForFirstVisit() {
        NotificationEventRow event = new NotificationEventRow();
        event.setEventId("mention-comment:t1:1");
        event.setEventType("INTERNAL");
        event.setTitle("建设通知中心");
        event.setDetail("创建了任务");
        event.setActorName("娃哥");
        event.setOccurredAt(LocalDateTime.of(2026, 8, 28, 10, 0));
        event.setTargetPath("/projects/p1?task=t1");
        event.setSeverity("INFO");
        MemberLoginUsageRow usage = new MemberLoginUsageRow();
        usage.setMemberId("wg");
        usage.setMemberName("娃哥");
        usage.setColor("#4358D6");
        usage.setCount7Days(3);
        usage.setCount30Days(8);
        usage.setLastLoginAt(LocalDateTime.of(2026, 8, 28, 9, 0));
        when(notificationSettings.personalPolicy("wg")).thenReturn(allEvents());
        when(center.recentEvents(120, "wg")).thenReturn(List.of(event));
        when(center.eventsSince(org.mockito.ArgumentMatchers.any(), org.mockito.ArgumentMatchers.eq("wg"))).thenReturn(List.of(event, event, event, event));
        when(center.loginUsage(org.mockito.ArgumentMatchers.any(), org.mockito.ArgumentMatchers.any()))
                .thenReturn(List.of(usage));

        var result = service.get("wg");

        assertThat(result.events()).singleElement().satisfies(item -> {
            assertThat(item.id()).isEqualTo("mention-comment:t1:1");
            assertThat(item.actorName()).isEqualTo("娃哥");
            assertThat(item.occurredAt().getOffset().toString()).isEqualTo("+08:00");
        });
        assertThat(result.loginUsage()).singleElement().satisfies(item -> {
            assertThat(item.count7Days()).isEqualTo(3);
            assertThat(item.count30Days()).isEqualTo(8);
        });
        assertThat(result.unreadCount()).isEqualTo(4);
        assertThat(result.readAt()).isNull();
        ArgumentCaptor<LocalDateTime> since = ArgumentCaptor.forClass(LocalDateTime.class);
        verify(center).eventsSince(since.capture(), org.mockito.ArgumentMatchers.eq("wg"));
        assertThat(since.getValue()).isBetween(LocalDateTime.now().minusDays(7).minusMinutes(1),
                LocalDateTime.now().minusDays(7).plusMinutes(1));
    }

    @Test
    void honorsStoredReadWatermarkAndPersistsMarkReadPerMember() {
        String stored = "2026-08-27T08:15:30+08:00";
        when(preferences.find("wd", NotificationCenterService.READ_AT_KEY)).thenReturn(stored);
        when(notificationSettings.personalPolicy("wd")).thenReturn(allEvents());
        when(center.recentEvents(120, "wd")).thenReturn(List.of());
        when(center.eventsSince(org.mockito.ArgumentMatchers.any(), org.mockito.ArgumentMatchers.eq("wd"))).thenReturn(List.of());
        when(center.loginUsage(org.mockito.ArgumentMatchers.any(), org.mockito.ArgumentMatchers.any()))
                .thenReturn(List.of());

        var result = service.get("wd");

        assertThat(result.readAt()).isEqualTo(OffsetDateTime.parse(stored));
        verify(center).eventsSince(LocalDateTime.of(2026, 8, 27, 8, 15, 30), "wd");

        OffsetDateTime marked = service.markRead("wd");
        ArgumentCaptor<String> value = ArgumentCaptor.forClass(String.class);
        verify(preferences).upsert(eq("wd"), eq(NotificationCenterService.READ_AT_KEY), value.capture());
        assertThat(OffsetDateTime.parse(value.getValue())).isEqualTo(marked);
    }

    @Test
    void personalPolicyFiltersTheListAndUnreadCountWithTheSameRules() {
        NotificationEventRow success = aiEvent("ai-run:ok", "SUCCESS", "AI 运行成功");
        NotificationEventRow failure = aiEvent("ai-run:failed", "WARNING", "AI 运行失败");
        when(notificationSettings.personalPolicy("wd")).thenReturn(
                new cn.wayuwa.wao.dto.NotificationSettingsDto.PersonalPolicy(
                        true, false, false, false, true, false));
        when(center.recentEvents(120, "wd")).thenReturn(List.of(success, failure));
        when(center.eventsSince(org.mockito.ArgumentMatchers.any(), org.mockito.ArgumentMatchers.eq("wd"))).thenReturn(List.of(success, failure));
        when(center.loginUsage(org.mockito.ArgumentMatchers.any(), org.mockito.ArgumentMatchers.any()))
                .thenReturn(List.of());

        var result = service.get("wd");

        assertThat(result.events()).extracting("id").containsExactly("ai-run:failed");
        assertThat(result.unreadCount()).isEqualTo(1);
    }

    @Test
    void oldFrontendDoesNotReceiveUnsupportedInternalEventType() {
        when(notificationSettings.personalPolicy("wd")).thenReturn(allEvents());
        NotificationEventRow internal = aiEvent("mention-chat:1", "INFO", "团队提醒");
        internal.setEventType("INTERNAL");
        when(center.recentEvents(120, "wd")).thenReturn(List.of(internal));
        when(center.eventsSince(org.mockito.ArgumentMatchers.any(), eq("wd"))).thenReturn(List.of(internal));
        when(center.loginUsage(org.mockito.ArgumentMatchers.any(), org.mockito.ArgumentMatchers.any())).thenReturn(List.of());
        assertThat(service.get("wd", false).events()).isEmpty();
        assertThat(service.get("wd", false).unreadCount()).isZero();
        assertThat(service.get("wd", true).events()).hasSize(1);
    }

    @Test
    void excludesOrdinaryActivityAndLegacyInternalCardsEvenWhenOldPreferencesEnableThem() {
        when(notificationSettings.personalPolicy("wd")).thenReturn(allEvents());
        var events = java.util.stream.Stream.of("TASK_CREATED", "TASK_COMPLETED", "LOGIN", "INTERNAL")
                .map(type -> { var row = aiEvent("legacy:1", "INFO", "旧动态"); row.setEventType(type); return row; }).toList();
        when(center.recentEvents(120, "wd")).thenReturn(events);
        when(center.eventsSince(org.mockito.ArgumentMatchers.any(), eq("wd"))).thenReturn(events);
        when(center.loginUsage(org.mockito.ArgumentMatchers.any(), org.mockito.ArgumentMatchers.any())).thenReturn(List.of());
        assertThat(service.get("wd").events()).isEmpty();
        assertThat(service.get("wd").unreadCount()).isZero();
    }

    @Test
    void personalRoutineRemindersReachFeedAndUnreadWithoutRestoringLegacyCards() {
        when(notificationSettings.personalPolicy("wd")).thenReturn(allEvents());
        var reminder = aiEvent("routine:date", "INFO", "日期提醒");
        reminder.setEventType("INTERNAL");
        var legacy = aiEvent("internal:old", "INFO", "旧系统通知");
        legacy.setEventType("INTERNAL");
        when(center.recentEvents(120, "wd")).thenReturn(List.of(reminder, legacy));
        when(center.eventsSince(org.mockito.ArgumentMatchers.any(), eq("wd"))).thenReturn(List.of(reminder, legacy));
        when(center.loginUsage(org.mockito.ArgumentMatchers.any(), org.mockito.ArgumentMatchers.any())).thenReturn(List.of());
        assertThat(service.get("wd").events()).extracting("id").containsExactly("routine:date");
        assertThat(service.get("wd").unreadCount()).isEqualTo(1);
        assertThat(service.get("wd", false).events()).isEmpty();
    }

    @Test
    void threadMentionEventExposesStructuredDeepLinkPayloadForWebAndIos() {
        when(notificationSettings.personalPolicy("wd")).thenReturn(allEvents());
        NotificationEventRow mention = aiEvent("mention-thread:abc123", "INFO", "@娃弟 请确认分支方案");
        mention.setEventType("INTERNAL");
        mention.setTitle("娃哥 在分支回复中 @ 了你");
        mention.setTargetPath("/communication?room=room-9&message=42&threadRootSeq=42&rootSeq=42&messageSeq=47");
        when(center.recentEvents(120, "wd")).thenReturn(List.of(mention));
        when(center.eventsSince(org.mockito.ArgumentMatchers.any(), eq("wd"))).thenReturn(List.of(mention));
        when(center.loginUsage(org.mockito.ArgumentMatchers.any(), org.mockito.ArgumentMatchers.any())).thenReturn(List.of());

        var result = service.get("wd");
        assertThat(result.events()).singleElement().satisfies(item -> {
            assertThat(item.id()).isEqualTo("mention-thread:abc123");
            assertThat(item.type()).isEqualTo("INTERNAL");
            assertThat(item.targetPath())
                    .isEqualTo("/communication?room=room-9&message=42&threadRootSeq=42&rootSeq=42&messageSeq=47");
            assertThat(item.deepLink()).isNotNull();
            assertThat(item.deepLink().roomId()).isEqualTo("room-9");
            assertThat(item.deepLink().rootSeq()).isEqualTo(42L);
            assertThat(item.deepLink().threadRootSeq()).isEqualTo(42L);
            assertThat(item.deepLink().messageSeq()).isEqualTo(47L);
        });
        assertThat(result.unreadCount()).isEqualTo(1);
    }

    @Test
    void appendsCommentIdToTaskAndSubtaskMentionTargetPathsWithBackwardCompatibility() {
        when(notificationSettings.personalPolicy("wd")).thenReturn(allEvents());
        NotificationEventRow mainMention = aiEvent("mention-comment:t1:1", "INFO", "@娃弟 请看主任务评论");
        mainMention.setEventType("INTERNAL");
        mainMention.setTargetPath("/projects/p1?task=t1");

        NotificationEventRow legacyMention = aiEvent("mention-comment:t1:2", "INFO", "@娃弟 旧评论无 id");
        legacyMention.setEventType("INTERNAL");
        legacyMention.setTargetPath("/projects/p1?task=t1");

        NotificationEventRow subMention = aiEvent("mention-sub-comment:t1:s1:1", "INFO", "@娃弟 请看子任务评论");
        subMention.setEventType("INTERNAL");
        subMention.setTargetPath("/projects/p1?task=t1&sub=s1");

        when(center.recentEvents(120, "wd")).thenReturn(List.of(mainMention, legacyMention, subMention));
        when(center.eventsSince(org.mockito.ArgumentMatchers.any(), eq("wd")))
                .thenReturn(List.of(mainMention, legacyMention, subMention));
        when(center.taskDetailsByIds(List.of("t1"))).thenReturn(List.of(
                new NotificationCenterMapper.TaskDetailRow(
                        "t1",
                        """
                        {
                          "comments": [
                            {"id":"c-101","who":"wg","time":"2026-08-28T10:00:00+08:00","text":"@娃弟 请看主任务评论"},
                            {"who":"wg","time":"2026-08-28T10:01:00+08:00","text":"@娃弟 旧评论无 id"}
                          ],
                          "subs": [
                            {
                              "id":"s1",
                              "text":"子项A",
                              "done":false,
                              "comments":[
                                {"id":"sc-202","who":"wg","time":"2026-08-28T10:02:00+08:00","text":"@娃弟 请看子任务评论"}
                              ]
                            }
                          ]
                        }
                        """)));
        when(center.loginUsage(org.mockito.ArgumentMatchers.any(), org.mockito.ArgumentMatchers.any())).thenReturn(List.of());

        var result = service.get("wd");
        assertThat(result.events())
                .extracting("id", "targetPath")
                .containsExactly(
                        org.assertj.core.groups.Tuple.tuple("mention-comment:t1:1", "/projects/p1?task=t1&comment=c-101"),
                        org.assertj.core.groups.Tuple.tuple("mention-comment:t1:2", "/projects/p1?task=t1"),
                        org.assertj.core.groups.Tuple.tuple("mention-sub-comment:t1:s1:1", "/projects/p1?task=t1&sub=s1&comment=sc-202"));
    }

    @Test
    void upgradesLegacyChatTargetPathAndPreservesNewConversationDeepLinks() {
        when(notificationSettings.personalPolicy("wd")).thenReturn(allEvents());
        NotificationEventRow legacyChat = aiEvent("mention-chat:m1", "INFO", "@娃弟 旧聊天室提醒");
        legacyChat.setEventType("INTERNAL");
        legacyChat.setTargetPath("/?chat=1");

        NotificationEventRow roomWithSeq = aiEvent("mention-chat:im-1", "INFO", "@娃弟 新会话精确消息");
        roomWithSeq.setEventType("INTERNAL");
        roomWithSeq.setTargetPath("/communication?room=room-7&message=88");

        NotificationEventRow roomOnly = aiEvent("mention-chat:im-2", "INFO", "@娃弟 新会话房间入口");
        roomOnly.setEventType("INTERNAL");
        roomOnly.setTargetPath("/communication?room=room-7");

        when(center.recentEvents(120, "wd")).thenReturn(List.of(legacyChat, roomWithSeq, roomOnly));
        when(center.eventsSince(org.mockito.ArgumentMatchers.any(), eq("wd")))
                .thenReturn(List.of(legacyChat, roomWithSeq, roomOnly));
        when(center.loginUsage(org.mockito.ArgumentMatchers.any(), org.mockito.ArgumentMatchers.any())).thenReturn(List.of());

        var result = service.get("wd");
        assertThat(result.events())
                .extracting("id", "targetPath", "deepLink")
                .containsExactly(
                        org.assertj.core.groups.Tuple.tuple("mention-chat:m1", "/communication", null),
                        org.assertj.core.groups.Tuple.tuple("mention-chat:im-1", "/communication?room=room-7&message=88", null),
                        org.assertj.core.groups.Tuple.tuple("mention-chat:im-2", "/communication?room=room-7", null));
        assertThat(NotificationCenterService.normalizeLegacyChatTarget("/?chat=1&room=r3&message=19"))
                .isEqualTo("/communication?room=r3&message=19");
        assertThat(NotificationCenterService.normalizeLegacyChatTarget("/?chat=1&room=r3"))
                .isEqualTo("/communication?room=r3");
        assertThat(NotificationCenterService.normalizeLegacyChatTarget("/?chat=1&review=cr-1"))
                .isEqualTo("/?chat=1&review=cr-1");
    }

    private static NotificationEventRow aiEvent(String id, String severity, String detail) {
        NotificationEventRow event = new NotificationEventRow();
        event.setEventId(id);
        event.setEventType("AI_RUN");
        event.setTitle("通知优化");
        event.setDetail(detail);
        event.setSeverity(severity);
        event.setOccurredAt(LocalDateTime.of(2026, 8, 28, 10, 0));
        return event;
    }
}
