package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.GlobalExceptionHandler;
import cn.wayuwa.wao.service.TextPolishJobService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

class TextPolishJobControllerTest {

    private TextPolishJobService service;
    private CurrentMember member;
    private MockMvc mvc;

    @BeforeEach
    void setUp() {
        service = mock(TextPolishJobService.class);
        member = mock(CurrentMember.class);
        mvc = MockMvcBuilders.standaloneSetup(new TextPolishJobController(service, member))
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
        when(member.accountId(any())).thenReturn("acc-1");
        when(member.idOr(any(), eq("unknown"))).thenReturn("m1");
    }

    @Test
    void getJobSupportsConditionalEtag304ChangeAndAccountSwitch() throws Exception {
        var running = new TextPolishJobService.Result("pj1", "RUNNING", "AI 正在润色", null, null, "预览片段");
        var done = new TextPolishJobService.Result("pj1", "SUCCEEDED", "润色已完成", "润色后的正文", null, null);
        when(service.get("m1", "pj1")).thenReturn(running);

        MvcResult first = mvc.perform(get("/api/text-polish/jobs/pj1"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andReturn();
        String etag1 = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag1).isNotBlank().startsWith("\"").endsWith("\"");

        mvc.perform(get("/api/text-polish/jobs/pj1").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, etag1))
                .andExpect(content().bytes(new byte[0]));

        when(service.get("m1", "pj1")).thenReturn(done);
        MvcResult second = mvc.perform(get("/api/text-polish/jobs/pj1").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isOk())
                .andReturn();
        String etag2 = second.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag2).isNotBlank().isNotEqualTo(etag1);

        // Account switch -> must not hit 304
        when(member.accountId(any())).thenReturn("acc-2");
        when(member.idOr(any(), eq("unknown"))).thenReturn("m2");
        when(service.get("m2", "pj1")).thenReturn(done);
        MvcResult other = mvc.perform(get("/api/text-polish/jobs/pj1").header(HttpHeaders.IF_NONE_MATCH, etag2))
                .andExpect(status().isOk())
                .andReturn();
        assertThat(other.getResponse().getHeader(HttpHeaders.ETAG)).isNotBlank().isNotEqualTo(etag2);
    }
}
