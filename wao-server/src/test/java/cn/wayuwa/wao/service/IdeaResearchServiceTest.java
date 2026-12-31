package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.time.LocalDateTime;
import java.util.List;
import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.domain.IdeaEntity;
import cn.wayuwa.wao.domain.IdeaResearchRunEntity;
import cn.wayuwa.wao.dto.AiAssistantClaimDto;
import cn.wayuwa.wao.dto.IdeaDto;
import cn.wayuwa.wao.mapper.IdeaArtifactMapper;
import cn.wayuwa.wao.mapper.IdeaMapper;
import cn.wayuwa.wao.mapper.IdeaResearchRunMapper;
import com.baomidou.mybatisplus.core.MybatisConfiguration;
import com.baomidou.mybatisplus.core.conditions.Wrapper;
import com.baomidou.mybatisplus.core.metadata.TableInfoHelper;
import org.apache.ibatis.builder.MapperBuilderAssistant;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

class IdeaResearchServiceTest {
    @BeforeAll
    static void initializeMapperMetadata() {
        var assistant = new MapperBuilderAssistant(new MybatisConfiguration(), "");
        TableInfoHelper.initTableInfo(assistant, IdeaEntity.class);
        TableInfoHelper.initTableInfo(assistant, IdeaResearchRunEntity.class);
    }
    private final IdeaResearchRunMapper runs = mock(IdeaResearchRunMapper.class);
    private final IdeaMapper ideas = mock(IdeaMapper.class);
    private final IdeaArtifactMapper artifacts = mock(IdeaArtifactMapper.class);
    private final KnowledgeService knowledge = mock(KnowledgeService.class);
    private IdeaResearchService service;

    @BeforeEach
    void setUp() {
        service = new IdeaResearchService(runs, ideas, artifacts, knowledge);
        IdeaEntity idea = new IdeaEntity(); idea.setId("i1"); idea.setTitle("点子");
        idea.setRawIdea("原始想法"); idea.setProblemText("问题"); idea.setTargetOutcome("目标");
        when(ideas.selectById("i1")).thenReturn(idea);
    }

    @Test
    void enqueueKeepsIdeaStageUntouchedAndBuildsSourceGroundedPrompt() {
        when(runs.selectCount(any())).thenReturn(0L);

        service.enqueue("i1", "wg");

        var captor = org.mockito.ArgumentCaptor.forClass(IdeaResearchRunEntity.class);
        verify(runs).insert(captor.capture());
        assertThat(captor.getValue().getStatus()).isEqualTo("QUEUED");
        assertThat(captor.getValue().getPromptText()).contains("3 到 5", "直接来源 URL", "绝不虚构");
        verify(ideas, org.mockito.Mockito.never()).updateById(any(IdeaEntity.class));
    }

    @Test
    void sameIdeaCannotStartTwoResearchRunsAtOnce() {
        when(runs.selectCount(any())).thenReturn(1L);
        assertThatThrownBy(() -> service.enqueue("i1", "wg"))
                .isInstanceOf(BadRequestException.class).hasMessageContaining("正在执行");
    }

    @Test
    void claimedResearchUsesDedicatedMode() {
        IdeaResearchRunEntity queued = new IdeaResearchRunEntity(); queued.setId("ir1"); queued.setStatus("QUEUED");
        IdeaResearchRunEntity claimed = new IdeaResearchRunEntity(); claimed.setId("ir1"); claimed.setStatus("RUNNING"); claimed.setPromptText("prompt");
        when(runs.selectList(any())).thenReturn(List.of(queued));
        when(runs.claim(any(), any(), any())).thenReturn(1);
        when(runs.selectById("ir1")).thenReturn(claimed);

        AiAssistantClaimDto claim = service.claim("rn1", null);

        assertThat(claim.mode()).isEqualTo("IDEA_RESEARCH");
        assertThat(claim.maxRuntimeSeconds()).isEqualTo(3600);
        @SuppressWarnings("unchecked")
        ArgumentCaptor<Wrapper<IdeaResearchRunEntity>> candidateQuery = ArgumentCaptor.forClass(Wrapper.class);
        verify(runs).selectList(candidateQuery.capture());
        assertThat(candidateQuery.getValue().getSqlSelect())
                .isEqualTo("id")
                .doesNotContain("prompt_text", "response_text");
    }

    @Test
    void listProjectsMinimalColumnsAndChecksIdeaIdOnly() {
        IdeaEntity stubIdea = new IdeaEntity();
        stubIdea.setId("i1");
        when(ideas.selectOne(any())).thenReturn(stubIdea);
        IdeaResearchRunEntity run = new IdeaResearchRunEntity();
        run.setId("ir1");
        run.setStatus("SUCCEEDED");
        run.setDocId("doc1");
        run.setMemberId("wg");
        LocalDateTime created = LocalDateTime.of(2026, 12, 31, 10, 0);
        LocalDateTime finished = LocalDateTime.of(2026, 12, 31, 10, 5);
        run.setCreatedAt(created);
        run.setFinishedAt(finished);
        when(runs.selectList(any())).thenReturn(List.of(run));

        List<IdeaDto.ResearchRun> list = service.list("i1");

        assertThat(list).containsExactly(new IdeaDto.ResearchRun(
                "ir1", "SUCCEEDED", null, "doc1", "wg", created.toString(), finished.toString()));
        verify(ideas, never()).selectById(any());
        @SuppressWarnings("unchecked")
        ArgumentCaptor<Wrapper<IdeaEntity>> ideaQuery = ArgumentCaptor.forClass(Wrapper.class);
        verify(ideas).selectOne(ideaQuery.capture());
        assertThat(ideaQuery.getValue().getSqlSelect()).isEqualTo("id");
        @SuppressWarnings("unchecked")
        ArgumentCaptor<Wrapper<IdeaResearchRunEntity>> runQuery = ArgumentCaptor.forClass(Wrapper.class);
        verify(runs).selectList(runQuery.capture());
        assertThat(runQuery.getValue().getSqlSelect())
                .contains("id", "status", "error_text", "doc_id", "member_id", "created_at", "finished_at")
                .doesNotContain("prompt_text", "response_text", "claim_token");
    }

    @Test
    void listThrowsExactNotFoundMessageWhenIdeaMissing() {
        when(ideas.selectOne(any())).thenReturn(null);

        assertThatThrownBy(() -> service.list("missing-id"))
                .isInstanceOf(NotFoundException.class)
                .hasMessage("点子不存在：missing-id");
        verify(runs, never()).selectList(any());
    }

    @Test
    void existsUsesCountWithoutLoadingRunRow() {
        when(runs.selectCount(any())).thenReturn(1L, 0L);

        assertThat(service.exists("ir1")).isTrue();
        assertThat(service.exists("ir-missing")).isFalse();
        assertThat(service.exists(" ")).isFalse();
        assertThat(service.exists(null)).isFalse();
        verify(runs, never()).selectById(any());
    }

    @Test
    void staleResearchIsClosedSoThePromptDoesNotPersistForever() {
        when(runs.expireStale()).thenReturn(2);
        service.expireStale();
        verify(runs).expireStale();
    }
}
