package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import cn.wayuwa.wao.domain.ProjectEntity;
import cn.wayuwa.wao.domain.ReviewableTaskRunRow;
import cn.wayuwa.wao.dto.TaskDto;
import cn.wayuwa.wao.mapper.AiTaskRunMapper;
import cn.wayuwa.wao.mapper.ProjectMapper;
import com.baomidou.mybatisplus.core.MybatisConfiguration;
import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.metadata.TableInfoHelper;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.stream.IntStream;
import org.apache.ibatis.builder.MapperBuilderAssistant;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

class TaskReviewServiceTest {
    @BeforeAll
    static void initTableInfo() {
        TableInfoHelper.initTableInfo(new MapperBuilderAssistant(new MybatisConfiguration(), ""), ProjectEntity.class);
    }

    private final TaskService tasks = mock(TaskService.class);
    private final AiTaskRunMapper runs = mock(AiTaskRunMapper.class);
    private final ProjectMapper projects = mock(ProjectMapper.class);
    private final TaskReviewService service = new TaskReviewService(tasks, runs, projects);

    @Test
    void derivesAcceptanceAndLatestFailureWithoutReportingAnOlderFailure() {
        TaskDto acceptance = task("t-accept", "待验收", "待验证", "P1");
        TaskDto retry = task("t-retry", "需重试", "进行中", "P0");
        TaskDto running = task("t-running", "已经重新运行", "AI 进行中", "P1");
        TaskDto completed = task("t-done", "已经验收", "已完成", "P2");
        when(tasks.list("wg")).thenReturn(List.of(acceptance, retry, running, completed));

        ProjectEntity project = new ProjectEntity();
        project.setId("p1");
        project.setName("Wa All in One");
        when(projects.selectList(any())).thenReturn(List.of(project));
        when(runs.selectLatestRunsForTasks(List.of("t-accept", "t-retry", "t-running", "t-done")))
                .thenReturn(List.of(
                        run("t-accept", "ar-success", "succeeded", "部署完成", LocalDateTime.of(2026, 8, 30, 12, 0)),
                        run("t-retry", "ar-failed", "failed", "编译失败\n完整堆栈", LocalDateTime.of(2026, 8, 30, 13, 0)),
                        run("t-running", "ar-running", "running", null, null),
                        run("t-done", "ar-old-failed", "failed", "旧失败", LocalDateTime.of(2026, 8, 29, 13, 0))));

        var result = service.list("wg");

        assertThat(result).hasSize(2);
        assertThat(result.get(0).taskId()).isEqualTo("t-retry");
        assertThat(result.get(0).action()).isEqualTo("RETRY");
        assertThat(result.get(0).resultPreview()).isEqualTo("编译失败");
        assertThat(result.get(1).taskId()).isEqualTo("t-accept");
        assertThat(result.get(1).action()).isEqualTo("ACCEPTANCE");
        assertThat(result.get(1).projectName()).isEqualTo("Wa All in One");
    }

    @Test
    void includesManuallyMarkedAcceptanceWithoutInventingRunData() {
        when(tasks.list("wg")).thenReturn(List.of(task("t-manual", "人工结果", "待验证", "P2")));
        when(runs.selectLatestRunsForTasks(List.of("t-manual"))).thenReturn(List.of());
        ProjectEntity project = new ProjectEntity();
        project.setId("p1");
        project.setName("Wa All in One");
        when(projects.selectList(any())).thenReturn(List.of(project));

        assertThat(service.list("wg")).singleElement().satisfies(item -> {
            assertThat(item.action()).isEqualTo("ACCEPTANCE");
            assertThat(item.runId()).isNull();
            assertThat(item.resultPreview()).isNull();
        });
    }

    @Test
    void emptyProjectIdsEarlyReturnsWithoutQueryingProjects() {
        TaskDto withoutProject = task("t-no-proj", "无项目任务", null, "待验证", "P2");
        when(tasks.list("wg")).thenReturn(List.of(withoutProject));
        when(runs.selectLatestRunsForTasks(List.of("t-no-proj"))).thenReturn(List.of());

        var result = service.list("wg");

        assertThat(result).singleElement().satisfies(item -> {
            assertThat(item.taskId()).isEqualTo("t-no-proj");
            assertThat(item.projectName()).isEqualTo("未知项目");
        });
        verifyNoInteractions(projects);
    }

    @Test
    @SuppressWarnings("unchecked")
    void projectsMinimalColumnsAndChunksOver500ProjectIds() {
        List<TaskDto> visible = IntStream.range(0, 501)
                .mapToObj(i -> task("t-" + i, "任务 " + i, "p-" + i, "待验证", "P2"))
                .toList();
        when(tasks.list("wg")).thenReturn(visible);
        when(runs.selectLatestRunsForTasks(any())).thenReturn(List.of());
        when(projects.selectList(any())).thenAnswer(inv -> {
            LambdaQueryWrapper<ProjectEntity> wrapper = inv.getArgument(0);
            wrapper.getSqlSegment();
            List<ProjectEntity> matched = new ArrayList<>();
            for (Object param : wrapper.getParamNameValuePairs().values()) {
                ProjectEntity entity = new ProjectEntity();
                entity.setId(String.valueOf(param));
                entity.setName("项目-" + param);
                matched.add(entity);
            }
            return matched;
        });

        var result = service.list("wg");

        assertThat(result).hasSize(501);
        assertThat(result).anySatisfy(item -> {
            assertThat(item.taskId()).isEqualTo("t-500");
            assertThat(item.projectName()).isEqualTo("项目-p-500");
        });
        verify(projects, never()).selectBatchIds(any());
        ArgumentCaptor<LambdaQueryWrapper<ProjectEntity>> captor = ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(projects, times(2)).selectList(captor.capture());
        List<LambdaQueryWrapper<ProjectEntity>> wrappers = captor.getAllValues();
        assertThat(wrappers.get(0).getParamNameValuePairs()).hasSize(TaskReviewService.CHUNK_SIZE);
        assertThat(wrappers.get(1).getParamNameValuePairs()).hasSize(1);
        for (LambdaQueryWrapper<ProjectEntity> wrapper : wrappers) {
            assertThat(wrapper.getSqlSelect()).isEqualTo("id,name");
            assertThat(List.of(wrapper.getSqlSelect().split(","))).doesNotContain("detail_json");
        }
    }

    private static TaskDto task(String id, String title, String status, String priority) {
        return task(id, title, "p1", status, priority);
    }

    private static TaskDto task(String id, String title, String projectId, String status, String priority) {
        return new TaskDto(id, title, projectId, status, priority, "wg", List.of(), null, null, null, "",
                List.of(), List.of(), List.of(), List.of(), List.of(), List.of(), List.of(), List.of(), List.of());
    }

    private static ReviewableTaskRunRow run(
            String taskId, String runId, String status, String summary, LocalDateTime finishedAt) {
        ReviewableTaskRunRow row = new ReviewableTaskRunRow();
        row.setReviewTaskId(taskId);
        row.setRunId(runId);
        row.setStatus(status);
        row.setResultSummary(summary);
        row.setFinishedAt(finishedAt);
        return row;
    }
}
