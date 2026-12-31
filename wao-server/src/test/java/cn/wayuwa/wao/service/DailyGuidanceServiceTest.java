package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.contains;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.when;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import java.util.stream.IntStream;

import cn.wayuwa.wao.domain.ProjectEntity;
import cn.wayuwa.wao.domain.MemberEntity;
import cn.wayuwa.wao.domain.TaskEntity;
import cn.wayuwa.wao.dto.AssistantStatusDto;
import cn.wayuwa.wao.mapper.MemberMapper;
import cn.wayuwa.wao.mapper.MemberPreferenceMapper;
import cn.wayuwa.wao.mapper.ProjectMapper;
import cn.wayuwa.wao.mapper.TaskMapper;
import com.baomidou.mybatisplus.core.MybatisConfiguration;
import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.metadata.TableInfoHelper;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import org.apache.ibatis.builder.MapperBuilderAssistant;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

class DailyGuidanceServiceTest {

    @BeforeAll
    static void initTableInfo() {
        MapperBuilderAssistant assistant = new MapperBuilderAssistant(new MybatisConfiguration(), "");
        TableInfoHelper.initTableInfo(assistant, MemberEntity.class);
        TableInfoHelper.initTableInfo(assistant, TaskEntity.class);
        TableInfoHelper.initTableInfo(assistant, ProjectEntity.class);
    }

    private final MemberPreferenceMapper preferenceMapper = mock(MemberPreferenceMapper.class);
    private final MemberMapper memberMapper = mock(MemberMapper.class);
    private final TaskMapper taskMapper = mock(TaskMapper.class);
    private final ProjectMapper projectMapper = mock(ProjectMapper.class);
    private final AiAssistantService assistant = mock(AiAssistantService.class);
    private final ObjectMapper json = new ObjectMapper().registerModule(new JavaTimeModule());
    private final DailyGuidanceService service = new DailyGuidanceService(
            preferenceMapper, memberMapper, taskMapper, projectMapper, assistant, json);

    @Test
    void returnsTodayCachedGuidanceWithoutCallingCodex() {
        LocalDate today = LocalDate.now(java.time.ZoneId.of("Asia/Shanghai"));
        when(preferenceMapper.find("wg", DailyGuidanceService.PREFERENCE_KEY)).thenReturn(
                "{\"date\":\"" + today + "\",\"content\":\"保持好奇，先听后说\","
                        + "\"generatedAt\":\"2026-08-13T08:00:00\",\"focus\":[]}");

        var result = service.today("wg");

        assertThat(result.status()).isEqualTo("ready");
        assertThat(result.content()).contains("先听后说");
        verify(assistant, never()).status();
    }

    @Test
    void generatesGrowthCoachFromActiveAndRecentCompletedTasksAndCachesIt() {
        when(preferenceMapper.find("wg", DailyGuidanceService.PREFERENCE_KEY)).thenReturn(null);
        when(preferenceMapper.find("wg", WorkdayRhythmDashboardService.DAY_KEY_PREFIX
                + LocalDate.now(java.time.ZoneId.of("Asia/Shanghai"))))
                .thenReturn("{\"focus\":[\"完成真实环境发布\",\"\",\"整理用户反馈\"]}");
        when(assistant.status()).thenReturn(new AssistantStatusDto(true, "已连接本地节点"));
        when(taskMapper.selectList(any())).thenReturn(List.of(
                task(), completedTask("复盘一次架构返工", 2), completedTask("过期的旧任务", 40)));
        when(projectMapper.selectList(any())).thenReturn(List.of(project()));
        when(assistant.dailyGuidanceAnswer(contains("L1 写代码"), eq("wg"), contains("明天我就要去上班了")))
                .thenReturn("## 今天看到的成长信号\n\n复盘一次架构返工。\n\n"
                        + "## 换个角度\n\n从实现走向判断。\n\n"
                        + "## 问问自己\n\n> 哪个判断避免了返工？\n\n"
                        + "## 今天做个小实验\n\n记录一个判断及结果。");

        var result = service.generate("wg", false);

        assertThat(result.status()).isEqualTo("ready");
        assertThat(result.content()).contains("哪个判断避免了返工");
        ArgumentCaptor<String> context = ArgumentCaptor.forClass(String.class);
        verify(assistant).dailyGuidanceAnswer(any(), eq("wg"), context.capture());
        assertThat(context.getValue())
                .contains("## 今天已保存的重点", "完成真实环境发布", "整理用户反馈",
                        "## 正在进行", "准备去新公司上班", "## 最近 30 天完成", "复盘一次架构返工")
                .doesNotContain("过期的旧任务");
        verify(preferenceMapper).upsert(eq("wg"), eq(DailyGuidanceService.PREFERENCE_KEY),
                contains("完成真实环境发布"));
    }

    @Test
    void invalidatesTodayGuidanceWhenSavedFocusChanges() {
        LocalDate today = LocalDate.now(java.time.ZoneId.of("Asia/Shanghai"));
        when(preferenceMapper.find("wg", DailyGuidanceService.PREFERENCE_KEY)).thenReturn(
                "{\"date\":\"" + today + "\",\"content\":\"围绕旧重点生成\","
                        + "\"generatedAt\":\"2026-08-31T08:00:00\",\"focus\":[\"旧重点\"]}");
        when(preferenceMapper.find("wg", WorkdayRhythmDashboardService.DAY_KEY_PREFIX + today))
                .thenReturn("{\"focus\":[\"新的今日重点\"]}");
        when(assistant.status()).thenReturn(new AssistantStatusDto(true, "已连接本地节点"));

        var result = service.today("wg");

        assertThat(result.status()).isEqualTo("missing");
        assertThat(result.content()).isNull();
    }

    @Test
    void concurrentInitialLoadsGenerateOnceForSameMember() throws Exception {
        AtomicReference<String> stored = new AtomicReference<>();
        when(preferenceMapper.find("wg", DailyGuidanceService.PREFERENCE_KEY))
                .thenAnswer(ignored -> stored.get());
        org.mockito.Mockito.doAnswer(invocation -> {
            stored.set(invocation.getArgument(2));
            return null;
        }).when(preferenceMapper).upsert(eq("wg"), eq(DailyGuidanceService.PREFERENCE_KEY), any());
        when(assistant.status()).thenReturn(new AssistantStatusDto(true, "已连接本地节点"));
        when(taskMapper.selectList(any())).thenReturn(List.of(task()));
        when(projectMapper.selectList(any())).thenReturn(List.of(project()));
        CountDownLatch entered = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        when(assistant.dailyGuidanceAnswer(any(), eq("wg"), any())).thenAnswer(ignored -> {
            entered.countDown();
            release.await(2, TimeUnit.SECONDS);
            return "## 先认识团队";
        });

        CompletableFuture<?> first = CompletableFuture.supplyAsync(() -> service.generate("wg", false));
        assertThat(entered.await(1, TimeUnit.SECONDS)).isTrue();
        CompletableFuture<?> second = CompletableFuture.supplyAsync(() -> service.generate("wg", false));
        release.countDown();
        CompletableFuture.allOf(first, second).get(3, TimeUnit.SECONDS);

        verify(assistant, times(1)).dailyGuidanceAnswer(any(), eq("wg"), any());
        verify(preferenceMapper, times(1)).upsert(eq("wg"), eq(DailyGuidanceService.PREFERENCE_KEY), any());
    }

    @Test
    void warmupPreparesOnlyMissingMembersAndContinuesAfterOneFailure() {
        LocalDate today = LocalDate.now(java.time.ZoneId.of("Asia/Shanghai"));
        when(memberMapper.selectList(any())).thenReturn(List.of(member("cached"), member("failed"), member("ready")));
        when(preferenceMapper.find("cached", DailyGuidanceService.PREFERENCE_KEY)).thenReturn(
                "{\"date\":\"" + today + "\",\"content\":\"已有建议\","
                        + "\"generatedAt\":\"2026-08-13T08:00:00\",\"focus\":[]}");
        when(assistant.status()).thenReturn(new AssistantStatusDto(true, "已连接本地节点"));
        when(taskMapper.selectList(any())).thenReturn(List.of());
        when(assistant.dailyGuidanceAnswer(any(), eq("failed"), any()))
                .thenThrow(new RuntimeException("本地 Codex 暂时繁忙"));
        when(assistant.dailyGuidanceAnswer(any(), eq("ready"), any())).thenReturn("## 今日行动\n\n- 先做一件事");

        var result = service.prepareMissingForAllMembers();

        assertThat(result.members()).isEqualTo(3);
        assertThat(result.cached()).isEqualTo(1);
        assertThat(result.generated()).isEqualTo(1);
        assertThat(result.failed()).isEqualTo(1);
        assertThat(result.lastError()).contains("暂时繁忙");
        verify(assistant, never()).dailyGuidanceAnswer(any(), eq("cached"), any());
        verify(preferenceMapper).upsert(eq("ready"), eq(DailyGuidanceService.PREFERENCE_KEY), contains("今日行动"));
    }

    @Test
    void warmupDefersAllMissingMembersWhileCodexIsOffline() {
        when(memberMapper.selectList(any())).thenReturn(List.of(member("wg"), member("wd")));
        when(assistant.status()).thenReturn(new AssistantStatusDto(false, "未检测到在线的本地 Codex"));

        var result = service.prepareMissingForAllMembers();

        assertThat(result.generated()).isZero();
        assertThat(result.failed()).isEqualTo(2);
        assertThat(result.lastError()).contains("未检测到在线");
        verify(assistant, never()).dailyGuidanceAnswer(any(), any(), any());
    }

    @Test
    void warmupUsesMinimalMemberIdProjection() {
        when(memberMapper.selectList(any())).thenReturn(List.of());

        var result = service.prepareMissingForAllMembers();

        assertThat(result.members()).isZero();
        @SuppressWarnings("unchecked")
        ArgumentCaptor<LambdaQueryWrapper<MemberEntity>> captor = ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(memberMapper).selectList(captor.capture());
        assertThat(captor.getValue()).isNotNull();
        assertThat(captor.getValue().getSqlSelect()).isEqualTo("id");
    }

    @Test
    void generateUsesMinimalTaskAndProjectProjectionsWithoutDetailJson() {
        when(preferenceMapper.find("wg", DailyGuidanceService.PREFERENCE_KEY)).thenReturn(null);
        when(assistant.status()).thenReturn(new AssistantStatusDto(true, "已连接本地节点"));
        when(taskMapper.selectList(any())).thenReturn(List.of(task(), completedTask("最近完成任务", 1)));
        when(projectMapper.selectList(any())).thenReturn(List.of(project()));
        when(assistant.dailyGuidanceAnswer(any(), eq("wg"), any())).thenReturn("## 今日启发");

        service.generate("wg", false);

        @SuppressWarnings("unchecked")
        ArgumentCaptor<LambdaQueryWrapper<TaskEntity>> taskCaptor = ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(taskMapper, times(2)).selectList(taskCaptor.capture());
        List<LambdaQueryWrapper<TaskEntity>> taskQueries = taskCaptor.getAllValues();
        assertThat(taskQueries.get(0).getSqlSelect())
                .isEqualTo("title,status,due_date,project_id,description")
                .doesNotContain("detail_json");
        assertThat(taskQueries.get(1).getSqlSelect())
                .isEqualTo("title,status,completed_at,project_id,description")
                .doesNotContain("detail_json");

        @SuppressWarnings("unchecked")
        ArgumentCaptor<LambdaQueryWrapper<ProjectEntity>> projectCaptor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(projectMapper).selectList(projectCaptor.capture());
        assertThat(projectCaptor.getValue().getSqlSelect())
                .isEqualTo("id,name")
                .doesNotContain("detail_json");
        verify(projectMapper, never()).selectBatchIds(any());
    }

    @Test
    void loadProjectsByIdsReturnsEmptyEarlyAndChunksOver500() {
        assertThat(service.loadProjectsByIds(null)).isEmpty();
        assertThat(service.loadProjectsByIds(List.of())).isEmpty();
        assertThat(service.loadProjectsByIds(List.of("", "   "))).isEmpty();
        verifyNoInteractions(projectMapper);

        List<String> ids = new ArrayList<>();
        IntStream.range(0, 1050).forEach(i -> ids.add("p-" + i));
        ids.add("p-0");
        ids.add(" ");
        when(projectMapper.selectList(any())).thenAnswer(invocation -> {
            @SuppressWarnings("unchecked")
            LambdaQueryWrapper<ProjectEntity> wrapper = invocation.getArgument(0);
            assertThat(wrapper.getSqlSelect()).isEqualTo("id,name");
            assertThat(wrapper.getSqlSegment()).contains("id IN");
            List<ProjectEntity> batch = new ArrayList<>();
            for (Object val : wrapper.getParamNameValuePairs().values()) {
                ProjectEntity p = new ProjectEntity();
                p.setId(String.valueOf(val));
                p.setName("项目-" + val);
                batch.add(p);
            }
            return batch;
        });

        Map<String, ProjectEntity> loaded = service.loadProjectsByIds(ids);

        assertThat(loaded).hasSize(1050);
        assertThat(loaded.get("p-0").getName()).isEqualTo("项目-p-0");
        assertThat(loaded.get("p-1049").getName()).isEqualTo("项目-p-1049");

        @SuppressWarnings("unchecked")
        ArgumentCaptor<LambdaQueryWrapper<ProjectEntity>> captor = ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(projectMapper, times(3)).selectList(captor.capture());
        List<Integer> chunkSizes = captor.getAllValues().stream()
                .map(w -> w.getParamNameValuePairs().size())
                .toList();
        assertThat(chunkSizes).containsExactly(500, 500, 50);
        verify(projectMapper, never()).selectBatchIds(any());
    }

    private MemberEntity member(String id) {
        MemberEntity member = new MemberEntity();
        member.setId(id);
        return member;
    }

    private TaskEntity task() {
        TaskEntity task = new TaskEntity();
        task.setId("t1");
        task.setTitle("准备去新公司上班");
        task.setDescription("明天我就要去上班了，希望知道怎样快速融入团队、发挥得更好");
        task.setStatus("AI 进行中");
        task.setDueDate(LocalDate.now(java.time.ZoneId.of("Asia/Shanghai")).toString());
        task.setOwnerId("wg");
        task.setProjectId("p1");
        return task;
    }

    private ProjectEntity project() {
        ProjectEntity project = new ProjectEntity();
        project.setId("p1");
        project.setName("个人成长");
        return project;
    }

    private TaskEntity completedTask(String title, int daysAgo) {
        TaskEntity task = new TaskEntity();
        task.setId("done-" + daysAgo);
        task.setTitle(title);
        task.setDescription("记录当时做出的判断、遇到的风险和最后结果");
        task.setStatus(TaskService.DONE);
        task.setCompletedAt(LocalDateTime.now(java.time.ZoneId.of("Asia/Shanghai")).minusDays(daysAgo));
        task.setOwnerId("wg");
        task.setProjectId("p1");
        return task;
    }
}
