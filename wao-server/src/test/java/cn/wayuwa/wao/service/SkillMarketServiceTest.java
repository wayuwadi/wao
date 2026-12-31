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
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.domain.MemberEntity;
import cn.wayuwa.wao.domain.SkillEntity;
import cn.wayuwa.wao.domain.SkillPublisherEntity;
import cn.wayuwa.wao.mapper.MemberMapper;
import cn.wayuwa.wao.mapper.SkillFavoriteMapper;
import cn.wayuwa.wao.mapper.SkillMapper;
import cn.wayuwa.wao.mapper.SkillPublisherMapper;
import cn.wayuwa.wao.mapper.SkillVersionMapper;
import com.baomidou.mybatisplus.core.MybatisConfiguration;
import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.metadata.TableInfoHelper;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.List;
import org.apache.ibatis.builder.MapperBuilderAssistant;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

class SkillMarketServiceTest {
    private final SkillPublisherMapper publishers = mock(SkillPublisherMapper.class);
    private final SkillMapper skills = mock(SkillMapper.class);
    private final SkillVersionMapper versions = mock(SkillVersionMapper.class);
    private final SkillFavoriteMapper favorites = mock(SkillFavoriteMapper.class);
    private final MemberMapper members = mock(MemberMapper.class);
    private final SkillPackageInspector inspector = mock(SkillPackageInspector.class);
    private final SkillRateLimiter limiter = mock(SkillRateLimiter.class);
    private final SkillMarketService service = new SkillMarketService(
            publishers, skills, versions, favorites, members, inspector, limiter, new ObjectMapper());

    @BeforeAll
    static void initTableInfo() {
        MapperBuilderAssistant assistant = new MapperBuilderAssistant(new MybatisConfiguration(), "");
        TableInfoHelper.initTableInfo(assistant, MemberEntity.class);
        TableInfoHelper.initTableInfo(assistant, SkillEntity.class);
    }

    @Test
    void requireAdminQueriesMemberOnceWithMinimalIdRoleProjection() {
        MemberEntity admin = new MemberEntity();
        admin.setId("admin-1");
        admin.setRole("管理员");
        when(members.selectOne(any())).thenReturn(admin);
        when(versions.reviewQueue()).thenReturn(List.of());

        assertThat(service.reviews("admin-1")).isEmpty();

        @SuppressWarnings("unchecked")
        ArgumentCaptor<LambdaQueryWrapper<MemberEntity>> captor = ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(members, times(1)).selectOne(captor.capture());
        verify(members, never()).selectById(any());
        assertThat(captor.getValue().getSqlSelect()).isEqualTo("id,role");
    }

    @Test
    void requireAdminAllowsSuperAdminWithSingleQuery() {
        MemberEntity superAdmin = new MemberEntity();
        superAdmin.setId("super-1");
        superAdmin.setRole("超级管理员");
        when(members.selectOne(any())).thenReturn(superAdmin);
        when(versions.reviewQueue()).thenReturn(List.of());

        assertThat(service.reviews("super-1")).isEmpty();
        verify(members, times(1)).selectOne(any());
        verify(members, never()).selectById(any());
    }

    @Test
    void requireAdminThrowsExactLoginMessageWhenMemberNullOrMissing() {
        assertThatThrownBy(() -> service.reviews(null))
                .isInstanceOf(UnauthorizedException.class)
                .hasMessage("请先登录 WAO");
        verify(members, never()).selectOne(any());

        when(members.selectOne(any())).thenReturn(null);
        assertThatThrownBy(() -> service.reviews("ghost"))
                .isInstanceOf(UnauthorizedException.class)
                .hasMessage("请先登录 WAO");
        verify(members, times(1)).selectOne(any());
        verify(members, never()).selectById(any());
    }

    @Test
    void requireAdminThrowsExactAdminMessageForRegularMemberWithSingleQuery() {
        MemberEntity regular = new MemberEntity();
        regular.setId("member-1");
        regular.setRole("成员");
        when(members.selectOne(any())).thenReturn(regular);

        assertThatThrownBy(() -> service.reviews("member-1"))
                .isInstanceOf(UnauthorizedException.class)
                .hasMessage("只有管理员可以审核 Skill");

        verify(members, times(1)).selectOne(any());
        verify(members, never()).selectById(any());
    }

    @Test
    void requiredMemberAndFavoriteUseMinimalProjections() {
        MemberEntity member = new MemberEntity();
        member.setId("m1");
        when(members.selectOne(any())).thenReturn(member);
        SkillPublisherEntity publisher = new SkillPublisherEntity();
        publisher.setHandle("wao-dev");
        publisher.setDisplayName("WAO Dev");
        when(publishers.findByMember("m1")).thenReturn(publisher);

        var profile = service.myPublisher("m1");
        assertThat(profile.handle()).isEqualTo("wao-dev");
        assertThat(profile.displayName()).isEqualTo("WAO Dev");

        @SuppressWarnings("unchecked")
        ArgumentCaptor<LambdaQueryWrapper<MemberEntity>> memberCaptor = ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(members, times(1)).selectOne(memberCaptor.capture());
        verify(members, never()).selectById(any());
        assertThat(memberCaptor.getValue().getSqlSelect()).isEqualTo("id");

        SkillEntity skill = new SkillEntity();
        skill.setId("skill-1");
        skill.setStatus("PUBLISHED");
        when(skills.selectOne(any())).thenReturn(skill);
        when(favorites.add("skill-1", "m1")).thenReturn(1);

        service.favorite("m1", "skill-1", true);

        @SuppressWarnings("unchecked")
        ArgumentCaptor<LambdaQueryWrapper<SkillEntity>> skillCaptor = ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(skills, times(1)).selectOne(skillCaptor.capture());
        verify(skills, never()).selectById(any());
        assertThat(skillCaptor.getValue().getSqlSelect()).isEqualTo("id,status");
        verify(skills).changeFavorites("skill-1", 1);
    }

    @Test
    void favoriteRejectsUnpublishedSkill() {
        MemberEntity member = new MemberEntity();
        member.setId("m1");
        when(members.selectOne(any())).thenReturn(member);
        SkillEntity draft = new SkillEntity();
        draft.setId("skill-draft");
        draft.setStatus("DRAFT");
        when(skills.selectOne(any())).thenReturn(draft);

        assertThatThrownBy(() -> service.favorite("m1", "skill-draft", true))
                .isInstanceOf(NotFoundException.class)
                .hasMessage("Skill 不存在或已下架");
    }
}
