package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.domain.AiTaskRunEntity;
import cn.wayuwa.wao.domain.IdeaArtifactEntity;
import cn.wayuwa.wao.domain.IdeaEntity;
import cn.wayuwa.wao.domain.IdeaIterationEntity;
import cn.wayuwa.wao.domain.IdeaResearchRunEntity;
import cn.wayuwa.wao.domain.IdeaTaskLinkEntity;
import cn.wayuwa.wao.domain.MemberEntity;
import cn.wayuwa.wao.domain.TaskEntity;
import cn.wayuwa.wao.dto.CreateProjectRequest;
import cn.wayuwa.wao.dto.DocDto;
import cn.wayuwa.wao.dto.IdeaDto;
import cn.wayuwa.wao.dto.ProjectDto;
import cn.wayuwa.wao.dto.TaskDto;
import cn.wayuwa.wao.mapper.*;
import com.baomidou.mybatisplus.core.MybatisConfiguration;
import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.metadata.TableInfoHelper;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.apache.ibatis.builder.MapperBuilderAssistant;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

class IdeaServiceTest {
    private final IdeaMapper ideas = mock(IdeaMapper.class);
    private final IdeaArtifactMapper artifacts = mock(IdeaArtifactMapper.class);
    private final IdeaTaskLinkMapper links = mock(IdeaTaskLinkMapper.class);
    private final IdeaIterationMapper iterations = mock(IdeaIterationMapper.class);
    private final IdeaResearchRunMapper research = mock(IdeaResearchRunMapper.class);
    private final TaskMapper taskMapper = mock(TaskMapper.class);
    private final MemberMapper members = mock(MemberMapper.class);
    private final ProjectMapper projects = mock(ProjectMapper.class);
    private final AiTaskRunMapper aiRuns = mock(AiTaskRunMapper.class);
    private final TaskService taskService = mock(TaskService.class);
    private final KnowledgeService knowledge = mock(KnowledgeService.class);
    private final ProjectService projectService = mock(ProjectService.class);
    private final ObjectMapper json = new ObjectMapper().findAndRegisterModules();
    private IdeaService service;

    @BeforeAll
    static void initTableInfo() {
        MapperBuilderAssistant assistant = new MapperBuilderAssistant(new MybatisConfiguration(), "");
        TableInfoHelper.initTableInfo(assistant, IdeaEntity.class);
        TableInfoHelper.initTableInfo(assistant, IdeaArtifactEntity.class);
        TableInfoHelper.initTableInfo(assistant, IdeaTaskLinkEntity.class);
        TableInfoHelper.initTableInfo(assistant, IdeaIterationEntity.class);
        TableInfoHelper.initTableInfo(assistant, IdeaResearchRunEntity.class);
        TableInfoHelper.initTableInfo(assistant, TaskEntity.class);
        TableInfoHelper.initTableInfo(assistant, AiTaskRunEntity.class);
    }

    @BeforeEach
    void setUp() {
        when(artifacts.selectList(any())).thenReturn(List.of());
        when(links.selectList(any())).thenReturn(List.of());
        when(iterations.selectList(any())).thenReturn(List.of());
        when(research.selectList(any())).thenReturn(List.of());
        service = new IdeaService(ideas, artifacts, links, iterations, research, taskMapper,
                members, projects, aiRuns, taskService, knowledge, projectService, json);
    }

    @Test
    void quickCaptureDefaultsCreatorAsOwnerAndDoesNotApplyWipLimit() {
        IdeaDto first = service.create(new IdeaDto.CreateRequest("第一个点子", "一句话", "P1"), "wg");
        IdeaDto second = service.create(new IdeaDto.CreateRequest("第二个点子", null, "P0"), "wg");

        assertThat(first.stage()).isEqualTo("INBOX");
        assertThat(first.ownerId()).isEqualTo("wg");
        assertThat(second.priority()).isEqualTo("P0");
        verify(ideas, org.mockito.Mockito.times(2)).insert(any(IdeaEntity.class));
    }

    @Test
    void anyMemberCanTransferResponsibilityToARealMember() {
        IdeaEntity idea = idea("INBOX", emptyDetail());
        when(ideas.selectById("i1")).thenReturn(idea);
        when(members.selectById("wd")).thenReturn(new MemberEntity());

        IdeaDto updated = service.patch("i1", new IdeaDto.PatchRequest(null, null, null, null,
                null, "wd", null, null), "another-member");

        assertThat(updated.ownerId()).isEqualTo("wd");
        assertThat(updated.detail().activity()).anyMatch(a -> a.by().equals("another-member"));
    }

    @Test
    void thinkingMustDefineMvpHypothesisBeforeAlignment() {
        IdeaEntity idea = idea("THINKING", emptyDetail());
        when(ideas.selectById("i1")).thenReturn(idea);

        assertThatThrownBy(() -> service.transition("i1",
                new IdeaDto.TransitionRequest("ALIGNING", null, null, null), "wd"))
                .isInstanceOf(BadRequestException.class).hasMessageContaining("MVP");
    }

    @Test
    void startedIdeaCannotDisappearWithoutAbandonmentReason() {
        IdeaEntity idea = idea("RESEARCHING", emptyDetail());
        when(ideas.selectById("i1")).thenReturn(idea);

        assertThatThrownBy(() -> service.transition("i1",
                new IdeaDto.TransitionRequest("ABANDONED", null, null, ""), "wd"))
                .isInstanceOf(BadRequestException.class).hasMessageContaining("原因");
    }

    @Test
    void conversionReusesLinkedProjectAndCreatesOneArchive() {
        IdeaEntity idea = idea("MVP_BUILDING", emptyDetail());
        idea.setProjectId("p1");
        when(ideas.selectById("i1")).thenReturn(idea);
        cn.wayuwa.wao.dto.ProjectDto project = mock(cn.wayuwa.wao.dto.ProjectDto.class);
        when(project.id()).thenReturn("p1");
        when(project.name()).thenReturn("桌面应用");
        when(projectService.get("p1", "wg")).thenReturn(project);
        cn.wayuwa.wao.dto.DocDto archive = mock(cn.wayuwa.wao.dto.DocDto.class);
        when(archive.id()).thenReturn("d-archive");
        when(archive.title()).thenReturn("原始点子与迭代历史");
        when(knowledge.ensureIdeaArchive(any(), any(), any())).thenReturn(archive);

        assertThat(service.convertToProject("i1", new IdeaDto.ConvertRequest(null), "wg").id()).isEqualTo("p1");

        verify(knowledge).ensureIdeaArchive(any(), any(), any());
        verify(ideas).updateById(idea);
    }

    @Test
    void conversionDoesNotReuseOneProjectWhenAnotherLinkedTaskIsUnassigned() {
        IdeaEntity idea = idea("INBOX", emptyDetail());
        IdeaTaskLinkEntity firstLink = taskLink("l1", "t1", 1);
        IdeaTaskLinkEntity secondLink = taskLink("l2", "t2", 2);
        TaskEntity assigned = task("t1", "p1");
        TaskEntity unassigned = task("t2", null);
        when(ideas.selectById("i1")).thenReturn(idea);
        when(links.selectList(any())).thenReturn(List.of(firstLink, secondLink));
        when(taskMapper.selectList(any())).thenReturn(List.of(assigned, unassigned));
        ProjectDto created = mock(ProjectDto.class);
        when(created.id()).thenReturn("p-new");
        when(created.name()).thenReturn("点子");
        when(projectService.create(any(CreateProjectRequest.class), any())).thenReturn(created);
        DocDto archive = mock(DocDto.class);
        when(archive.id()).thenReturn("d-archive");
        when(archive.title()).thenReturn("原始点子与迭代历史");
        when(knowledge.ensureIdeaArchive(any(), any(), any())).thenReturn(archive);

        assertThat(service.convertToProject("i1", null, "wg").id()).isEqualTo("p-new");

        verify(taskMapper, never()).selectById(any());
        org.mockito.ArgumentCaptor<CreateProjectRequest> request =
                org.mockito.ArgumentCaptor.forClass(CreateProjectRequest.class);
        verify(projectService).create(request.capture(), org.mockito.ArgumentMatchers.eq("wg"));
        assertThat(request.getValue().announce()).isFalse();
    }

    @Test
    void listEmptyReturnsEarlyWithoutSubQueries() {
        when(ideas.selectList(any())).thenReturn(List.of());

        List<IdeaDto> result = service.list();

        assertThat(result).isEmpty();
        verify(artifacts, never()).selectList(any());
        verify(links, never()).selectList(any());
        verify(iterations, never()).selectList(any());
        verify(research, never()).selectList(any());
        verify(taskMapper, never()).selectList(any());
        verify(taskMapper, never()).selectById(any());
    }

    @Test
    @SuppressWarnings("unchecked")
    void listBatchesSubResourcesAndProjectsMinimalColumnsSkippingResearchLobs() {
        IdeaEntity idea1 = idea("INBOX", emptyDetail());
        idea1.setId("i1");
        idea1.setTitle("点子一");
        IdeaEntity idea2 = idea("THINKING", emptyDetail());
        idea2.setId("i2");
        idea2.setTitle("点子二");
        when(ideas.selectList(any())).thenReturn(List.of(idea1, idea2));

        IdeaArtifactEntity art1 = new IdeaArtifactEntity();
        art1.setId("ia1"); art1.setIdeaId("i1"); art1.setKind("RESEARCH_REPORT");
        art1.setDocId("d1"); art1.setTitle("调研"); art1.setCreatedBy("wg"); art1.setCreatedAt(LocalDateTime.now());
        when(artifacts.selectList(any())).thenReturn(List.of(art1));

        IdeaTaskLinkEntity link1 = taskLink("l1", "t1", 1);
        link1.setIdeaId("i1");
        IdeaTaskLinkEntity link2 = taskLink("l2", "t-missing", 1);
        link2.setIdeaId("i2");
        when(links.selectList(any())).thenReturn(List.of(link1, link2));

        TaskEntity task1 = task("t1", "p1");
        when(taskMapper.selectList(any())).thenReturn(List.of(task1));

        IdeaIterationEntity iter1 = new IdeaIterationEntity();
        iter1.setId("ii1"); iter1.setIdeaId("i1"); iter1.setTaskId("t1"); iter1.setObjective("验证");
        iter1.setStatus("PLANNED"); iter1.setCreatedBy("wg"); iter1.setCreatedAt(LocalDateTime.now());
        when(iterations.selectList(any())).thenReturn(List.of(iter1));

        IdeaResearchRunEntity run1 = new IdeaResearchRunEntity();
        run1.setId("ir1"); run1.setIdeaId("i2"); run1.setStatus("SUCCEEDED"); run1.setDocId("d2");
        run1.setMemberId("wg"); run1.setCreatedAt(LocalDateTime.now());
        when(research.selectList(any())).thenReturn(List.of(run1));

        List<IdeaDto> result = service.list();

        assertThat(result).hasSize(2);
        assertThat(result.get(0).id()).isEqualTo("i1");
        assertThat(result.get(0).artifacts()).hasSize(1);
        assertThat(result.get(0).tasks()).hasSize(1);
        assertThat(result.get(0).tasks().get(0).title()).isEqualTo("任务 t1");
        assertThat(result.get(0).iterations()).hasSize(1);
        assertThat(result.get(0).researchRuns()).isEmpty();

        assertThat(result.get(1).id()).isEqualTo("i2");
        assertThat(result.get(1).tasks()).hasSize(1);
        assertThat(result.get(1).tasks().get(0).title()).isEqualTo("任务已不存在");
        assertThat(result.get(1).tasks().get(0).status()).isEmpty();
        assertThat(result.get(1).researchRuns()).hasSize(1);
        assertThat(result.get(1).researchRuns().get(0).id()).isEqualTo("ir1");

        verify(taskMapper, never()).selectById(any());

        ArgumentCaptor<LambdaQueryWrapper<IdeaResearchRunEntity>> researchCaptor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(research, times(1)).selectList(researchCaptor.capture());
        assertThat(researchCaptor.getValue().getSqlSelect())
                .contains("id", "idea_id", "status", "error_text", "doc_id", "member_id", "created_at", "finished_at")
                .doesNotContain("prompt_text")
                .doesNotContain("response_text")
                .doesNotContain("runner_id")
                .doesNotContain("claim_token");

        ArgumentCaptor<LambdaQueryWrapper<TaskEntity>> taskCaptor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(taskMapper, times(1)).selectList(taskCaptor.capture());
        assertThat(taskCaptor.getValue().getSqlSelect())
                .contains("id", "title", "status")
                .doesNotContain("description")
                .doesNotContain("detail_json");
    }

    @Test
    void listChunksBeyond500IdeasAndTaskLinks() {
        List<IdeaEntity> manyIdeas = new ArrayList<>();
        List<IdeaTaskLinkEntity> manyLinks = new ArrayList<>();
        for (int i = 0; i < 501; i++) {
            IdeaEntity e = idea("INBOX", emptyDetail());
            e.setId("i-" + i);
            manyIdeas.add(e);
            IdeaTaskLinkEntity l = taskLink("l-" + i, "t-" + i, 1);
            l.setIdeaId("i-" + i);
            manyLinks.add(l);
        }
        when(ideas.selectList(any())).thenReturn(manyIdeas);
        when(links.selectList(any()))
                .thenReturn(manyLinks.subList(0, 500))
                .thenReturn(manyLinks.subList(500, 501));
        when(taskMapper.selectList(any())).thenReturn(List.of());

        List<IdeaDto> result = service.list();

        assertThat(result).hasSize(501);
        verify(artifacts, times(2)).selectList(any());
        verify(links, times(2)).selectList(any());
        verify(iterations, times(2)).selectList(any());
        verify(research, times(2)).selectList(any());
        verify(taskMapper, times(2)).selectList(any());
        verify(taskMapper, never()).selectById(any());
    }

    @Test
    @SuppressWarnings("unchecked")
    void validateMvpReadyBatchesTaskStatusesAndActiveAiRunsWithMinimalProjection() {
        IdeaEntity idea = idea("MVP_BUILDING", emptyDetail());
        when(ideas.selectById("i1")).thenReturn(idea);

        IdeaTaskLinkEntity req1 = taskLink("l1", "t1", 1);
        req1.setRequiredMvp(true);
        IdeaTaskLinkEntity req2 = taskLink("l2", "t2", 2);
        req2.setRequiredMvp(true);
        when(links.selectList(any())).thenReturn(List.of(req1, req2));

        TaskEntity t1 = task("t1", "p1");
        t1.setStatus("已完成");
        TaskEntity t2 = task("t2", "p1");
        t2.setStatus("待验证");
        when(taskMapper.selectList(any())).thenReturn(List.of(t1, t2));
        when(aiRuns.selectList(any())).thenReturn(List.of());

        IdeaDto transitioned = service.transition("i1",
                new IdeaDto.TransitionRequest("VALIDATING", null, null, null), "wg");

        assertThat(transitioned.stage()).isEqualTo("VALIDATING");
        verify(taskMapper, never()).selectById(any());
        verify(aiRuns, never()).selectCount(any());

        ArgumentCaptor<LambdaQueryWrapper<IdeaTaskLinkEntity>> linkCaptor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(links, times(2)).selectList(linkCaptor.capture());
        assertThat(linkCaptor.getAllValues().get(0).getSqlSelect()).isEqualTo("task_id");

        ArgumentCaptor<LambdaQueryWrapper<TaskEntity>> taskCaptor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(taskMapper, times(2)).selectList(taskCaptor.capture());
        assertThat(taskCaptor.getAllValues().get(0).getSqlSelect())
                .contains("id", "status")
                .doesNotContain("description")
                .doesNotContain("detail_json");

        ArgumentCaptor<LambdaQueryWrapper<AiTaskRunEntity>> aiRunCaptor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(aiRuns, times(1)).selectList(aiRunCaptor.capture());
        assertThat(aiRunCaptor.getValue().getSqlSelect()).isEqualTo("task_id");
    }

    @Test
    void validateMvpReadyRejectsWhenAnyRequiredTaskHasActiveAiRun() {
        IdeaEntity idea = idea("MVP_BUILDING", emptyDetail());
        when(ideas.selectById("i1")).thenReturn(idea);
        IdeaTaskLinkEntity req1 = taskLink("l1", "t1", 1);
        req1.setRequiredMvp(true);
        when(links.selectList(any())).thenReturn(List.of(req1));
        TaskEntity t1 = task("t1", "p1");
        t1.setStatus("待验证");
        when(taskMapper.selectList(any())).thenReturn(List.of(t1));
        AiTaskRunEntity activeRun = new AiTaskRunEntity();
        activeRun.setTaskId("t1");
        when(aiRuns.selectList(any())).thenReturn(List.of(activeRun));

        assertThatThrownBy(() -> service.transition("i1",
                new IdeaDto.TransitionRequest("VALIDATING", null, null, null), "wg"))
                .isInstanceOf(BadRequestException.class)
                .hasMessageContaining("AI 在运行");
        verify(taskMapper, never()).selectById(any());
    }

    @Test
    @SuppressWarnings("unchecked")
    void listArtifactsQueriesOnlyArtifactsWithProjection() {
        IdeaEntity idea = idea("INBOX", emptyDetail());
        when(ideas.selectById("i1")).thenReturn(idea);
        IdeaArtifactEntity art = new IdeaArtifactEntity();
        art.setId("ia1"); art.setKind("RESEARCH_REPORT"); art.setDocId("d1");
        art.setTitle("报告"); art.setCreatedBy("wg"); art.setCreatedAt(LocalDateTime.now());
        when(artifacts.selectList(any())).thenReturn(List.of(art));

        List<IdeaDto.Artifact> result = service.listArtifacts("i1");

        assertThat(result).hasSize(1);
        assertThat(result.get(0).id()).isEqualTo("ia1");
        verify(links, never()).selectList(any());
        verify(iterations, never()).selectList(any());
        verify(research, never()).selectList(any());
        verify(taskMapper, never()).selectList(any());

        ArgumentCaptor<LambdaQueryWrapper<IdeaArtifactEntity>> captor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(artifacts).selectList(captor.capture());
        assertThat(captor.getValue().getSqlSelect())
                .contains("id", "kind", "doc_id", "title", "created_by", "created_at")
                .doesNotContain("idea_id");
    }

    @Test
    void addTaskReusesLoadedTaskWithoutExtraSelectById() {
        IdeaEntity idea = idea("MVP_BUILDING", emptyDetail());
        idea.setProjectId("p1");
        when(ideas.selectById("i1")).thenReturn(idea);
        TaskDto existingTask = mock(TaskDto.class);
        when(existingTask.id()).thenReturn("t1");
        when(existingTask.project()).thenReturn("p1");
        when(existingTask.title()).thenReturn("核心任务");
        when(existingTask.status()).thenReturn("进行中");
        when(taskService.get("t1", "wg")).thenReturn(existingTask);
        when(links.selectOne(any())).thenReturn(null);
        when(links.selectCount(any())).thenReturn(0L);

        IdeaDto.TaskLink linked = service.addTask("i1",
                new IdeaDto.TaskRequest("t1", null, null, null, null, true), "wg");

        assertThat(linked.taskId()).isEqualTo("t1");
        assertThat(linked.title()).isEqualTo("核心任务");
        assertThat(linked.status()).isEqualTo("进行中");
        verify(taskMapper, never()).selectById(any());
    }

    private static IdeaTaskLinkEntity taskLink(String id, String taskId, int order) {
        IdeaTaskLinkEntity link = new IdeaTaskLinkEntity();
        link.setId(id); link.setIdeaId("i1"); link.setTaskId(taskId); link.setOrd(order);
        link.setRequiredMvp(false); link.setCreatedBy("wg"); link.setCreatedAt(LocalDateTime.now());
        return link;
    }

    private static TaskEntity task(String id, String projectId) {
        TaskEntity task = new TaskEntity();
        task.setId(id); task.setProjectId(projectId); task.setTitle("任务 " + id); task.setStatus("待开始");
        return task;
    }

    private IdeaEntity idea(String stage, IdeaDto.Detail detail) {
        IdeaEntity e = new IdeaEntity();
        e.setId("i1"); e.setTitle("点子"); e.setRawIdea(""); e.setProblemText(""); e.setTargetOutcome("");
        e.setPriority("P1"); e.setStage(stage); e.setCreatedBy("wg"); e.setOwnerId("wg");
        e.setCreatedAt(LocalDateTime.now()); e.setUpdatedAt(LocalDateTime.now());
        try { e.setDetailJson(json.writeValueAsString(detail)); } catch (Exception ex) { throw new AssertionError(ex); }
        return e;
    }

    private static IdeaDto.Detail emptyDetail() {
        return new IdeaDto.Detail("", "", "", "", "", "", "", null, List.of(),
                "", "", "", "", "", null, null, List.of());
    }
}
