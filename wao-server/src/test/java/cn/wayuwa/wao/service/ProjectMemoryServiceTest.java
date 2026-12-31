package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.domain.AiRunMemoryReadEntity;
import cn.wayuwa.wao.domain.AiRunMemoryWriteEntity;
import cn.wayuwa.wao.domain.AiTaskRunEntity;
import cn.wayuwa.wao.domain.ProjectMemoryEntity;
import cn.wayuwa.wao.domain.TaskEntity;
import cn.wayuwa.wao.dto.ProjectMemoryCandidate;
import cn.wayuwa.wao.dto.ProjectMemoryContextDto;
import cn.wayuwa.wao.dto.ProjectMemoryDto;
import cn.wayuwa.wao.dto.ProjectMemoryReferenceDto;
import cn.wayuwa.wao.dto.SaveProjectMemoryRequest;
import cn.wayuwa.wao.mapper.AiRunMemoryReadMapper;
import cn.wayuwa.wao.mapper.AiRunMemoryWriteMapper;
import cn.wayuwa.wao.mapper.ProjectMemoryMapper;
import com.baomidou.mybatisplus.core.MybatisConfiguration;
import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.metadata.TableInfoHelper;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.stream.IntStream;
import org.apache.ibatis.builder.MapperBuilderAssistant;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

class ProjectMemoryServiceTest {
    @BeforeAll
    static void initTableInfo() {
        MapperBuilderAssistant assistant = new MapperBuilderAssistant(new MybatisConfiguration(), "");
        TableInfoHelper.initTableInfo(assistant, ProjectMemoryEntity.class);
        TableInfoHelper.initTableInfo(assistant, AiRunMemoryReadEntity.class);
        TableInfoHelper.initTableInfo(assistant, AiRunMemoryWriteEntity.class);
    }
    private final ProjectMemoryMapper memories = mock(ProjectMemoryMapper.class);
    private final AiRunMemoryReadMapper reads = mock(AiRunMemoryReadMapper.class);
    private final AiRunMemoryWriteMapper writes = mock(AiRunMemoryWriteMapper.class);
    private final ProjectService projects = mock(ProjectService.class);
    private final ProjectMemoryService service = new ProjectMemoryService(
            memories, reads, writes, projects, new ObjectMapper());

    @Test
    void projectAccessIsCheckedBeforeListingAnotherProjectsMemory() {
        when(projects.get("p-private", "wd")).thenThrow(new NotFoundException("项目不存在：p-private"));

        assertThatThrownBy(() -> service.list("p-private", "wd", null, null))
                .isInstanceOf(NotFoundException.class);

        verify(projects).get("p-private", "wd");
        verify(memories, never()).selectList(any());
    }

    @Test
    void recallRanksRelevantItemsAndKeepsCountAndLengthBounded() {
        List<ProjectMemoryEntity> candidates = new ArrayList<>();
        candidates.add(memory("pm-best", "pitfall", "Flyway migration 编号冲突",
                "新增 migration 前先核对 origin/main，运行 FlywayMigrationsTest。", LocalDateTime.now()));
        candidates.add(memory("pm-unrelated", "context", "前端配色", "卡片使用蓝色。", LocalDateTime.now()));
        for (int index = 0; index < 7; index++) {
            candidates.add(memory("pm" + index, "verification", "migration 验收 " + index,
                    "migration 测试证据".repeat(700), LocalDateTime.now().minusMinutes(index + 1)));
        }
        when(memories.selectList(any())).thenReturn(candidates);
        AiTaskRunEntity run = run();
        TaskEntity task = new TaskEntity();
        task.setTitle("新增 Flyway migration 并完成验收");
        task.setDescription("注意 migration 编号冲突");

        var result = service.recall(run, task);

        assertThat(result).hasSizeLessThanOrEqualTo(5);
        assertThat(result).extracting(item -> item.id()).doesNotContain("pm-unrelated");
        assertThat(result.stream().mapToInt(item -> item.title().length() + item.content().length()).sum())
                .isLessThanOrEqualTo(10_000);
        assertThat(result.get(0).id()).isEqualTo("pm-best");
        verify(reads, org.mockito.Mockito.times(result.size())).insert(any(AiRunMemoryReadEntity.class));
    }

    @Test
    void recallUsesTheSelectedSubtaskTitleAndDescription() {
        ProjectMemoryEntity memory = memory("pm-sub", "convention", "窄屏弹窗约定",
                "移动端弹窗首次渲染必须就位。", LocalDateTime.now());
        when(memories.selectList(any())).thenReturn(List.of(memory));
        AiTaskRunEntity run = run();
        run.setSubId("s-mobile");
        TaskEntity task = new TaskEntity();
        task.setTitle("优化页面");
        task.setDescription("处理现有体验问题");
        task.setDetailJson("""
                {"steps":[],"subs":[
                  {"id":"s-mobile","text":"修复窄屏弹窗","done":false,"desc":"移动端首次渲染跳动","images":[]},
                  {"id":"s-other","text":"更新桌面配色","done":false,"desc":"桌面端","images":[]}
                ]}
                """);

        var result = service.recall(run, task);

        assertThat(result).extracting(item -> item.id()).containsExactly("pm-sub");
    }

    @Test
    void projectFingerprintDeduplicatesWhitespaceEquivalentContent() {
        when(memories.selectCount(any())).thenReturn(1L);

        assertThatThrownBy(() -> service.create("p1", "wg",
                new SaveProjectMemoryRequest("decision", "选择 MySQL", "继续 使用  MySQL", List.of())))
                .isInstanceOf(BadRequestException.class)
                .hasMessageContaining("相同内容");

        verify(memories, never()).insert(any(ProjectMemoryEntity.class));
    }

    @Test
    void sensitiveCredentialsAreRejected() {
        assertThatThrownBy(() -> service.create("p1", "wg",
                new SaveProjectMemoryRequest("operation", "部署凭据",
                        "api_key=sk-123456789012345678901234567890", List.of())))
                .isInstanceOf(BadRequestException.class)
                .hasMessageContaining("凭据");

        verify(memories, never()).insert(any(ProjectMemoryEntity.class));
    }

    @Test
    void protocolRelativeEvidenceLinkIsRejected() {
        assertThatThrownBy(() -> service.create("p1", "wg",
                new SaveProjectMemoryRequest("context", "不安全链接", "正文内容",
                        List.of("//attacker.example/evidence"))))
                .isInstanceOf(BadRequestException.class)
                .hasMessageContaining("证据链接");
    }

    @Test
    void candidatePersistenceDropsDuplicatesSensitiveAndExcessItems() {
        when(memories.selectCount(any())).thenReturn(0L);
        List<ProjectMemoryCandidate> candidates = new ArrayList<>();
        List<String> evidence = List.of("https://github.com/acme/wao/actions/runs/1");
        candidates.add(new ProjectMemoryCandidate("verification", "真实验收", "线上健康检查通过", evidence));
        candidates.add(new ProjectMemoryCandidate("verification", "真实验收", "线上健康检查通过", evidence));
        candidates.add(new ProjectMemoryCandidate("operation", "凭据", "password=super-secret-value", evidence));
        for (int index = 0; index < 6; index++) {
            candidates.add(new ProjectMemoryCandidate("context", "背景 " + index, "内容 " + index, evidence));
        }

        var result = service.persistCandidates(run(), candidates);

        assertThat(result).hasSize(3);
        verify(memories, org.mockito.Mockito.times(3)).insert(any(ProjectMemoryEntity.class));
        verify(writes, org.mockito.Mockito.times(3)).insert(any(AiRunMemoryWriteEntity.class));
    }

    @Test
    void fixedCategoriesAreEnforced() {
        assertThatThrownBy(() -> service.create("p1", "wg",
                new SaveProjectMemoryRequest("personal", "生活记忆", "不应进入项目域", List.of())))
                .isInstanceOf(BadRequestException.class)
                .hasMessageContaining("分类");
    }

    @Test
    @SuppressWarnings("unchecked")
    void listProjectsMinimalColumnsExcludingFingerprint() {
        LocalDateTime now = LocalDateTime.of(2026, 12, 31, 10, 0);
        ProjectMemoryEntity item = memory("pm-1", "decision", "MySQL 选型", "坚持使用 MySQL 9", now);
        item.setSourceTaskId("t-1");
        item.setSourceRunId("r-1");
        item.setCreatedBy("wg");
        item.setCreatedAt(now.minusHours(1));
        item.setEvidenceLinksJson("[\"https://example.com/1\"]");
        when(memories.selectList(any())).thenReturn(List.of(item));

        List<ProjectMemoryDto> result = service.list("p1", "wg", "mysql", "decision");

        assertThat(result).hasSize(1);
        assertThat(result.get(0).id()).isEqualTo("pm-1");
        assertThat(result.get(0).evidenceLinks()).containsExactly("https://example.com/1");
        assertThat(result.get(0).createdBy()).isEqualTo("wg");

        ArgumentCaptor<LambdaQueryWrapper<ProjectMemoryEntity>> captor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(memories).selectList(captor.capture());
        String sqlSelect = captor.getValue().getSqlSelect();
        assertThat(sqlSelect).contains("id", "project_id", "category", "title", "content",
                "source_task_id", "source_run_id", "evidence_links_json", "created_by", "created_at", "updated_at");
        assertThat(sqlSelect).doesNotContain("content_fingerprint");
    }

    @Test
    @SuppressWarnings("unchecked")
    void recallExistingReadsProjectsMinimalColumnsAndChunksOver500WithoutSelectBatchIds() {
        List<AiRunMemoryReadEntity> existingReads = IntStream.range(0, 505)
                .mapToObj(i -> {
                    AiRunMemoryReadEntity r = new AiRunMemoryReadEntity();
                    r.setRunId("ar1");
                    r.setMemoryId("pm-" + i);
                    r.setRankOrder(i + 1);
                    return r;
                })
                .toList();
        when(reads.selectList(any())).thenReturn(existingReads);
        when(memories.selectList(any())).thenReturn(
                List.of(memory("pm-0", "decision", "标题0", "正文0", LocalDateTime.now()),
                        memory("pm-1", "pitfall", "标题1", "正文1", LocalDateTime.now())),
                List.of(memory("pm-504", "context", "标题504", "正文504", LocalDateTime.now())));

        List<ProjectMemoryContextDto> result = service.recall(run(), new TaskEntity());

        assertThat(result).extracting(ProjectMemoryContextDto::id).containsExactly("pm-0", "pm-1", "pm-504");
        verify(memories, never()).selectBatchIds(any());

        ArgumentCaptor<LambdaQueryWrapper<AiRunMemoryReadEntity>> readCaptor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(reads).selectList(readCaptor.capture());
        assertThat(readCaptor.getValue().getSqlSelect()).isEqualTo("memory_id");

        ArgumentCaptor<LambdaQueryWrapper<ProjectMemoryEntity>> memCaptor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(memories, times(2)).selectList(memCaptor.capture());
        for (LambdaQueryWrapper<ProjectMemoryEntity> wrapper : memCaptor.getAllValues()) {
            String sqlSelect = wrapper.getSqlSelect();
            assertThat(sqlSelect).contains("id", "category", "title", "content",
                    "source_task_id", "source_run_id", "evidence_links_json");
            assertThat(sqlSelect).doesNotContain("project_id", "content_fingerprint",
                    "created_by", "created_at", "updated_at");
        }
    }

    @Test
    @SuppressWarnings("unchecked")
    void recallCandidatesProjectsMinimalColumns() {
        ProjectMemoryEntity candidate = memory("pm-cand", "convention", "Flyway 约定", "新增唯一版本", LocalDateTime.now());
        when(reads.selectList(any())).thenReturn(List.of());
        when(memories.selectList(any())).thenReturn(List.of(candidate));
        TaskEntity task = new TaskEntity();
        task.setTitle("Flyway 迁移规范");

        List<ProjectMemoryContextDto> result = service.recall(run(), task);

        assertThat(result).extracting(ProjectMemoryContextDto::id).containsExactly("pm-cand");
        ArgumentCaptor<LambdaQueryWrapper<ProjectMemoryEntity>> captor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(memories).selectList(captor.capture());
        String sqlSelect = captor.getValue().getSqlSelect();
        assertThat(sqlSelect).contains("id", "category", "title", "content",
                "source_task_id", "source_run_id", "evidence_links_json", "updated_at");
        assertThat(sqlSelect).doesNotContain("project_id", "content_fingerprint", "created_by", "created_at");
    }

    @Test
    void readAndWriteReferencesEarlyReturnOnEmptyOrBlankRunIds() {
        assertThat(service.readReferences(null)).isEmpty();
        assertThat(service.readReferences(List.of())).isEmpty();
        assertThat(service.readReferences(List.of("", "   "))).isEmpty();
        assertThat(service.writeReferences(null)).isEmpty();
        assertThat(service.writeReferences(List.of())).isEmpty();
        assertThat(service.writeReferences(List.of(" "))).isEmpty();
        verifyNoInteractions(reads, writes, memories);
    }

    @Test
    @SuppressWarnings("unchecked")
    void readReferencesChunksOver500RunIdsAndMemoryIdsWithMinimalProjection() {
        List<String> runIds = IntStream.range(0, 505).mapToObj(i -> "run-" + i).toList();
        List<AiRunMemoryReadEntity> batch1 = IntStream.range(0, 500)
                .mapToObj(i -> {
                    AiRunMemoryReadEntity e = new AiRunMemoryReadEntity();
                    e.setRunId("run-" + i);
                    e.setMemoryId("pm-" + i);
                    e.setRankOrder(1);
                    return e;
                })
                .toList();
        List<AiRunMemoryReadEntity> batch2 = IntStream.range(500, 505)
                .mapToObj(i -> {
                    AiRunMemoryReadEntity e = new AiRunMemoryReadEntity();
                    e.setRunId("run-" + i);
                    e.setMemoryId("pm-" + i);
                    e.setRankOrder(1);
                    return e;
                })
                .toList();
        when(reads.selectList(any())).thenReturn(batch1, batch2);
        when(memories.selectList(any())).thenReturn(
                List.of(memory("pm-0", "decision", "标题0", "正文0", LocalDateTime.now())),
                List.of(memory("pm-504", "pitfall", "标题504", "正文504", LocalDateTime.now())));

        Map<String, List<ProjectMemoryReferenceDto>> result = service.readReferences(runIds);

        assertThat(result).containsKeys("run-0", "run-504");
        assertThat(result.get("run-0")).extracting(ProjectMemoryReferenceDto::id).containsExactly("pm-0");
        assertThat(result.get("run-504")).extracting(ProjectMemoryReferenceDto::id).containsExactly("pm-504");
        verify(memories, never()).selectBatchIds(any());

        ArgumentCaptor<LambdaQueryWrapper<AiRunMemoryReadEntity>> readCaptor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(reads, times(2)).selectList(readCaptor.capture());
        for (LambdaQueryWrapper<AiRunMemoryReadEntity> wrapper : readCaptor.getAllValues()) {
            assertThat(wrapper.getSqlSelect()).isEqualTo("run_id,memory_id,rank_order");
        }

        ArgumentCaptor<LambdaQueryWrapper<ProjectMemoryEntity>> memCaptor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(memories, times(2)).selectList(memCaptor.capture());
        for (LambdaQueryWrapper<ProjectMemoryEntity> wrapper : memCaptor.getAllValues()) {
            String sqlSelect = wrapper.getSqlSelect();
            assertThat(sqlSelect).contains("id", "project_id", "category", "title", "content",
                    "source_task_id", "source_run_id", "evidence_links_json");
            assertThat(sqlSelect).doesNotContain("content_fingerprint", "created_by", "created_at", "updated_at");
        }
    }

    @Test
    @SuppressWarnings("unchecked")
    void writeReferencesChunksOver500RunIdsWithMinimalProjection() {
        List<String> runIds = IntStream.range(0, 502).mapToObj(i -> "run-" + i).toList();
        AiRunMemoryWriteEntity w1 = new AiRunMemoryWriteEntity();
        w1.setRunId("run-0");
        w1.setMemoryId("pm-w1");
        w1.setRankOrder(1);
        AiRunMemoryWriteEntity w2 = new AiRunMemoryWriteEntity();
        w2.setRunId("run-501");
        w2.setMemoryId("pm-w2");
        w2.setRankOrder(1);
        when(writes.selectList(any())).thenReturn(List.of(w1), List.of(w2));
        when(memories.selectList(any())).thenReturn(List.of(
                memory("pm-w1", "verification", "写1", "正文1", LocalDateTime.now()),
                memory("pm-w2", "verification", "写2", "正文2", LocalDateTime.now())));

        Map<String, List<ProjectMemoryReferenceDto>> result = service.writeReferences(runIds);

        assertThat(result).containsKeys("run-0", "run-501");
        assertThat(result.get("run-0")).extracting(ProjectMemoryReferenceDto::id).containsExactly("pm-w1");
        assertThat(result.get("run-501")).extracting(ProjectMemoryReferenceDto::id).containsExactly("pm-w2");
        verify(memories, never()).selectBatchIds(any());

        ArgumentCaptor<LambdaQueryWrapper<AiRunMemoryWriteEntity>> writeCaptor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(writes, times(2)).selectList(writeCaptor.capture());
        for (LambdaQueryWrapper<AiRunMemoryWriteEntity> wrapper : writeCaptor.getAllValues()) {
            assertThat(wrapper.getSqlSelect()).isEqualTo("run_id,memory_id,rank_order");
        }
    }

    private static AiTaskRunEntity run() {
        AiTaskRunEntity run = new AiTaskRunEntity();
        run.setId("ar1");
        run.setTaskId("t1");
        run.setProjectId("p1");
        return run;
    }

    private static ProjectMemoryEntity memory(String id, String category, String title, String content,
            LocalDateTime updatedAt) {
        ProjectMemoryEntity memory = new ProjectMemoryEntity();
        memory.setId(id);
        memory.setProjectId("p1");
        memory.setCategory(category);
        memory.setTitle(title);
        memory.setContent(content);
        memory.setEvidenceLinksJson("[]");
        memory.setUpdatedAt(updatedAt);
        return memory;
    }
}
