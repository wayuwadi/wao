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
import cn.wayuwa.wao.dto.RequestMetricOverviewDto;
import cn.wayuwa.wao.service.HttpRequestMetricService;
import java.time.LocalDateTime;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class HttpRequestMetricControllerTest {

    private final HttpRequestMetricService metrics = mock(HttpRequestMetricService.class);
    private final CurrentMember currentMember = mock(CurrentMember.class);
    private MockMvc mvc;

    @BeforeEach
    void setup() {
        when(currentMember.accountId(any())).thenReturn("acc-1");
        when(currentMember.idOr(any(), eq("wg"))).thenReturn("wg");
        mvc = MockMvcBuilders.standaloneSetup(new HttpRequestMetricController(metrics, currentMember)).build();
    }

    @Test
    void overviewSupportsEtag304InvalidationParamAndAccountIsolation() throws Exception {
        LocalDateTime now = LocalDateTime.of(2026, 12, 31, 18, 30);
        RequestMetricOverviewDto overview1 = new RequestMetricOverviewDto(
                24, now, 120, 42, 110, 2, 0, List.of(), List.of());
        RequestMetricOverviewDto overview2 = new RequestMetricOverviewDto(
                24, now.plusMinutes(1), 135, 38, 95, 1, 0, List.of(), List.of());

        when(metrics.overview("wg", 24)).thenReturn(overview1);
        when(metrics.overview("wg", 48)).thenReturn(overview1);

        // First 200 + strong ETag + Cache-Control: private, no-cache
        MvcResult first = mvc.perform(get("/api/request-metrics/overview").queryParam("hours", "24"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data.totalRequests").value(120))
                .andReturn();
        String etag = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(first.getResponse().getHeader(HttpHeaders.CACHE_CONTROL))
                .contains("private").contains("no-cache");

        // Matching If-None-Match -> 304 Not Modified with empty body and identical ETag
        MvcResult cached = mvc.perform(get("/api/request-metrics/overview")
                        .queryParam("hours", "24")
                        .header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, etag))
                .andExpect(content().string(""))
                .andReturn();
        assertThat(cached.getResponse().getHeader(HttpHeaders.CACHE_CONTROL))
                .contains("private").contains("no-cache");

        // Different query parameter -> 200 with distinct ETag
        String hours48Etag = mvc.perform(get("/api/request-metrics/overview")
                        .queryParam("hours", "48")
                        .header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(hours48Etag).isNotBlank().isNotEqualTo(etag);

        // Content change -> 200 with new ETag
        when(metrics.overview("wg", 24)).thenReturn(overview2);
        MvcResult updated = mvc.perform(get("/api/request-metrics/overview")
                        .queryParam("hours", "24")
                        .header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.totalRequests").value(135))
                .andReturn();
        String updatedEtag = updated.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(updatedEtag).isNotBlank().isNotEqualTo(etag);

        // Account switch with identical payload -> must not hit 304
        when(currentMember.accountId(any())).thenReturn("acc-2");
        when(currentMember.idOr(any(), eq("wg"))).thenReturn("wd");
        when(metrics.overview("wd", 24)).thenReturn(overview2);

        String switchedEtag = mvc.perform(get("/api/request-metrics/overview")
                        .queryParam("hours", "24")
                        .header(HttpHeaders.IF_NONE_MATCH, updatedEtag))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(switchedEtag).isNotBlank().isNotEqualTo(updatedEtag);
    }
}
