package cn.wayuwa.wao.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.GlobalExceptionHandler;
import cn.wayuwa.wao.dto.HolidayCalendarDto;
import cn.wayuwa.wao.dto.HolidayEventDto;
import cn.wayuwa.wao.dto.HolidayReminderDto;
import cn.wayuwa.wao.dto.HolidaySettingsDto;
import cn.wayuwa.wao.service.HolidayCalendarService;
import java.time.LocalDate;
import java.time.LocalTime;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

@WebMvcTest(controllers = HolidayController.class, excludeFilters = @org.springframework.context.annotation.ComponentScan.Filter(type = org.springframework.context.annotation.FilterType.ASSIGNABLE_TYPE, classes = cn.wayuwa.wao.auth.FeishuBotAdminInterceptor.class))
@Import(GlobalExceptionHandler.class)
class HolidayControllerTest {
    @Autowired private MockMvc mockMvc;
    @MockBean private HolidayCalendarService service;
    @MockBean private CurrentMember currentMember;

    @BeforeEach
    void currentMember() {
        when(currentMember.accountId(any())).thenReturn("acc-1");
        when(currentMember.idOr(any(), eq("wg"))).thenReturn("wg");
    }

    @Test
    void returnsMemberFilteredHolidayCalendarInApiEnvelope() throws Exception {
        HolidayEventDto event = new HolidayEventDto("holiday-x", "international.mothers-day",
                "2026-05-10", 2026, "母亲节", "INTERNATIONAL", "FESTIVAL", "FAMILY",
                "WAO 稳定公历规则", null, true, false, null);
        when(service.calendar("wg", LocalDate.of(2026, 5, 1), LocalDate.of(2026, 5, 31)))
                .thenReturn(new HolidayCalendarDto(List.of(event), List.of()));

        mockMvc.perform(get("/api/calendar/holidays")
                        .queryParam("from", "2026-05-01").queryParam("to", "2026-05-31"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data.events[0].name").value("母亲节"));
    }

    @Test
    void savesInternationalScopeAndReminder() throws Exception {
        when(service.saveSettings(eq("wg"), any())).thenReturn(
                new HolidaySettingsDto(List.of("FAMILY"), List.of(), true, "提醒将私聊飞书"));
        when(service.saveReminder(eq("wg"), eq("international.mothers-day"), any()))
                .thenReturn(new HolidayReminderDto("international.mothers-day", true, "08:30"));

        mockMvc.perform(put("/api/calendar/holidays/settings")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"selectedInternationalCategories\":[\"FAMILY\"]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.selectedInternationalCategories[0]").value("FAMILY"));
        mockMvc.perform(put("/api/calendar/holidays/international.mothers-day/reminder")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"enabled\":true,\"reminderTime\":\"08:30\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.reminderTime").value("08:30"));
    }

    @Test
    void rejectsInvalidOrOversizedDateWindows() throws Exception {
        mockMvc.perform(get("/api/calendar/holidays")
                        .queryParam("from", "2026-05-31").queryParam("to", "2026-05-01"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.message").value("to 不能早于 from"));
        mockMvc.perform(get("/api/calendar/holidays")
                        .queryParam("from", "2026-01-01").queryParam("to", "2027-02-01"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.message").value("查询区间过长"));
    }

    @Test
    void eventsAndSettingsSupportEtag304InvalidationAndAccountIsolation() throws Exception {
        HolidayEventDto event1 = new HolidayEventDto("holiday-1", "international.mothers-day",
                "2026-05-10", 2026, "母亲节", "INTERNATIONAL", "FESTIVAL", "FAMILY",
                "WAO 稳定公历规则", null, true, false, null);
        HolidayEventDto event2 = new HolidayEventDto("holiday-2", "cn.labour-day",
                "2026-05-01", 2026, "劳动节", "CHINA", "STATUTORY", null,
                "国务院办公厅", "https://www.gov.cn", false, false, null);
        HolidayCalendarDto initialCalendar = new HolidayCalendarDto(List.of(event1), List.of());
        when(service.calendar("wg", LocalDate.of(2026, 5, 1), LocalDate.of(2026, 5, 31)))
                .thenReturn(initialCalendar);

        MvcResult firstEvents = mockMvc.perform(get("/api/calendar/holidays")
                        .queryParam("from", "2026-05-01").queryParam("to", "2026-05-31"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data.events[0].name").value("母亲节"))
                .andReturn();
        String eventsEtag = firstEvents.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(eventsEtag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(firstEvents.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        MvcResult cachedEvents = mockMvc.perform(get("/api/calendar/holidays")
                        .queryParam("from", "2026-05-01").queryParam("to", "2026-05-31")
                        .header(HttpHeaders.IF_NONE_MATCH, eventsEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, eventsEtag))
                .andExpect(content().string(""))
                .andReturn();
        assertThat(cachedEvents.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        // Calendar data changed -> 200 with new ETag
        HolidayCalendarDto updatedCalendar = new HolidayCalendarDto(List.of(event1, event2), List.of());
        when(service.calendar("wg", LocalDate.of(2026, 5, 1), LocalDate.of(2026, 5, 31)))
                .thenReturn(updatedCalendar);
        MvcResult updatedEvents = mockMvc.perform(get("/api/calendar/holidays")
                        .queryParam("from", "2026-05-01").queryParam("to", "2026-05-31")
                        .header(HttpHeaders.IF_NONE_MATCH, eventsEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.events[1].name").value("劳动节"))
                .andReturn();
        String updatedEventsEtag = updatedEvents.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(updatedEventsEtag).isNotBlank().startsWith("\"").endsWith("\"").isNotEqualTo(eventsEtag);

        // Settings GET -> 200, 304, content change -> 200 new ETag
        HolidaySettingsDto settings1 = new HolidaySettingsDto(List.of("FAMILY"), List.of(), true, "飞书私聊");
        when(service.settings("wg")).thenReturn(settings1);
        MvcResult firstSettings = mockMvc.perform(get("/api/calendar/holidays/settings"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data.selectedInternationalCategories[0]").value("FAMILY"))
                .andReturn();
        String settingsEtag = firstSettings.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(settingsEtag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(firstSettings.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        MvcResult cachedSettings = mockMvc.perform(get("/api/calendar/holidays/settings")
                        .header(HttpHeaders.IF_NONE_MATCH, settingsEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, settingsEtag))
                .andExpect(content().string(""))
                .andReturn();
        assertThat(cachedSettings.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        HolidaySettingsDto settings2 = new HolidaySettingsDto(List.of("FAMILY", "CULTURE"), List.of(), true, "飞书私聊");
        when(service.settings("wg")).thenReturn(settings2);
        MvcResult updatedSettings = mockMvc.perform(get("/api/calendar/holidays/settings")
                        .header(HttpHeaders.IF_NONE_MATCH, settingsEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.selectedInternationalCategories[1]").value("CULTURE"))
                .andReturn();
        String updatedSettingsEtag = updatedSettings.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(updatedSettingsEtag).isNotBlank().startsWith("\"").endsWith("\"").isNotEqualTo(settingsEtag);

        // Switch account with identical payloads -> neither endpoint may hit 304
        when(currentMember.accountId(any())).thenReturn("acc-2");
        when(currentMember.idOr(any(), eq("wg"))).thenReturn("wd");
        when(service.calendar("wd", LocalDate.of(2026, 5, 1), LocalDate.of(2026, 5, 31)))
                .thenReturn(updatedCalendar);
        when(service.settings("wd")).thenReturn(settings2);

        MvcResult otherEvents = mockMvc.perform(get("/api/calendar/holidays")
                        .queryParam("from", "2026-05-01").queryParam("to", "2026-05-31")
                        .header(HttpHeaders.IF_NONE_MATCH, updatedEventsEtag))
                .andExpect(status().isOk())
                .andReturn();
        assertThat(otherEvents.getResponse().getHeader(HttpHeaders.ETAG)).isNotEqualTo(updatedEventsEtag);

        MvcResult otherSettings = mockMvc.perform(get("/api/calendar/holidays/settings")
                        .header(HttpHeaders.IF_NONE_MATCH, updatedSettingsEtag))
                .andExpect(status().isOk())
                .andReturn();
        assertThat(otherSettings.getResponse().getHeader(HttpHeaders.ETAG)).isNotEqualTo(updatedSettingsEtag);
    }
}
