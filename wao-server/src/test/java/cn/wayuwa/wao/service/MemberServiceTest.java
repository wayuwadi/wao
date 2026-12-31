package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.domain.MemberEntity;
import cn.wayuwa.wao.domain.OrgEntity;
import cn.wayuwa.wao.dto.MemberDto;
import cn.wayuwa.wao.dto.OrgDto;
import cn.wayuwa.wao.mapper.MemberMapper;
import cn.wayuwa.wao.mapper.OrgMapper;
import com.baomidou.mybatisplus.core.MybatisConfiguration;
import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.metadata.TableInfoHelper;
import java.util.List;
import org.apache.ibatis.builder.MapperBuilderAssistant;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

class MemberServiceTest {

    @BeforeAll
    static void initTableInfo() {
        MapperBuilderAssistant assistant = new MapperBuilderAssistant(new MybatisConfiguration(), "");
        TableInfoHelper.initTableInfo(assistant, OrgEntity.class);
    }

    private final MemberMapper memberMapper = mock(MemberMapper.class);
    private final OrgMapper orgMapper = mock(OrgMapper.class);
    private final MemberService service = new MemberService(memberMapper, orgMapper);

    @Test
    @SuppressWarnings("unchecked")
    void orgUsesMinimalProjectionWithLimitOneAndComputesDirectorySize() {
        OrgEntity org = new OrgEntity();
        org.setId("org-1");
        org.setName("WAO Studio");
        when(orgMapper.selectOne(any())).thenReturn(org);
        MemberEntity m1 = new MemberEntity();
        m1.setId("u1");
        MemberEntity m2 = new MemberEntity();
        m2.setId("u2");
        when(memberMapper.directory()).thenReturn(List.of(m1, m2));

        OrgDto dto = service.org();

        assertThat(dto).isEqualTo(new OrgDto("org-1", "WAO Studio", 2));
        verify(orgMapper, never()).selectList(any());

        ArgumentCaptor<LambdaQueryWrapper<OrgEntity>> captor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(orgMapper).selectOne(captor.capture());
        LambdaQueryWrapper<OrgEntity> wrapper = captor.getValue();
        assertThat(wrapper.getSqlSelect()).isEqualTo("id,name");
        assertThat(List.of(wrapper.getSqlSelect().split(","))).doesNotContain("member_count");
        assertThat(wrapper.getSqlSegment()).contains("LIMIT 1");
    }

    @Test
    void orgThrowsNotFoundWhenMissing() {
        when(orgMapper.selectOne(any())).thenReturn(null);

        assertThatThrownBy(service::org)
                .isInstanceOf(NotFoundException.class)
                .hasMessageContaining("组织不存在");
    }

    @Test
    void listAndEtagsPreserveBehavior() {
        MemberEntity m = new MemberEntity();
        m.setId("u1");
        m.setName("Alice");
        m.setInitial("A");
        m.setColor("#3b82f6");
        m.setRole("owner");
        when(memberMapper.directory()).thenReturn(List.of(m));

        List<MemberDto> list = service.list();
        assertThat(list).containsExactly(new MemberDto("u1", "Alice", "A", "#3b82f6", "owner"));
        assertThat(service.listEtag(list)).isNotBlank().isEqualTo(service.listEtag(list));
        assertThat(service.orgEtag(new OrgDto("org-1", "WAO", 1))).isNotBlank();
    }
}
