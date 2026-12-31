package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.GlobalExceptionHandler;
import cn.wayuwa.wao.dto.TaskNlDtos.JobResult;
import cn.wayuwa.wao.service.TaskNlService;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

class TaskNlControllerTest {

    private TaskNlService service;
    private CurrentMember currentMember;
    private MockMvc mvc;

    @BeforeEach
    void setUp() {
        service = mock(TaskNlService.class);
        currentMember = mock(CurrentMember.class);
        mvc = MockMvcBuilders.standaloneSetup(new TaskNlController(service, currentMember))
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
        when(currentMember.accountId(any())).thenReturn("acc-1");
        when(currentMember.id(any())).thenReturn("m1");
    }

    @Test
    void listAndGetSupportConditionalEtag304ChangeAndAccountSwitch() throws Exception {
        JobResult pending = new JobResult("j1", "PENDING", "CREATE", null, null, "新建待办",
                "cap1", "Codex", null, null, "2026-12-31T10:00:00", null, null, null, null);
        JobResult applied = new JobResult("j1", "APPLIED", "CREATE", null, null, "新建待办",
                "cap1", "Codex", "已创建 1 条", null, "2026-12-31T10:00:00", "2026-12-31T10:00:05", null, null, null);

        // 1. GET /api/task-nl/jobs
        when(service.listRecent("m1")).thenReturn(List.of(pending));
        MvcResult list1 = mvc.perform(get("/api/task-nl/jobs"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andReturn();
        String listEtag1 = list1.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(listEtag1).isNotBlank().startsWith("\"").endsWith("\"");

        mvc.perform(get("/api/task-nl/jobs").header(HttpHeaders.IF_NONE_MATCH, listEtag1))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, listEtag1))
                .andExpect(content().bytes(new byte[0]));

        when(service.listRecent("m1")).thenReturn(List.of(applied));
        MvcResult list2 = mvc.perform(get("/api/task-nl/jobs").header(HttpHeaders.IF_NONE_MATCH, listEtag1))
                .andExpect(status().isOk())
                .andReturn();
        String listEtag2 = list2.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(listEtag2).isNotBlank().isNotEqualTo(listEtag1);

        // 2. GET /api/task-nl/jobs/{id}
        when(service.get("m1", "j1")).thenReturn(pending);
        MvcResult get1 = mvc.perform(get("/api/task-nl/jobs/j1"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andReturn();
        String getEtag1 = get1.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(getEtag1).isNotBlank();

        mvc.perform(get("/api/task-nl/jobs/j1").header(HttpHeaders.IF_NONE_MATCH, getEtag1))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, getEtag1))
                .andExpect(content().bytes(new byte[0]));

        when(service.get("m1", "j1")).thenReturn(applied);
        MvcResult get2 = mvc.perform(get("/api/task-nl/jobs/j1").header(HttpHeaders.IF_NONE_MATCH, getEtag1))
                .andExpect(status().isOk())
                .andReturn();
        String getEtag2 = get2.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(getEtag2).isNotBlank().isNotEqualTo(getEtag1);

        // Account switch -> must not hit 304
        when(currentMember.accountId(any())).thenReturn("acc-2");
        when(currentMember.id(any())).thenReturn("m2");
        when(service.listRecent("m2")).thenReturn(List.of(applied));
        when(service.get("m2", "j1")).thenReturn(applied);

        MvcResult otherList = mvc.perform(get("/api/task-nl/jobs").header(HttpHeaders.IF_NONE_MATCH, listEtag2))
                .andExpect(status().isOk()).andReturn();
        MvcResult otherGet = mvc.perform(get("/api/task-nl/jobs/j1").header(HttpHeaders.IF_NONE_MATCH, getEtag2))
                .andExpect(status().isOk()).andReturn();
        assertThat(otherList.getResponse().getHeader(HttpHeaders.ETAG)).isNotBlank().isNotEqualTo(listEtag2);
        assertThat(otherGet.getResponse().getHeader(HttpHeaders.ETAG)).isNotBlank().isNotEqualTo(getEtag2);
    }
}
