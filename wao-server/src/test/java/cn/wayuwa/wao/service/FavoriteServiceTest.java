package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;

import cn.wayuwa.wao.domain.DocEntity;
import cn.wayuwa.wao.domain.MemberFavoriteEntity;
import cn.wayuwa.wao.domain.ProjectEntity;
import cn.wayuwa.wao.domain.TaskEntity;
import cn.wayuwa.wao.dto.FavoriteDto;
import cn.wayuwa.wao.mapper.DocMapper;
import cn.wayuwa.wao.mapper.MemberFavoriteMapper;
import cn.wayuwa.wao.mapper.ProjectMapper;
import cn.wayuwa.wao.mapper.TaskMapper;
import com.baomidou.mybatisplus.core.MybatisConfiguration;
import com.baomidou.mybatisplus.core.conditions.Wrapper;
import com.baomidou.mybatisplus.core.metadata.TableInfoHelper;
import org.apache.ibatis.builder.MapperBuilderAssistant;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

class FavoriteServiceTest {

    @BeforeAll
    static void initializeMapperMetadata() {
        var assistant = new MapperBuilderAssistant(new MybatisConfiguration(), "");
        TableInfoHelper.initTableInfo(assistant, MemberFavoriteEntity.class);
        TableInfoHelper.initTableInfo(assistant, ProjectEntity.class);
        TableInfoHelper.initTableInfo(assistant, TaskEntity.class);
        TableInfoHelper.initTableInfo(assistant, DocEntity.class);
    }

    private final MemberFavoriteMapper favorites = mock(MemberFavoriteMapper.class);
    private final ProjectMapper projects = mock(ProjectMapper.class);
    private final TaskMapper tasks = mock(TaskMapper.class);
    private final DocMapper docs = mock(DocMapper.class);
    private final FavoriteService service = new FavoriteService(favorites, projects, tasks, docs);

    private static MemberFavoriteEntity favorite(String id, String memberId, String type, String targetId) {
        MemberFavoriteEntity row = new MemberFavoriteEntity();
        row.setId(id);
        row.setMemberId(memberId);
        row.setTargetType(type);
        row.setTargetId(targetId);
        row.setCreatedAt(LocalDateTime.of(2026, 8, 28, 10, 0));
        return row;
    }

    @Test
    void savesAndResolvesWorkdayRhythmModuleFavorite() {
        when(favorites.selectCount(any())).thenReturn(0L);
        when(favorites.insert(any(MemberFavoriteEntity.class))).thenReturn(1);
        ArgumentCaptor<MemberFavoriteEntity> saved = ArgumentCaptor.forClass(MemberFavoriteEntity.class);

        service.add("wg", "module", "workday-rhythm");

        verify(favorites).insert(saved.capture());
        assertThat(saved.getValue().getMemberId()).isEqualTo("wg");
        assertThat(saved.getValue().getTargetType()).isEqualTo("module");
        assertThat(saved.getValue().getTargetId()).isEqualTo("workday-rhythm");

        MemberFavoriteEntity row = saved.getValue();
        row.setCreatedAt(LocalDateTime.of(2026, 8, 28, 10, 0));
        when(favorites.selectList(any())).thenReturn(List.of(row));
        assertThat(service.list("wg")).singleElement().satisfies(item -> {
            assertThat(item.type()).isEqualTo("module");
            assertThat(item.targetId()).isEqualTo("workday-rhythm");
            assertThat(item.label()).isEqualTo("今日节奏");
            assertThat(item.parentId()).isNull();
        });
        verifyNoInteractions(projects, tasks, docs);
    }

    @Test
    void listBatchesTargetQueriesWithoutSelectByIdAndCleansStaleFavorites() {
        List<MemberFavoriteEntity> rows = List.of(
                favorite("f1", "wg", "project", "p1"),
                favorite("f2", "wg", "project", "p_missing"),
                favorite("f3", "wg", "task", "t1"),
                favorite("f4", "wg", "task", "t_missing"),
                favorite("f5", "wg", "doc", "d1"),
                favorite("f6", "wg", "doc", "d_deleted"),
                favorite("f7", "wg", "doc", "d_missing"),
                favorite("f8", "wg", "module", "workday-rhythm")
        );
        when(favorites.selectList(any())).thenReturn(rows);

        ProjectEntity p1 = new ProjectEntity();
        p1.setId("p1");
        p1.setName("WAO 性能改造");
        when(projects.selectList(any())).thenReturn(List.of(p1));

        TaskEntity t1 = new TaskEntity();
        t1.setId("t1");
        t1.setTitle("消除 N+1");
        t1.setProjectId("p1");
        when(tasks.selectList(any())).thenReturn(List.of(t1));

        DocEntity d1 = new DocEntity();
        d1.setId("d1");
        d1.setTitle("   ");
        d1.setKbId("kb1");
        d1.setAuthorId("wg");

        DocEntity dDeleted = new DocEntity();
        dDeleted.setId("d_deleted");
        dDeleted.setTitle("已删文档");
        dDeleted.setKbId("kb1");
        dDeleted.setDeletedAt(LocalDateTime.of(2026, 8, 29, 9, 0));
        when(docs.selectList(any())).thenReturn(List.of(d1, dDeleted));

        List<FavoriteDto> result = service.list("wg");

        assertThat(result).containsExactly(
                new FavoriteDto("project", "p1", "WAO 性能改造", null),
                new FavoriteDto("task", "t1", "消除 N+1", "p1"),
                new FavoriteDto("doc", "d1", "未命名文档", "kb1"),
                new FavoriteDto("module", "workday-rhythm", "今日节奏", null)
        );
        verify(favorites).deleteById("f2");
        verify(favorites).deleteById("f4");
        verify(favorites).deleteById("f6");
        verify(favorites).deleteById("f7");
        @SuppressWarnings("unchecked")
        ArgumentCaptor<Wrapper<ProjectEntity>> projectQuery = ArgumentCaptor.forClass(Wrapper.class);
        verify(projects, times(1)).selectList(projectQuery.capture());
        assertThat(projectQuery.getValue().getSqlSelect())
                .contains("id", "name")
                .doesNotContain("detail_json");

        @SuppressWarnings("unchecked")
        ArgumentCaptor<Wrapper<TaskEntity>> taskQuery = ArgumentCaptor.forClass(Wrapper.class);
        verify(tasks, times(1)).selectList(taskQuery.capture());
        assertThat(taskQuery.getValue().getSqlSelect())
                .contains("id", "title", "project_id")
                .doesNotContain("detail_json");

        @SuppressWarnings("unchecked")
        ArgumentCaptor<Wrapper<DocEntity>> docQuery = ArgumentCaptor.forClass(Wrapper.class);
        verify(docs, times(1)).selectList(docQuery.capture());
        assertThat(docQuery.getValue().getSqlSelect())
                .contains("id", "title", "kb_id", "author_id", "deleted_at")
                .doesNotContain("content", "rich_doc");

        verify(projects, never()).selectById(any());
        verify(tasks, never()).selectById(any());
        verify(docs, never()).selectById(any());
    }

    @Test
    void listChunksTargetQueriesOverFiveHundredAndSkipsEmptyTypes() {
        List<MemberFavoriteEntity> rows = new ArrayList<>();
        for (int i = 0; i < 501; i++) {
            rows.add(favorite("f" + i, "wg", "project", "p" + i));
        }
        when(favorites.selectList(any())).thenReturn(rows);
        when(projects.selectList(any())).thenReturn(List.of());

        List<FavoriteDto> result = service.list("wg");

        assertThat(result).isEmpty();
        verify(projects, times(2)).selectList(any());
        verify(projects, never()).selectById(any());
        verifyNoInteractions(tasks, docs);
    }
}
