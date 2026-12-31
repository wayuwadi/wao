package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import cn.wayuwa.wao.domain.MemoryDocumentEntity;
import cn.wayuwa.wao.mapper.MemoryDocumentMapper;
import com.baomidou.mybatisplus.core.MybatisConfiguration;
import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.metadata.TableInfoHelper;
import java.util.ArrayList;
import java.util.List;
import java.util.stream.IntStream;
import org.apache.ibatis.builder.MapperBuilderAssistant;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.jdbc.core.JdbcTemplate;

class AgentMemoryServiceTest {

    @BeforeAll
    static void initTableInfo() {
        MapperBuilderAssistant assistant = new MapperBuilderAssistant(new MybatisConfiguration(), "");
        TableInfoHelper.initTableInfo(assistant, MemoryDocumentEntity.class);
    }

    private final JdbcTemplate db = mock(JdbcTemplate.class);
    private final MemoryDocumentMapper documents = mock(MemoryDocumentMapper.class);
    private final UnifiedMemoryService unified = mock(UnifiedMemoryService.class);
    private final AgentMemoryService service = new AgentMemoryService(db, documents, unified);

    @Test
    void lockReturnsEmptyWithoutQueryWhenIdsEmptyOrNull() {
        assertThat(service.lock("m1")).isEmpty();
        assertThat(service.lock("m1", (String[]) null)).isEmpty();
        assertThat(service.lock("m1", (String) null)).isEmpty();
        verifyNoInteractions(documents);
    }

    @Test
    @SuppressWarnings("unchecked")
    void lockProjectsMinimalColumnsAndChunksOver500Ids() {
        List<String> ids = new ArrayList<>(IntStream.range(0, 1001)
                .mapToObj(i -> String.format("am_%04d", i))
                .toList());
        ids.add("am_0000"); // duplicate should be deduplicated
        ids.add(null);      // null should be ignored

        when(documents.selectList(any())).thenAnswer(inv -> {
            LambdaQueryWrapper<MemoryDocumentEntity> wrapper = inv.getArgument(0);
            wrapper.getSqlSegment();
            int chunkSize = wrapper.getParamNameValuePairs().size() - 2; // minus scopeType & scopeId
            List<MemoryDocumentEntity> batch = new ArrayList<>(chunkSize);
            for (int i = 0; i < chunkSize; i++) {
                MemoryDocumentEntity entity = new MemoryDocumentEntity();
                entity.setId("doc_" + i);
                entity.setScopeId("m1");
                entity.setCategory("preference");
                entity.setCurrentPublishedRevisionId("rev_" + i);
                batch.add(entity);
            }
            return batch;
        });

        List<MemoryDocumentEntity> locked = service.lock("m1", ids.toArray(String[]::new));

        ArgumentCaptor<LambdaQueryWrapper<MemoryDocumentEntity>> captor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(documents, times(3)).selectList(captor.capture());
        assertThat(locked).hasSize(1001);

        List<LambdaQueryWrapper<MemoryDocumentEntity>> wrappers = captor.getAllValues();
        assertThat(wrappers).hasSize(3);
        assertThat(wrappers.get(0).getParamNameValuePairs().size() - 2).isEqualTo(AgentMemoryService.CHUNK_SIZE);
        assertThat(wrappers.get(1).getParamNameValuePairs().size() - 2).isEqualTo(AgentMemoryService.CHUNK_SIZE);
        assertThat(wrappers.get(2).getParamNameValuePairs().size() - 2).isEqualTo(1);

        for (LambdaQueryWrapper<MemoryDocumentEntity> wrapper : wrappers) {
            String sqlSelect = wrapper.getSqlSelect();
            assertThat(sqlSelect).isEqualTo("id,scope_id,category,current_published_revision_id");
            assertThat(List.of(sqlSelect.split(",")))
                    .doesNotContain("scope_type", "state", "created_by", "created_at", "updated_at", "archived_at");
            assertThat(wrapper.getSqlSegment()).contains("FOR UPDATE");
        }
    }
}
