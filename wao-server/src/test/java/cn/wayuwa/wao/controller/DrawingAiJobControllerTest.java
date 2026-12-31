package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.GlobalExceptionHandler;
import cn.wayuwa.wao.service.DrawingAiJobService;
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

class DrawingAiJobControllerTest {

    private DrawingAiJobService jobs;
    private CurrentMember members;
    private MockMvc mvc;

    @BeforeEach
    void setUp() {
        jobs = mock(DrawingAiJobService.class);
        members = mock(CurrentMember.class);
        mvc = MockMvcBuilders.standaloneSetup(new DrawingAiJobController(jobs, members))
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
    }

    @Test
    void photoAndLayoutJobsSupportAuthEtag304ChangeAndAccountSwitch() throws Exception {
        when(members.id(any())).thenReturn(null);
        mvc.perform(get("/api/drawings/photo-jobs/job-1")).andExpect(status().isUnauthorized());
        mvc.perform(get("/api/drawings/layout-jobs/job-2")).andExpect(status().isUnauthorized());

        when(members.accountId(any())).thenReturn("acc-1");
        when(members.id(any())).thenReturn("m1");

        // 1. GET /api/drawings/photo-jobs/{id}
        var photoQueued = new DrawingAiJobService.View("job-1", "queued", null, null);
        var photoDone = new DrawingAiJobService.View("job-1", "succeeded", "{\"nodes\":[]}", null);
        when(jobs.getPhoto("m1", "job-1")).thenReturn(photoQueued);

        MvcResult p1 = mvc.perform(get("/api/drawings/photo-jobs/job-1"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andReturn();
        String pEtag1 = p1.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(pEtag1).isNotBlank().startsWith("\"").endsWith("\"");

        mvc.perform(get("/api/drawings/photo-jobs/job-1").header(HttpHeaders.IF_NONE_MATCH, pEtag1))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, pEtag1))
                .andExpect(content().bytes(new byte[0]));

        when(jobs.getPhoto("m1", "job-1")).thenReturn(photoDone);
        MvcResult p2 = mvc.perform(get("/api/drawings/photo-jobs/job-1").header(HttpHeaders.IF_NONE_MATCH, pEtag1))
                .andExpect(status().isOk())
                .andReturn();
        String pEtag2 = p2.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(pEtag2).isNotBlank().isNotEqualTo(pEtag1);

        // 2. GET /api/drawings/layout-jobs/{id}
        var layoutRunning = new DrawingAiJobService.View("job-2", "running", null, null);
        var layoutDone = new DrawingAiJobService.View("job-2", "succeeded", "{\"direction\":\"right\"}", null);
        when(jobs.getLayout("m1", "job-2")).thenReturn(layoutRunning);

        MvcResult l1 = mvc.perform(get("/api/drawings/layout-jobs/job-2"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andReturn();
        String lEtag1 = l1.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(lEtag1).isNotBlank();

        mvc.perform(get("/api/drawings/layout-jobs/job-2").header(HttpHeaders.IF_NONE_MATCH, lEtag1))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, lEtag1))
                .andExpect(content().bytes(new byte[0]));

        when(jobs.getLayout("m1", "job-2")).thenReturn(layoutDone);
        MvcResult l2 = mvc.perform(get("/api/drawings/layout-jobs/job-2").header(HttpHeaders.IF_NONE_MATCH, lEtag1))
                .andExpect(status().isOk())
                .andReturn();
        String lEtag2 = l2.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(lEtag2).isNotBlank().isNotEqualTo(lEtag1);

        // Account switch -> must not hit 304
        when(members.accountId(any())).thenReturn("acc-2");
        when(members.id(any())).thenReturn("m2");
        when(jobs.getPhoto("m2", "job-1")).thenReturn(photoDone);
        when(jobs.getLayout("m2", "job-2")).thenReturn(layoutDone);

        MvcResult otherP = mvc.perform(get("/api/drawings/photo-jobs/job-1").header(HttpHeaders.IF_NONE_MATCH, pEtag2))
                .andExpect(status().isOk()).andReturn();
        MvcResult otherL = mvc.perform(get("/api/drawings/layout-jobs/job-2").header(HttpHeaders.IF_NONE_MATCH, lEtag2))
                .andExpect(status().isOk()).andReturn();
        assertThat(otherP.getResponse().getHeader(HttpHeaders.ETAG)).isNotBlank().isNotEqualTo(pEtag2);
        assertThat(otherL.getResponse().getHeader(HttpHeaders.ETAG)).isNotBlank().isNotEqualTo(lEtag2);
    }
}
