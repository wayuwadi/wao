package cn.wayuwa.wao.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.dto.DailyGuidanceDto;
import cn.wayuwa.wao.service.DailyGuidanceService;
import java.time.LocalDate;
import java.time.LocalDateTime;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class DailyGuidanceControllerTest {

    private final DailyGuidanceService service = mock(DailyGuidanceService.class);
    private final CurrentMember currentMember = mock(CurrentMember.class);
    private MockMvc mvc;

    @BeforeEach
    void setup() {
        when(currentMember.accountId(any())).thenReturn("acc-1");
        when(currentMember.idOr(any(), eq("wg"))).thenReturn("wg");
        mvc = MockMvcBuilders.standaloneSetup(new DailyGuidanceController(service, currentMember)).build();
    }

    @Test
    void todaySupportsEtag304InvalidationAndAccountIsolation() throws Exception {
        LocalDate date = LocalDate.of(2026, 12, 31);
        LocalDateTime generatedAt = LocalDateTime.of(2026, 12, 31, 8, 30);
        DailyGuidanceDto guidance1 = new DailyGuidanceDto(date, "READY", "先完成最核心的一件事。", null, generatedAt);
        DailyGuidanceDto guidance2 = new DailyGuidanceDto(date, "READY", "收尾并复盘今日关键产出。", null, generatedAt.plusHours(1));

        when(service.today("wg")).thenReturn(guidance1);

        // First 200 + strong ETag + Cache-Control: private, no-cache
        MvcResult first = mvc.perform(get("/api/daily-guidance"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data.content").value("先完成最核心的一件事。"))
                .andReturn();
        String etag = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(first.getResponse().getHeader(HttpHeaders.CACHE_CONTROL))
                .contains("private").contains("no-cache");

        // Matching If-None-Match -> 304 Not Modified + identical ETag + empty body
        MvcResult cached = mvc.perform(get("/api/daily-guidance").header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, etag))
                .andExpect(content().string(""))
                .andReturn();
        assertThat(cached.getResponse().getHeader(HttpHeaders.CACHE_CONTROL))
                .contains("private").contains("no-cache");

        // Content change -> 200 + new ETag
        when(service.today("wg")).thenReturn(guidance2);
        MvcResult updated = mvc.perform(get("/api/daily-guidance").header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.content").value("收尾并复盘今日关键产出。"))
                .andReturn();
        String updatedEtag = updated.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(updatedEtag).isNotBlank().isNotEqualTo(etag);

        // Switch account with identical payload -> must not hit 304
        when(currentMember.accountId(any())).thenReturn("acc-2");
        when(currentMember.idOr(any(), eq("wg"))).thenReturn("wd");
        when(service.today("wd")).thenReturn(guidance2);

        String switchedEtag = mvc.perform(get("/api/daily-guidance")
                        .header(HttpHeaders.IF_NONE_MATCH, updatedEtag))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(switchedEtag).isNotBlank().isNotEqualTo(updatedEtag);
    }
}
