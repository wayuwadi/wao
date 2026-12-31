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
import cn.wayuwa.wao.dto.SystemPeriodicReportDto;
import cn.wayuwa.wao.dto.SystemReportSettingsDto;
import cn.wayuwa.wao.service.SystemPeriodicReportService;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class SystemPeriodicReportControllerTest {

    private final SystemPeriodicReportService service = mock(SystemPeriodicReportService.class);
    private final CurrentMember currentMember = mock(CurrentMember.class);
    private MockMvc mvc;

    @BeforeEach
    void setup() {
        when(currentMember.accountId(any())).thenReturn("acc-1");
        when(currentMember.id(any())).thenReturn("wg");
        mvc = MockMvcBuilders.standaloneSetup(new SystemPeriodicReportController(service, currentMember)).build();
    }

    @Test
    void overviewAndSettingsSupportEtag304InvalidationAndAccountIsolation() throws Exception {
        LocalDate anchor = LocalDate.of(2026, 12, 31);
        LocalDateTime generated = LocalDateTime.of(2026, 12, 31, 18, 0);
        SystemPeriodicReportDto report1 = new SystemPeriodicReportDto(
                "DAY", "2026-12-31", "2026-12-31 日报", anchor, anchor,
                3, 12, 4, 8, 2, 1, 5, 5, 0, 5, 12000L,
                List.of(), List.of(), List.of("TASKS", "AI_RUNS"), generated, "完整覆盖");
        SystemPeriodicReportDto report2 = new SystemPeriodicReportDto(
                "DAY", "2026-12-31", "2026-12-31 日报", anchor, anchor,
                3, 13, 4, 9, 3, 1, 6, 6, 0, 6, 15000L,
                List.of(), List.of(), List.of("TASKS", "AI_RUNS"), generated.plusMinutes(5), "完整覆盖");
        SystemReportSettingsDto settings1 = new SystemReportSettingsDto(
                true, "08:00", 24, List.of("DAY", "WEEK"), List.of("TASKS"));
        SystemReportSettingsDto settings2 = new SystemReportSettingsDto(
                true, "09:00", 12, List.of("DAY", "WEEK", "MONTH"), List.of("TASKS", "AI_RUNS"));

        when(service.overview("DAY", anchor)).thenReturn(report1);
        when(service.overview("WEEK", anchor)).thenReturn(report1);
        when(service.settings()).thenReturn(settings1);

        // GET /api/system-reports
        MvcResult firstOverview = mvc.perform(get("/api/system-reports")
                        .queryParam("period", "DAY").queryParam("anchorDate", "2026-12-31"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data.taskTotal").value(12))
                .andReturn();
        String overviewEtag = firstOverview.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(overviewEtag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(firstOverview.getResponse().getHeader(HttpHeaders.CACHE_CONTROL))
                .contains("private").contains("no-cache");

        MvcResult cachedOverview = mvc.perform(get("/api/system-reports")
                        .queryParam("period", "DAY").queryParam("anchorDate", "2026-12-31")
                        .header(HttpHeaders.IF_NONE_MATCH, overviewEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, overviewEtag))
                .andExpect(content().string(""))
                .andReturn();
        assertThat(cachedOverview.getResponse().getHeader(HttpHeaders.CACHE_CONTROL))
                .contains("private").contains("no-cache");

        // Different query param must not hit 304 even with same payload
        String weekEtag = mvc.perform(get("/api/system-reports")
                        .queryParam("period", "WEEK").queryParam("anchorDate", "2026-12-31")
                        .header(HttpHeaders.IF_NONE_MATCH, overviewEtag))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(weekEtag).isNotBlank().isNotEqualTo(overviewEtag);

        // Content change returns 200 with new ETag
        when(service.overview("DAY", anchor)).thenReturn(report2);
        MvcResult updatedOverview = mvc.perform(get("/api/system-reports")
                        .queryParam("period", "DAY").queryParam("anchorDate", "2026-12-31")
                        .header(HttpHeaders.IF_NONE_MATCH, overviewEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.taskTotal").value(13))
                .andReturn();
        String updatedOverviewEtag = updatedOverview.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(updatedOverviewEtag).isNotBlank().isNotEqualTo(overviewEtag);

        // GET /api/system-reports/settings
        MvcResult firstSettings = mvc.perform(get("/api/system-reports/settings"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data.refreshTime").value("08:00"))
                .andReturn();
        String settingsEtag = firstSettings.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(settingsEtag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(firstSettings.getResponse().getHeader(HttpHeaders.CACHE_CONTROL))
                .contains("private").contains("no-cache");

        MvcResult cachedSettings = mvc.perform(get("/api/system-reports/settings")
                        .header(HttpHeaders.IF_NONE_MATCH, settingsEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, settingsEtag))
                .andExpect(content().string(""))
                .andReturn();
        assertThat(cachedSettings.getResponse().getHeader(HttpHeaders.CACHE_CONTROL))
                .contains("private").contains("no-cache");

        when(service.settings()).thenReturn(settings2);
        MvcResult updatedSettings = mvc.perform(get("/api/system-reports/settings")
                        .header(HttpHeaders.IF_NONE_MATCH, settingsEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.refreshTime").value("09:00"))
                .andReturn();
        String updatedSettingsEtag = updatedSettings.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(updatedSettingsEtag).isNotBlank().isNotEqualTo(settingsEtag);

        // Switch account with identical payloads -> must not hit 304
        when(currentMember.accountId(any())).thenReturn("acc-2");
        when(currentMember.id(any())).thenReturn("wd");

        assertThat(mvc.perform(get("/api/system-reports")
                        .queryParam("period", "DAY").queryParam("anchorDate", "2026-12-31")
                        .header(HttpHeaders.IF_NONE_MATCH, updatedOverviewEtag))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG))
                .isNotEqualTo(updatedOverviewEtag);
        assertThat(mvc.perform(get("/api/system-reports/settings")
                        .header(HttpHeaders.IF_NONE_MATCH, updatedSettingsEtag))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG))
                .isNotEqualTo(updatedSettingsEtag);
    }
}
