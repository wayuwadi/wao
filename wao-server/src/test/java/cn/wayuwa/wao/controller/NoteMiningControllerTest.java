package cn.wayuwa.wao.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static org.springframework.test.web.servlet.setup.MockMvcBuilders.standaloneSetup;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.GlobalExceptionHandler;
import cn.wayuwa.wao.dto.NoteMiningDto;
import cn.wayuwa.wao.service.NoteMiningService;
import java.time.LocalDateTime;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

class NoteMiningControllerTest {
    private NoteMiningService service;
    private CurrentMember member;
    private MockMvc mvc;

    @BeforeEach
    void setup() {
        service = mock(NoteMiningService.class);
        member = mock(CurrentMember.class);
        mvc = standaloneSetup(new NoteMiningController(service, member))
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
    }

    @Test
    void missingMemberReturnsUnauthorized() throws Exception {
        mvc.perform(get("/api/note-mining")).andExpect(status().isUnauthorized());
        verifyNoInteractions(service);
    }

    @Test
    void latestAndRunSupportStrongEtag304ContentChangeAndAccountIsolation() throws Exception {
        when(member.accountId(any())).thenReturn("acc-1");
        when(member.id(any())).thenReturn("m1");

        NoteMiningDto dto1 = new NoteMiningDto(
                new NoteMiningDto.Job("run-1", "SUCCEEDED", "done", 3, LocalDateTime.of(2026, 12, 31, 10, 0)),
                List.of(), List.of());
        NoteMiningDto dto2 = new NoteMiningDto(
                new NoteMiningDto.Job("run-1", "SUCCEEDED", "updated", 4, LocalDateTime.of(2026, 12, 31, 11, 0)),
                List.of(), List.of());

        when(service.latest("m1")).thenReturn(dto1);
        when(service.get("m1", "run-1")).thenReturn(dto1);

        // 1) GET /api/note-mining
        MvcResult rLatest = mvc.perform(get("/api/note-mining"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data.job.id").value("run-1"))
                .andReturn();
        String latestEtag = rLatest.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(latestEtag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(rLatest.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        mvc.perform(get("/api/note-mining").header(HttpHeaders.IF_NONE_MATCH, latestEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, latestEtag))
                .andExpect(content().string(""));

        when(service.latest("m1")).thenReturn(dto2);
        String latestEtag2 = mvc.perform(get("/api/note-mining").header(HttpHeaders.IF_NONE_MATCH, latestEtag))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(latestEtag2).isNotBlank().isNotEqualTo(latestEtag);

        // 2) GET /api/note-mining/runs/{id}
        MvcResult rRun = mvc.perform(get("/api/note-mining/runs/run-1"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data.job.sourceCount").value(3))
                .andReturn();
        String runEtag = rRun.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(runEtag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(rRun.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        mvc.perform(get("/api/note-mining/runs/run-1").header(HttpHeaders.IF_NONE_MATCH, runEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, runEtag))
                .andExpect(content().string(""));

        when(service.get("m1", "run-1")).thenReturn(dto2);
        String runEtag2 = mvc.perform(get("/api/note-mining/runs/run-1").header(HttpHeaders.IF_NONE_MATCH, runEtag))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(runEtag2).isNotBlank().isNotEqualTo(runEtag);

        // Account switch -> must not hit 304 even with identical payload
        when(member.accountId(any())).thenReturn("acc-2");
        when(member.id(any())).thenReturn("m2");
        when(service.latest("m2")).thenReturn(dto2);
        when(service.get("m2", "run-1")).thenReturn(dto2);

        assertThat(mvc.perform(get("/api/note-mining").header(HttpHeaders.IF_NONE_MATCH, latestEtag2))
                .andExpect(status().isOk()).andReturn().getResponse().getHeader(HttpHeaders.ETAG))
                .isNotEqualTo(latestEtag2);
        assertThat(mvc.perform(get("/api/note-mining/runs/run-1").header(HttpHeaders.IF_NONE_MATCH, runEtag2))
                .andExpect(status().isOk()).andReturn().getResponse().getHeader(HttpHeaders.ETAG))
                .isNotEqualTo(runEtag2);
    }
}
