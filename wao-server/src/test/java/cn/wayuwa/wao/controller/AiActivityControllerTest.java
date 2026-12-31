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
import cn.wayuwa.wao.dto.AiActivityDto;
import cn.wayuwa.wao.dto.AiActivityPageDto;
import cn.wayuwa.wao.service.AiActivityService;
import java.time.OffsetDateTime;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

class AiActivityControllerTest {
    private AiActivityService service;
    private CurrentMember member;
    private MockMvc mvc;

    @BeforeEach
    void setup() {
        service = mock(AiActivityService.class);
        member = mock(CurrentMember.class);
        mvc = standaloneSetup(new AiActivityController(service, member))
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
    }

    @Test
    void pageSupportsStrongEtag304ContentQueryAndAccountIsolation() throws Exception {
        when(member.accountId(any())).thenReturn("acc-1");
        when(member.id(any())).thenReturn("m1");

        OffsetDateTime t1 = OffsetDateTime.parse("2026-12-31T10:00:00+08:00");
        AiActivityDto item1 = new AiActivityDto(
                "act-1", "POLISH", "润色任务", "SUCCESS", "sub", "文字润色",
                "target-1", "preview-1", null, null, null, t1, t1);
        AiActivityDto item2 = new AiActivityDto(
                "act-2", "POLISH", "润色任务2", "SUCCESS", "sub", "文字润色",
                "target-2", "preview-2", null, null, null, t1, t1);
        AiActivityPageDto page1 = new AiActivityPageDto(List.of(item1), 1, 1, 20);
        AiActivityPageDto page1Updated = new AiActivityPageDto(List.of(item1, item2), 2, 1, 20);
        AiActivityPageDto page2 = new AiActivityPageDto(List.of(item2), 2, 2, 20);

        when(service.page("ALL", "ALL", 1, 20)).thenReturn(page1);
        when(service.page("ALL", "ALL", 2, 20)).thenReturn(page2);

        MvcResult first = mvc.perform(get("/api/ai/activities"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data.total").value(1))
                .andReturn();
        String etag1 = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag1).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(first.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        mvc.perform(get("/api/ai/activities").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, etag1))
                .andExpect(content().string(""));

        when(service.page("ALL", "ALL", 1, 20)).thenReturn(page1Updated);
        String etag2 = mvc.perform(get("/api/ai/activities").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.total").value(2))
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag2).isNotBlank().isNotEqualTo(etag1);

        String page2Etag = mvc.perform(get("/api/ai/activities")
                        .param("page", "2")
                        .header(HttpHeaders.IF_NONE_MATCH, etag2))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.page").value(2))
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(page2Etag).isNotBlank().isNotEqualTo(etag2);

        when(member.accountId(any())).thenReturn("acc-2");
        when(member.id(any())).thenReturn("m2");
        String otherEtag = mvc.perform(get("/api/ai/activities").header(HttpHeaders.IF_NONE_MATCH, etag2))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(otherEtag).isNotBlank().isNotEqualTo(etag2);
    }
}
