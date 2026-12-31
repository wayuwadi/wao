package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.domain.AiTaskRunEntity;
import cn.wayuwa.wao.domain.ProjectEntity;
import cn.wayuwa.wao.domain.SystemPeriodicReportEntity;
import cn.wayuwa.wao.domain.TaskEntity;
import cn.wayuwa.wao.dto.SaveSystemReportSettingsRequest;
import cn.wayuwa.wao.dto.SystemReportSettingsDto;
import cn.wayuwa.wao.mapper.AiTaskRunMapper;
import cn.wayuwa.wao.mapper.ProjectMapper;
import cn.wayuwa.wao.mapper.SystemPeriodicReportMapper;
import cn.wayuwa.wao.mapper.TaskMapper;
import com.baomidou.mybatisplus.core.MybatisConfiguration;
import com.baomidou.mybatisplus.core.conditions.AbstractWrapper;
import com.baomidou.mybatisplus.core.conditions.Wrapper;
import com.baomidou.mybatisplus.core.metadata.TableInfoHelper;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.apache.ibatis.builder.MapperBuilderAssistant;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

class SystemPeriodicReportServiceTest {

    @BeforeAll
    static void initMybatisPlusTableInfo() {
        var assistant = new MapperBuilderAssistant(new MybatisConfiguration(), "");
        TableInfoHelper.initTableInfo(assistant, ProjectEntity.class);
        TableInfoHelper.initTableInfo(assistant, TaskEntity.class);
        TableInfoHelper.initTableInfo(assistant, AiTaskRunEntity.class);
    }

    @Test
    void resolvesClosedShanghaiDayWeekMonthAndRejectsOpenPeriod() {
        LocalDate today = LocalDate.of(2027, 1, 4);

        assertThat(SystemPeriodicReportService.resolvePeriod("DAY", null, today))
                .extracting("key", "start", "end")
                .containsExactly("2027-01-03", LocalDate.of(2027, 1, 3), LocalDate.of(2027, 1, 3));
        assertThat(SystemPeriodicReportService.resolvePeriod("WEEK", null, today))
                .extracting("key", "start", "end")
                .containsExactly("2026-W53", LocalDate.of(2026, 12, 28), LocalDate.of(2027, 1, 3));
        assertThat(SystemPeriodicReportService.resolvePeriod("MONTH", null, today))
                .extracting("key", "start", "end")
                .containsExactly("2026-12", LocalDate.of(2026, 12, 1), LocalDate.of(2026, 12, 31));

        assertThatThrownBy(() -> SystemPeriodicReportService.resolvePeriod("DAY", today, today))
                .isInstanceOf(BadRequestException.class).hasMessageContaining("已经结束");
    }

    @Test
    void aggregatesRealTaskEventsRunStatusesAndOnlyMeteredTokens() {
        SystemPeriodicReportMapper reports = mock(SystemPeriodicReportMapper.class);
        ProjectMapper projects = mock(ProjectMapper.class);
        TaskMapper tasks = mock(TaskMapper.class);
        AiTaskRunMapper runs = mock(AiTaskRunMapper.class);
        SettingService settings = mock(SettingService.class);
        SystemPeriodicReportService service = new SystemPeriodicReportService(
                reports, projects, tasks, runs, settings, new ObjectMapper().findAndRegisterModules());
        LocalDate day = LocalDate.now(SystemPeriodicReportService.SHANGHAI).minusDays(2);

        ProjectEntity project = new ProjectEntity();
        project.setId("p1"); project.setName("WAO");
        TaskEntity task = new TaskEntity();
        task.setId("t1"); task.setTitle("系统报告"); task.setProjectId("p1"); task.setStatus("已完成");
        task.setCreatedAt(day.atTime(9, 0)); task.setCompletedAt(day.atTime(18, 0));
        AiTaskRunEntity success = run("ar1", day.atTime(10, 0), "succeeded", 120L);
        AiTaskRunEntity failed = run("ar2", day.atTime(11, 0), "failed", null);

        when(projects.selectList(any())).thenReturn(List.of(project));
        when(tasks.selectList(any())).thenReturn(List.of(task));
        when(runs.selectList(any())).thenReturn(List.of(success, failed));
        when(tasks.selectCount(any())).thenReturn(7L, 3L);
        when(runs.selectCount(null)).thenReturn(9L);

        var result = service.generate("DAY", day);

        assertThat(result.taskCreatedCount()).isEqualTo(1);
        assertThat(result.taskCompletedCount()).isEqualTo(1);
        assertThat(result.aiRunCount()).isEqualTo(2);
        assertThat(result.aiRunSuccessCount()).isEqualTo(1);
        assertThat(result.aiRunFailureCount()).isEqualTo(1);
        assertThat(result.aiRunMeteredCount()).isEqualTo(1);
        assertThat(result.totalTokens()).isEqualTo(120L);
        assertThat(result.aggregationOptions()).containsExactly("TASK_CREATED", "TASK_COMPLETED", "AI_RUN");
        assertThat(result.tasks()).singleElement().satisfies(item ->
                assertThat(item.events()).containsExactly("CREATED", "COMPLETED"));

        ArgumentCaptor<SystemPeriodicReportEntity> saved = ArgumentCaptor.forClass(SystemPeriodicReportEntity.class);
        verify(reports).upsert(saved.capture());
        assertThat(saved.getValue().getTaskSourcesJson()).contains("系统报告", "CREATED", "COMPLETED");
        assertThat(saved.getValue().getRunSourcesJson()).contains("succeeded", "failed");
    }

    @Test
    void configuredScheduleRefreshesSelectedPeriodsOnlyAtDueMinute() throws Exception {
        SystemPeriodicReportMapper reports = mock(SystemPeriodicReportMapper.class);
        ProjectMapper projects = mock(ProjectMapper.class);
        TaskMapper tasks = mock(TaskMapper.class);
        AiTaskRunMapper runs = mock(AiTaskRunMapper.class);
        SettingService settings = mock(SettingService.class);
        SystemPeriodicReportService service = new SystemPeriodicReportService(
                reports, projects, tasks, runs, settings, new ObjectMapper().findAndRegisterModules());
        when(settings.get(SettingService.SYSTEM_REPORT_SETTINGS)).thenReturn(new ObjectMapper().writeValueAsString(
                new SystemReportSettingsDto(true, "08:30", 6, List.of("DAY", "MONTH"),
                        List.of("TASK_CREATED", "AI_RUN"))));
        when(projects.selectList(any())).thenReturn(List.of());
        when(tasks.selectList(any())).thenReturn(List.of());
        when(runs.selectList(any())).thenReturn(List.of());
        when(tasks.selectCount(any())).thenReturn(0L);
        when(runs.selectCount(null)).thenReturn(0L);

        assertThat(service.prepareScheduledReports(LocalDateTime.of(2026, 9, 1, 8, 29))).isFalse();
        verify(reports, times(0)).upsert(any());

        assertThat(service.prepareScheduledReports(LocalDateTime.of(2026, 9, 1, 8, 30))).isTrue();
        verify(reports, times(2)).upsert(any());

        assertThat(service.prepareScheduledReports(LocalDateTime.of(2026, 9, 1, 14, 30))).isTrue();
        verify(reports, times(4)).upsert(any());
    }

    @Test
    void settingsAreCanonicalPersistedAndInvalidOptionsAreRejected() {
        SystemPeriodicReportMapper reports = mock(SystemPeriodicReportMapper.class);
        ProjectMapper projects = mock(ProjectMapper.class);
        TaskMapper tasks = mock(TaskMapper.class);
        AiTaskRunMapper runs = mock(AiTaskRunMapper.class);
        SettingService settings = mock(SettingService.class);
        SystemPeriodicReportService service = new SystemPeriodicReportService(
                reports, projects, tasks, runs, settings, new ObjectMapper().findAndRegisterModules());

        var saved = service.saveSettings(new SaveSystemReportSettingsRequest(
                true, "09:05", 3, List.of("MONTH", "DAY"), List.of("AI_RUN", "TASK_COMPLETED")));

        assertThat(saved.periods()).containsExactly("DAY", "MONTH");
        assertThat(saved.aggregationOptions()).containsExactly("TASK_COMPLETED", "AI_RUN");
        var payload = ArgumentCaptor.forClass(String.class);
        verify(settings).put(org.mockito.ArgumentMatchers.eq(SettingService.SYSTEM_REPORT_SETTINGS), payload.capture());
        assertThat(payload.getValue()).contains("09:05", "TASK_COMPLETED", "AI_RUN");
        assertThatThrownBy(() -> service.saveSettings(new SaveSystemReportSettingsRequest(
                true, "25:00", 2, List.of("DAY"), List.of("AI_RUN"))))
                .isInstanceOf(BadRequestException.class);

        when(settings.get(SettingService.SYSTEM_REPORT_SETTINGS)).thenReturn("{broken");
        assertThat(service.settings()).isEqualTo(new SystemReportSettingsDto(
                true, "00:00", 24, List.of("DAY", "WEEK", "MONTH"),
                List.of("TASK_CREATED", "TASK_COMPLETED", "AI_RUN")));
    }

    @Test
    void disabledAggregationDoesNotReadOrExposeUnselectedSources() {
        SystemPeriodicReportMapper reports = mock(SystemPeriodicReportMapper.class);
        ProjectMapper projects = mock(ProjectMapper.class);
        TaskMapper tasks = mock(TaskMapper.class);
        AiTaskRunMapper runs = mock(AiTaskRunMapper.class);
        SettingService settings = mock(SettingService.class);
        var json = new ObjectMapper().findAndRegisterModules();
        when(settings.get(SettingService.SYSTEM_REPORT_SETTINGS)).thenReturn(write(json,
                new SystemReportSettingsDto(true, "00:00", 24, List.of("DAY"), List.of("TASK_COMPLETED"))));
        when(projects.selectList(any())).thenReturn(List.of());
        when(tasks.selectList(any())).thenReturn(List.of());
        when(tasks.selectCount(any())).thenReturn(0L);
        when(runs.selectCount(null)).thenReturn(4L);
        SystemPeriodicReportService service = new SystemPeriodicReportService(
                reports, projects, tasks, runs, settings, json);

        var result = service.generate("DAY", LocalDate.now(SystemPeriodicReportService.SHANGHAI).minusDays(2));

        assertThat(result.aggregationOptions()).containsExactly("TASK_COMPLETED");
        assertThat(result.runs()).isEmpty();
        verify(runs, times(0)).selectList(any());
    }

    @Test
    @SuppressWarnings("unchecked")
    void generateProjectsOnlyRequiredColumnsAcrossAllFourQueriesAndSkipsMissingLookupWhenEmpty() {
        SystemPeriodicReportMapper reports = mock(SystemPeriodicReportMapper.class);
        ProjectMapper projects = mock(ProjectMapper.class);
        TaskMapper tasks = mock(TaskMapper.class);
        AiTaskRunMapper runs = mock(AiTaskRunMapper.class);
        SettingService settings = mock(SettingService.class);
        SystemPeriodicReportService service = new SystemPeriodicReportService(
                reports, projects, tasks, runs, settings, new ObjectMapper().findAndRegisterModules());
        LocalDate day = LocalDate.now(SystemPeriodicReportService.SHANGHAI).minusDays(2);

        ProjectEntity project = new ProjectEntity();
        project.setId("p1");
        project.setName("WAO");
        TaskEntity periodTask = new TaskEntity();
        periodTask.setId("t1");
        periodTask.setTitle("周期内任务");
        periodTask.setProjectId("p1");
        periodTask.setStatus("进行中");
        periodTask.setCreatedAt(day.atTime(9, 0));

        TaskEntity missingTask = new TaskEntity();
        missingTask.setId("t-old");
        missingTask.setTitle("历史补齐任务");

        AiTaskRunEntity inPeriodRun = run("ar1", day.atTime(10, 0), "succeeded", 100L);
        AiTaskRunEntity missingTaskRun = run("ar2", day.atTime(11, 0), "succeeded", 200L);
        missingTaskRun.setTaskId("t-old");
        missingTaskRun.setResultSummary("ok");
        missingTaskRun.setFinishedAt(day.atTime(11, 5));

        when(projects.selectList(any())).thenReturn(List.of(project));
        when(tasks.selectList(any())).thenReturn(List.of(periodTask), List.of(missingTask));
        when(runs.selectList(any())).thenReturn(List.of(inPeriodRun, missingTaskRun));
        when(tasks.selectCount(any())).thenReturn(5L, 2L);
        when(runs.selectCount(null)).thenReturn(6L);

        var result = service.generate("DAY", day);

        assertThat(result.runs()).extracting("id", "taskTitle")
                .containsExactly(
                        org.assertj.core.groups.Tuple.tuple("ar1", "周期内任务"),
                        org.assertj.core.groups.Tuple.tuple("ar2", "历史补齐任务"));
        verify(tasks, never()).selectBatchIds(any());

        ArgumentCaptor<Wrapper<ProjectEntity>> projectQuery = ArgumentCaptor.forClass(Wrapper.class);
        verify(projects).selectList(projectQuery.capture());
        assertThat(projectQuery.getValue().getSqlSelect())
                .isEqualTo("id,name")
                .doesNotContain("detail_json");

        ArgumentCaptor<Wrapper<TaskEntity>> taskQueries = ArgumentCaptor.forClass(Wrapper.class);
        verify(tasks, times(2)).selectList(taskQueries.capture());
        assertThat(taskQueries.getAllValues().get(0).getSqlSelect())
                .isEqualTo("id,title,project_id,status,created_at,completed_at")
                .doesNotContain("detail_json", "description");
        assertThat(taskQueries.getAllValues().get(1).getSqlSelect())
                .isEqualTo("id,title")
                .doesNotContain("detail_json", "description");

        ArgumentCaptor<Wrapper<AiTaskRunEntity>> runQuery = ArgumentCaptor.forClass(Wrapper.class);
        verify(runs).selectList(runQuery.capture());
        assertThat(runQuery.getValue().getSqlSelect())
                .isEqualTo("id,task_id,project_id,engine,status,result_summary,total_tokens,created_at,finished_at")
                .doesNotContain("latest_progress", "pending_input", "capability_manifest_json",
                        "capability_audit_json", "prompt_url");

        // Empty missingTaskIds early exit: when all runs belong to periodTasks or have null taskId,
        // tasks.selectList is called only once (no extra missing-task query).
        TaskMapper tasksNoMissing = mock(TaskMapper.class);
        AiTaskRunMapper runsNoMissing = mock(AiTaskRunMapper.class);
        AiTaskRunEntity nullTaskRun = run("ar3", day.atTime(12, 0), "succeeded", 50L);
        nullTaskRun.setTaskId(null);
        when(tasksNoMissing.selectList(any())).thenReturn(List.of(periodTask));
        when(runsNoMissing.selectList(any())).thenReturn(List.of(inPeriodRun, nullTaskRun));
        when(tasksNoMissing.selectCount(any())).thenReturn(1L, 1L);
        when(runsNoMissing.selectCount(null)).thenReturn(2L);
        SystemPeriodicReportService noMissingService = new SystemPeriodicReportService(
                reports, projects, tasksNoMissing, runsNoMissing, settings,
                new ObjectMapper().findAndRegisterModules());

        noMissingService.generate("DAY", day);
        verify(tasksNoMissing, times(1)).selectList(any());
        verify(tasksNoMissing, never()).selectBatchIds(any());
    }

    @Test
    @SuppressWarnings("unchecked")
    void generateBatchesLargeMissingTaskIdsUpTo500PerQueryWithIdTitleProjection() {
        SystemPeriodicReportMapper reports = mock(SystemPeriodicReportMapper.class);
        ProjectMapper projects = mock(ProjectMapper.class);
        TaskMapper tasks = mock(TaskMapper.class);
        AiTaskRunMapper runs = mock(AiTaskRunMapper.class);
        SettingService settings = mock(SettingService.class);
        SystemPeriodicReportService service = new SystemPeriodicReportService(
                reports, projects, tasks, runs, settings, new ObjectMapper().findAndRegisterModules());
        LocalDate day = LocalDate.now(SystemPeriodicReportService.SHANGHAI).minusDays(2);

        int totalMissing = SystemPeriodicReportService.MISSING_TASK_BATCH_SIZE * 2 + 1; // 1001
        List<AiTaskRunEntity> runRows = new ArrayList<>(totalMissing + 2);
        for (int i = 0; i < totalMissing; i++) {
            AiTaskRunEntity r = run("ar-" + i, day.atTime(10, 0).plusSeconds(i), "succeeded", 10L);
            r.setTaskId("missing-" + i);
            runRows.add(r);
        }
        // Duplicate and null taskId should be deduplicated/filtered out before batching
        AiTaskRunEntity dupRun = run("ar-dup", day.atTime(12, 0), "succeeded", 10L);
        dupRun.setTaskId("missing-0");
        runRows.add(dupRun);
        AiTaskRunEntity nullRun = run("ar-null", day.atTime(12, 1), "succeeded", 10L);
        nullRun.setTaskId(null);
        runRows.add(nullRun);

        when(projects.selectList(any())).thenReturn(List.of());
        when(runs.selectList(any())).thenReturn(runRows);
        when(tasks.selectCount(any())).thenReturn(0L);
        when(runs.selectCount(null)).thenReturn((long) runRows.size());
        when(tasks.selectList(any())).thenAnswer(invocation -> {
            AbstractWrapper<?, ?, ?> wrapper = invocation.getArgument(0);
            if ("id,title".equals(wrapper.getSqlSelect())) {
                wrapper.getSqlSegment();
                List<TaskEntity> batchResult = new ArrayList<>();
                for (Object value : wrapper.getParamNameValuePairs().values()) {
                    String id = String.valueOf(value);
                    TaskEntity entity = new TaskEntity();
                    entity.setId(id);
                    entity.setTitle("Title-" + id);
                    batchResult.add(entity);
                }
                return batchResult;
            }
            return List.of();
        });

        var result = service.generate("DAY", day);

        verify(tasks, never()).selectBatchIds(any());
        ArgumentCaptor<AbstractWrapper<TaskEntity, ?, ?>> taskQueries =
                ArgumentCaptor.forClass(AbstractWrapper.class);
        // 1 query for periodTasks + 3 batched queries (500 + 500 + 1) for 1001 missingTaskIds
        verify(tasks, times(4)).selectList(taskQueries.capture());
        List<Integer> batchSizes = new ArrayList<>();
        for (int i = 1; i < taskQueries.getAllValues().size(); i++) {
            AbstractWrapper<TaskEntity, ?, ?> batchQuery = taskQueries.getAllValues().get(i);
            assertThat(batchQuery.getSqlSelect()).isEqualTo("id,title");
            Map<String, Object> params = batchQuery.getParamNameValuePairs();
            assertThat(params.size()).isLessThanOrEqualTo(SystemPeriodicReportService.MISSING_TASK_BATCH_SIZE);
            batchSizes.add(params.size());
        }
        assertThat(batchSizes).containsExactly(500, 500, 1);
        assertThat(result.runs()).hasSize(totalMissing + 2);
        assertThat(result.runs().get(0).taskTitle()).isEqualTo("Title-missing-0");
        assertThat(result.runs().get(totalMissing - 1).taskTitle())
                .isEqualTo("Title-missing-" + (totalMissing - 1));
        assertThat(result.runs().get(totalMissing).taskTitle()).isEqualTo("Title-missing-0");
        assertThat(result.runs().get(totalMissing + 1).taskTitle()).isNull();
    }

    private static String write(ObjectMapper json, Object value) {
        try {
            return json.writeValueAsString(value);
        } catch (com.fasterxml.jackson.core.JsonProcessingException exception) {
            throw new AssertionError(exception);
        }
    }

    private static AiTaskRunEntity run(String id, LocalDateTime createdAt, String status, Long tokens) {
        AiTaskRunEntity run = new AiTaskRunEntity();
        run.setId(id); run.setTaskId("t1"); run.setProjectId("p1"); run.setEngine("codex");
        run.setCreatedAt(createdAt); run.setStatus(status); run.setTotalTokens(tokens);
        return run;
    }
}
