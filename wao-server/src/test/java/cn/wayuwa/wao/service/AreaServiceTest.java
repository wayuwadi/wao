package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import cn.wayuwa.wao.domain.AreaEntity;
import cn.wayuwa.wao.dto.AreaDto;
import cn.wayuwa.wao.mapper.AreaMapper;
import com.baomidou.mybatisplus.core.MybatisConfiguration;
import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.metadata.TableInfoHelper;
import java.util.List;
import org.apache.ibatis.builder.MapperBuilderAssistant;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

class AreaServiceTest {

    @BeforeAll
    static void initTableInfo() {
        MapperBuilderAssistant assistant = new MapperBuilderAssistant(new MybatisConfiguration(), "");
        TableInfoHelper.initTableInfo(assistant, AreaEntity.class);
    }

    private final AreaMapper areaMapper = mock(AreaMapper.class);
    private final AreaService service = new AreaService(areaMapper);

    @Test
    @SuppressWarnings("unchecked")
    void listUsesMinimalProjectionAndMapsAreaDtos() {
        AreaEntity work = new AreaEntity();
        work.setId("a1");
        work.setName("工作");
        work.setColor("#2563eb");
        AreaEntity life = new AreaEntity();
        life.setId("a2");
        life.setName("生活");
        life.setColor("#16a34a");
        when(areaMapper.selectList(any())).thenReturn(List.of(work, life));

        List<AreaDto> areas = service.list();

        assertThat(areas).containsExactly(
                new AreaDto("a1", "工作", "#2563eb"),
                new AreaDto("a2", "生活", "#16a34a"));

        ArgumentCaptor<LambdaQueryWrapper<AreaEntity>> captor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(areaMapper).selectList(captor.capture());
        assertThat(captor.getValue().getSqlSelect()).isEqualTo("id,name,color");
    }

    @Test
    void listEtagIsDeterministicAndSensitiveToChanges() {
        List<AreaDto> a = List.of(new AreaDto("a1", "工作", "#2563eb"));
        List<AreaDto> b = List.of(new AreaDto("a1", "工作", "#ef4444"));
        assertThat(service.listEtag(a)).isNotBlank().isEqualTo(service.listEtag(a));
        assertThat(service.listEtag(a)).isNotEqualTo(service.listEtag(b));
    }
}
