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
import cn.wayuwa.wao.dto.FunctionHealthOverviewDto;
import cn.wayuwa.wao.service.FunctionHealthService;
import java.time.LocalDateTime;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class FunctionHealthControllerTest {

    private final FunctionHealthService service = mock(FunctionHealthService.class);
    private final CurrentMember currentMember = mock(CurrentMember.class);
    private MockMvc mvc;

    @BeforeEach
    void setup() {
        when(currentMember.accountId(any())).thenReturn("acc-1");
        when(currentMember.id(any())).thenReturn("wg");
        mvc = MockMvcBuilders.standaloneSetup(new FunctionHealthController(service, currentMember)).build();
    }

    @Test
    void overviewSupportsEtag304InvalidationAndAccountIsolation() throws Exception {
        LocalDateTime now = LocalDateTime.of(2026, 12, 31, 18, 0);
        FunctionHealthOverviewDto overview1 = new FunctionHealthOverviewDto(30, now, 42L, List.of());
        FunctionHealthOverviewDto overview2 = new FunctionHealthOverviewDto(30, now.plusMinutes(2), 43L, List.of());

        when(service.overview("wg")).thenReturn(overview1);

        // First 200 + strong ETag + Cache-Control: private, no-cache
        MvcResult first = mvc.perform(get("/api/function-health"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data.recentOpens").value(42))
                .andReturn();
        String etag = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(first.getResponse().getHeader(HttpHeaders.CACHE_CONTROL))
                .contains("private").contains("no-cache");

        // Matching If-None-Match -> 304 Not Modified + empty body + identical ETag
        MvcResult cached = mvc.perform(get("/api/function-health").header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, etag))
                .andExpect(content().string(""))
                .andReturn();
        assertThat(cached.getResponse().getHeader(HttpHeaders.CACHE_CONTROL))
                .contains("private").contains("no-cache");

        // Content change -> 200 + new ETag
        when(service.overview("wg")).thenReturn(overview2);
        MvcResult updated = mvc.perform(get("/api/function-health").header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.recentOpens").value(43))
                .andReturn();
        String updatedEtag = updated.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(updatedEtag).isNotBlank().isNotEqualTo(etag);

        // Switch account with identical payload -> must not hit 304
        when(currentMember.accountId(any())).thenReturn("acc-2");
        when(currentMember.id(any())).thenReturn("wd");
        when(service.overview("wd")).thenReturn(overview2);

        String switchedEtag = mvc.perform(get("/api/function-health")
                        .header(HttpHeaders.IF_NONE_MATCH, updatedEtag))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(switchedEtag).isNotBlank().isNotEqualTo(updatedEtag);
    }
}
