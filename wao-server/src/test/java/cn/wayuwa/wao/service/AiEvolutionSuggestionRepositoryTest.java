package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import cn.wayuwa.wao.domain.AiEvolutionSuggestionEntity;
import cn.wayuwa.wao.dto.AiEvolutionSuggestionDto;
import cn.wayuwa.wao.mapper.AiEvolutionSuggestionMapper;
import com.baomidou.mybatisplus.core.MybatisConfiguration;
import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.metadata.TableInfoHelper;
import java.util.List;
import org.apache.ibatis.builder.MapperBuilderAssistant;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

class AiEvolutionSuggestionRepositoryTest {

    @BeforeAll
    static void initTableInfo() {
        TableInfoHelper.initTableInfo(
                new MapperBuilderAssistant(new MybatisConfiguration(), ""), AiEvolutionSuggestionEntity.class);
    }

    private final AiEvolutionSuggestionMapper mapper = mock(AiEvolutionSuggestionMapper.class);
    private final AiEvolutionSuggestionRepository repository = new AiEvolutionSuggestionRepository(mapper);

    @Test
    @SuppressWarnings("unchecked")
    void latestReturnsEmptyWithoutListingWhenNoBatchExists() {
        when(mapper.selectOne(any())).thenReturn(null);

        assertThat(repository.latest()).isEmpty();

        ArgumentCaptor<LambdaQueryWrapper<AiEvolutionSuggestionEntity>> captor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(mapper).selectOne(captor.capture());
        assertThat(captor.getValue().getSqlSelect()).isEqualTo("batch_id");
        verify(mapper, never()).selectList(any());
    }

    @Test
    @SuppressWarnings("unchecked")
    void latestProjectsBatchIdAndExactDtoColumns() {
        AiEvolutionSuggestionEntity newest = new AiEvolutionSuggestionEntity();
        newest.setBatchId("batch-20261231");
        AiEvolutionSuggestionEntity row = new AiEvolutionSuggestionEntity();
        row.setId("sug-1");
        row.setTitle("优化查库投影");
        row.setDescription("减少大字段回表");
        row.setIcon("bolt");
        row.setGoal("所有列表查库均使用最小投影");
        row.setSourceTitle("性能优化日志");
        row.setSourceUrl("/docs/perf");
        when(mapper.selectOne(any())).thenReturn(newest);
        when(mapper.selectList(any())).thenReturn(List.of(row));

        List<AiEvolutionSuggestionDto> result = repository.latest();

        assertThat(result).singleElement().satisfies(dto -> {
            assertThat(dto.id()).isEqualTo("sug-1");
            assertThat(dto.title()).isEqualTo("优化查库投影");
            assertThat(dto.description()).isEqualTo("减少大字段回表");
            assertThat(dto.icon()).isEqualTo("bolt");
            assertThat(dto.goal()).isEqualTo("所有列表查库均使用最小投影");
            assertThat(dto.sourceTitle()).isEqualTo("性能优化日志");
            assertThat(dto.sourceUrl()).isEqualTo("/docs/perf");
        });

        ArgumentCaptor<LambdaQueryWrapper<AiEvolutionSuggestionEntity>> oneCaptor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(mapper).selectOne(oneCaptor.capture());
        assertThat(oneCaptor.getValue().getSqlSelect()).isEqualTo("batch_id");

        ArgumentCaptor<LambdaQueryWrapper<AiEvolutionSuggestionEntity>> listCaptor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(mapper).selectList(listCaptor.capture());
        assertThat(listCaptor.getValue().getSqlSelect())
                .isEqualTo("id,title,description,icon,goal,source_title,source_url");
        assertThat(List.of(listCaptor.getValue().getSqlSelect().split(",")))
                .doesNotContain("batch_id", "ord", "created_at");
    }

    @Test
    @SuppressWarnings("unchecked")
    void findProjectsExactDtoColumnsAndEarlyReturnsOnBlankId() {
        assertThat(repository.find(null)).isNull();
        assertThat(repository.find("   ")).isNull();
        verifyNoInteractions(mapper);

        AiEvolutionSuggestionEntity row = new AiEvolutionSuggestionEntity();
        row.setId("sug-2");
        row.setTitle("单条建议");
        when(mapper.selectOne(any())).thenReturn(row);

        AiEvolutionSuggestionDto found = repository.find("sug-2");
        assertThat(found).isNotNull();
        assertThat(found.id()).isEqualTo("sug-2");
        assertThat(found.title()).isEqualTo("单条建议");
        verify(mapper, never()).selectById(any());
        ArgumentCaptor<LambdaQueryWrapper<AiEvolutionSuggestionEntity>> captor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(mapper).selectOne(captor.capture());
        assertThat(captor.getValue().getSqlSelect())
                .isEqualTo("id,title,description,icon,goal,source_title,source_url");
    }
}
