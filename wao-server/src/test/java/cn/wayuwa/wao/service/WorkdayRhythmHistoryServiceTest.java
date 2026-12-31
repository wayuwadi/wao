package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.List;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.domain.DocEntity;
import cn.wayuwa.wao.domain.MemberPreferenceEntity;
import cn.wayuwa.wao.domain.WorkdayRhythmChecklistOccurrenceEntity;
import cn.wayuwa.wao.domain.WorkdayRhythmDayEntity;
import cn.wayuwa.wao.mapper.MemberPreferenceMapper;
import cn.wayuwa.wao.mapper.WorkdayRhythmChecklistOccurrenceMapper;
import cn.wayuwa.wao.mapper.WorkdayRhythmDayMapper;
import cn.wayuwa.wao.mapper.DocMapper;
import com.baomidou.mybatisplus.core.MybatisConfiguration;
import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.metadata.TableInfoHelper;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.apache.ibatis.builder.MapperBuilderAssistant;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

class WorkdayRhythmHistoryServiceTest {

    @BeforeAll
    static void initTableInfo() {
        MapperBuilderAssistant assistant = new MapperBuilderAssistant(new MybatisConfiguration(), "");
        TableInfoHelper.initTableInfo(assistant, WorkdayRhythmChecklistOccurrenceEntity.class);
        TableInfoHelper.initTableInfo(assistant, DocEntity.class);
    }

    private final MemberPreferenceMapper preferences = mock(MemberPreferenceMapper.class);
    private final WorkdayRhythmChecklistOccurrenceMapper occurrences = mock(WorkdayRhythmChecklistOccurrenceMapper.class);
    private final WorkdayRhythmDayMapper days = mock(WorkdayRhythmDayMapper.class);
    private final DocMapper docs = mock(DocMapper.class);
    private final WorkdayRhythmHistoryService service = new WorkdayRhythmHistoryService(
            preferences, new ObjectMapper(), occurrences, days, docs);

    @Test
    void returnsOnlyCurrentMembersPersistedHistoryAndKeepsDailyItemSnapshot() {
        when(occurrences.selectList(org.mockito.ArgumentMatchers.any())).thenReturn(List.of());
        when(days.findRange("m1", LocalDate.parse("2026-08-01"), LocalDate.parse("2026-08-31"))).thenReturn(List.of());
        when(preferences.find("m1", WorkdayRhythmHistoryService.CONFIG_KEY)).thenReturn("""
                {"energyItems":[
                  {"id":"WATER","title":"当前饮水名称","mode":"COUNT"},
                  {"id":"WALK","title":"散步","mode":"DAILY_ONCE"},
                  {"id":"LATER","title":"后来新增","mode":"COUNT"}
                ]}
                """);
        when(preferences.findRange("m1", "workday-rhythm-day-2026-08-01",
                "workday-rhythm-day-2026-08-31")).thenReturn(List.of(
                        entry("workday-rhythm-day-2026-08-20", """
                                {"version":1,"date":"2026-08-20","workdayActive":true,
                                 "focus":["完成上线验收","","整理复盘","处理临时事项"],
                                 "focusCompleted":[true,true,false,true],
                                 "energyRecords":{"WATER":3,"WALK":1,"REMOVED":1},
                                 "energySnapshot":{"WATER":{"title":"当天饮水名称","mode":"COUNT"},
                                   "WALK":{"title":"午后散步","mode":"DAILY_ONCE"}}}
                                """),
                        entry("workday-rhythm-day-2026-08-19", "not-json"),
                        entry("workday-rhythm-day-2026-08-18", """
                                {"version":1,"date":"2026-08-18"}
                                """)));

        var result = service.history("m1", LocalDate.parse("2026-08-01"),
                LocalDate.parse("2026-08-31"));

        assertThat(result.items()).hasSize(1);
        assertThat(result.skippedCount()).isEqualTo(2);
        assertThat(result.items().get(0).focus())
                .containsExactly("完成上线验收", "整理复盘", "处理临时事项");
        assertThat(result.items().get(0).focusCompleted()).containsExactly(true, false, true);
        assertThat(result.items().get(0).energyItems())
                .extracting(item -> item.title() + ":" + item.count())
                .containsExactly("当天饮水名称:3", "午后散步:1", "已移除项目:1");
        assertThat(result.items().get(0).energyItems().get(2).mode()).isEqualTo("COUNT");
        verify(preferences).findRange("m1", "workday-rhythm-day-2026-08-01",
                "workday-rhythm-day-2026-08-31");
    }

    @Test
    void includesReviewOnlyDatesAndCountsCorruptReviewWithoutInventingPlans() {
        when(preferences.findRange("m1", "workday-rhythm-review-2026-08-01",
                "workday-rhythm-review-2026-08-31")).thenReturn(List.of(
                entry("workday-rhythm-review-2026-08-20", "{\"revision\":1,\"entries\":[\"当天感受\",\"\",\"下次改进\"]}"),
                entry("workday-rhythm-review-2026-08-19", "broken")));
        var result = service.history("m1", LocalDate.parse("2026-08-01"), LocalDate.parse("2026-08-31"));
        assertThat(result.items()).hasSize(1);
        assertThat(result.items().get(0).review()).containsExactly("当天感受", "", "下次改进");
        assertThat(result.items().get(0).focus()).isEmpty();
        assertThat(result.skippedCount()).isEqualTo(1);
        verify(preferences).findRange("m1", "workday-rhythm-review-2026-08-01", "workday-rhythm-review-2026-08-31");
    }

    @Test
    void rejectsInvalidOrUnboundedRange() {
        assertThatThrownBy(() -> service.history("m1", LocalDate.parse("2026-08-21"),
                LocalDate.parse("2026-08-20")))
                .isInstanceOf(BadRequestException.class)
                .hasMessageContaining("起止日期");
        assertThatThrownBy(() -> service.history("m1", LocalDate.parse("2025-01-01"),
                LocalDate.parse("2026-08-20")))
                .isInstanceOf(BadRequestException.class)
                .hasMessageContaining("366 天");
    }

    @Test
    @SuppressWarnings("unchecked")
    void historyUsesMinimalProjectionsForOccurrencesAndDocumentsWithoutLobColumns() {
        LocalDate from = LocalDate.parse("2026-08-01");
        LocalDate to = LocalDate.parse("2026-08-31");

        WorkdayRhythmChecklistOccurrenceEntity occ = new WorkdayRhythmChecklistOccurrenceEntity();
        occ.setOccurrenceDate(LocalDate.parse("2026-08-20"));
        occ.setTitle("上班打卡");
        occ.setCategory("WORK");
        occ.setCompletedAt(LocalDateTime.parse("2026-08-20T08:55:00"));
        occ.setCompletedOnTime(true);

        WorkdayRhythmDayEntity dayWithPref = new WorkdayRhythmDayEntity();
        dayWithPref.setMemberId("m1");
        dayWithPref.setRhythmDate(LocalDate.parse("2026-08-20"));
        dayWithPref.setDocumentId("doc-pref");

        WorkdayRhythmDayEntity dayRelationalOnly = new WorkdayRhythmDayEntity();
        dayRelationalOnly.setMemberId("m1");
        dayRelationalOnly.setRhythmDate(LocalDate.parse("2026-08-21"));
        dayRelationalOnly.setDocumentId("doc-rel");
        dayRelationalOnly.setWorkdayOverride(true);

        DocEntity docPref = new DocEntity();
        docPref.setId("doc-pref");
        docPref.setKbId("kb-1");
        docPref.setTitle("8月20日节奏文档");
        docPref.setAuthorId("m1");

        DocEntity docRel = new DocEntity();
        docRel.setId("doc-rel");
        docRel.setKbId("kb-2");
        docRel.setTitle("8月21日节奏文档");
        docRel.setAuthorId("m1");

        when(occurrences.selectList(any())).thenReturn(List.of(occ));
        when(days.findRange("m1", from, to)).thenReturn(List.of(dayWithPref, dayRelationalOnly));
        when(preferences.findRange("m1", "workday-rhythm-review-2026-08-01",
                "workday-rhythm-review-2026-08-31")).thenReturn(List.of());
        when(preferences.findRange("m1", "workday-rhythm-day-2026-08-01",
                "workday-rhythm-day-2026-08-31")).thenReturn(List.of(
                        entry("workday-rhythm-day-2026-08-20", """
                                {"version":1,"date":"2026-08-20","workdayActive":true,
                                 "focus":["写周报"],"focusCompleted":[true],
                                 "energyRecords":{"WATER":2}}
                                """)));
        when(docs.selectOne(any())).thenReturn(docPref, docRel);

        var result = service.history("m1", from, to);

        assertThat(result.items()).hasSize(2);
        assertThat(result.items().get(0).date()).isEqualTo(LocalDate.parse("2026-08-21"));
        assertThat(result.items().get(0).documentId()).isEqualTo("doc-rel");
        assertThat(result.items().get(0).documentKbId()).isEqualTo("kb-2");
        assertThat(result.items().get(0).documentTitle()).isEqualTo("8月21日节奏文档");

        assertThat(result.items().get(1).date()).isEqualTo(LocalDate.parse("2026-08-20"));
        assertThat(result.items().get(1).documentId()).isEqualTo("doc-pref");
        assertThat(result.items().get(1).documentKbId()).isEqualTo("kb-1");
        assertThat(result.items().get(1).documentTitle()).isEqualTo("8月20日节奏文档");
        assertThat(result.items().get(1).checklist()).singleElement().satisfies(item -> {
            assertThat(item.title()).isEqualTo("上班打卡");
            assertThat(item.category()).isEqualTo("WORK");
            assertThat(item.completedAt()).isEqualTo("2026-08-20T08:55");
            assertThat(item.completedOnTime()).isTrue();
        });

        ArgumentCaptor<LambdaQueryWrapper<WorkdayRhythmChecklistOccurrenceEntity>> occCaptor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(occurrences).selectList(occCaptor.capture());
        assertThat(occCaptor.getValue().getSqlSelect())
                .isEqualTo("occurrence_date,title,category,completed_at,completed_on_time")
                .doesNotContain("member_id", "chat_id", "webhook_id", "created_at", "updated_at");

        verify(docs, never()).selectById(any());
        ArgumentCaptor<LambdaQueryWrapper<DocEntity>> docCaptor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(docs, times(2)).selectOne(docCaptor.capture());
        for (LambdaQueryWrapper<DocEntity> wrapper : docCaptor.getAllValues()) {
            assertThat(wrapper.getSqlSelect())
                    .isEqualTo("id,kb_id,title,author_id")
                    .doesNotContain("blocks_json", "content_json", "content_markdown", "tags_json", "links_json");
        }
    }

    private MemberPreferenceEntity entry(String key, String value) {
        MemberPreferenceEntity entry = new MemberPreferenceEntity();
        entry.setMemberId("m1");
        entry.setPrefKey(key);
        entry.setPrefValue(value);
        return entry;
    }
}
