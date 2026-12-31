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
import cn.wayuwa.wao.dto.LifeReviewDto;
import cn.wayuwa.wao.dto.LifeReviewHistoryDto;
import cn.wayuwa.wao.service.LifeReviewService;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class LifeReviewControllerTest {

    private final LifeReviewService service = mock(LifeReviewService.class);
    private final CurrentMember currentMember = mock(CurrentMember.class);
    private MockMvc mvc;

    @BeforeEach
    void setup() {
        when(currentMember.accountId(any())).thenReturn("acc-1");
        when(currentMember.idOr(any(), eq("unknown"))).thenReturn("m1");
        mvc = MockMvcBuilders.standaloneSetup(new LifeReviewController(service, currentMember)).build();
    }

    @Test
    void overviewAndHistorySupportEtag304InvalidationAndAccountIsolation() throws Exception {
        LocalDate anchor = LocalDate.of(2026, 12, 31);
        LocalDate start = LocalDate.of(2026, 12, 28);
        LocalDate end = LocalDate.of(2027, 1, 3);
        LifeReviewDto overview1 = new LifeReviewDto("WEEK", "2026-W53", "2026年第53周", start, end,
                5, 2, 4, List.of(), null, LocalDateTime.of(2026, 12, 31, 18, 0), "资料覆盖完整");
        LifeReviewDto overview2 = new LifeReviewDto("WEEK", "2026-W53", "2026年第53周", start, end,
                6, 3, 5, List.of(), null, LocalDateTime.of(2026, 12, 31, 19, 0), "资料覆盖完整");
        when(service.overview("m1", "WEEK", anchor)).thenReturn(overview1);

        // GET /api/life-reviews
        MvcResult firstOverview = mvc.perform(get("/api/life-reviews")
                        .queryParam("period", "WEEK").queryParam("anchorDate", "2026-12-31"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data.taskCount").value(5))
                .andReturn();
        String overviewEtag = firstOverview.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(overviewEtag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(firstOverview.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        MvcResult cachedOverview = mvc.perform(get("/api/life-reviews")
                        .queryParam("period", "WEEK").queryParam("anchorDate", "2026-12-31")
                        .header(HttpHeaders.IF_NONE_MATCH, overviewEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, overviewEtag))
                .andExpect(content().string(""))
                .andReturn();
        assertThat(cachedOverview.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        when(service.overview("m1", "WEEK", anchor)).thenReturn(overview2);
        MvcResult updatedOverview = mvc.perform(get("/api/life-reviews")
                        .queryParam("period", "WEEK").queryParam("anchorDate", "2026-12-31")
                        .header(HttpHeaders.IF_NONE_MATCH, overviewEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.taskCount").value(6))
                .andReturn();
        String updatedOverviewEtag = updatedOverview.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(updatedOverviewEtag).isNotBlank().isNotEqualTo(overviewEtag);

        // GET /api/life-reviews/history
        LifeReviewHistoryDto h1 = new LifeReviewHistoryDto("WEEK", "2026-W52", "2026年第52周",
                LocalDate.of(2026, 12, 21), LocalDate.of(2026, 12, 27), LocalDateTime.of(2026, 12, 27, 20, 0), "本周节奏稳定");
        LifeReviewHistoryDto h2 = new LifeReviewHistoryDto("WEEK", "2026-W53", "2026年第53周",
                start, end, LocalDateTime.of(2026, 12, 31, 19, 0), "年底收官顺利");
        when(service.history("m1")).thenReturn(List.of(h1));

        MvcResult firstHistory = mvc.perform(get("/api/life-reviews/history"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data[0].periodKey").value("2026-W52"))
                .andReturn();
        String historyEtag = firstHistory.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(historyEtag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(firstHistory.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        MvcResult cachedHistory = mvc.perform(get("/api/life-reviews/history").header(HttpHeaders.IF_NONE_MATCH, historyEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, historyEtag))
                .andExpect(content().string(""))
                .andReturn();
        assertThat(cachedHistory.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        when(service.history("m1")).thenReturn(List.of(h2, h1));
        MvcResult updatedHistory = mvc.perform(get("/api/life-reviews/history").header(HttpHeaders.IF_NONE_MATCH, historyEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[0].periodKey").value("2026-W53"))
                .andReturn();
        String updatedHistoryEtag = updatedHistory.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(updatedHistoryEtag).isNotBlank().isNotEqualTo(historyEtag);

        // Switch account with identical payloads -> must not hit 304
        when(currentMember.accountId(any())).thenReturn("acc-2");
        when(currentMember.idOr(any(), eq("unknown"))).thenReturn("m2");
        when(service.overview("m2", "WEEK", anchor)).thenReturn(overview2);
        when(service.history("m2")).thenReturn(List.of(h2, h1));

        assertThat(mvc.perform(get("/api/life-reviews")
                        .queryParam("period", "WEEK").queryParam("anchorDate", "2026-12-31")
                        .header(HttpHeaders.IF_NONE_MATCH, updatedOverviewEtag))
                .andExpect(status().isOk()).andReturn().getResponse().getHeader(HttpHeaders.ETAG))
                .isNotEqualTo(updatedOverviewEtag);
        assertThat(mvc.perform(get("/api/life-reviews/history").header(HttpHeaders.IF_NONE_MATCH, updatedHistoryEtag))
                .andExpect(status().isOk()).andReturn().getResponse().getHeader(HttpHeaders.ETAG))
                .isNotEqualTo(updatedHistoryEtag);
    }
}
