package cn.wayuwa.wao.service;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.when;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.domain.TaskEntity;
import cn.wayuwa.wao.dto.CreateTaskRequest;
import cn.wayuwa.wao.dto.PatchTaskRequest;
import cn.wayuwa.wao.dto.TaskDto;
import cn.wayuwa.wao.dto.Step;
import cn.wayuwa.wao.dto.MemberDto;
import cn.wayuwa.wao.dto.PdcaCycle;
import cn.wayuwa.wao.mapper.TaskMapper;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.baomidou.mybatisplus.core.conditions.query.QueryWrapper;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

class TaskServiceTest {
    @Test
    void absentProjectCreatesAValidatedPersonalInboxTask() {
        try (var factory = jakarta.validation.Validation.buildDefaultValidatorFactory()) {
            for (String project : new String[] { null, "", "   " }) {
                var request = new CreateTaskRequest("随手收集", project, "P2", "wd", "", "", List.of());
                assertThat(factory.getValidator().validate(request)).isEmpty();
                TaskDto task = service.create(request, "wg");
                assertThat(task.project()).isEmpty();
                assertThat(task.owner()).isEqualTo("wg");
                assertThat(task.createdBy()).isEqualTo("wg");
            }
        }
        org.mockito.Mockito.verifyNoInteractions(projects, taskNotifier);
    }

    @Test
    void editTimeSurvivesDtoCopiesAndComesFromTheDatabaseAfterSaving() {
        TaskEntity entity = todo();
        entity.setUpdatedAt(LocalDateTime.of(2026, 11, 4, 8, 30));
        when(mapper.selectById("t1")).thenReturn(entity);
        assertThat(service.get("t1", "wg").updatedAt()).isEqualTo("2026-11-04T08:30");
        when(mapper.findUpdatedAt("t1")).thenReturn(LocalDateTime.of(2026, 11, 4, 9, 45));
        TaskDto changed = service.patch("t1", new PatchTaskRequest("新标题", null, null, null, null, null, null), "wg");
        assertThat(changed.updatedAt()).isEqualTo("2026-11-04T09:45");
        assertThat(changed.withSchedule("", null, null, null).withWorkItemType("task").withParentTaskId(null)
                .withEditVersion("next").withSubtaskVersion("next").withNumbers(10L, List.of()).updatedAt())
                .isEqualTo(changed.updatedAt());
    }

    @Test
    void inboxWritesRecheckOwnershipAfterAcquiringTheRowLock() {
        TaskEntity initial = todo(); initial.setProjectId(""); initial.setOwnerId("wg");
        TaskEntity reassigned = todo(); reassigned.setProjectId(""); reassigned.setOwnerId("wd");
        when(mapper.selectById("t1")).thenReturn(initial);
        org.mockito.Mockito.doReturn(reassigned).when(mapper).lockById("t1");
        assertThatThrownBy(() -> service.patch("t1", new PatchTaskRequest("changed", null, null, null, null, null, null), "wg"))
                .isInstanceOf(NotFoundException.class);
        assertThatThrownBy(() -> service.updateSubtaskStatus("t1", "s1", "已完成", "nonempty-version", "wg"))
                .isInstanceOf(NotFoundException.class);
        verify(mapper, never()).updateById(any(TaskEntity.class));
        verify(mapper, never()).updateDetail(anyString(), anyString());
    }

    @Test
    void inboxTaskIsVisibleOnlyToItsOwnerIncludingLockedReads() {
        TaskEntity entity = todo(); entity.setProjectId(""); entity.setOwnerId("wg");
        when(mapper.selectById("t1")).thenReturn(entity);
        org.mockito.Mockito.doReturn(entity).when(mapper).lockById("t1");
        assertThat(service.get("t1", "wg").id()).isEqualTo("t1");
        assertThat(service.lockWorkspaceTask("t1", "wg").id()).isEqualTo("t1");
        assertThatThrownBy(() -> service.get("t1", "wd")).isInstanceOf(NotFoundException.class);
        assertThatThrownBy(() -> service.lockWorkspaceTask("t1", "wd")).isInstanceOf(NotFoundException.class);
        org.mockito.Mockito.verifyNoInteractions(projects);
    }

    @Test
    void workspaceScopeUsesLockedCurrentProjectAndStillChecksMemberVisibility() {
        TaskEntity entity = todo(); entity.setProjectId("moved-project");
        org.mockito.Mockito.doReturn(entity).when(mapper).lockById("t1");
        assertThat(service.lockWorkspaceTask("t1", "wg").project()).isEqualTo("moved-project");
        verify(mapper, never()).selectById("t1");
        when(projects.get("moved-project", "wg")).thenThrow(new NotFoundException("不可见"));
        assertThatThrownBy(() -> service.lockWorkspaceTask("t1", "wg")).isInstanceOf(NotFoundException.class);
    }

    private final TaskMapper mapper = mock(TaskMapper.class);
    private final FeishuCommentNotifier notifier = mock(FeishuCommentNotifier.class);
    private final MemberService members = mock(MemberService.class);
    private final ProjectService projects = mock(ProjectService.class);
    private final FeishuTaskNotifier taskNotifier = mock(FeishuTaskNotifier.class);
    private final cn.wayuwa.wao.mapper.WorkItemNumberMapper numberMapper = mock(cn.wayuwa.wao.mapper.WorkItemNumberMapper.class);
    private final TaskService service = new TaskService(mapper, new ObjectMapper(),
            notifier, taskNotifier, members, projects, new WorkItemNumberService(numberMapper));

    @Test
    void subtaskStatusPreservesOtherFieldsAndRejectsStaleSnapshots() throws Exception {
        TaskEntity entity = todo();
        entity.setDetailJson("{\"customUnknown\":42,\"subs\":[{\"id\":\"s1\",\"text\":\"验收\",\"done\":false,\"desc\":\"保留正文\"},{\"id\":\"s2\",\"text\":\"其他\",\"done\":false}]}");
        when(mapper.selectById("t1")).thenReturn(entity);
        String version = service.get("t1", "wg").subtaskVersion();
        TaskDto updated = service.updateSubtaskStatus("t1", "s1", "待验证", version, "wg");
        assertThat(updated.subs().get(0).status()).isEqualTo("待验证");
        assertThat(updated.subs().get(0).done()).isFalse();
        assertThat(updated.subs().get(0).desc()).isEqualTo("保留正文");
        assertThat(updated.subs().get(1).status()).isNull();
        assertThat(updated.status()).isEqualTo("待办");
        assertThat(new ObjectMapper().readTree(entity.getDetailJson()).path("customUnknown").asInt()).isEqualTo(42);
        assertThatThrownBy(() -> service.updateSubtaskStatus("t1", "s1", "已完成", version, "wg"))
                .isInstanceOf(cn.wayuwa.wao.common.ConflictException.class);
        verify(mapper, times(1)).updateDetail(eq("t1"), any());
        updated = service.updateSubtaskStatus("t1", "s1", "已完成", updated.subtaskVersion(), "wg");
        assertThat(updated.subs().get(0).done()).isTrue();
        updated = service.updateSubtaskStatus("t1", "s1", "未开始", updated.subtaskVersion(), "wg");
        assertThat(updated.subs().get(0).status()).isNull();
        assertThat(updated.subs().get(0).done()).isFalse();
    }

    @Test
    void subtaskStatusRejectsInvalidMissingAndInvisibleTargets() {
        TaskEntity entity = todo();
        when(mapper.selectById("t1")).thenReturn(entity);
        String version = service.get("t1", "wg").subtaskVersion();
        assertThatThrownBy(() -> service.updateSubtaskStatus("t1", "absent", "待验证", version, "wg"))
                .isInstanceOf(NotFoundException.class);
        assertThatThrownBy(() -> service.updateSubtaskStatus("t1", "s1", "错误状态", version, "wg"))
                .isInstanceOf(BadRequestException.class);
        assertThatThrownBy(() -> service.updateSubtaskStatus("t1", "s1", "待验证", "", "wg"))
                .isInstanceOf(BadRequestException.class);
        when(projects.get("p1", "wg")).thenThrow(new NotFoundException("不可见"));
        assertThatThrownBy(() -> service.updateSubtaskStatus("t1", "s1", "待验证", version, "wg"))
                .isInstanceOf(NotFoundException.class);
        verify(mapper, never()).updateDetail(any(), any());
    }

    @Test
    void deletedTaskCannotBeRecreatedByVersionedOrLegacyDraft() {
        assertThatThrownBy(() -> service.replace("t1", dtoWithoutCreator("t1").withEditVersion("old"), "wg"))
                .hasMessageContaining("已删除");
        when(numberMapper.find(List.of("t1/"))).thenReturn(List.of(
                new cn.wayuwa.wao.mapper.WorkItemNumberMapper.Entry("t1/", 1037)));
        assertThatThrownBy(() -> service.replace("t1", dtoWithoutCreator("t1"), "wg"))
                .hasMessageContaining("已删除");
        verify(mapper, never()).insert(any(TaskEntity.class));
    }

    @org.junit.jupiter.api.BeforeEach
    void lockReadsCurrentRow() {
        when(mapper.lockById(any())).thenAnswer(call -> mapper.selectById((String) call.getArgument(0)));
    }

    @Test
    void ganttRangeRoundTripsForParentAndEmbeddedChildWithIndependentDeadlines() {
        TaskEntity existing = todo();
        existing.setDueDate("2026-12-15");
        when(mapper.selectById("t1")).thenReturn(existing);
        TaskDto read = service.get("t1", "wg");
        var child = new Step("核对", false, "s1", "", List.of(), null, null, null, "2026-12-10",
                null, null, null, null, null, null, null, "2026-12-03T00:00", "2026-12-06T00:00");
        service.replace("t1", read.withNumbers(read.number(), List.of(child))
                .withSchedule("2026-12-02", "2026-12-02T09:00", "2026-12-04T18:00", null), "wg");
        var stored = ArgumentCaptor.forClass(TaskEntity.class);
        verify(mapper).updateById(stored.capture());
        when(mapper.selectById("t1")).thenReturn(stored.getValue());
        TaskDto reopened = service.get("t1", "wg");
        assertThat(reopened.due()).isEqualTo("2026-12-15");
        assertThat(reopened.startAt()).isEqualTo("2026-12-02T09:00");
        assertThat(reopened.endAt()).isEqualTo("2026-12-04T18:00");
        assertThat(reopened.subs().get(0)).extracting(Step::startAt, Step::endAt, Step::due)
                .containsExactly("2026-12-03T00:00", "2026-12-06T00:00", "2026-12-10");
    }

    @Test
    void oldFullSaveCannotClearParentOrChangeIt() {
        TaskEntity existing = todo(); existing.setParentTaskId("parent");
        when(mapper.selectById("t1")).thenReturn(existing);
        TaskDto oldClient = service.get("t1").withParentTaskId("forged");
        TaskDto saved = service.replace("t1", oldClient, "wg");
        assertThat(saved.parentTaskId()).isEqualTo("parent");
        assertThat(saved.withNumbers(42L, saved.subs()).withEditVersion("v").withSubtaskVersion("s").parentTaskId()).isEqualTo("parent");
        assertThat(saved.desc()).isEqualTo("desc");
    }

    @Test
    void workItemTypeSurvivesFullSaveCopiesAndLegacyClientUpdates() {
        TaskEntity existing = todo();
        existing.setDetailJson("{\"workItemType\":\"requirement\"}");
        when(mapper.selectById("t1")).thenReturn(existing);
        when(mapper.lockById("t1")).thenReturn(existing);
        TaskDto read = service.get("t1");
        assertThat(read.workItemType()).isEqualTo("requirement");
        assertThat(read.withNumbers(12L, read.subs()).withParentTaskId("parent").withSubtaskVersion("s").withEditVersion("v").workItemType()).isEqualTo("requirement");
        TaskDto saved = service.replace("t1", read.withWorkItemType("bug"), "wg");
        assertThat(saved.workItemType()).isEqualTo("bug");
        assertThat(service.replace("t1", read.withWorkItemType(null), "wg").workItemType()).isEqualTo("requirement");
    }

    @Test
    void invalidWorkItemTypeIsRejectedBeforeWriting() {
        TaskEntity existing = todo();
        when(mapper.selectById("t1")).thenReturn(existing);
        when(mapper.lockById("t1")).thenReturn(existing);
        assertThatThrownBy(() -> service.replace("t1", service.get("t1").withWorkItemType("invalid"), "wg"))
            .isInstanceOf(cn.wayuwa.wao.common.BadRequestException.class);
        verify(mapper, never()).updateById(any(TaskEntity.class));
    }

    private TaskEntity todo() {
        TaskEntity e = new TaskEntity();
        e.setId("t1");
        e.setTitle("设计任务详情抽屉交互稿");
        e.setProjectId("p1");
        e.setStatus("待办");
        e.setPr("P0");
        e.setOwnerId("wg");
        e.setDueDate("2026-07-24");
        e.setDescription("desc");
        e.setDetailJson("{\"steps\":[{\"text\":\"a\",\"done\":true}],\"activity\":[]}");
        return e;
    }

    @Test
    void staleFullTaskVersionCannotOverwriteAnotherWindowsDescription() {
        TaskEntity existing = todo();
        when(mapper.selectById("t1")).thenReturn(existing);
        String oldVersion = service.get("t1").editVersion();
        existing.setDescription("另一窗口已保存的正文");
        when(mapper.lockById("t1")).thenReturn(existing);
        TaskDto dto = mock(TaskDto.class);
        when(dto.editVersion()).thenReturn(oldVersion);
        assertThatThrownBy(() -> service.replace("t1", dto, "wg"))
                .isInstanceOf(cn.wayuwa.wao.common.ConflictException.class)
                .hasMessageContaining("任务内容");
        verify(mapper, never()).updateById(any(TaskEntity.class));
    }

    @Test
    void fullTaskVersionCoversPropertiesAndSurvivesNumberAttachment() {
        TaskEntity existing = todo();
        when(mapper.selectById("t1")).thenReturn(existing);
        String original = service.get("t1").editVersion();
        assertThat(original).isNotBlank().isEqualTo(service.get("t1").editVersion());
        existing.setPr("P2");
        assertThat(service.get("t1").editVersion()).isNotEqualTo(original);
        String changed = service.get("t1").editVersion();
        existing.setTitle("另一窗口改名");
        assertThat(service.get("t1").editVersion()).isNotEqualTo(changed);
    }

    @Test
    void staleSubtaskVersionCannotOverwriteMovedTree() {
        when(mapper.selectById("t1")).thenReturn(todo());
        when(mapper.lockById("t1")).thenReturn(todo());
        TaskDto dto = mock(TaskDto.class);
        when(dto.subtaskVersion()).thenReturn("older-tree");
        assertThatThrownBy(() -> service.replace("t1", dto, "wg"))
                .isInstanceOf(cn.wayuwa.wao.common.ConflictException.class);
        verify(mapper, never()).updateById(any(TaskEntity.class));
    }

    @Test
    void patchStatusLogsActivity() {
        when(mapper.selectById("t1")).thenReturn(todo());
        when(mapper.updateById(any(TaskEntity.class))).thenReturn(1);

        TaskDto dto = service.patch("t1", new PatchTaskRequest(null, "已完成", null, null, null, null, null), "wg");

        assertThat(dto.status()).isEqualTo("已完成");
        assertThat(dto.steps()).hasSize(1);
        assertThat(dto.activity()).isNotEmpty();
        assertThat(dto.activity().get(0).text()).contains("已完成");
    }

    @Test
    void patchNoChangeKeepsStatus() {
        when(mapper.selectById("t1")).thenReturn(todo());
        when(mapper.updateById(any(TaskEntity.class))).thenReturn(1);

        TaskDto dto = service.patch("t1", new PatchTaskRequest(null, "待办", null, null, null, null, null), "wg");

        assertThat(dto.status()).isEqualTo("待办");
        assertThat(dto.activity()).isEmpty();
    }

    @Test
    void movingIntoCollectingSharesTheTaskToTheGroupOnce() {
        TaskEntity entity = todo();
        when(mapper.selectById("t1")).thenReturn(entity);
        when(mapper.updateById(any(TaskEntity.class))).thenReturn(1);
        when(projects.get("p1")).thenThrow(new NotFoundException("项目不存在：p1"));
        when(taskNotifier.feishuOpenId("wg")).thenReturn("ou_wg");

        service.patch("t1", new PatchTaskRequest(null, "收集中", null, null, null, null, null), "wg");
        // 已经在收集中时再保存别的字段，不该再打扰群里一次
        service.patch("t1", new PatchTaskRequest("改个标题", "收集中", null, null, null, null, null), "wg");

        verify(taskNotifier, times(1)).notifyCollecting("t1", "p1", "设计任务详情抽屉交互稿",
                "p1", "desc", "ou_wg");
    }

    @Test
    void patchUpdatesStartAndDueDates() {
        TaskEntity entity = todo();
        when(mapper.selectById("t1")).thenReturn(entity);
        when(mapper.updateById(any(TaskEntity.class))).thenReturn(1);

        TaskDto dto = service.patch("t1",
                new PatchTaskRequest(null, null, null, null, null, "2026-07-20", "2026-08-01"), "wg");

        assertThat(dto.start()).isEqualTo("2026-07-20");
        assertThat(dto.due()).isEqualTo("2026-08-01");
        assertThat(dto.activity()).extracting(cn.wayuwa.wao.dto.Activity::text)
                .contains("将开始日期改为 2026-07-20", "将截止日期改为 2026-08-01");
    }

    @Test
    void patchClearsDatesWithEmptyStringButIgnoresNull() {
        TaskEntity entity = todo();
        entity.setStartDate("2026-07-20");
        when(mapper.selectById("t1")).thenReturn(entity);
        when(mapper.updateById(any(TaskEntity.class))).thenReturn(1);

        // null 是「这次不动日期」，空串才是「清空」——否则日期就成了只能改不能删的字段
        TaskDto untouched = service.patch("t1", new PatchTaskRequest(null, null, null, null, null, null, null), "wg");
        assertThat(untouched.start()).isEqualTo("2026-07-20");
        assertThat(untouched.due()).isEqualTo("2026-07-24");

        TaskDto cleared = service.patch("t1", new PatchTaskRequest(null, null, null, null, null, "", null), "wg");

        assertThat(cleared.start()).isEmpty();
        assertThat(cleared.due()).isEqualTo("2026-07-24");
        assertThat(cleared.activity()).extracting(cn.wayuwa.wao.dto.Activity::text).contains("清空了开始日期");
    }

    @Test
    void patchAndSubtaskStatusKeepCoarsePeriodUntilStartIsExplicitlyCleared() {
        TaskEntity entity = todo();
        entity.setStartDate("2026-10-03");
        entity.setDetailJson("{\"schedulePeriod\":\"EVENING\",\"subs\":[{\"id\":\"s1\",\"text\":\"检查\",\"done\":false}]}");
        when(mapper.selectById("t1")).thenReturn(entity);
        when(mapper.updateById(any(TaskEntity.class))).thenReturn(1);

        TaskDto patched = service.patch("t1",
                new PatchTaskRequest("改标题", null, null, null, null, null, "2026-10-10"), "wg");
        assertThat(patched.schedulePeriod()).isEqualTo("EVENING");
        assertThat(patched.due()).isEqualTo("2026-10-10");
        TaskDto updatedSub = service.updateSubtaskStatus("t1", "s1", "已完成",
                patched.subtaskVersion(), "wg");
        assertThat(updatedSub.schedulePeriod()).isEqualTo("EVENING");

        TaskDto cleared = service.patch("t1",
                new PatchTaskRequest(null, null, null, null, null, "", null), "wg");
        assertThat(cleared.start()).isEmpty();
        assertThat(cleared.schedulePeriod()).isNull();
        assertThat(cleared.due()).isEqualTo("2026-10-10");
    }

    @Test
    void legacyFullSavePreservesCoarsePeriodButExactTimeAndClearedDateRemoveIt() {
        TaskEntity entity = todo();
        entity.setStartDate("2026-10-03");
        entity.setDetailJson("{\"schedulePeriod\":\"EVENING\",\"subs\":[]}");
        when(mapper.selectById("t1")).thenReturn(entity);
        when(mapper.updateById(any(TaskEntity.class))).thenReturn(1);
        TaskDto read = service.get("t1", "wg");
        TaskDto oldClient = read.withSchedule(read.start(), null, null, null);

        TaskDto legacySaved = service.replace("t1", oldClient, "wg");
        assertThat(legacySaved.schedulePeriod()).isEqualTo("EVENING");
        assertThat(legacySaved.due()).isEqualTo(read.due());
        TaskDto exactSaved = service.replace("t1", oldClient.withSchedule(read.start(),
                "2026-10-03T19:00", "2026-10-03T20:00", "EVENING"), "wg");
        assertThat(exactSaved.schedulePeriod()).isNull();
        assertThat(exactSaved.startAt()).isEqualTo("2026-10-03T19:00");
        TaskDto cleared = service.replace("t1", oldClient.withSchedule("", null, null, null), "wg");
        assertThat(cleared.schedulePeriod()).isNull();
        assertThat(cleared.due()).isEqualTo(read.due());
        assertThatThrownBy(() -> service.replace("t1", oldClient.withSchedule(read.start(),
                null, null, "MIDNIGHT"), "wg")).isInstanceOf(BadRequestException.class);
    }

    @Test
    void chatCollectedTaskCarriesTheSourceTag() {
        when(mapper.insert(any(TaskEntity.class))).thenReturn(1);

        TaskDto dto = service.createFromChat("p1", "语音里冒出来的想法", "语音里冒出来的想法，完整一段。",
                "wd", "群聊快速收集");

        assertThat(dto.status()).isEqualTo("待办");
        assertThat(dto.owner()).isEqualTo("wd");
        assertThat(dto.due()).isNull();
        assertThat(dto.custom()).extracting(cn.wayuwa.wao.dto.CustomProp::value).containsExactly("群聊快速收集");
        verify(taskNotifier, never()).notifyTaskCreated(any(), any(), any(), any(), any(), any());
    }

    @Test
    void editedChatMessageUpdatesOnlySourceManagedFields() {
        TaskEntity entity = todo();
        TaskEntity stored = todo();
        stored.setTitle("完善后的标题");
        stored.setDescription("完善后的正文\n\n![飞书图片](/api/images/img1/raw)");
        when(mapper.selectById("t1")).thenReturn(entity, stored);
        when(mapper.updateChatSourceFields(eq("t1"), any(), any())).thenReturn(1);

        TaskDto updated = service.updateFromChat("t1", "完善后的标题",
                "完善后的正文\n\n![飞书图片](/api/images/img1/raw)", "wg");

        assertThat(updated.title()).isEqualTo("完善后的标题");
        assertThat(updated.desc()).contains("/api/images/img1/raw");
        assertThat(updated.status()).isEqualTo("待办");
        assertThat(updated.owner()).isEqualTo("wg");
        assertThat(updated.steps()).hasSize(1);
        assertThat(stored.getDetailJson()).contains("\"steps\"");
        verify(mapper, never()).updateById(any(TaskEntity.class));
    }

    @Test
    void createProducesTodoTask() {
        when(mapper.insert(any(TaskEntity.class))).thenReturn(1);

        TaskDto dto = service.create(new CreateTaskRequest("整理证件盒", "p2", "P1", "wd", "2026-07-30", null, null));

        assertThat(dto.id()).startsWith("t");
        assertThat(dto.status()).isEqualTo("待办");
        assertThat(dto.pr()).isEqualTo("P1");
        assertThat(dto.owner()).isEqualTo("wd");
        assertThat(dto.createdAt()).isNotBlank();
        assertThat(dto.activity()).isNotEmpty();
    }

    @Test
    void createWithoutDueLeavesTaskUnscheduled() {
        when(mapper.insert(any(TaskEntity.class))).thenReturn(1);

        TaskDto dto = service.create(new CreateTaskRequest("不排期的任务", "p2", "P2", "wd", "", null, null));

        assertThat(dto.due()).isNull();
    }

    @Test
    void createAndPatchKeepPdcaHistoryInTaskDetail() {
        when(mapper.insert(any(TaskEntity.class))).thenReturn(1);
        PdcaCycle cycle = new PdcaCycle("pc1", "一周跑三次", "", "", null,
                "2026-08-11T09:00:00+08:00", null);

        TaskDto created = service.create(new CreateTaskRequest(
                "恢复跑步", "p2", "P1", "wg", "2026-08-18", null, null,
                null, null, null, List.of(cycle)), "wg");

        assertThat(created.pdcaCycles()).containsExactly(cycle);

        TaskEntity stored = todo();
        stored.setDetailJson("{\"activity\":[],\"pdcaCycles\":[{\"id\":\"pc1\","
                + "\"plan\":\"一周跑三次\",\"check\":\"\",\"act\":\"\","
                + "\"startedAt\":\"2026-08-11T09:00:00+08:00\"}]}");
        when(mapper.selectById("t1")).thenReturn(stored);
        when(mapper.updateById(any(TaskEntity.class))).thenReturn(1);

        TaskDto patched = service.patch("t1",
                new PatchTaskRequest(null, "进行中", null, null, null, null, null), "wg");

        assertThat(patched.pdcaCycles()).hasSize(1);
        assertThat(patched.pdcaCycles().get(0).plan()).isEqualTo("一周跑三次");
    }

    @Test
    void createRejectsInvalidOrIncompleteClosedPdcaCycle() {
        PdcaCycle invalidOutcome = new PdcaCycle("pc1", "计划", "", "", "差不多",
                "2026-08-11T09:00:00+08:00", null);
        PdcaCycle incompleteReview = new PdcaCycle("pc2", "计划", "", "继续", "达成",
                "2026-08-11T09:00:00+08:00", "2026-08-12T09:00:00+08:00");

        assertThatThrownBy(() -> service.create(new CreateTaskRequest(
                "无效结果", "p2", "P1", "wg", "2026-08-18", null, null,
                null, null, null, List.of(invalidOutcome))))
                .isInstanceOf(BadRequestException.class).hasMessageContaining("结果只能是");
        assertThatThrownBy(() -> service.create(new CreateTaskRequest(
                "不完整闭环", "p2", "P1", "wg", "2026-08-18", null, null,
                null, null, null, List.of(incompleteReview))))
                .isInstanceOf(BadRequestException.class).hasMessageContaining("必须包含");
    }

    @Test
    void createPersistsValidCalendarRangeAndRejectsBackwardsRange() {
        when(mapper.insert(any(TaskEntity.class))).thenReturn(1);

        TaskDto dto = service.create(new CreateTaskRequest(
                "上午体检", "p2", "P1", "wg", "2026-08-01", null, null, null,
                "2026-08-01T10:00", "2026-08-01T11:30"));

        assertThat(dto.startAt()).isEqualTo("2026-08-01T10:00");
        assertThat(dto.endAt()).isEqualTo("2026-08-01T11:30");
        assertThatThrownBy(() -> service.create(new CreateTaskRequest(
                "错误时段", "p2", "P1", "wg", "2026-08-01", null, null, null,
                "2026-08-01T11:00", "2026-08-01T10:00")))
                .isInstanceOf(BadRequestException.class)
                .hasMessageContaining("结束时间晚于开始时间");
    }

    @Test
    void createRecordsCreatorSeparatelyFromOwner() {
        when(mapper.insert(any(TaskEntity.class))).thenReturn(1);

        TaskDto dto = service.create(new CreateTaskRequest("整理证件盒", "p2", "P1", "wd", "2026-07-30", null, null), "wg");

        assertThat(dto.owner()).isEqualTo("wd");
        assertThat(dto.createdBy()).isEqualTo("wg");
    }

    @Test
    void getThrowsWhenMissing() {
        when(mapper.selectById("nope")).thenReturn(null);
        assertThatThrownBy(() -> service.get("nope")).isInstanceOf(NotFoundException.class);
    }

    @Test
    void listHidesTasksFromProjectsTheMemberCannotAccess() {
        TaskEntity visible = todo();
        TaskEntity hidden = todo();
        hidden.setId("t2");
        hidden.setProjectId("private-project");
        when(mapper.selectList(any())).thenReturn(List.of(visible));
        when(projects.visibleProjectIds("wg")).thenReturn(Set.of("p1"));

        assertThat(service.list("wg")).extracting(TaskDto::id).containsExactly("t1");
        verify(projects, times(1)).visibleProjectIds("wg");
        verify(projects, never()).get(any(), eq("wg"));
        @SuppressWarnings("unchecked")
        ArgumentCaptor<QueryWrapper<TaskEntity>> query = ArgumentCaptor.forClass(QueryWrapper.class);
        verify(mapper).selectList(query.capture());
        assertThat(query.getValue().getTargetSql()).contains("project_id IN");
    }

    @Test
    void listRestrictsToPersonalInboxWhenMemberHasNoVisibleProjects() {
        when(projects.visibleProjectIds("wg")).thenReturn(Set.of());
        assertThat(service.list("wg")).isEmpty();
        @SuppressWarnings("unchecked")
        ArgumentCaptor<QueryWrapper<TaskEntity>> query = ArgumentCaptor.forClass(QueryWrapper.class);
        verify(mapper).selectList(query.capture());
        assertThat(query.getValue().getTargetSql()).contains("project_id =").contains("owner_id =").doesNotContain(" OR ");
        assertThat(query.getValue().getParamNameValuePairs().values()).contains("", "wg");
    }

    @Test
    void getDoesNotRevealTaskFromAnInvisibleProject() {
        when(mapper.selectById("t1")).thenReturn(todo());
        when(projects.get("p1", "wd")).thenThrow(new NotFoundException("项目不存在：p1"));

        assertThatThrownBy(() -> service.get("t1", "wd"))
                .isInstanceOf(NotFoundException.class)
                .hasMessageContaining("任务不存在");
    }

    /** 一条已有评论的任务，detail 里带 id。 */
    private TaskEntity withComment() {
        TaskEntity e = todo();
        e.setDetailJson("{\"comments\":[{\"id\":\"c1\",\"who\":\"wg\",\"time\":\"2026-07-25T10:00:00+08:00\","
                + "\"text\":\"原始内容\"}],\"activity\":[]}");
        return e;
    }

    @Test
    void updateCommentRewritesTextAndKeepsAuthorAndTime() {
        TaskEntity e = withComment();
        when(mapper.selectById("t1")).thenReturn(e);
        when(mapper.updateById(any(TaskEntity.class))).thenReturn(1);

        var updated = service.updateComment("t1", "c1", "wg", "  改过的内容  ");

        assertThat(updated.text()).isEqualTo("改过的内容");
        assertThat(updated.id()).isEqualTo("c1");
        assertThat(updated.who()).isEqualTo("wg");
        assertThat(updated.time()).isEqualTo("2026-07-25T10:00:00+08:00");
        assertThat(service.get("t1").activity().get(0).text()).contains("修改了评论");
    }

    @Test
    void deleteCommentRemovesIt() {
        TaskEntity e = withComment();
        when(mapper.selectById("t1")).thenReturn(e);
        when(mapper.updateById(any(TaskEntity.class))).thenReturn(1);

        service.deleteComment("t1", "c1", "wg");

        assertThat(service.get("t1").comments()).isEmpty();
    }

    @Test
    void cannotTouchSomeoneElsesComment() {
        when(mapper.selectById("t1")).thenReturn(withComment());
        when(mapper.updateById(any(TaskEntity.class))).thenReturn(1);

        assertThatThrownBy(() -> service.updateComment("t1", "c1", "wd", "偷改"))
                .isInstanceOf(BadRequestException.class).hasMessageContaining("自己的评论");
        assertThatThrownBy(() -> service.deleteComment("t1", "c1", "wd"))
                .isInstanceOf(BadRequestException.class);
    }

    @Test
    void legacyCommentWithoutIdIsAddressedByIndex() {
        TaskEntity e = todo();
        e.setDetailJson("{\"comments\":[{\"who\":\"wg\",\"time\":\"昨天 21:40\",\"text\":\"老评论\"}],\"activity\":[]}");
        when(mapper.selectById("t1")).thenReturn(e);
        when(mapper.updateById(any(TaskEntity.class))).thenReturn(1);

        var updated = service.updateComment("t1", "0", "wg", "补充说明");

        assertThat(updated.text()).isEqualTo("补充说明");
    }

    @Test
    void updateCommentRejectsBlankText() {
        when(mapper.selectById("t1")).thenReturn(withComment());

        assertThatThrownBy(() -> service.updateComment("t1", "c1", "wg", "   "))
                .isInstanceOf(BadRequestException.class);
    }

    @Test
    void deleteRemovesTheTask() {
        when(mapper.selectById("t1")).thenReturn(todo());

        when(projects.get("p1", "wg")).thenReturn(null);
        service.delete("t1", "wg");

        verify(mapper).deleteById("t1");
    }

    @Test
    void deleteThrowsWhenMissing() {
        when(mapper.selectById("nope")).thenReturn(null);
        assertThatThrownBy(() -> service.delete("nope", "wg")).isInstanceOf(NotFoundException.class);
    }

    @Test
    void chatSourceDeletionIsIdempotent() {
        when(mapper.deleteById("t1")).thenReturn(1, 0);

        assertThat(service.deleteFromChat("t1")).isTrue();
        assertThat(service.deleteFromChat("t1")).isFalse();
    }

    @Test
    void addCommentPersistsAndNotifiesFeishu() {
        when(mapper.selectById("t1")).thenReturn(todo());
        when(mapper.updateById(any(TaskEntity.class))).thenReturn(1);
        when(members.list()).thenReturn(List.of(new MemberDto("wg", "娃哥", "哥", "#4358D6", "管理员")));
        when(projects.get("p1")).thenThrow(new NotFoundException("项目不存在"));

        var comment = service.addComment("t1", "wg", "  已验收  ");

        assertThat(comment.text()).isEqualTo("已验收");
        assertThat(comment.time()).endsWith("+08:00");
        verify(notifier).notifyComment(any(TaskDto.class), eq(comment), eq("娃哥"), eq("p1"), eq(List.of()));
    }

    @Test
    void commentOnlyRemindsVisibleMembersAndPreviewRechecksAccess() {
        TaskEntity task = todo();
        when(mapper.selectById("t1")).thenReturn(task);
        when(projects.get("p1", "outside")).thenThrow(new NotFoundException("项目不可见"));
        when(members.list()).thenReturn(List.of());
        var chat = mock(ConversationService.class);
        org.springframework.test.util.ReflectionTestUtils.setField(service, "conversations", chat);
        when(chat.contacts("wg")).thenReturn(List.of(new MemberDto("bob", "小林", "", "", ""),
                new MemberDto("prefix", "小", "", "", ""), new MemberDto("outside", "其他人", "", "", "")));
        var comment = service.addComment("t1", "wg", "请@小林，@小林 再确认。 @其他人");
        verify(chat).sendTaskCommentMention("wg", "bob", "t1", null, comment.id());
        verify(chat, never()).sendTaskCommentMention(eq("wg"), eq("prefix"), anyString(), any(), anyString());
        verify(chat, never()).sendTaskCommentMention(eq("wg"), eq("outside"), anyString(), any(), anyString());
        var source = new cn.wayuwa.wao.mapper.ConversationMapper.TaskCommentSource("t1", null, comment.id(), "wg");
        assertThat(service.previewComment(source, "bob").text()).isEqualTo(comment.text());
        assertThatThrownBy(() -> service.previewComment(source, "outside")).isInstanceOf(NotFoundException.class);
        service.deleteComment("t1", comment.id(), "wg");
        assertThatThrownBy(() -> service.previewComment(source, "bob")).isInstanceOf(NotFoundException.class);
    }

    @Test
    void taskSaveNotifiesOnlyNewCommentsOnTheEmbeddedSubtask() {
        TaskEntity task = todo();
        when(mapper.selectById("t1")).thenReturn(task);
        var chat = mock(ConversationService.class);
        org.springframework.test.util.ReflectionTestUtils.setField(service, "conversations", chat);
        when(chat.contacts("wg")).thenReturn(List.of(new MemberDto("bob", "小林", "", "", "")));
        var comment = new cn.wayuwa.wao.dto.CommentDto("comment-id", "wg", "2026-12-10T10:00:00+08:00", "@小林 麻烦看一下");
        var sub = new Step("子任务", false, "s1", "", List.of(), null, null, null, null, null,
                null, null, null, List.of(comment));
        when(mapper.updateById(any(TaskEntity.class))).thenAnswer(invocation -> {
            task.setDetailJson(invocation.<TaskEntity>getArgument(0).getDetailJson());
            return 1;
        });
        service.replace("t1", dtoWithSubs(List.of(sub)), "wg");
        service.replace("t1", dtoWithSubs(List.of(sub)), "wg");
        verify(chat).sendTaskCommentMention("wg", "bob", "t1", "s1", "comment-id");
        var source = new cn.wayuwa.wao.mapper.ConversationMapper.TaskCommentSource("t1", "s1", "comment-id", "wg");
        assertThat(service.previewComment(source, "bob").title()).isEqualTo("子任务");
    }

    @Test
    void commentUsesLatestLockedTaskAndDoesNotRewriteOtherColumns() throws Exception {
        TaskEntity stale = todo();
        TaskEntity current = withComment();
        current.setTitle("另一窗口的新标题");
        when(mapper.selectById("t1")).thenReturn(stale);
        org.mockito.Mockito.doReturn(current).when(mapper).lockById("t1");
        when(members.list()).thenReturn(List.of());
        when(projects.get("p1")).thenThrow(new NotFoundException("项目不存在"));

        service.addComment("t1", "wg", "新评论");

        var comments = new ObjectMapper().readTree(current.getDetailJson()).path("comments");
        assertThat(comments.size()).isEqualTo(2);
        assertThat(comments.get(0).path("text").asText()).isEqualTo("原始内容");
        assertThat(comments.get(1).path("text").asText()).isEqualTo("新评论");
        assertThat(current.getTitle()).isEqualTo("另一窗口的新标题");
        verify(mapper).updateDetail(eq("t1"), anyString());
        verify(mapper, never()).updateById(any(TaskEntity.class));
    }

    @Test
    void commentWritesRecheckOwnershipOnLockedTask() {
        TaskEntity stale = todo(); stale.setProjectId(""); stale.setOwnerId("wg");
        TaskEntity reassigned = withComment(); reassigned.setProjectId(""); reassigned.setOwnerId("wd");
        when(mapper.selectById("t1")).thenReturn(stale);
        org.mockito.Mockito.doReturn(reassigned).when(mapper).lockById("t1");
        assertThatThrownBy(() -> service.addComment("t1", "wg", "新评论")).isInstanceOf(NotFoundException.class);
        assertThatThrownBy(() -> service.updateComment("t1", "c1", "wg", "修改")).isInstanceOf(NotFoundException.class);
        assertThatThrownBy(() -> service.deleteComment("t1", "c1", "wg")).isInstanceOf(NotFoundException.class);
        verify(mapper, never()).updateDetail(anyString(), anyString());
    }

    /**
     * 活动时间线记的是真实时刻和真实操作人。
     *
     * <p>原来一律写「你……」和「刚刚」：娃哥看娃弟改的记录也显示成「你」，
     * 而且过多久都是「刚刚」——两条都是用户报的 bug。
     */
    @Test
    void activityCarriesTheRealActorAndTimestamp() {
        when(mapper.selectById("t1")).thenReturn(todo());
        when(mapper.updateById(any(TaskEntity.class))).thenReturn(1);

        TaskDto dto = service.patch("t1", new PatchTaskRequest(null, "进行中", null, null, null, null, null), "wd");

        var latest = dto.activity().get(0);
        assertThat(latest.text()).isEqualTo("将状态改为「进行中」").doesNotContain("你");
        assertThat(latest.by()).isEqualTo("wd");
        assertThat(latest.time()).matches("\\d{4}-\\d{2}-\\d{2}T.*").endsWith("+08:00");
    }

    /** 新建任务的第一条活动同样记下创建人，而不是含糊的「你创建了任务」。 */
    @Test
    void createdActivityNamesTheCreator() {
        when(mapper.insert(any(TaskEntity.class))).thenReturn(1);

        TaskDto dto = service.create(new CreateTaskRequest("整理证件盒", "p2", "P1", "wd", "2026-07-30", null, null), "wg");

        assertThat(dto.activity().get(0).text()).isEqualTo("创建了任务");
        assertThat(dto.activity().get(0).by()).isEqualTo("wg");
    }

    /** 前端按同一个本地 id 重试 PUT：首次补齐创建人，第二次更新而不是再插入一条。 */
    @Test
    void putUpsertKeepsCreatorAndIsIdempotentByTaskId() {
        TaskDto request = dtoWithoutCreator("local-task-1");
        TaskEntity existing = todo();
        existing.setId("local-task-1");
        existing.setCreatedBy("wg");
        when(mapper.selectById("local-task-1")).thenReturn(null, existing);
        when(mapper.insert(any(TaskEntity.class))).thenReturn(1);
        when(mapper.updateById(any(TaskEntity.class))).thenReturn(1);

        TaskDto created = service.replace("local-task-1", request, "wg");
        existing.setCreatedAt(LocalDateTime.parse(created.createdAt()));
        TaskDto retried = service.replace("local-task-1", request, "wg");

        assertThat(created.createdBy()).isEqualTo("wg");
        assertThat(retried.createdBy()).isEqualTo("wg");
        assertThat(retried.createdAt()).isEqualTo(created.createdAt());
        verify(mapper, times(1)).insert(any(TaskEntity.class));
        verify(mapper, times(1)).updateById(any(TaskEntity.class));
    }

    /** 娃哥往娃弟建的任务里加子任务：通知要带上娃哥，并 @ 到娃弟。 */
    @Test
    void newSubtasksNotifyTheCreatorAndOwnerButNotTheOperator() {
        TaskEntity previous = todo();
        previous.setCreatedBy("wd");
        previous.setOwnerId("wd");
        when(mapper.selectById("t1")).thenReturn(previous);
        when(mapper.updateById(any(TaskEntity.class))).thenReturn(1);
        when(projects.get("p1")).thenThrow(new NotFoundException("项目不存在：p1"));
        when(projects.get("p1", "wg")).thenReturn(null);
        when(members.list()).thenReturn(List.of(
                new MemberDto("wg", "娃哥", "哥", "#4358D6", "管理员"),
                new MemberDto("wd", "娃弟", "弟", "#2E9E6B", "成员")));
        when(taskNotifier.feishuOpenId("wd")).thenReturn("ou_wd");

        service.replace("t1", dtoWithSubs(List.of(new cn.wayuwa.wao.dto.Step("扫描身份证", false, "s1", "", List.of()))), "wg");

        verify(taskNotifier).notifySubtasksAdded("t1", "p1", "设计任务详情抽屉交互稿", "p1",
                List.of("扫描身份证"), "娃哥", "娃弟", List.of("ou_wd"));
    }

    /** 任务分组跟着任务一起写透，局部更新别的字段时不会被抹掉。 */
    @Test
    void taskGroupSurvivesReplaceAndPatch() {
        TaskEntity entity = todo();
        when(mapper.selectById("t1")).thenReturn(entity);
        when(mapper.updateById(any(TaskEntity.class))).thenReturn(1);
        when(projects.get("p1")).thenThrow(new NotFoundException("项目不存在：p1"));
        when(projects.get("p1", "wg")).thenReturn(null);

        TaskDto saved = service.replace("t1", dtoWithGroup("tg-domain"), "wg");
        assertThat(saved.groupId()).isEqualTo("tg-domain");

        // 改状态这类局部更新不该顺手把分组抹掉
        entity.setDetailJson("{\"activity\":[],\"groupId\":\"tg-domain\"}");
        TaskDto patched = service.patch("t1", new PatchTaskRequest(null, "进行中", null, null, null, null, null), "wg");
        assertThat(patched.groupId()).isEqualTo("tg-domain");
    }

    /** 人工 HTML 关联写进任务详情，后续局部更新不能顺手抹掉。 */
    @Test
    void hostedPageLinksSurviveReplaceAndPatch() {
        TaskEntity entity = todo();
        when(mapper.selectById("t1")).thenReturn(entity);
        when(mapper.updateById(any(TaskEntity.class))).thenReturn(1);
        when(projects.get("p1")).thenThrow(new NotFoundException("项目不存在：p1"));
        when(projects.get("p1", "wg")).thenReturn(null);
        TaskDto dto = new TaskDto(
                "t1", "关联 HTML", "p1", "待办", "P2", "wg", List.of(), null,
                "2026-09-03", null, "", List.of(), List.of(), List.of(), List.of(), List.of(),
                List.of(), List.of(), List.of(), List.of(), "wg", null, null, null, null, List.of(),
                "2026-09-03T10:00:00", List.of("page-manual-1"));

        TaskDto saved = service.replace("t1", dto, "wg");
        assertThat(saved.hostedPages()).containsExactly("page-manual-1");

        entity.setDetailJson("{\"activity\":[],\"hostedPages\":[\"page-manual-1\"]}");
        TaskDto patched = service.patch("t1",
                new PatchTaskRequest(null, "进行中", null, null, null, null, null), "wg");
        assertThat(patched.hostedPages()).containsExactly("page-manual-1");
    }

    private TaskDto dtoWithSubs(List<cn.wayuwa.wao.dto.Step> subs) {
        return new TaskDto("t1", "设计任务详情抽屉交互稿", "p1", "待办", "P0", "wd", List.of(), null,
                "2026-07-24", null, "desc", List.of(), subs, List.of(), List.of(), List.of(), List.of(),
                List.of(), List.of(), List.of(), "wd", null, null);
    }

    private TaskDto dtoWithGroup(String groupId) {
        return new TaskDto("t1", "设计任务详情抽屉交互稿", "p1", "待办", "P0", "wg", List.of(), null,
                "2026-07-24", null, "desc", List.of(), List.of(), List.of(), List.of(), List.of(), List.of(),
                List.of(), List.of(), List.of(), "wg", null, groupId);
    }

    private TaskDto dtoWithoutCreator(String id) {
        return new TaskDto(id, "弱网重试任务", "p1", "待办", "P2", "wg", List.of(), null,
                "2026-08-13", null, "", List.of(), List.of(), List.of(), List.of(), List.of(),
                List.of(), List.of(), List.of(), List.of(), null, null, null);
    }

    @Test
    @SuppressWarnings("unchecked")
    void listAndVisibleTasksByIdsUseExplicitProjectionAndChunkOver500Ids() {
        when(projects.visibleProjectIds("wg")).thenReturn(Set.of("p1"));
        TaskEntity entity = todo();
        when(mapper.selectList(any())).thenReturn(List.of(entity));

        List<TaskDto> listed = service.list("wg", true, null);
        assertThat(listed).hasSize(1);
        assertThat(listed.get(0).steps()).hasSize(1);

        ArgumentCaptor<QueryWrapper<TaskEntity>> listCaptor = ArgumentCaptor.forClass(QueryWrapper.class);
        verify(mapper, times(1)).selectList(listCaptor.capture());
        assertThat(listCaptor.getValue().getSqlSelect())
                .contains("id", "parent_task_id", "sort_order", "title", "project_id", "detail_json", "completed_at");

        // 空集合 / 全空白 ID 早返，不触发查库
        assertThat(service.visibleTasksByIds("wg", List.of())).isEmpty();
        assertThat(service.visibleTasksByIds("wg", java.util.Arrays.asList(null, "", "   "))).isEmpty();
        verify(mapper, times(1)).selectList(any());

        // 1005 个去重 ID 拆分为 500 + 500 + 5 三次批量查库
        java.util.List<String> manyIds = new java.util.ArrayList<>();
        java.util.Map<String, TaskEntity> byId = new java.util.HashMap<>();
        for (int i = 0; i < 1005; i++) {
            String tid = "t-" + i;
            manyIds.add(tid);
            TaskEntity row = todo();
            row.setId(tid);
            row.setTitle("任务-" + i);
            byId.put(tid, row);
        }
        manyIds.add("t-0"); // 重复 ID 应去重
        when(mapper.selectList(any())).thenAnswer(inv -> {
            QueryWrapper<TaskEntity> qw = inv.getArgument(0);
            qw.getSqlSegment();
            java.util.List<TaskEntity> matched = new java.util.ArrayList<>();
            for (Object val : qw.getParamNameValuePairs().values()) {
                if (val instanceof String s && byId.containsKey(s)) matched.add(byId.get(s));
            }
            return matched;
        });

        var result = service.visibleTasksByIds("wg", manyIds);
        assertThat(result).hasSize(1005);
        assertThat(result.get("t-1004").title()).isEqualTo("任务-1004");

        ArgumentCaptor<QueryWrapper<TaskEntity>> batchCaptor = ArgumentCaptor.forClass(QueryWrapper.class);
        verify(mapper, times(4)).selectList(batchCaptor.capture()); // 1 次 list + 3 次分片
        assertThat(batchCaptor.getAllValues().subList(1, 4)).allSatisfy(qw ->
                assertThat(qw.getSqlSelect()).contains("id", "detail_json", "completed_at"));
    }

    @Test
    @SuppressWarnings("unchecked")
    void visibleTaskIdsAndListEtagKeepLightweightProjectionAndChunkLargeProjectScope() {
        java.util.Set<String> manyProjects = new java.util.LinkedHashSet<>();
        for (int i = 0; i < 505; i++) manyProjects.add("p-" + i);
        when(projects.visibleProjectIds("wg")).thenReturn(manyProjects);
        when(mapper.selectList(any())).thenReturn(List.of());

        service.visibleTaskIds("wg");
        service.listEtag("wg", true, null, "");

        ArgumentCaptor<QueryWrapper<TaskEntity>> captor = ArgumentCaptor.forClass(QueryWrapper.class);
        verify(mapper, times(2)).selectList(captor.capture());
        assertThat(captor.getAllValues().get(0).getSqlSelect()).isEqualTo("id");
        assertThat(captor.getAllValues().get(1).getSqlSelect())
                .doesNotContain("detail_json")
                .doesNotContain("description")
                .contains("id", "updated_at", "completed_at");
        // >500 项目集合被拆成两个 IN 子句 OR 连接
        String segment = captor.getAllValues().get(0).getSqlSegment();
        assertThat(segment).contains("project_id IN").contains(" OR project_id IN");
    }
}
