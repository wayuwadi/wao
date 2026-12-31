package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.util.List;
import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.domain.MemberEntity;
import cn.wayuwa.wao.domain.ProjectEntity;
import cn.wayuwa.wao.domain.ProjectSkillBindingEntity;
import cn.wayuwa.wao.domain.SkillEntity;
import cn.wayuwa.wao.domain.SkillVersionEntity;
import cn.wayuwa.wao.domain.WaoApplicationSkillBindingEntity;
import cn.wayuwa.wao.mapper.MemberMapper;
import cn.wayuwa.wao.dto.AiSkillAuditDto;
import cn.wayuwa.wao.mapper.ProjectMapper;
import cn.wayuwa.wao.mapper.ProjectSkillBindingMapper;
import cn.wayuwa.wao.mapper.SkillMapper;
import cn.wayuwa.wao.mapper.SkillVersionMapper;
import cn.wayuwa.wao.mapper.WaoApplicationSkillBindingMapper;
import com.baomidou.mybatisplus.core.MybatisConfiguration;
import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.metadata.TableInfoHelper;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.apache.ibatis.builder.MapperBuilderAssistant;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

class AiSkillCapabilityServiceTest {
    private final ProjectSkillBindingMapper bindings=mock(ProjectSkillBindingMapper.class);
    private final ProjectMapper projects=mock(ProjectMapper.class);
    private final WaoApplicationSkillBindingMapper applicationBindings=mock(WaoApplicationSkillBindingMapper.class);
    private final MemberMapper members=mock(MemberMapper.class);
    private final SkillMapper skills=mock(SkillMapper.class);
    private final SkillVersionMapper versions=mock(SkillVersionMapper.class);
    private final AiSkillCapabilityService service=new AiSkillCapabilityService(bindings,projects,applicationBindings,members,skills,versions,new ObjectMapper());

    @BeforeAll
    static void initTableInfo() {
        MapperBuilderAssistant assistant = new MapperBuilderAssistant(new MybatisConfiguration(), "");
        TableInfoHelper.initTableInfo(assistant, ProjectEntity.class);
        TableInfoHelper.initTableInfo(assistant, MemberEntity.class);
        TableInfoHelper.initTableInfo(assistant, ProjectSkillBindingEntity.class);
        TableInfoHelper.initTableInfo(assistant, WaoApplicationSkillBindingEntity.class);
    }

    @BeforeEach void projectExists(){ProjectEntity project=new ProjectEntity();project.setId("p1");when(projects.selectOne(any())).thenReturn(project);when(bindings.selectList(any())).thenReturn(List.of());when(applicationBindings.selectList(any())).thenReturn(List.of());}

    @Test void savesOnlyCurrentPublishedVersionAndSnapshotsIt() {
        SkillEntity skill=skill("skill-1","sv-1","PUBLISHED"); SkillVersionEntity version=version("sv-1","skill-1","PUBLISHED");
        when(skills.selectById("skill-1")).thenReturn(skill);when(versions.findMeta("sv-1")).thenReturn(version);

        var saved=service.saveProjectSkills("p1",List.of("sv-1"),"member-1");

        assertThat(saved).extracting("versionId").containsExactly("sv-1");
        verify(bindings).deleteByProject("p1");verify(bindings).insert(any(ProjectSkillBindingEntity.class));
        assertThat(service.manifest(new ObjectMapper().valueToTree(saved).toString())).extracting("sha256").containsExactly("abc");
    }

    @Test void rejectsTwoVersionsOfTheSameSkill() {
        SkillEntity skill=skill("skill-1","sv-2","PUBLISHED");
        ProjectSkillBindingEntity retained=new ProjectSkillBindingEntity();retained.setSkillVersionId("sv-1");
        when(bindings.selectList(any())).thenReturn(List.of(retained));
        when(skills.selectById("skill-1")).thenReturn(skill);
        when(versions.findMeta("sv-1")).thenReturn(version("sv-1","skill-1","PUBLISHED"));
        when(versions.findMeta("sv-2")).thenReturn(version("sv-2","skill-1","PUBLISHED"));

        assertThatThrownBy(()->service.saveProjectSkills("p1",List.of("sv-1","sv-2"),"member-1"))
                .isInstanceOf(BadRequestException.class).hasMessageContaining("只能绑定一个");
    }

    @Test void auditIsLimitedToTheImmutableManifest() throws Exception {
        var manifest=List.of(new cn.wayuwa.wao.dto.AiSkillCapabilityDto("skill-1","sv-1","代码审查","检查风险","1.0.0","abc",List.of("codex")));
        String json=new ObjectMapper().writeValueAsString(manifest);

        var result=service.normalizeAudit(json,List.of(
                new AiSkillAuditDto("fake","sv-fake","伪造","1.0.0","loaded","不应保存"),
                new AiSkillAuditDto("skill-1","sv-1","被篡改名称","9.9.9","loaded","已加载")));

        assertThat(result).hasSize(1);assertThat(result.get(0).displayName()).isEqualTo("代码审查");
        assertThat(result.get(0).version()).isEqualTo("1.0.0");
    }

    @Test void administratorSavesWaoDefaultsAsFixedPublishedVersions() {
        MemberEntity admin=new MemberEntity();admin.setId("admin");admin.setRole("管理员");when(members.selectOne(any())).thenReturn(admin);
        SkillEntity skill=skill("skill-1","sv-1","PUBLISHED");SkillVersionEntity version=version("sv-1","skill-1","PUBLISHED");
        when(skills.selectById("skill-1")).thenReturn(skill);when(versions.findMeta("sv-1")).thenReturn(version);

        var saved=service.saveWaoApplicationSkills(List.of("sv-1"),"admin");

        assertThat(saved).extracting("activationScope").containsExactly("WAO_APPLICATION");
        verify(applicationBindings).deleteByApplication("wao");verify(applicationBindings).insert(any(WaoApplicationSkillBindingEntity.class));
    }

    @Test void regularMemberCannotChangeWaoDefaults() {
        MemberEntity member=new MemberEntity();member.setId("member-1");member.setRole("成员");when(members.selectOne(any())).thenReturn(member);

        assertThatThrownBy(()->service.saveWaoApplicationSkills(List.of(),"member-1"))
                .isInstanceOf(UnauthorizedException.class).hasMessage("只有管理员可以设置 WAO 默认 Skill");
    }

    @Test void projectAndBindingQueriesUseMinimalColumnProjections() {
        service.projectSkills("p1");
        service.saveProjectSkills("p1", List.of(), "member-1");

        @SuppressWarnings("unchecked")
        ArgumentCaptor<LambdaQueryWrapper<ProjectEntity>> projectCaptor = ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(projects, org.mockito.Mockito.times(2)).selectOne(projectCaptor.capture());
        verify(projects, never()).selectById(any());
        for (LambdaQueryWrapper<ProjectEntity> wrapper : projectCaptor.getAllValues()) {
            assertThat(wrapper.getSqlSelect()).isEqualTo("id");
            assertThat(wrapper.getSqlSelect()).doesNotContain("detail_json");
        }

        @SuppressWarnings("unchecked")
        ArgumentCaptor<LambdaQueryWrapper<ProjectSkillBindingEntity>> bindingCaptor = ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(bindings, org.mockito.Mockito.times(2)).selectList(bindingCaptor.capture());
        assertThat(bindingCaptor.getAllValues().get(0).getSqlSelect()).isEqualTo("skill_id,skill_version_id");
        assertThat(bindingCaptor.getAllValues().get(1).getSqlSelect()).isEqualTo("skill_version_id");
    }

    @Test void waoDefaultQueriesAndAdminCheckUseMinimalColumnProjections() {
        MemberEntity admin = new MemberEntity();
        admin.setId("admin");
        admin.setRole("超级管理员");
        when(members.selectOne(any())).thenReturn(admin);

        service.waoApplicationSkills();
        service.saveWaoApplicationSkills(List.of(), "admin");

        @SuppressWarnings("unchecked")
        ArgumentCaptor<LambdaQueryWrapper<MemberEntity>> memberCaptor = ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(members).selectOne(memberCaptor.capture());
        verify(members, never()).selectById(any());
        assertThat(memberCaptor.getValue().getSqlSelect()).isEqualTo("id,role");

        @SuppressWarnings("unchecked")
        ArgumentCaptor<LambdaQueryWrapper<WaoApplicationSkillBindingEntity>> appBindingCaptor = ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(applicationBindings, org.mockito.Mockito.times(2)).selectList(appBindingCaptor.capture());
        assertThat(appBindingCaptor.getAllValues().get(0).getSqlSelect()).isEqualTo("skill_id,skill_version_id");
        assertThat(appBindingCaptor.getAllValues().get(1).getSqlSelect()).isEqualTo("skill_version_id");
    }

    @Test void missingProjectThrowsExactNotFoundMessage() {
        when(projects.selectOne(any())).thenReturn(null);
        assertThatThrownBy(() -> service.projectSkills("missing-p"))
                .isInstanceOf(NotFoundException.class)
                .hasMessage("项目不存在：missing-p");
    }

    @Test void projectVersionOverridesWaoDefaultForTheSameSkill() {
        WaoApplicationSkillBindingEntity application=new WaoApplicationSkillBindingEntity();application.setSkillId("skill-1");application.setSkillVersionId("sv-1");
        ProjectSkillBindingEntity project=new ProjectSkillBindingEntity();project.setSkillId("skill-1");project.setSkillVersionId("sv-2");
        when(applicationBindings.selectList(any())).thenReturn(List.of(application));when(bindings.selectList(any())).thenReturn(List.of(project));
        when(skills.selectById("skill-1")).thenReturn(skill("skill-1","sv-2","PUBLISHED"));
        when(versions.findMeta("sv-1")).thenReturn(version("sv-1","skill-1","PUBLISHED"));
        when(versions.findMeta("sv-2")).thenReturn(version("sv-2","skill-1","PUBLISHED"));

        var manifest=service.manifest(service.snapshot("p1"));

        assertThat(manifest).hasSize(1);assertThat(manifest.get(0).versionId()).isEqualTo("sv-2");
        assertThat(manifest.get(0).activationScope()).isEqualTo("PROJECT");
    }

    private static SkillEntity skill(String id,String published,String status){SkillEntity value=new SkillEntity();value.setId(id);value.setPublishedVersionId(published);value.setStatus(status);return value;}
    private static SkillVersionEntity version(String id,String skillId,String state){SkillVersionEntity value=new SkillVersionEntity();value.setId(id);value.setSkillId(skillId);value.setState(state);value.setDisplayName("代码审查");value.setSummary("检查风险");value.setVersion(id.equals("sv-1")?"1.0.0":"1.1.0");value.setSha256("abc");value.setCompatiblePlatformsJson("[\"codex\"]");return value;}
}
