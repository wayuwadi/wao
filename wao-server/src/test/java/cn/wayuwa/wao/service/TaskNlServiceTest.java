package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

import cn.wayuwa.wao.common.ConflictException;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.dto.ProjectDto;
import cn.wayuwa.wao.dto.TaskDto;
import cn.wayuwa.wao.dto.TaskNlDtos.SubmitRequest;
import cn.wayuwa.wao.mapper.TaskMapper;
import cn.wayuwa.wao.mapper.TaskNlJobMapper;
import cn.wayuwa.wao.mapper.TaskNlJobMapper.Job;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.LocalDateTime;
import java.util.HexFormat;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class TaskNlServiceTest {

    private final TaskNlJobMapper jobs = mock(TaskNlJobMapper.class);
    private final AiAssistantService assistant = mock(AiAssistantService.class);
    private final TaskService tasks = mock(TaskService.class);
    private final ProjectService projects = mock(ProjectService.class);
    private final TaskLabelService labels = mock(TaskLabelService.class);
    private final TaskMapper taskMapper = mock(TaskMapper.class);
    private final TaskNlService service = new TaskNlService(
            jobs, assistant, tasks, projects, labels, taskMapper, new ObjectMapper());

    private final String reqId = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    private final String jobId = "tnl" + reqId;
    private final String opKey = "nl-aaaaaaaaaaaaaaaaa";

    @BeforeEach void setup() {
        when(jobs.lockMember("m1")).thenReturn("m1");
        when(assistant.resolveTaskNlCapability(any()))
                .thenReturn(new AiAssistantService.ResolvedCapability("local-codex", "本机 Codex"));
        when(projects.list("m1")).thenReturn(List.of(new ProjectDto(
                "p1", "研发项目", "事业", "进行中", "良好", 0, "m1", List.of("m1"),
                "2026-12-01", null, "私有", "刚刚", "", List.of(), List.of(), List.of(),
                List.of(), List.of(), List.of(), List.of(), null, true, List.of())));
        when(labels.list("m1")).thenReturn(List.of());
        when(tasks.replace(anyString(), any(TaskDto.class), anyString())).thenAnswer(inv -> inv.getArgument(1));
    }

    @Test void submitsCreateJobImmediatelyAndAutoAppliesOnFinish() {
        when(assistant.enqueueTaskNlJob(eq(opKey), contains("明天下午三点整理周报"), eq("local-codex")))
                .thenReturn("ac1");
        when(assistant.readOnlyJobResult(opKey, "ac1"))
                .thenReturn(new AiAssistantService.ReadOnlyJobResult("ac1", "secure_queued", null, null))
                .thenReturn(new AiAssistantService.ReadOnlyJobResult(
                        "ac1", "succeeded", """
                        {"summary":"整理周报","tasks":[{"title":"整理周报","projectId":"p1","pr":"P1","tags":["周报"]}]}
                        """, null));

        var submitted = service.submit("m1", new SubmitRequest(
                reqId, "CREATE", "明天下午三点整理周报", null, null, "p1", "local-codex"));
        assertThat(submitted.status()).isEqualTo("QUEUED");
        assertThat(submitted.id()).isEqualTo(jobId);
        assertThat(submitted.instructionPreview()).isEqualTo("明天下午三点整理周报");
        verify(jobs).insert(argThat(job ->
                job.id().equals(jobId) && TaskNlService.EXEC_PENDING.equals(job.executionStatus())));

        Job pending = new Job(
                jobId, "m1", "CREATE", null, null, "p1", "local-codex", "ac1",
                "hash", "2026-12-04", "明天下午三点整理周报", null, TaskNlService.EXEC_PENDING,
                null, null, null, LocalDateTime.now(), null);
        when(jobs.findByAiRunId("ac1")).thenReturn(pending);
        when(jobs.findByIdForUpdate(jobId)).thenReturn(pending);

        service.onAiRunFinished("ac1");

        verify(tasks).replace(anyString(), argThat(dto ->
                "整理周报".equals(dto.title()) && "p1".equals(dto.project()) && "P1".equals(dto.pr())), eq("m1"));
        verify(labels).save(anyString(), argThat(change -> change.tags().equals(List.of("周报"))), eq("m1"));
        verify(jobs).completeExecution(
                eq(jobId),
                eq(TaskNlService.EXEC_PENDING),
                eq(TaskNlService.EXEC_APPLIED),
                eq("整理周报"),
                contains("整理周报"),
                isNull());

        Job applied = new Job(
                jobId, "m1", "CREATE", null, null, "p1", "local-codex", "ac1",
                "hash", "2026-12-04", "明天下午三点整理周报", null, TaskNlService.EXEC_APPLIED,
                "整理周报", """
                {"createdTasks":[{"id":"t1","title":"整理周报"}],"updatedTaskId":null,"updatedTaskTitle":null,"appliedChanges":["已创建任务「整理周报」"],"warnings":[]}
                """, null, LocalDateTime.now(), LocalDateTime.now());
        when(jobs.findOwned(jobId, "m1")).thenReturn(applied);
        var done = service.get("m1", jobId);
        assertThat(done.status()).isEqualTo("APPLIED");
        assertThat(done.appliedResult()).isNotNull();
        assertThat(done.appliedResult().createdTasks()).extracting("title").containsExactly("整理周报");
    }

    @Test void duplicateRequestReusesExistingJobAndRejectsChangedInstruction() throws Exception {
        String hash = sha256("CREATE|||p1|local-codex|买牛奶");
        Job existing = new Job(
                jobId, "m1", "CREATE", null, null, "p1", "local-codex", "ac1",
                hash, "2026-12-04", "买牛奶", null, TaskNlService.EXEC_PENDING,
                null, null, null, LocalDateTime.now(), null);
        when(jobs.findOwned(jobId, "m1")).thenReturn(existing);
        when(assistant.readOnlyJobResult(opKey, "ac1"))
                .thenReturn(new AiAssistantService.ReadOnlyJobResult("ac1", "provider_running", null, null));

        var reused = service.submit("m1", new SubmitRequest(
                reqId, "CREATE", "买牛奶", null, null, "p1", "local-codex"));
        assertThat(reused.status()).isEqualTo("RUNNING");
        verify(assistant, never()).enqueueTaskNlJob(any(), any(), any());

        assertThatThrownBy(() -> service.submit("m1", new SubmitRequest(
                reqId, "CREATE", "改成了买咖啡", null, null, "p1", "local-codex")))
                .isInstanceOf(ConflictException.class);
    }

    @Test void rejectsMissingTaskOnUpdateAndMapsBadOutputToFailed() {
        when(tasks.get("t-secret", "m1")).thenThrow(new NotFoundException("任务不存在"));
        assertThatThrownBy(() -> service.submit("m1", new SubmitRequest(
                reqId, "UPDATE", "延期到明天", "t-secret", null, "", "local-codex")))
                .isInstanceOf(NotFoundException.class);

        Job pending = new Job(
                jobId, "m1", "UPDATE", "t1", null, "", "local-codex", "ac2",
                "hash", "2026-12-04", "延期到明天", "ev1", TaskNlService.EXEC_PENDING,
                null, null, null, LocalDateTime.now(), null);
        when(jobs.findOwned(jobId, "m1")).thenReturn(pending).thenReturn(new Job(
                jobId, "m1", "UPDATE", "t1", null, "", "local-codex", "ac2",
                "hash", "2026-12-04", "延期到明天", "ev1", TaskNlService.EXEC_FAILED,
                null, null, "AI 输出格式无法解析，请重试", LocalDateTime.now(), LocalDateTime.now()));
        when(jobs.findByIdForUpdate(jobId)).thenReturn(pending);
        when(tasks.get("t1", "m1")).thenReturn(taskDto("t1", "ev1"));
        when(assistant.readOnlyJobResult(opKey, "ac2"))
                .thenReturn(new AiAssistantService.ReadOnlyJobResult("ac2", "succeeded", "不是合法JSON", null));

        var failed = service.get("m1", jobId);
        assertThat(failed.status()).isEqualTo("FAILED");
        assertThat(failed.error()).contains("无法解析");
        verify(jobs).completeExecution(
                eq(jobId), eq(TaskNlService.EXEC_PENDING), eq(TaskNlService.EXEC_FAILED),
                isNull(), isNull(), contains("无法解析"));
    }

    @Test void bindsAlarmsToNewSubtasksInInputOrderAndRejectsInventedTargets() throws Exception {
        when(tasks.get("t1", "m1")).thenReturn(taskDto("t1", "ev1"));
        Job pending = new Job(jobId, "m1", "UPDATE", "t1", null, "", "local-codex", "ac5",
                "hash", "2026-12-04", "拆解并提醒", "ev1", TaskNlService.EXEC_PENDING,
                null, null, null, LocalDateTime.now(), null);
        when(jobs.findByAiRunId("ac5")).thenReturn(pending);
        when(jobs.findByIdForUpdate(jobId)).thenReturn(pending);
        when(assistant.readOnlyJobResult(opKey, "ac5")).thenReturn(new AiAssistantService.ReadOnlyJobResult(
                "ac5", "succeeded", """
                {"alarmAt":"2031-02-04T10:00","subtaskAdds":[
                  {"title":"准备清单","alarmAt":"2031-02-03T09:00","subId":"forged"},
                  {"title":"核对结果","alarmAt":"2031-02-30T25:00"}],
                 "subtaskUpdates":[{"subId":"forged","alarmAt":"2031-02-04T11:00"}]}
                """, null));
        service.onAiRunFinished("ac5");
        var saved = org.mockito.ArgumentCaptor.forClass(TaskDto.class);
        verify(tasks).replace(eq("t1"), saved.capture(), eq("m1"));
        var subs = saved.getValue().subs();
        assertThat(subs).extracting("text").endsWith("准备清单", "核对结果");
        var result = org.mockito.ArgumentCaptor.forClass(String.class);
        verify(jobs).completeExecution(eq(jobId), eq(TaskNlService.EXEC_PENDING), eq(TaskNlService.EXEC_APPLIED),
                anyString(), result.capture(), isNull());
        var applied = new ObjectMapper().readValue(result.getValue(), cn.wayuwa.wao.dto.TaskNlDtos.AppliedResult.class);
        assertThat(applied.alarms()).hasSize(2);
        assertThat(applied.alarms().get(0).subId()).isNull();
        assertThat(applied.alarms().get(1).subId()).isEqualTo(subs.get(subs.size()-2).id()).isNotEqualTo("forged");
        assertThat(applied.warnings()).anyMatch(w -> w.contains("提醒时间无效"));
    }

    @Test void autoAppliesUpdateFieldsLabelsAndProgressComment() {
        when(tasks.get("t1", "m1")).thenReturn(taskDto("t1", "ev1"));
        when(labels.list("m1")).thenReturn(List.of(new TaskLabelService.Labels("t1", "", 2L, List.of("旧标签"))));
        Job pending = new Job(
                jobId, "m1", "UPDATE", "t1", null, "", "local-codex", "ac3",
                "hash", "2026-12-04", "状态改进行中并记录进展", "ev1", TaskNlService.EXEC_PENDING,
                null, null, null, LocalDateTime.now(), null);
        when(jobs.findByAiRunId("ac3")).thenReturn(pending);
        when(jobs.findByIdForUpdate(jobId)).thenReturn(pending);
        when(assistant.readOnlyJobResult(opKey, "ac3")).thenReturn(new AiAssistantService.ReadOnlyJobResult(
                "ac3", "succeeded", """
                {"summary":"改进行中并补充进展","changes":{"status":"进行中"},"progressNote":{"text":"已定位根因"},"tagsToAdd":["根因明确"],"tagsToRemove":["旧标签"]}
                """, null));

        service.onAiRunFinished("ac3");

        verify(tasks).replace(eq("t1"), argThat(dto -> "进行中".equals(dto.status()) && "ev1".equals(dto.editVersion())), eq("m1"));
        verify(labels).save(eq("t1"), argThat(ch -> ch.revision() == 2L && ch.tags().equals(List.of("根因明确"))), eq("m1"));
        verify(tasks).addComment("t1", "m1", "已定位根因");
        verify(jobs).completeExecution(
                eq(jobId), eq(TaskNlService.EXEC_PENDING), eq(TaskNlService.EXEC_APPLIED),
                eq("改进行中并补充进展"), contains("t1"), isNull());
    }

    @Test void pausesUpdateOnVersionConflictAndSupportsResolveAndIdempotentCallbacks() {
        when(tasks.get("t1", "m1")).thenReturn(taskDto("t1", "ev2"));
        Job pending = new Job(
                jobId, "m1", "UPDATE", "t1", null, "", "local-codex", "ac4",
                "hash", "2026-12-04", "延后到明天", "ev1", TaskNlService.EXEC_PENDING,
                null, null, null, LocalDateTime.now(), null);
        when(jobs.findByAiRunId("ac4")).thenReturn(pending);
        when(jobs.findByIdForUpdate(jobId)).thenReturn(pending);
        when(assistant.readOnlyJobResult(opKey, "ac4")).thenReturn(new AiAssistantService.ReadOnlyJobResult(
                "ac4", "succeeded", """
                {"summary":"改高优","changes":{"pr":"P1"}}
                """, null));

        service.onAiRunFinished("ac4");

        verify(tasks, never()).replace(anyString(), any(), anyString());
        verify(jobs).completeExecution(
                eq(jobId), eq(TaskNlService.EXEC_PENDING), eq(TaskNlService.EXEC_CONFLICT),
                eq("改高优"), contains("\"fieldChanges\""), contains("已被更新"));

        // 重复回调到达时，若已非 PENDING 则不再重复处理
        Job conflict = new Job(
                jobId, "m1", "UPDATE", "t1", null, "", "local-codex", "ac4",
                "hash", "2026-12-04", "延后到明天", "ev1", TaskNlService.EXEC_CONFLICT,
                "改高优", """
                {"taskId":"t1","subId":null,"baseEditVersion":"ev1","summary":"改高优","warnings":[],"fieldChanges":[],"descriptionChange":{"mode":"NONE","text":""},"progressNote":null,"subtaskAdds":[],"subtaskUpdates":[],"tagsToAdd":[],"tagsToRemove":[]}
                """, "冲突", LocalDateTime.now(), LocalDateTime.now());
        when(jobs.findByAiRunId("ac4")).thenReturn(conflict);
        service.onAiRunFinished("ac4");
        verify(jobs, times(1)).completeExecution(any(), any(), any(), any(), any(), any());

        Job dismissed = new Job(
                jobId, "m1", "UPDATE", "t1", null, "", "local-codex", "ac4",
                "hash", "2026-12-04", "延后到明天", "ev1", TaskNlService.EXEC_DISMISSED,
                "改高优", conflict.resultJson(), conflict.errorMessage(), LocalDateTime.now(), LocalDateTime.now());
        when(jobs.findOwned(jobId, "m1")).thenReturn(conflict).thenReturn(dismissed);
        var resolved = service.resolveConflict("m1", jobId, "DISMISSED");
        verify(jobs).resolveConflict(jobId, "m1", "DISMISSED");
        assertThat(resolved.status()).isEqualTo("DISMISSED");
    }

    private static TaskDto taskDto(String id, String editVersion) {
        return new TaskDto(
                id, "原任务", "p1", "待办", "P2", "m1", List.of(), "", "", "", "",
                List.of(), List.of(), List.of(), List.of(), List.of(), List.of(), List.of(),
                List.of(), List.of(), "m1", null, null, null, null, List.of(), null, List.of(),
                1L, "sv1", editVersion, null, "task", null, null);
    }

    private static String sha256(String value) throws Exception {
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8));
        return HexFormat.of().formatHex(digest);
    }
}
