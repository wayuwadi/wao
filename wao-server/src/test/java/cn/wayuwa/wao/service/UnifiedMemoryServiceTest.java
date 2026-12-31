package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.domain.MemberEntity;
import cn.wayuwa.wao.domain.MemoryDocumentEntity;
import cn.wayuwa.wao.domain.MemoryOutboxEntity;
import cn.wayuwa.wao.domain.MemoryRevisionEntity;
import cn.wayuwa.wao.domain.MemorySourceEntity;
import cn.wayuwa.wao.domain.ProjectEntity;
import cn.wayuwa.wao.domain.ProjectMemoryEntity;
import cn.wayuwa.wao.dto.MemoryDocumentDto;
import cn.wayuwa.wao.dto.MemoryRevisionDto;
import cn.wayuwa.wao.dto.SaveMemoryRequest;
import cn.wayuwa.wao.mapper.MemberMapper;
import cn.wayuwa.wao.mapper.MemoryDocumentMapper;
import cn.wayuwa.wao.mapper.MemoryOutboxMapper;
import cn.wayuwa.wao.mapper.MemoryRevisionMapper;
import cn.wayuwa.wao.mapper.MemorySourceMapper;
import cn.wayuwa.wao.mapper.ProjectMapper;
import cn.wayuwa.wao.mapper.ProjectMemoryMapper;
import com.baomidou.mybatisplus.core.MybatisConfiguration;
import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.conditions.update.LambdaUpdateWrapper;
import com.baomidou.mybatisplus.core.metadata.TableInfoHelper;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.stream.IntStream;
import org.apache.ibatis.builder.MapperBuilderAssistant;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

class UnifiedMemoryServiceTest {

    private MemoryDocumentMapper documents;
    private MemoryRevisionMapper revisions;
    private MemorySourceMapper sources;
    private MemoryOutboxMapper outbox;
    private MemberMapper members;
    private ProjectMapper projects;
    private ProjectMemoryMapper projectMemories;
    private ProjectService projectService;
    private UnifiedMemoryService service;

    @BeforeAll
    static void initTableInfo() {
        MapperBuilderAssistant assistant = new MapperBuilderAssistant(new MybatisConfiguration(), "");
        TableInfoHelper.initTableInfo(assistant, MemoryDocumentEntity.class);
        TableInfoHelper.initTableInfo(assistant, MemoryRevisionEntity.class);
        TableInfoHelper.initTableInfo(assistant, MemorySourceEntity.class);
        TableInfoHelper.initTableInfo(assistant, MemoryOutboxEntity.class);
        TableInfoHelper.initTableInfo(assistant, MemberEntity.class);
        TableInfoHelper.initTableInfo(assistant, ProjectEntity.class);
    }

    @BeforeEach
    void setUp() {
        documents = mock(MemoryDocumentMapper.class);
        revisions = mock(MemoryRevisionMapper.class);
        sources = mock(MemorySourceMapper.class);
        outbox = mock(MemoryOutboxMapper.class);
        members = mock(MemberMapper.class);
        projects = mock(ProjectMapper.class);
        projectMemories = mock(ProjectMemoryMapper.class);
        projectService = mock(ProjectService.class);
        service = new UnifiedMemoryService(
                documents, revisions, sources, outbox, members, projects,
                projectMemories, projectService, new ObjectMapper().findAndRegisterModules());
    }

    @Test
    @SuppressWarnings("unchecked")
    void verifyPublishedPointersBatchesAndChunksOver500WithoutSelectById() {
        List<MemoryDocumentEntity> docs = new ArrayList<>();
        List<MemoryRevisionEntity> chunk1Revs = new ArrayList<>();
        List<MemoryRevisionEntity> chunk2Revs = new ArrayList<>();
        for (int i = 0; i < 505; i++) {
            MemoryDocumentEntity doc = new MemoryDocumentEntity();
            doc.setId("md-" + i);
            doc.setCurrentPublishedRevisionId(i == 504 ? "   " : "mr-" + i);
            docs.add(doc);
            if (i < 500) {
                MemoryRevisionEntity rev = new MemoryRevisionEntity();
                rev.setId("mr-" + i);
                rev.setMemoryId(i == 10 ? "md-wrong" : "md-" + i);
                chunk1Revs.add(rev);
            } else if (i < 503) {
                MemoryRevisionEntity rev = new MemoryRevisionEntity();
                rev.setId("mr-" + i);
                rev.setMemoryId("md-" + i);
                chunk2Revs.add(rev);
            }
            // i == 503 missing revision; i == 504 blank revisionId
        }
        when(documents.selectList(any())).thenReturn(docs);
        when(revisions.selectList(any())).thenReturn(chunk1Revs, chunk2Revs);

        int invalid = service.verifyPublishedPointers();

        assertThat(invalid).isEqualTo(3);
        verify(revisions, never()).selectById(any());
        verify(revisions, never()).selectBatchIds(any());

        ArgumentCaptor<LambdaQueryWrapper<MemoryDocumentEntity>> docCaptor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(documents).selectList(docCaptor.capture());
        assertThat(docCaptor.getValue().getSqlSelect()).isEqualTo("id,current_published_revision_id");

        ArgumentCaptor<LambdaQueryWrapper<MemoryRevisionEntity>> revCaptor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(revisions, times(2)).selectList(revCaptor.capture());
        for (LambdaQueryWrapper<MemoryRevisionEntity> wrapper : revCaptor.getAllValues()) {
            assertThat(wrapper.getSqlSelect()).isEqualTo("id,memory_id");
            assertThat(wrapper.getSqlSelect()).doesNotContain("content_md");
        }
    }

    @Test
    void verifyPublishedPointersReturnsZeroEarlyWhenNoPublishedDocs() {
        when(documents.selectList(any())).thenReturn(List.of());

        assertThat(service.verifyPublishedPointers()).isZero();
        verify(revisions, never()).selectList(any());
        verify(revisions, never()).selectById(any());
    }

    @Test
    @SuppressWarnings("unchecked")
    void listEliminatesRevisionAndSourceNPlusOneWithMinimalProjections() {
        LocalDateTime now = LocalDateTime.of(2026, 12, 31, 18, 0);
        MemoryDocumentEntity doc1 = doc("md-1", "personal", "wg", "decision", "active", "mr-1", now);
        MemoryDocumentEntity doc2 = doc("md-2", "personal", "wg", "decision", "draft", null, now.minusMinutes(1));
        when(documents.selectList(any())).thenReturn(List.of(doc1, doc2));

        MemoryRevisionEntity rev1 = rev("mr-1", "md-1", 1, "published", "架构规范", "正文一", now);
        MemoryRevisionEntity rev2Old = rev("mr-2a", "md-2", 1, "draft", "旧草稿", "旧正文", now.minusMinutes(2));
        MemoryRevisionEntity rev2New = rev("mr-2b", "md-2", 2, "draft", "新草稿", "新正文", now.minusMinutes(1));
        when(revisions.selectList(any())).thenReturn(List.of(rev1), List.of(rev2Old, rev2New));

        MemorySourceEntity src1 = source("mr-1", "url", null, "https://example.com/1", now);
        MemorySourceEntity src2 = source("mr-2b", "doc", "d-1", "/docs/d-1", now);
        when(sources.selectList(any())).thenReturn(List.of(src1, src2));

        List<MemoryDocumentDto> result = service.list("wg", "personal", "wg", null, null, null);

        assertThat(result).hasSize(2);
        assertThat(result.get(0).id()).isEqualTo("md-1");
        assertThat(result.get(0).revision().id()).isEqualTo("mr-1");
        assertThat(result.get(0).revision().sources()).hasSize(1);
        assertThat(result.get(1).id()).isEqualTo("md-2");
        assertThat(result.get(1).revision().id()).isEqualTo("mr-2b");
        assertThat(result.get(1).revision().versionNo()).isEqualTo(2);
        assertThat(result.get(1).revision().sources()).hasSize(1);

        verify(revisions, never()).selectById(any());
        verify(revisions, times(2)).selectList(any());
        verify(sources, times(1)).selectList(any());

        ArgumentCaptor<LambdaQueryWrapper<MemoryRevisionEntity>> revCaptor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(revisions, times(2)).selectList(revCaptor.capture());
        for (LambdaQueryWrapper<MemoryRevisionEntity> wrapper : revCaptor.getAllValues()) {
            assertThat(wrapper.getSqlSelect())
                    .doesNotContain("content_fingerprint")
                    .doesNotContain("evidence_links_json");
        }

        ArgumentCaptor<LambdaQueryWrapper<MemorySourceEntity>> srcCaptor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(sources).selectList(srcCaptor.capture());
        assertThat(srcCaptor.getValue().getSqlSelect())
                .isEqualTo("revision_id,source_type,source_id,source_url,excerpt_hash");
    }

    @Test
    void listReturnsEmptyEarlyWithoutQueryingRevisionsOrSources() {
        when(documents.selectList(any())).thenReturn(List.of());

        assertThat(service.list("wg", "personal", "wg", null, null, null)).isEmpty();
        verify(revisions, never()).selectList(any());
        verify(sources, never()).selectList(any());
    }

    @Test
    @SuppressWarnings("unchecked")
    void revisionsBatchesSourcesAndProjectsRevisionDtoColumns() {
        LocalDateTime now = LocalDateTime.of(2026, 12, 31, 18, 0);
        MemoryDocumentEntity doc = doc("md-1", "personal", "wg", "decision", "active", "mr-2", now);
        when(documents.selectById("md-1")).thenReturn(doc);
        MemoryRevisionEntity rev2 = rev("mr-2", "md-1", 2, "published", "v2", "body2", now);
        MemoryRevisionEntity rev1 = rev("mr-1", "md-1", 1, "superseded", "v1", "body1", now.minusHours(1));
        when(revisions.selectList(any())).thenReturn(List.of(rev2, rev1));
        when(sources.selectList(any())).thenReturn(List.of(
                source("mr-2", "url", null, "https://example.com/2", now),
                source("mr-1", "url", null, "https://example.com/1", now.minusHours(1))));

        List<MemoryRevisionDto> history = service.revisions("wg", "md-1");

        assertThat(history).hasSize(2);
        assertThat(history.get(0).sources()).hasSize(1);
        assertThat(history.get(1).sources()).hasSize(1);
        verify(sources, times(1)).selectList(any());

        ArgumentCaptor<LambdaQueryWrapper<MemoryRevisionEntity>> revCaptor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(revisions).selectList(revCaptor.capture());
        assertThat(revCaptor.getValue().getSqlSelect())
                .doesNotContain("content_fingerprint")
                .doesNotContain("evidence_links_json");
    }

    @Test
    void searchPublishedChunksOver500RevisionsAndBatchesSources() {
        LocalDateTime now = LocalDateTime.of(2026, 12, 31, 18, 0);
        List<MemoryDocumentEntity> candidates = new ArrayList<>();
        for (int i = 0; i < 505; i++) {
            candidates.add(doc("md-" + i, "personal", "wg", "decision", "active", "mr-" + i, now.minusSeconds(i)));
        }
        when(documents.selectList(any())).thenReturn(candidates);
        MemoryRevisionEntity match1 = rev("mr-0", "md-0", 1, "published", "性能基线", "统一投影瘦身", now);
        MemoryRevisionEntity match2 = rev("mr-501", "md-501", 1, "published", "分块策略", "性能基线 500 分块", now.minusMinutes(1));
        when(revisions.selectList(any())).thenReturn(List.of(match1), List.of(match2));
        when(sources.selectList(any())).thenReturn(List.of(
                source("mr-0", "url", null, "https://example.com/a", now)));

        List<MemoryDocumentDto> found = service.searchPublished("wg", "personal", "wg", "性能基线");

        assertThat(found).hasSize(2);
        assertThat(found.get(0).id()).isEqualTo("md-0");
        assertThat(found.get(0).revision().sources()).hasSize(1);
        assertThat(found.get(1).id()).isEqualTo("md-501");
        verify(revisions, never()).selectBatchIds(any());
        verify(revisions, times(2)).selectList(any());
        verify(sources, times(1)).selectList(any());
    }

    @Test
    @SuppressWarnings("unchecked")
    void projectMemoriesByRunsHandlesEmptyAndChunksOver500WithProjections() {
        assertThat(service.projectMemoriesByRuns(null)).isEmpty();
        assertThat(service.projectMemoriesByRuns(List.of())).isEmpty();
        assertThat(service.projectMemoriesByRuns(List.of(" ", ""))).isEmpty();
        verify(sources, never()).selectList(any());

        LocalDateTime now = LocalDateTime.of(2026, 12, 31, 18, 0);
        List<String> runIds = IntStream.range(0, 505).mapToObj(i -> "run-" + i).toList();
        MemorySourceEntity runSrc1 = new MemorySourceEntity();
        runSrc1.setSourceId("run-1");
        runSrc1.setRevisionId("mr-1");
        runSrc1.setCreatedAt(now);
        MemorySourceEntity runSrc2 = new MemorySourceEntity();
        runSrc2.setSourceId("run-502");
        runSrc2.setRevisionId("mr-2");
        runSrc2.setCreatedAt(now.plusSeconds(1));

        MemoryRevisionEntity rev1 = rev("mr-1", "md-1", 1, "draft", "项目候选一", "正文一", now);
        MemoryRevisionEntity rev2 = rev("mr-2", "md-2", 1, "published", "个人记忆应过滤", "正文二", now);
        MemoryDocumentEntity doc1 = doc("md-1", "project", "p-1", "pitfall", "draft", null, now);

        when(sources.selectList(any())).thenReturn(
                List.of(runSrc1),
                List.of(runSrc2),
                List.of(source("mr-1", "run", "run-1", null, now)));
        when(revisions.selectList(any())).thenReturn(List.of(rev1, rev2));
        when(documents.selectList(any())).thenReturn(List.of(doc1));

        Map<String, List<MemoryDocumentDto>> byRuns = service.projectMemoriesByRuns(runIds);

        assertThat(byRuns).containsOnlyKeys("run-1");
        assertThat(byRuns.get("run-1")).hasSize(1);
        assertThat(byRuns.get("run-1").get(0).id()).isEqualTo("md-1");
        assertThat(byRuns.get("run-1").get(0).revision().sources()).hasSize(1);

        verify(revisions, never()).selectBatchIds(any());
        verify(documents, never()).selectBatchIds(any());

        ArgumentCaptor<LambdaQueryWrapper<MemorySourceEntity>> srcCaptor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(sources, times(3)).selectList(srcCaptor.capture());
        assertThat(srcCaptor.getAllValues().get(0).getSqlSelect()).isEqualTo("source_id,revision_id,created_at");
        assertThat(srcCaptor.getAllValues().get(1).getSqlSelect()).isEqualTo("source_id,revision_id,created_at");
        assertThat(srcCaptor.getAllValues().get(2).getSqlSelect())
                .isEqualTo("revision_id,source_type,source_id,source_url,excerpt_hash");
    }

    @Test
    @SuppressWarnings("unchecked")
    void publishProjectCandidateAvoidsDuplicateSelectByIdAndUsesLightweightAuthQueries() {
        LocalDateTime now = LocalDateTime.of(2026, 12, 31, 18, 0);
        MemoryRevisionEntity draft = rev("mr-2", "md-1", 2, "draft", "新规范", "正文", now);
        draft.setBaseRevisionId("mr-1");
        draft.setContentFingerprint("fp");
        draft.setEvidenceLinksJson("[]");
        MemoryDocumentEntity doc = doc("md-1", "project", "p-1", "convention", "draft", "mr-1", now);

        MemberEntity admin = new MemberEntity();
        admin.setId("wg");
        admin.setRole("超级管理员");

        when(revisions.selectById("mr-2")).thenReturn(draft);
        when(documents.selectById("md-1")).thenReturn(doc);
        when(members.selectOne(any())).thenReturn(admin);
        when(documents.update(any(), any())).thenReturn(1);
        when(projectMemories.selectById("md-1")).thenReturn(null);
        when(sources.selectList(any())).thenReturn(List.of());

        MemoryDocumentDto published = service.publishProjectCandidate("wg", "p-1", "mr-2");

        assertThat(published.state()).isEqualTo("active");
        assertThat(published.currentPublishedRevisionId()).isEqualTo("mr-2");
        assertThat(published.revision().state()).isEqualTo("published");

        // No duplicate selectById on revision, document, or projectMemories; no selectById on old revision
        verify(revisions, times(1)).selectById("mr-2");
        verify(revisions, never()).selectById("mr-1");
        verify(revisions, times(1)).update(any(), any(LambdaUpdateWrapper.class));
        verify(documents, times(1)).selectById("md-1");
        verify(projectMemories, times(1)).selectById("md-1");
        verify(projectMemories, times(1)).insert(any(ProjectMemoryEntity.class));

        // Admin short-circuits project owner query; member query only selects id,role
        verify(members, never()).selectById(any());
        verify(projects, never()).selectById(any());
        verify(projects, never()).selectOne(any());
        ArgumentCaptor<LambdaQueryWrapper<MemberEntity>> memberCaptor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(members).selectOne(memberCaptor.capture());
        assertThat(memberCaptor.getValue().getSqlSelect()).isEqualTo("id,role");
    }

    @Test
    @SuppressWarnings("unchecked")
    void rejectProjectCandidateAvoidsDuplicateSelectByIdAndProjectsOwnerIdOnlyForNonAdmin() {
        LocalDateTime now = LocalDateTime.of(2026, 12, 31, 18, 0);
        MemoryRevisionEntity draft = rev("mr-2", "md-1", 2, "draft", "候选", "正文", now);
        MemoryDocumentEntity doc = doc("md-1", "project", "p-1", "convention", "draft", null, now);
        MemberEntity normal = new MemberEntity();
        normal.setId("m-owner");
        normal.setRole("成员");
        ProjectEntity project = new ProjectEntity();
        project.setId("p-1");
        project.setOwnerId("m-owner");

        when(revisions.selectById("mr-2")).thenReturn(draft);
        when(documents.selectById("md-1")).thenReturn(doc);
        when(members.selectOne(any())).thenReturn(normal);
        when(projects.selectOne(any())).thenReturn(project);
        when(sources.selectList(any())).thenReturn(List.of());

        MemoryDocumentDto rejected = service.rejectProjectCandidate("m-owner", "p-1", "mr-2");

        assertThat(rejected.state()).isEqualTo("rejected");
        assertThat(rejected.revision().state()).isEqualTo("rejected");
        verify(revisions, times(1)).selectById("mr-2");
        verify(documents, times(1)).selectById("md-1");
        verify(projects, never()).selectById(any());

        ArgumentCaptor<LambdaQueryWrapper<ProjectEntity>> projectCaptor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(projects).selectOne(projectCaptor.capture());
        assertThat(projectCaptor.getValue().getSqlSelect()).isEqualTo("id,owner_id");
    }

    @Test
    @SuppressWarnings("unchecked")
    void createProjectCandidateAndProcessOutboxAndPendingOutboxUseMinimalProjections() {
        when(projects.selectOne(any())).thenReturn(null);
        assertThatThrownBy(() -> service.createProjectCandidate(
                "p-missing", "convention", "标题", "正文", List.of(), null, null))
                .isInstanceOf(NotFoundException.class);
        verify(projects, never()).selectById(any());
        ArgumentCaptor<LambdaQueryWrapper<ProjectEntity>> projectCaptor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(projects).selectOne(projectCaptor.capture());
        assertThat(projectCaptor.getValue().getSqlSelect()).isEqualTo("id");

        MemoryOutboxEntity row = new MemoryOutboxEntity();
        row.setId("mo-1");
        row.setAggregateId("md-1");
        MemoryDocumentEntity docIdOnly = new MemoryDocumentEntity();
        docIdOnly.setId("md-1");
        when(documents.selectOne(any())).thenReturn(docIdOnly);
        service.processOutbox(row);
        assertThat(row.getProcessedAt()).isNotNull();
        assertThat(row.getLastError()).isNull();
        verify(documents, never()).selectById(any());
        ArgumentCaptor<LambdaQueryWrapper<MemoryDocumentEntity>> docCaptor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(documents).selectOne(docCaptor.capture());
        assertThat(docCaptor.getValue().getSqlSelect()).isEqualTo("id");

        when(outbox.selectList(any())).thenReturn(List.of());
        service.pendingOutbox();
        ArgumentCaptor<LambdaQueryWrapper<MemoryOutboxEntity>> outboxCaptor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(outbox).selectList(outboxCaptor.capture());
        assertThat(outboxCaptor.getValue().getSqlSelect())
                .isEqualTo("id,event_type,aggregate_id,revision_id,created_at,processed_at,attempt_count,last_error");
    }

    @Test
    @SuppressWarnings("unchecked")
    void reviseNextVersionProjectsVersionNoOnly() {
        LocalDateTime now = LocalDateTime.of(2026, 12, 31, 18, 0);
        MemoryDocumentEntity doc = doc("md-1", "personal", "wg", "decision", "active", "mr-1", now);
        when(documents.selectById("md-1")).thenReturn(doc);
        MemoryRevisionEntity latest = new MemoryRevisionEntity();
        latest.setVersionNo(3);
        when(revisions.selectList(any())).thenReturn(List.of(latest));
        when(documents.update(any(), any())).thenReturn(1);
        when(sources.selectList(any())).thenReturn(List.of());

        MemoryDocumentDto revised = service.revise("wg", "md-1",
                new SaveMemoryRequest("personal", "wg", "decision", "新标题", "新正文", "变更", List.of(), null, "mr-1"),
                "human");

        assertThat(revised.revision().versionNo()).isEqualTo(4);
        ArgumentCaptor<LambdaQueryWrapper<MemoryRevisionEntity>> revCaptor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(revisions).selectList(revCaptor.capture());
        assertThat(revCaptor.getValue().getSqlSelect()).isEqualTo("version_no");
    }

    private static MemoryDocumentEntity doc(String id, String scopeType, String scopeId,
            String category, String state, String currentPublishedRevisionId, LocalDateTime now) {
        MemoryDocumentEntity e = new MemoryDocumentEntity();
        e.setId(id);
        e.setScopeType(scopeType);
        e.setScopeId(scopeId);
        e.setCategory(category);
        e.setState(state);
        e.setCurrentPublishedRevisionId(currentPublishedRevisionId);
        e.setCreatedBy("wg");
        e.setCreatedAt(now);
        e.setUpdatedAt(now);
        return e;
    }

    private static MemoryRevisionEntity rev(String id, String memoryId, int versionNo,
            String state, String title, String contentMd, LocalDateTime now) {
        MemoryRevisionEntity e = new MemoryRevisionEntity();
        e.setId(id);
        e.setMemoryId(memoryId);
        e.setVersionNo(versionNo);
        e.setState(state);
        e.setTitle(title);
        e.setContentMd(contentMd);
        e.setAuthorType("human");
        e.setCreatedBy("wg");
        e.setCreatedAt(now);
        return e;
    }

    private static MemorySourceEntity source(String revisionId, String type,
            String sourceId, String url, LocalDateTime now) {
        MemorySourceEntity e = new MemorySourceEntity();
        e.setRevisionId(revisionId);
        e.setSourceType(type);
        e.setSourceId(sourceId);
        e.setSourceUrl(url);
        e.setCreatedAt(now);
        return e;
    }
}
