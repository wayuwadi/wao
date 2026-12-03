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
    }

    @Test void submitsCreateJobAndPollsToSucceededProposal() {
        when(assistant.enqueueTaskNlJob(eq(opKey), contains("明天下午三点整理周报"), eq("local-codex")))
                .thenReturn("ac1");
        when(assistant.readOnlyJobResult(opKey, "ac1"))
                .thenReturn(new AiAssistantService.ReadOnlyJobResult("ac1", "secure_queued", null, null))
                .thenReturn(new AiAssistantService.ReadOnlyJobResult(
                        "ac1", "succeeded", """
                        {"summary":"整理周报","tasks":[{"title":"整理周报","projectId":"p1","pr":"P1"}]}
                        """, null));

        var submitted = service.submit("m1", new SubmitRequest(
                reqId, "CREATE", "明天下午三点整理周报", null, null, "p1", "local-codex"));
        assertThat(submitted.status()).isEqualTo("QUEUED");
        assertThat(submitted.id()).isEqualTo(jobId);
        verify(jobs).insert(any(Job.class));

        when(jobs.findOwned(jobId, "m1")).thenReturn(new Job(
                jobId, "m1", "CREATE", null, null, "p1", "local-codex", "ac1",
                "hash", "2026-12-03", LocalDateTime.now()));
        var done = service.get("m1", jobId);
        assertThat(done.status()).isEqualTo("SUCCEEDED");
        assertThat(done.createProposal()).isNotNull();
        assertThat(done.createProposal().tasks()).hasSize(1);
        assertThat(done.createProposal().tasks().get(0).title()).isEqualTo("整理周报");
    }

    @Test void duplicateRequestReusesExistingJobAndRejectsChangedInstruction() throws Exception {
        String hash = sha256("CREATE|||p1|local-codex|买牛奶");
        when(jobs.findOwned(jobId, "m1")).thenReturn(new Job(
                jobId, "m1", "CREATE", null, null, "p1", "local-codex", "ac1",
                hash, "2026-12-03", LocalDateTime.now()));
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

    @Test void rejectsUnauthorizedOrMissingTaskOnUpdateAndMapsBadOutputToFailed() {
        when(tasks.get("t-secret", "m1")).thenThrow(new NotFoundException("任务不存在"));
        assertThatThrownBy(() -> service.submit("m1", new SubmitRequest(
                reqId, "UPDATE", "延期到明天", "t-secret", null, "", "local-codex")))
                .isInstanceOf(NotFoundException.class);

        when(jobs.findOwned(jobId, "m1")).thenReturn(new Job(
                jobId, "m1", "UPDATE", "t1", null, "", "local-codex", "ac2",
                "hash", "2026-12-03", LocalDateTime.now()));
        when(tasks.get("t1", "m1")).thenReturn(new TaskDto(
                "t1", "原任务", "p1", "待办", "P2", "m1", List.of(), "", "", "", "",
                List.of(), List.of(), List.of(), List.of(), List.of(), List.of(), List.of(),
                List.of(), List.of(), "m1", null, null, null, null, List.of(), null, List.of(),
                1L, "sv1", "ev1", null, "task", null, null));
        when(assistant.readOnlyJobResult(opKey, "ac2"))
                .thenReturn(new AiAssistantService.ReadOnlyJobResult("ac2", "succeeded", "不是合法JSON", null));

        var failed = service.get("m1", jobId);
        assertThat(failed.status()).isEqualTo("FAILED");
        assertThat(failed.error()).contains("无法解析");
    }

    private static String sha256(String value) throws Exception {
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8));
        return HexFormat.of().formatHex(digest);
    }
}
