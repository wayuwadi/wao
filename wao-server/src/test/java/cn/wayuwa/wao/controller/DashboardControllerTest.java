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

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.dto.AiQuotaHistoryDto;
import cn.wayuwa.wao.dto.AiRunTrendItem;
import cn.wayuwa.wao.dto.AiUsageInsightsDto;
import cn.wayuwa.wao.dto.DashboardSummaryDto;
import cn.wayuwa.wao.dto.EngineUsageItem;
import cn.wayuwa.wao.dto.TaskTrendItem;
import cn.wayuwa.wao.service.DashboardService;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class DashboardControllerTest {

    private final DashboardService service = mock(DashboardService.class);
    private final CurrentMember currentMember = mock(CurrentMember.class);
    private MockMvc mvc;

    @BeforeEach
    void setup() {
        when(currentMember.accountId(any())).thenReturn("acc-1");
        when(currentMember.id(any())).thenReturn("m1");
        mvc = MockMvcBuilders.standaloneSetup(new DashboardController(service, currentMember)).build();
    }

    @Test
    void summarySupportsEtag304InvalidationAndAccountIsolation() throws Exception {
        when(service.summary()).thenReturn(new DashboardSummaryDto(12, 1, 2, 5, 4, 1));

        MvcResult first = mvc.perform(get("/api/dashboard/summary"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data.totalRuns").value(12))
                .andReturn();

        String etag = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertStrongPrivateNoCache(first, etag);

        MvcResult notModified = mvc.perform(get("/api/dashboard/summary")
                        .header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, etag))
                .andExpect(content().string(""))
                .andReturn();
        assertPrivateNoCache(notModified);

        // Underlying data changed -> 200 with new ETag
        when(service.summary()).thenReturn(new DashboardSummaryDto(13, 1, 2, 6, 5, 1));
        MvcResult updated = mvc.perform(get("/api/dashboard/summary")
                        .header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.totalRuns").value(13))
                .andReturn();
        String updatedEtag = updated.getResponse().getHeader(HttpHeaders.ETAG);
        assertStrongPrivateNoCache(updated, updatedEtag);
        assertThat(updatedEtag).isNotEqualTo(etag);

        // Switch account -> must not hit 304 even with identical payload
        when(currentMember.accountId(any())).thenReturn("acc-2");
        when(currentMember.id(any())).thenReturn("m2");
        MvcResult otherAccount = mvc.perform(get("/api/dashboard/summary")
                        .header(HttpHeaders.IF_NONE_MATCH, updatedEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.totalRuns").value(13))
                .andReturn();
        String otherEtag = otherAccount.getResponse().getHeader(HttpHeaders.ETAG);
        assertStrongPrivateNoCache(otherAccount, otherEtag);
        assertThat(otherEtag).isNotEqualTo(updatedEtag);
    }

    @Test
    void allDashboardReadEndpointsSupportEtagAnd304() throws Exception {
        when(service.aiRunTrend(30)).thenReturn(List.of(
                new AiRunTrendItem("2026-12-31", 4, 3, 1, 0, 3, 1000, 500, 200, 1500)));
        when(service.aiRunTrend(7)).thenReturn(List.of(
                new AiRunTrendItem("2026-12-31", 4, 3, 1, 0, 3, 1000, 500, 200, 1500)));
        when(service.taskTrend(7)).thenReturn(List.of(new TaskTrendItem("2026-12-31", 3, 2)));
        when(service.engineUsage()).thenReturn(List.of(new EngineUsageItem("codex", "Codex", 8)));
        when(service.quotaHistory(30)).thenReturn(new AiQuotaHistoryDto(2, List.of(), List.of(), List.of()));
        when(service.usageInsights(30)).thenReturn(new AiUsageInsightsDto(
                30, 10, 9, 8, 8, 7, 5, 4, 12000L, 1000L, 2400L, 1, 500L, 120L, 90L, List.of()));

        String aiRuns30Etag = verifyRoundTrip("/api/dashboard/ai-runs?days=30");
        // Different query parameter must not match 304 even if payload happens to be equal
        MvcResult aiRuns7 = mvc.perform(get("/api/dashboard/ai-runs")
                        .param("days", "7")
                        .header(HttpHeaders.IF_NONE_MATCH, aiRuns30Etag))
                .andExpect(status().isOk())
                .andReturn();
        assertThat(aiRuns7.getResponse().getHeader(HttpHeaders.ETAG)).isNotEqualTo(aiRuns30Etag);

        verifyRoundTrip("/api/dashboard/tasks?days=7");
        verifyRoundTrip("/api/dashboard/engines");
        verifyRoundTrip("/api/dashboard/quota-history?days=30");
        verifyRoundTrip("/api/dashboard/usage-insights?days=30");
    }

    private String verifyRoundTrip(String url) throws Exception {
        MvcResult first = mvc.perform(get(url))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andReturn();
        String etag = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertStrongPrivateNoCache(first, etag);

        MvcResult cached = mvc.perform(get(url).header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, etag))
                .andExpect(content().string(""))
                .andReturn();
        assertPrivateNoCache(cached);
        return etag;
    }

    private static void assertStrongPrivateNoCache(MvcResult result, String etag) {
        assertThat(etag).isNotBlank().startsWith("\"").endsWith("\"");
        assertPrivateNoCache(result);
    }

    private static void assertPrivateNoCache(MvcResult result) {
        String cacheControl = result.getResponse().getHeader(HttpHeaders.CACHE_CONTROL);
        assertThat(cacheControl).contains("private").contains("no-cache");
    }
}
