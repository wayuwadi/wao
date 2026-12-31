package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.dto.TaskDto;
import cn.wayuwa.wao.service.TaskChangeStream;
import jakarta.servlet.http.HttpServletRequest;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.bind.annotation.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.assertj.core.api.Assertions.assertThat;

class TaskChangeStreamTest {
    @RestController static class Writes {
        @PutMapping("/api/task-labels/test") ApiResponse<String> write() { return ApiResponse.ok("saved"); }
        @PutMapping("/api/tasks/failed") ApiResponse<Void> failed() { return ApiResponse.fail(409,"conflict"); }
        @PostMapping("/api/tasks") ApiResponse<TaskDto> create() {
            return ApiResponse.ok(new TaskDto("t101", "新任务", "p1", "待办", "P2", "first",
                    List.of(), null, null, null, "", List.of(), List.of(), List.of(), List.of(),
                    List.of(), List.of(), List.of(), List.of(), List.of(), "first", null, null, null, null, List.of()));
        }
        @PatchMapping("/api/tasks/{id}") ApiResponse<String> patch(@PathVariable String id) { return ApiResponse.ok(id); }
        @DeleteMapping("/api/tasks/{id}") ApiResponse<Void> remove(@PathVariable String id) { return ApiResponse.ok(null); }
        @PostMapping("/api/tasks/{id}/comments") ApiResponse<String> comment(@PathVariable String id) { return ApiResponse.ok("c1"); }
        @PostMapping("/api/tasks/{id}/subs/{subId}/promote") ApiResponse<List<String>> promote(
                @PathVariable String id, @PathVariable String subId) { return ApiResponse.ok(List.of(id, "t202")); }
        @PutMapping("/api/tasks/{id}/children/order") ApiResponse<List<String>> reorderChildren(
                @PathVariable String id) { return ApiResponse.ok(List.of(id, "t202")); }
    }
    @Test void successfulWritesNotifyOnlyTheAuthenticatedMemberAndFailedWritesStayQuiet() throws Exception {
        var member=mock(CurrentMember.class);
        when(member.id(any())).thenAnswer(call -> ((HttpServletRequest)call.getArgument(0)).getHeader("Test-Member"));
        var stream=new TaskChangeStream();
        try {
            var mvc=MockMvcBuilders.standaloneSetup(new TaskChangeController(member,stream),new Writes())
                    .setControllerAdvice(new TaskChangeAdvice(member,stream)).build();
            var first=mvc.perform(get("/api/task-changes").header("Test-Member","first")).andReturn();
            var second=mvc.perform(get("/api/task-changes").header("Test-Member","second")).andReturn();
            assertThat(first.getResponse().getContentAsString()).contains("event:ready");
            mvc.perform(put("/api/task-labels/test").header("Test-Member","first"));
            assertThat(first.getResponse().getContentAsString()).contains("event:changed\ndata:refresh");
            assertThat(second.getResponse().getContentAsString()).doesNotContain("event:changed");
            mvc.perform(put("/api/tasks/failed").header("Test-Member","second"));
            assertThat(second.getResponse().getContentAsString()).doesNotContain("event:changed");
            stream.heartbeat();
            assertThat(second.getResponse().getContentAsString()).contains("event:heartbeat");
        } finally { stream.close(); }
    }

    @Test void singleTaskWritesEmitIncrementalPayloadWhileMultiTaskWritesFallbackToRefresh() throws Exception {
        var member = mock(CurrentMember.class);
        when(member.id(any())).thenAnswer(call -> ((HttpServletRequest) call.getArgument(0)).getHeader("Test-Member"));
        var stream = new TaskChangeStream();
        try {
            var mvc = MockMvcBuilders.standaloneSetup(new TaskChangeController(member, stream), new Writes())
                    .setControllerAdvice(new TaskChangeAdvice(member, stream)).build();
            var sub = mvc.perform(get("/api/task-changes").header("Test-Member", "first")).andReturn();

            mvc.perform(post("/api/tasks").header("Test-Member", "first"));
            mvc.perform(patch("/api/tasks/t202").header("Test-Member", "first"));
            mvc.perform(post("/api/tasks/t202/comments").header("Test-Member", "first"));
            mvc.perform(delete("/api/tasks/t303").header("Test-Member", "first"));
            mvc.perform(post("/api/tasks/t202/subs/s1/promote").header("Test-Member", "first"));
            mvc.perform(put("/api/tasks/t202/children/order").header("Test-Member", "first"));

            String body = sub.getResponse().getContentAsString();
            assertThat(body).contains("event:changed\ndata:{\"taskId\":\"t101\",\"action\":\"upsert\"}");
            assertThat(body).contains("event:changed\ndata:{\"taskId\":\"t202\",\"action\":\"upsert\"}");
            assertThat(body).contains("event:changed\ndata:{\"taskId\":\"t303\",\"action\":\"delete\"}");
            assertThat(body).endsWith("event:changed\ndata:refresh\n\n");
        } finally {
            stream.close();
        }
    }
}
