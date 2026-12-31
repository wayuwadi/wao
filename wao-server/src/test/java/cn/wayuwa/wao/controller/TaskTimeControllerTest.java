package cn.wayuwa.wao.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static org.springframework.test.web.servlet.setup.MockMvcBuilders.standaloneSetup;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.GlobalExceptionHandler;
import cn.wayuwa.wao.service.TaskTimeRule;
import cn.wayuwa.wao.service.TaskTimeService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

class TaskTimeControllerTest {
    private TaskTimeService time;
    private CurrentMember member;
    private MockMvc mvc;

    @BeforeEach
    void setup() {
        time = mock(TaskTimeService.class);
        member = mock(CurrentMember.class);
        mvc = standaloneSetup(new TaskTimeController(time, member))
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
    }

    @Test
    void getSupportsStrongEtag304ContentPathAndAccountIsolation() throws Exception {
        when(member.accountId(any())).thenReturn("acc-1");
        when(member.id(any())).thenReturn("m1");

        TaskTimeRule rule1 = new TaskTimeRule();
        rule1.revision = 1;
        TaskTimeRule rule2 = new TaskTimeRule();
        rule2.revision = 2;

        var state1 = new TaskTimeService.State(rule1, true, "", "t-next-1", "2027-01-01", "09:00", null, null, true);
        var state2 = new TaskTimeService.State(rule2, true, "", "t-next-2", "2027-01-02", "09:30", null, null, true);

        when(time.get("task-1", "m1")).thenReturn(state1);
        when(time.get("task-2", "m1")).thenReturn(state2);

        MvcResult first = mvc.perform(get("/api/task-time/task-1"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data.nextTaskId").value("t-next-1"))
                .andReturn();
        String etag1 = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag1).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(first.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        mvc.perform(get("/api/task-time/task-1").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, etag1))
                .andExpect(content().string(""));

        when(time.get("task-1", "m1")).thenReturn(state2);
        String etag2 = mvc.perform(get("/api/task-time/task-1").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.nextTaskId").value("t-next-2"))
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag2).isNotBlank().isNotEqualTo(etag1);

        String pathEtag = mvc.perform(get("/api/task-time/task-2").header(HttpHeaders.IF_NONE_MATCH, etag2))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(pathEtag).isNotBlank().isNotEqualTo(etag2);

        when(member.accountId(any())).thenReturn("acc-2");
        when(member.id(any())).thenReturn("m2");
        when(time.get("task-1", "m2")).thenReturn(state2);
        String otherEtag = mvc.perform(get("/api/task-time/task-1").header(HttpHeaders.IF_NONE_MATCH, etag2))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(otherEtag).isNotBlank().isNotEqualTo(etag2);
    }
}
