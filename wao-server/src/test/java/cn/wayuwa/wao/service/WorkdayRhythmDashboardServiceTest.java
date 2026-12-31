package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.atLeastOnce;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.domain.DocEntity;
import cn.wayuwa.wao.domain.WorkdayRhythmChecklistItemEntity;
import cn.wayuwa.wao.domain.WorkdayRhythmChecklistOccurrenceEntity;
import cn.wayuwa.wao.domain.WorkdayRhythmDayEntity;
import cn.wayuwa.wao.domain.WorkdayRhythmReminderDeliveryEntity;
import cn.wayuwa.wao.domain.WorkdayRhythmSettingEntity;
import cn.wayuwa.wao.dto.CreateWorkdayRhythmDocumentRequest;
import cn.wayuwa.wao.dto.DocDto;
import cn.wayuwa.wao.dto.SaveWorkdayRhythmFocusRequest;
import cn.wayuwa.wao.dto.SaveWorkdayRhythmChecklistItemRequest;
import cn.wayuwa.wao.mapper.DocMapper;
import cn.wayuwa.wao.mapper.MemberPreferenceMapper;
import cn.wayuwa.wao.mapper.WorkdayRhythmChecklistItemMapper;
import cn.wayuwa.wao.mapper.WorkdayRhythmChecklistOccurrenceMapper;
import cn.wayuwa.wao.mapper.WorkdayRhythmDayMapper;
import cn.wayuwa.wao.mapper.WorkdayRhythmReminderDeliveryMapper;
import cn.wayuwa.wao.mapper.WorkdayRhythmSettingMapper;
import com.baomidou.mybatisplus.core.MybatisConfiguration;
import com.baomidou.mybatisplus.core.conditions.Wrapper;
import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.metadata.TableInfoHelper;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.List;
import org.apache.ibatis.builder.MapperBuilderAssistant;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

class WorkdayRhythmDashboardServiceTest {
    private final WorkdayRhythmSettingMapper settings = mock(WorkdayRhythmSettingMapper.class);
    private final WorkdayRhythmChecklistItemMapper items = mock(WorkdayRhythmChecklistItemMapper.class);
    private final WorkdayRhythmChecklistOccurrenceMapper occurrences = mock(WorkdayRhythmChecklistOccurrenceMapper.class);
    private final WorkdayRhythmReminderDeliveryMapper deliveries = mock(WorkdayRhythmReminderDeliveryMapper.class);
    private final WorkdayRhythmDayMapper days = mock(WorkdayRhythmDayMapper.class);
    private final MemberPreferenceMapper preferences = mock(MemberPreferenceMapper.class);
    private final DocMapper docs = mock(DocMapper.class);
    private final KnowledgeService knowledge = mock(KnowledgeService.class);
    private final WorkdayRhythmDashboardService service = new WorkdayRhythmDashboardService(settings, items,
            occurrences, deliveries, days, preferences, docs, knowledge,
            new ObjectMapper());
    private WorkdayRhythmChecklistItemEntity plan;
    private WorkdayRhythmChecklistOccurrenceEntity planOccurrence;

    @BeforeAll
    static void initTableInfo() {
        MapperBuilderAssistant assistant = new MapperBuilderAssistant(new MybatisConfiguration(), "");
        TableInfoHelper.initTableInfo(assistant, DocEntity.class);
        TableInfoHelper.initTableInfo(assistant, WorkdayRhythmChecklistItemEntity.class);
        TableInfoHelper.initTableInfo(assistant, WorkdayRhythmChecklistOccurrenceEntity.class);
        TableInfoHelper.initTableInfo(assistant, WorkdayRhythmReminderDeliveryEntity.class);
    }

    @BeforeEach
    void prepare() {
        WorkdayRhythmSettingEntity setting = new WorkdayRhythmSettingEntity();
        setting.setMemberId("m1"); setting.setFollowAlternateWeek(true);
        setting.setDocumentTitlePattern("{date} 每日工作记录");
        setting.setTianrenEnabled(true); setting.setTianrenRequired(false);
        when(settings.selectById("m1")).thenReturn(setting);
        when(items.selectCount(any(Wrapper.class))).thenReturn(1L);

        plan = new WorkdayRhythmChecklistItemEntity(); plan.setId("plan"); plan.setMemberId("m1");
        plan.setKind("PLAN"); plan.setSystemKey("PLAN"); plan.setTitle("制定今日计划");
        plan.setCategory("WORK"); plan.setScheduleType("WORKDAY"); plan.setWeekdaysJson("[]");
        plan.setStartTime(LocalTime.of(7, 0)); plan.setDueTime(LocalTime.of(9, 0)); plan.setDueNextDay(false);
        plan.setReminderNextDay(false); plan.setActive(true); plan.setOrd(10);
        plan.setNotifyDirect(false); plan.setNotifyChat(false); plan.setNotifyWebhook(false);
        when(items.selectList(any(Wrapper.class))).thenReturn(List.of(plan));
        when(items.findOwned("plan", "m1")).thenReturn(plan);

        LocalDate today = LocalDate.now(ZoneId.of("Asia/Shanghai"));
        planOccurrence = new WorkdayRhythmChecklistOccurrenceEntity(); planOccurrence.setId("occ-plan");
        planOccurrence.setItemId("plan"); planOccurrence.setMemberId("m1"); planOccurrence.setOccurrenceDate(today);
        planOccurrence.setKind("PLAN"); planOccurrence.setCategory("WORK"); planOccurrence.setTitle("制定今日计划");
        planOccurrence.setStartTime(LocalTime.of(7, 0)); planOccurrence.setDueTime(LocalTime.of(9, 0));
        planOccurrence.setDueNextDay(false);
        planOccurrence.setReminderNextDay(false); planOccurrence.setNotifyDirect(false);
        planOccurrence.setNotifyChat(false); planOccurrence.setNotifyWebhook(false);
        when(occurrences.selectOne(any(Wrapper.class))).thenReturn(planOccurrence);
        when(occurrences.selectList(any(Wrapper.class))).thenReturn(List.of(planOccurrence));
        when(deliveries.selectCount(any(Wrapper.class))).thenReturn(0L);
        when(occurrences.lockOwned("occ-plan", "m1")).thenReturn(planOccurrence);
    }

    @Test
    void savingAdditionalFocusItemsCompletesPlanOnlyAfterPreferenceIsPersisted() {
        LocalDate today = LocalDate.now(ZoneId.of("Asia/Shanghai"));
        when(preferences.find("m1", "workday-rhythm-day-" + today)).thenReturn(null);

        service.saveFocus("m1", today,
                new SaveWorkdayRhythmFocusRequest(List.of("上线", "验收", "复盘", "处理临时事项")));

        ArgumentCaptor<String> json = ArgumentCaptor.forClass(String.class);
        verify(preferences).upsert(org.mockito.ArgumentMatchers.eq("m1"),
                org.mockito.ArgumentMatchers.eq("workday-rhythm-day-" + today), json.capture());
        assertThat(json.getValue()).contains("上线", "验收", "复盘", "处理临时事项");
        assertThat(planOccurrence.getCompletedAt()).isNotNull();
        verify(occurrences, atLeastOnce()).updateById(planOccurrence);
    }

    @Test
    void bigWeekSundayBecomesWorkdayAndCanBeOverriddenForOnlyThatDate() {
        LocalDate sunday = LocalDate.parse("2026-08-23");
        when(preferences.find("m1", "alternate-work-week"))
                .thenReturn("{\"enabled\":true,\"anchorWeek\":\"2026-08-17\",\"anchorType\":\"big\"}");
        planOccurrence.setOccurrenceDate(sunday);

        var dashboard = service.dashboard("m1", sunday);

        assertThat(dashboard.workday()).isTrue();
        assertThat(dashboard.workWeekLabel()).contains("大周", "周日上班");
        assertThat(dashboard.checklist()).extracting(value -> value.kind()).contains("PLAN");
    }

    @Test
    void dashboardMaterializesAllItemsWithBoundedQueriesAndSkipsUnchangedWrites() {
        LocalDate date = LocalDate.parse("2026-08-24");
        planOccurrence.setOccurrenceDate(date);

        var dashboard = service.dashboard("m1", date);

        assertThat(dashboard.checklist()).extracting(value -> value.id()).containsExactly("occ-plan");
        verify(items, times(2)).selectList(any(Wrapper.class));
        verify(occurrences).selectList(any(Wrapper.class));
        verify(deliveries).selectList(any(Wrapper.class));
        verify(occurrences, never()).selectOne(any(Wrapper.class));
        verify(deliveries, never()).selectCount(any(Wrapper.class));
        verify(occurrences, never()).updateById(any(WorkdayRhythmChecklistOccurrenceEntity.class));
    }

    @Test
    void countdownCompletionUsesPersistedServerElapsedTime() {
        planOccurrence.setItemType("COUNTDOWN");
        planOccurrence.setDurationSeconds(20 * 60);
        planOccurrence.setTimerElapsedSeconds(0);
        planOccurrence.setTimerStartedAt(LocalDateTime.now(ZoneId.of("Asia/Shanghai")).minusMinutes(21));

        var result = service.updateTimer("m1", "occ-plan", "PAUSE");

        assertThat(result.completedAt()).isNotNull();
        assertThat(result.timerRemainingSeconds()).isZero();
        assertThat(result.timerRunning()).isFalse();
        verify(occurrences, atLeastOnce()).updateById(planOccurrence);
    }

    @Test
    void countdownTemplatePersistsFixedDurationInSeconds() {
        var request = new SaveWorkdayRhythmChecklistItemRequest("LIFE", "晚间复盘", "COUNTDOWN", 20,
                "DAILY", List.of(), "21:00", "23:00", false, true, 50,
                false, false, null, null, false, null, null, null, false);

        var result = service.createItem("m1", request);

        ArgumentCaptor<WorkdayRhythmChecklistItemEntity> saved =
                ArgumentCaptor.forClass(WorkdayRhythmChecklistItemEntity.class);
        verify(items).insert(saved.capture());
        assertThat(saved.getValue().getItemType()).isEqualTo("COUNTDOWN");
        assertThat(saved.getValue().getDurationSeconds()).isEqualTo(1200);
        assertThat(result.durationMinutes()).isEqualTo(20);
    }

    @Test
    @SuppressWarnings("unchecked")
    void dashboardProjectsMinimalColumnsForDeliveriesItemsOccurrencesAndDocumentMetadata() {
        LocalDate date = LocalDate.parse("2026-08-24");
        planOccurrence.setOccurrenceDate(date);
        WorkdayRhythmDayEntity day = new WorkdayRhythmDayEntity();
        day.setMemberId("m1");
        day.setRhythmDate(date);
        day.setDocumentId("doc-1");
        when(days.find("m1", date)).thenReturn(day);

        DocEntity meta = new DocEntity();
        meta.setId("doc-1");
        meta.setKbId("kb-1");
        meta.setFolderId("folder-1");
        meta.setTitle("2026-08-24 每日工作记录");
        meta.setAuthorId("m1");
        when(docs.selectOne(any(Wrapper.class))).thenReturn(meta);

        var dashboard = service.dashboard("m1", date);

        assertThat(dashboard.document().id()).isEqualTo("doc-1");
        assertThat(dashboard.document().state()).isEqualTo("CREATED");
        assertThat(dashboard.document().kbId()).isEqualTo("kb-1");
        assertThat(dashboard.document().folderId()).isEqualTo("folder-1");
        assertThat(dashboard.document().title()).isEqualTo("2026-08-24 每日工作记录");

        verify(docs, never()).selectById(anyString());
        ArgumentCaptor<LambdaQueryWrapper<DocEntity>> docCaptor = ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(docs).selectOne(docCaptor.capture());
        String docSelect = docCaptor.getValue().getSqlSelect();
        assertThat(docSelect).isEqualTo("id,kb_id,folder_id,title,author_id,deleted_at");
        assertThat(docSelect).doesNotContain("blocks_json", "content_json", "content_markdown", "tags_json", "links_json");

        ArgumentCaptor<LambdaQueryWrapper<WorkdayRhythmReminderDeliveryEntity>> deliveryCaptor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(deliveries).selectList(deliveryCaptor.capture());
        assertThat(deliveryCaptor.getValue().getSqlSelect()).isEqualTo("occurrence_id");

        ArgumentCaptor<LambdaQueryWrapper<WorkdayRhythmChecklistItemEntity>> itemCaptor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(items, times(2)).selectList(itemCaptor.capture());
        assertThat(itemCaptor.getAllValues().get(0).getSqlSelect()).isEqualTo("id,system_key,active");
        assertThat(itemCaptor.getAllValues().get(1).getSqlSelect())
                .doesNotContain("system_key", "deleted_at", "created_at", "updated_at");

        ArgumentCaptor<LambdaQueryWrapper<WorkdayRhythmChecklistOccurrenceEntity>> occCaptor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(occurrences).selectList(occCaptor.capture());
        assertThat(occCaptor.getValue().getSqlSelect())
                .doesNotContain("member_id", "created_at", "updated_at");
    }

    @Test
    @SuppressWarnings("unchecked")
    void createDocumentChecksExistenceWithIdOnlyProjectionWithoutLoadingLob() {
        LocalDate date = LocalDate.parse("2026-08-25");
        WorkdayRhythmSettingEntity setting = settings.selectById("m1");
        setting.setDocumentKbId("kb-1");
        setting.setDocumentFolderId("folder-1");

        WorkdayRhythmDayEntity day = new WorkdayRhythmDayEntity();
        day.setMemberId("m1");
        day.setRhythmDate(date);
        day.setDocumentId("doc-existing");
        when(days.find("m1", date)).thenReturn(day);
        when(days.lock("m1", date)).thenReturn(day);

        DocEntity existing = new DocEntity();
        existing.setId("doc-existing");
        when(docs.selectOne(any(Wrapper.class))).thenReturn(existing);
        DocDto expected = mock(DocDto.class);
        when(knowledge.getDoc("doc-existing")).thenReturn(expected);

        DocDto actual = service.createDocument("m1", date, new CreateWorkdayRhythmDocumentRequest(null, null));

        assertThat(actual).isSameAs(expected);
        verify(docs, never()).selectById(anyString());
        ArgumentCaptor<LambdaQueryWrapper<DocEntity>> docCaptor = ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(docs).selectOne(docCaptor.capture());
        assertThat(docCaptor.getValue().getSqlSelect()).isEqualTo("id");

        when(docs.selectOne(any(Wrapper.class))).thenReturn(null);
        assertThatThrownBy(() -> service.createDocument("m1", date, new CreateWorkdayRhythmDocumentRequest(null, null)))
                .isInstanceOf(NotFoundException.class)
                .hasMessageContaining("当天文档绑定已损坏");
    }

    @Test
    @SuppressWarnings("unchecked")
    void materializeChunksOver500PendingDeliveriesAndSkipsWhenAllCompleted() {
        LocalDate date = LocalDate.parse("2026-08-26");
        List<WorkdayRhythmChecklistOccurrenceEntity> many = new ArrayList<>();
        for (int i = 0; i < 505; i++) {
            WorkdayRhythmChecklistOccurrenceEntity occ = new WorkdayRhythmChecklistOccurrenceEntity();
            occ.setId("occ-" + i);
            occ.setItemId("item-" + i);
            occ.setOccurrenceDate(date);
            occ.setKind("CUSTOM");
            occ.setCategory("WORK");
            occ.setTitle("项 " + i);
            occ.setStartTime(LocalTime.of(8, 0));
            occ.setDueTime(LocalTime.of(18, 0));
            occ.setDueNextDay(false);
            many.add(occ);
        }
        when(occurrences.selectList(any(Wrapper.class))).thenReturn(many);
        when(deliveries.selectList(any(Wrapper.class))).thenReturn(List.of());

        service.dashboard("m1", date);

        ArgumentCaptor<LambdaQueryWrapper<WorkdayRhythmReminderDeliveryEntity>> captor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(deliveries, times(2)).selectList(captor.capture());
        assertThat(captor.getAllValues()).allSatisfy(w -> assertThat(w.getSqlSelect()).isEqualTo("occurrence_id"));

        // 所有实例均已完成时，应早返跳过 deliveries 查库
        WorkdayRhythmChecklistOccurrenceEntity completed = new WorkdayRhythmChecklistOccurrenceEntity();
        completed.setId("occ-done");
        completed.setItemId("plan");
        completed.setOccurrenceDate(date);
        completed.setKind("PLAN");
        completed.setCategory("WORK");
        completed.setTitle("制定今日计划");
        completed.setStartTime(LocalTime.of(7, 0));
        completed.setDueTime(LocalTime.of(9, 0));
        completed.setDueNextDay(false);
        completed.setCompletedAt(LocalDateTime.of(2026, 8, 26, 8, 30));
        completed.setCompletedOnTime(true);
        when(occurrences.selectList(any(Wrapper.class))).thenReturn(List.of(completed));

        service.dashboard("m1", date);

        verify(deliveries, times(2)).selectList(any(Wrapper.class));
    }
}
