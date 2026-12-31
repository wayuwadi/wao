package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.domain.AiAssistantConversationEntity;
import cn.wayuwa.wao.domain.AiAssistantMessageEntity;
import cn.wayuwa.wao.domain.DocEntity;
import cn.wayuwa.wao.domain.LifeReviewEntity;
import cn.wayuwa.wao.domain.MemberEntity;
import cn.wayuwa.wao.domain.ProjectEntity;
import cn.wayuwa.wao.domain.TaskEntity;
import cn.wayuwa.wao.mapper.AiAssistantConversationMapper;
import cn.wayuwa.wao.mapper.AiAssistantMessageMapper;
import cn.wayuwa.wao.mapper.DocMapper;
import cn.wayuwa.wao.mapper.LifeReviewMapper;
import cn.wayuwa.wao.mapper.MemberMapper;
import cn.wayuwa.wao.mapper.ProjectMapper;
import cn.wayuwa.wao.mapper.TaskMapper;
import com.baomidou.mybatisplus.core.MybatisConfiguration;
import com.baomidou.mybatisplus.core.conditions.AbstractWrapper;
import com.baomidou.mybatisplus.core.metadata.TableInfoHelper;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.apache.ibatis.builder.MapperBuilderAssistant;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

class LifeReviewServiceTest {

    @BeforeAll
    static void initMybatisPlusTableInfo() {
        var assistant = new MapperBuilderAssistant(new MybatisConfiguration(), "");
        TableInfoHelper.initTableInfo(assistant, LifeReviewEntity.class);
        TableInfoHelper.initTableInfo(assistant, MemberEntity.class);
        TableInfoHelper.initTableInfo(assistant, TaskEntity.class);
        TableInfoHelper.initTableInfo(assistant, ProjectEntity.class);
        TableInfoHelper.initTableInfo(assistant, AiAssistantConversationEntity.class);
        TableInfoHelper.initTableInfo(assistant, AiAssistantMessageEntity.class);
        TableInfoHelper.initTableInfo(assistant, DocEntity.class);
    }

    private final LifeReviewService service = new LifeReviewService(
            mock(LifeReviewMapper.class), mock(MemberMapper.class), mock(TaskMapper.class),
            mock(ProjectMapper.class), mock(AiAssistantConversationMapper.class),
            mock(AiAssistantMessageMapper.class), mock(DocMapper.class), mock(SettingService.class),
            mock(AiAssistantService.class), new ObjectMapper().findAndRegisterModules());

    @Test
    void acceptsCompleteReportWhenEveryConclusionReferencesKnownEvidence() {
        var report = service.parseReport("""
                {"pastActions":"完成了登录修复 [S1]",\
                "meaningfulTopics":"讨论了工作边界 [S2]",\
                "trajectory":"如果当前模式持续，可能更重视长期积累；时间投入变化会改变趋势 [S1][S2]",\
                "nextFocus":"- 哪件事最值得继续？"}
                """, 2);

        assertThat(report.pastActions()).contains("[S1]");
        assertThat(report.trajectory()).contains("可能").contains("改变趋势");
    }

    @Test
    void rejectsInventedSourceReferenceOrConclusionWithoutEvidence() {
        assertThatThrownBy(() -> service.parseReport("""
                {"pastActions":"完成事项 [S3]","meaningfulTopics":"话题 [S1]",\
                "trajectory":"可能继续 [S1]","nextFocus":"继续观察"}
                """, 2)).isInstanceOf(BadRequestException.class).hasMessageContaining("可追溯");

        assertThatThrownBy(() -> service.parseReport("""
                {"pastActions":"完成事项","meaningfulTopics":"话题 [S1]",\
                "trajectory":"可能继续 [S1]","nextFocus":"继续观察"}
                """, 1)).isInstanceOf(BadRequestException.class).hasMessageContaining("可追溯");
    }

    @Test
    void rejectsExtraFieldsSoModelCannotSmuggleUnreviewedSections() {
        assertThatThrownBy(() -> service.parseReport("""
                {"pastActions":"事项 [S1]","meaningfulTopics":"话题 [S1]",\
                "trajectory":"趋势 [S1]","nextFocus":"问题","fortune":"确定会发财"}
                """, 1)).isInstanceOf(BadRequestException.class);
    }

    @Test
    void rejectsDeterministicTrajectoryEvenWhenItCitesEvidence() {
        assertThatThrownBy(() -> service.parseReport("""
                {"pastActions":"事项 [S1]","meaningfulTopics":"话题 [S1]",\
                "trajectory":"你注定会成功 [S1]","nextFocus":"问题"}
                """, 1)).isInstanceOf(BadRequestException.class).hasMessageContaining("可追溯");
    }

    @Test
    @SuppressWarnings("unchecked")
    void historyProjectsMinimalColumnsSkippingSourcesLob() {
        LifeReviewMapper reviewMapper = mock(LifeReviewMapper.class);
        LifeReviewService target = new LifeReviewService(
                reviewMapper, mock(MemberMapper.class), mock(TaskMapper.class),
                mock(ProjectMapper.class), mock(AiAssistantConversationMapper.class),
                mock(AiAssistantMessageMapper.class), mock(DocMapper.class), mock(SettingService.class),
                mock(AiAssistantService.class), new ObjectMapper().findAndRegisterModules());

        LifeReviewEntity row = new LifeReviewEntity();
        row.setPeriodType("WEEK");
        row.setPeriodKey("2026-W52");
        row.setPeriodStart(LocalDate.of(2026, 12, 21));
        row.setPeriodEnd(LocalDate.of(2026, 12, 27));
        row.setGeneratedAt(LocalDateTime.of(2026, 12, 28, 9, 0));
        row.setReportJson("""
                {"pastActions":"第一行\\n第二行 [S1]","meaningfulTopics":"话题 [S1]",\
                "trajectory":"如果持续可能更好，改变习惯会改变趋势 [S1]","nextFocus":"继续观察"}
                """);
        when(reviewMapper.selectList(any())).thenReturn(List.of(row));

        var history = target.history("m1");

        ArgumentCaptor<AbstractWrapper<LifeReviewEntity, ?, ?>> captor =
                ArgumentCaptor.forClass(AbstractWrapper.class);
        verify(reviewMapper).selectList(captor.capture());
        String sqlSelect = captor.getValue().getSqlSelect();
        assertThat(sqlSelect).isEqualTo("period_type,period_key,period_start,period_end,generated_at,report_json");
        assertThat(sqlSelect).doesNotContain("sources_json");

        assertThat(history).hasSize(1);
        assertThat(history.get(0).period()).isEqualTo("WEEK");
        assertThat(history.get(0).periodKey()).isEqualTo("2026-W52");
        assertThat(history.get(0).excerpt()).isEqualTo("第一行 第二行 [S1]");
    }

    @Test
    @SuppressWarnings("unchecked")
    void prepareClosedPeriodsProjectsOnlyMemberIdAndReviewExistenceId() {
        LifeReviewMapper reviewMapper = mock(LifeReviewMapper.class);
        MemberMapper memberMapper = mock(MemberMapper.class);
        LifeReviewService target = new LifeReviewService(
                reviewMapper, memberMapper, mock(TaskMapper.class),
                mock(ProjectMapper.class), mock(AiAssistantConversationMapper.class),
                mock(AiAssistantMessageMapper.class), mock(DocMapper.class), mock(SettingService.class),
                mock(AiAssistantService.class), new ObjectMapper().findAndRegisterModules());

        MemberEntity member = new MemberEntity();
        member.setId("m1");
        when(memberMapper.selectList(any())).thenReturn(List.of(member));
        LifeReviewEntity existing = new LifeReviewEntity();
        existing.setId("lr1");
        when(reviewMapper.selectOne(any())).thenReturn(existing);

        var result = target.prepareClosedPeriods();

        ArgumentCaptor<AbstractWrapper<MemberEntity, ?, ?>> memberCaptor =
                ArgumentCaptor.forClass(AbstractWrapper.class);
        verify(memberMapper).selectList(memberCaptor.capture());
        assertThat(memberCaptor.getValue()).isNotNull();
        assertThat(memberCaptor.getValue().getSqlSelect()).isEqualTo("id");

        ArgumentCaptor<AbstractWrapper<LifeReviewEntity, ?, ?>> existsCaptor =
                ArgumentCaptor.forClass(AbstractWrapper.class);
        verify(reviewMapper, times(3)).selectOne(existsCaptor.capture());
        for (var wrapper : existsCaptor.getAllValues()) {
            assertThat(wrapper.getSqlSelect()).isEqualTo("id");
        }
        assertThat(result.members()).isEqualTo(1);
        assertThat(result.skipped()).isEqualTo(3);
        assertThat(result.generated()).isEqualTo(0);
    }

    @Test
    @SuppressWarnings("unchecked")
    void overviewEvidenceAppliesExactColumnProjectionsAndPreservesDtoEquivalence() {
        LifeReviewMapper reviewMapper = mock(LifeReviewMapper.class);
        TaskMapper taskMapper = mock(TaskMapper.class);
        ProjectMapper projectMapper = mock(ProjectMapper.class);
        AiAssistantConversationMapper conversationMapper = mock(AiAssistantConversationMapper.class);
        AiAssistantMessageMapper messageMapper = mock(AiAssistantMessageMapper.class);
        DocMapper docMapper = mock(DocMapper.class);
        SettingService settingService = mock(SettingService.class);
        LifeReviewService target = new LifeReviewService(
                reviewMapper, mock(MemberMapper.class), taskMapper, projectMapper,
                conversationMapper, messageMapper, docMapper, settingService,
                mock(AiAssistantService.class), new ObjectMapper().findAndRegisterModules());

        LocalDate anchor = LocalDate.of(2026, 12, 23);
        when(reviewMapper.selectOne(any())).thenReturn(null);

        TaskEntity task = new TaskEntity();
        task.setId("t1");
        task.setTitle("完成列投影优化");
        task.setProjectId("p1");
        task.setDescription("减少 LOB 读取");
        task.setCompletedAt(LocalDateTime.of(2026, 12, 23, 14, 0));
        when(taskMapper.selectList(any())).thenReturn(List.of(task));

        ProjectEntity project = new ProjectEntity();
        project.setId("p1");
        project.setName("性能优化专项");
        when(projectMapper.selectList(any())).thenReturn(List.of(project));

        AiAssistantConversationEntity conv = new AiAssistantConversationEntity();
        conv.setId("c1");
        conv.setTitle("架构复盘");
        when(conversationMapper.selectList(any())).thenReturn(List.of(conv));

        AiAssistantMessageEntity msg = new AiAssistantMessageEntity();
        msg.setConversationId("c1");
        msg.setRole("user");
        msg.setContent("检查慢查询");
        msg.setCreatedAt(LocalDateTime.of(2026, 12, 22, 18, 0));
        when(messageMapper.selectList(any())).thenReturn(List.of(msg));

        when(settingService.get(SettingService.CHAT_SYNC_KB_ID, "")).thenReturn("kb-chat");
        DocEntity doc = new DocEntity();
        doc.setId("d1");
        doc.setKbId("kb-chat");
        doc.setAuthorId("m1");
        doc.setTitle("飞书群聊 · 2026-12-21");
        doc.setBlocksJson("[{\"p\":\"群聊记录正文\"}]");
        when(docMapper.selectList(any())).thenReturn(List.of(doc));

        var dto = target.overview("m1", "WEEK", anchor);

        // Detail lookup in overview keeps full entity fields
        ArgumentCaptor<AbstractWrapper<LifeReviewEntity, ?, ?>> detailCaptor =
                ArgumentCaptor.forClass(AbstractWrapper.class);
        verify(reviewMapper).selectOne(detailCaptor.capture());
        assertThat(detailCaptor.getValue().getSqlSelect()).isNull();

        ArgumentCaptor<AbstractWrapper<TaskEntity, ?, ?>> taskCaptor =
                ArgumentCaptor.forClass(AbstractWrapper.class);
        verify(taskMapper).selectList(taskCaptor.capture());
        assertThat(taskCaptor.getValue().getSqlSelect())
                .isEqualTo("id,title,project_id,description,completed_at")
                .doesNotContain("detail_json");

        verify(projectMapper, never()).selectBatchIds(any());
        ArgumentCaptor<AbstractWrapper<ProjectEntity, ?, ?>> projectCaptor =
                ArgumentCaptor.forClass(AbstractWrapper.class);
        verify(projectMapper).selectList(projectCaptor.capture());
        assertThat(projectCaptor.getValue().getSqlSelect())
                .isEqualTo("id,name")
                .doesNotContain("detail_json");

        ArgumentCaptor<AbstractWrapper<AiAssistantConversationEntity, ?, ?>> convCaptor =
                ArgumentCaptor.forClass(AbstractWrapper.class);
        verify(conversationMapper).selectList(convCaptor.capture());
        assertThat(convCaptor.getValue().getSqlSelect())
                .isEqualTo("id,title")
                .doesNotContain("last_message_preview");

        ArgumentCaptor<AbstractWrapper<AiAssistantMessageEntity, ?, ?>> msgCaptor =
                ArgumentCaptor.forClass(AbstractWrapper.class);
        verify(messageMapper).selectList(msgCaptor.capture());
        assertThat(msgCaptor.getValue().getSqlSelect())
                .isEqualTo("conversation_id,role,content,created_at");

        ArgumentCaptor<AbstractWrapper<DocEntity, ?, ?>> docCaptor =
                ArgumentCaptor.forClass(AbstractWrapper.class);
        verify(docMapper).selectList(docCaptor.capture());
        assertThat(docCaptor.getValue().getSqlSelect())
                .isEqualTo("id,kb_id,author_id,title,blocks_json")
                .doesNotContain("content_json")
                .doesNotContain("content_markdown")
                .doesNotContain("tags_json")
                .doesNotContain("links_json");

        assertThat(dto.period()).isEqualTo("WEEK");
        assertThat(dto.taskCount()).isEqualTo(1);
        assertThat(dto.assistantConversationCount()).isEqualTo(1);
        assertThat(dto.chatDayCount()).isEqualTo(1);
        assertThat(dto.sources()).hasSize(3);
        assertThat(dto.sources().get(0).title()).isEqualTo("完成列投影优化");
        assertThat(dto.sources().get(0).url()).isEqualTo("/projects/p1?task=t1");
        assertThat(dto.sources().get(1).title()).isEqualTo("架构复盘");
        assertThat(dto.sources().get(2).title()).isEqualTo("飞书群聊 · 2026-12-21");
        assertThat(dto.sources().get(2).url()).isEqualTo("/kb/kb-chat?doc=d1");
    }

    @Test
    void overviewSkipsBatchQueriesWhenProjectIdsOrConversationsOrChatKbEmpty() {
        LifeReviewMapper reviewMapper = mock(LifeReviewMapper.class);
        TaskMapper taskMapper = mock(TaskMapper.class);
        ProjectMapper projectMapper = mock(ProjectMapper.class);
        AiAssistantConversationMapper conversationMapper = mock(AiAssistantConversationMapper.class);
        AiAssistantMessageMapper messageMapper = mock(AiAssistantMessageMapper.class);
        DocMapper docMapper = mock(DocMapper.class);
        SettingService settingService = mock(SettingService.class);
        LifeReviewService target = new LifeReviewService(
                reviewMapper, mock(MemberMapper.class), taskMapper, projectMapper,
                conversationMapper, messageMapper, docMapper, settingService,
                mock(AiAssistantService.class), new ObjectMapper().findAndRegisterModules());

        TaskEntity taskWithoutProject = new TaskEntity();
        taskWithoutProject.setId("t1");
        taskWithoutProject.setTitle("无项目任务");
        taskWithoutProject.setProjectId("  ");
        taskWithoutProject.setCompletedAt(LocalDateTime.of(2026, 12, 23, 10, 0));
        when(taskMapper.selectList(any())).thenReturn(List.of(taskWithoutProject));
        when(conversationMapper.selectList(any())).thenReturn(List.of());
        when(settingService.get(SettingService.CHAT_SYNC_KB_ID, "")).thenReturn("");

        var dto = target.overview("m1", "WEEK", LocalDate.of(2026, 12, 23));

        verify(projectMapper, never()).selectList(any());
        verify(projectMapper, never()).selectBatchIds(any());
        verify(messageMapper, never()).selectList(any());
        verify(docMapper, never()).selectList(any());
        assertThat(dto.taskCount()).isEqualTo(1);
        assertThat(dto.sources()).hasSize(1);
        assertThat(dto.sources().get(0).url()).isEqualTo("/projects");
    }

    @Test
    @SuppressWarnings("unchecked")
    void evidenceChunksLargeProjectAndConversationIdsBy500() {
        LifeReviewMapper reviewMapper = mock(LifeReviewMapper.class);
        TaskMapper taskMapper = mock(TaskMapper.class);
        ProjectMapper projectMapper = mock(ProjectMapper.class);
        AiAssistantConversationMapper conversationMapper = mock(AiAssistantConversationMapper.class);
        AiAssistantMessageMapper messageMapper = mock(AiAssistantMessageMapper.class);
        DocMapper docMapper = mock(DocMapper.class);
        SettingService settingService = mock(SettingService.class);
        AiAssistantService assistant = mock(AiAssistantService.class);
        LifeReviewService target = new LifeReviewService(
                reviewMapper, mock(MemberMapper.class), taskMapper, projectMapper,
                conversationMapper, messageMapper, docMapper, settingService,
                assistant, new ObjectMapper().findAndRegisterModules());

        int total = LifeReviewService.IN_BATCH_SIZE * 2 + 1; // 1001
        LocalDate anchor = LocalDate.of(2026, 12, 23);
        List<TaskEntity> tasks = new ArrayList<>(total);
        List<AiAssistantConversationEntity> conversations = new ArrayList<>(total);
        for (int i = 0; i < total; i++) {
            TaskEntity t = new TaskEntity();
            t.setId("t-" + i);
            t.setTitle("Task-" + i);
            t.setProjectId("p-" + i);
            t.setCompletedAt(LocalDateTime.of(2026, 12, 23, 10, 0).minusSeconds(i));
            tasks.add(t);

            AiAssistantConversationEntity c = new AiAssistantConversationEntity();
            c.setId("c-" + i);
            c.setTitle("Conv-" + i);
            conversations.add(c);
        }
        when(taskMapper.selectList(any())).thenReturn(tasks);
        when(projectMapper.selectList(any())).thenAnswer(invocation -> {
            AbstractWrapper<?, ?, ?> wrapper = invocation.getArgument(0);
            wrapper.getSqlSegment();
            List<ProjectEntity> batch = new ArrayList<>();
            for (Object val : wrapper.getParamNameValuePairs().values()) {
                String id = String.valueOf(val);
                ProjectEntity p = new ProjectEntity();
                p.setId(id);
                p.setName("ProjName-" + id);
                batch.add(p);
            }
            return batch;
        });
        when(conversationMapper.selectList(any())).thenReturn(conversations);
        when(messageMapper.selectList(any())).thenAnswer(invocation -> {
            AbstractWrapper<?, ?, ?> wrapper = invocation.getArgument(0);
            wrapper.getSqlSegment();
            List<AiAssistantMessageEntity> batch = new ArrayList<>();
            for (Object val : wrapper.getParamNameValuePairs().values()) {
                if (val instanceof String convId && convId.startsWith("c-")) {
                    AiAssistantMessageEntity m = new AiAssistantMessageEntity();
                    m.setConversationId(convId);
                    m.setRole("user");
                    m.setContent("Hello " + convId);
                    m.setCreatedAt(LocalDateTime.of(2026, 12, 22, 12, 0));
                    batch.add(m);
                    break;
                }
            }
            return batch;
        });
        when(settingService.get(SettingService.CHAT_SYNC_KB_ID, "")).thenReturn("");
        when(assistant.runReadOnlyJob(anyString(), anyString())).thenReturn("""
                {"pastActions":"完成任务 [S1]","meaningfulTopics":"复盘 [S1]",\
                "trajectory":"如果持续可能稳步提升，节奏调整会改变趋势 [S1]","nextFocus":"继续观察"}
                """);

        var dto = target.generate("m1", "WEEK", anchor);

        verify(projectMapper, never()).selectBatchIds(any());
        ArgumentCaptor<AbstractWrapper<ProjectEntity, ?, ?>> projectCaptor =
                ArgumentCaptor.forClass(AbstractWrapper.class);
        verify(projectMapper, times(3)).selectList(projectCaptor.capture());
        List<Integer> projectBatchSizes = new ArrayList<>();
        for (var wrapper : projectCaptor.getAllValues()) {
            assertThat(wrapper.getSqlSelect()).isEqualTo("id,name");
            Map<String, Object> params = wrapper.getParamNameValuePairs();
            assertThat(params.size()).isLessThanOrEqualTo(LifeReviewService.IN_BATCH_SIZE);
            projectBatchSizes.add(params.size());
        }
        assertThat(projectBatchSizes).containsExactly(500, 500, 1);

        ArgumentCaptor<AbstractWrapper<AiAssistantMessageEntity, ?, ?>> msgCaptor =
                ArgumentCaptor.forClass(AbstractWrapper.class);
        verify(messageMapper, times(3)).selectList(msgCaptor.capture());
        List<Integer> convIdCounts = new ArrayList<>();
        for (var wrapper : msgCaptor.getAllValues()) {
            assertThat(wrapper.getSqlSelect()).isEqualTo("conversation_id,role,content,created_at");
            long convParams = wrapper.getParamNameValuePairs().values().stream()
                    .filter(v -> v instanceof String s && s.startsWith("c-")).count();
            assertThat(convParams).isLessThanOrEqualTo(LifeReviewService.IN_BATCH_SIZE);
            convIdCounts.add((int) convParams);
        }
        assertThat(convIdCounts).containsExactly(500, 500, 1);

        ArgumentCaptor<String> promptCaptor = ArgumentCaptor.forClass(String.class);
        verify(assistant).runReadOnlyJob(anyString(), promptCaptor.capture());
        assertThat(promptCaptor.getValue()).contains("ProjName-p-0");
        assertThat(dto.taskCount()).isEqualTo(total);
        assertThat(dto.assistantConversationCount()).isEqualTo(3);
    }
}
