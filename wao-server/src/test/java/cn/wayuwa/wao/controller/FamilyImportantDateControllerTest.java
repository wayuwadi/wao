package cn.wayuwa.wao.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.GlobalExceptionHandler;
import cn.wayuwa.wao.dto.CalendarDateConversionDto;
import cn.wayuwa.wao.dto.FamilyImportantDateCalendarDto;
import cn.wayuwa.wao.dto.FamilyImportantDateDto;
import cn.wayuwa.wao.service.FamilyImportantDateService;
import java.time.LocalDate;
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

@WebMvcTest(controllers = FamilyImportantDateController.class, excludeFilters = @org.springframework.context.annotation.ComponentScan.Filter(type = org.springframework.context.annotation.FilterType.ASSIGNABLE_TYPE, classes = cn.wayuwa.wao.auth.FeishuBotAdminInterceptor.class))
@Import(GlobalExceptionHandler.class)
class FamilyImportantDateControllerTest {
    @Autowired private MockMvc mockMvc;
    @MockBean private FamilyImportantDateService service;
    @MockBean private CurrentMember currentMember;

    @BeforeEach
    void currentMember() {
        when(currentMember.accountId(any())).thenReturn("acc-1");
        when(currentMember.idOr(any(), eq("wg"))).thenReturn("member-a");
    }

    @Test
    void readsAndCreatesOnlyForSessionMember() throws Exception {
        when(service.calendar("member-a", LocalDate.of(2026, 5, 1), LocalDate.of(2026, 5, 31)))
                .thenReturn(new FamilyImportantDateCalendarDto(List.of(), List.of(), true, "提醒将私聊飞书"));
        when(service.create(eq("member-a"), any())).thenReturn(new FamilyImportantDateDto(
                "fid1", "妈妈生日", "1990-05-10", "记得提前订花", true, 3, "08:30"));

        mockMvc.perform(get("/api/calendar/important-dates")
                        .queryParam("from", "2026-05-01").queryParam("to", "2026-05-31"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.reminderChannelAvailable").value(true));
        mockMvc.perform(post("/api/calendar/important-dates")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name":"妈妈生日","eventDate":"1990-05-10","note":"记得提前订花",
                                 "reminderEnabled":true,"reminderDaysBefore":3,"reminderTime":"08:30"}
                                """))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.id").value("fid1"))
                .andExpect(jsonPath("$.data.reminderDaysBefore").value(3));
        verify(service).create(eq("member-a"), any());
    }

    @Test
    void validatesFieldsAndDateWindowAndScopesDelete() throws Exception {
        mockMvc.perform(post("/api/calendar/important-dates")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name":" ","eventDate":"2026-05-10","reminderEnabled":false,
                                 "reminderDaysBefore":31}
                                """))
                .andExpect(status().isBadRequest());
        mockMvc.perform(get("/api/calendar/important-dates")
                        .queryParam("from", "2026-06-01").queryParam("to", "2026-05-01"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.message").value("to 不能早于 from"));
        mockMvc.perform(delete("/api/calendar/important-dates/fid1"))
                .andExpect(status().isOk());
        verify(service).delete("member-a", "fid1");
    }

    @Test
    void calendarAndDateConversionSupportEtag304InvalidationAndAccountIsolation() throws Exception {
        FamilyImportantDateCalendarDto cal1 = new FamilyImportantDateCalendarDto(List.of(), List.of(), true, "提醒将私聊飞书");
        FamilyImportantDateCalendarDto cal2 = new FamilyImportantDateCalendarDto(
                List.of(new FamilyImportantDateDto("fid1", "妈妈生日", "1990-05-10", "订花", true, 3, "08:30")),
                List.of(), true, "提醒将私聊飞书");
        when(service.calendar("member-a", LocalDate.of(2026, 5, 1), LocalDate.of(2026, 5, 31)))
                .thenReturn(cal1);

        MvcResult firstCal = mockMvc.perform(get("/api/calendar/important-dates")
                        .queryParam("from", "2026-05-01").queryParam("to", "2026-05-31"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andReturn();
        String calEtag = firstCal.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(calEtag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(firstCal.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        MvcResult cachedCal = mockMvc.perform(get("/api/calendar/important-dates")
                        .queryParam("from", "2026-05-01").queryParam("to", "2026-05-31")
                        .header(HttpHeaders.IF_NONE_MATCH, calEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, calEtag))
                .andExpect(content().string(""))
                .andReturn();
        assertThat(cachedCal.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        when(service.calendar("member-a", LocalDate.of(2026, 5, 1), LocalDate.of(2026, 5, 31)))
                .thenReturn(cal2);
        MvcResult updatedCal = mockMvc.perform(get("/api/calendar/important-dates")
                        .queryParam("from", "2026-05-01").queryParam("to", "2026-05-31")
                        .header(HttpHeaders.IF_NONE_MATCH, calEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.items[0].id").value("fid1"))
                .andReturn();
        String updatedCalEtag = updatedCal.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(updatedCalEtag).isNotBlank().isNotEqualTo(calEtag);

        // GET /api/calendar/important-dates/date-conversion
        CalendarDateConversionDto conv1 = new CalendarDateConversionDto("2026-02-17", 2026, 1, 1, false, "2026年2月17日", "丙午年正月初一");
        CalendarDateConversionDto conv2 = new CalendarDateConversionDto("2026-02-17", 2026, 1, 1, false, "2026年2月17日", "丙午年正月初一(更新)");
        when(service.fromSolar(LocalDate.of(2026, 2, 17))).thenReturn(conv1);

        MvcResult firstConv = mockMvc.perform(get("/api/calendar/important-dates/date-conversion")
                        .queryParam("calendarType", "SOLAR").queryParam("solarDate", "2026-02-17"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data.lunarLabel").value("丙午年正月初一"))
                .andReturn();
        String convEtag = firstConv.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(convEtag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(firstConv.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        MvcResult cachedConv = mockMvc.perform(get("/api/calendar/important-dates/date-conversion")
                        .queryParam("calendarType", "SOLAR").queryParam("solarDate", "2026-02-17")
                        .header(HttpHeaders.IF_NONE_MATCH, convEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, convEtag))
                .andExpect(content().string(""))
                .andReturn();
        assertThat(cachedConv.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        when(service.fromSolar(LocalDate.of(2026, 2, 17))).thenReturn(conv2);
        MvcResult updatedConv = mockMvc.perform(get("/api/calendar/important-dates/date-conversion")
                        .queryParam("calendarType", "SOLAR").queryParam("solarDate", "2026-02-17")
                        .header(HttpHeaders.IF_NONE_MATCH, convEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.lunarLabel").value("丙午年正月初一(更新)"))
                .andReturn();
        String updatedConvEtag = updatedConv.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(updatedConvEtag).isNotBlank().isNotEqualTo(convEtag);

        // Switch account with identical payloads -> neither endpoint may hit 304
        when(currentMember.accountId(any())).thenReturn("acc-2");
        when(currentMember.idOr(any(), eq("wg"))).thenReturn("member-b");
        when(service.calendar("member-b", LocalDate.of(2026, 5, 1), LocalDate.of(2026, 5, 31)))
                .thenReturn(cal2);

        assertThat(mockMvc.perform(get("/api/calendar/important-dates")
                        .queryParam("from", "2026-05-01").queryParam("to", "2026-05-31")
                        .header(HttpHeaders.IF_NONE_MATCH, updatedCalEtag))
                .andExpect(status().isOk()).andReturn().getResponse().getHeader(HttpHeaders.ETAG))
                .isNotEqualTo(updatedCalEtag);
        assertThat(mockMvc.perform(get("/api/calendar/important-dates/date-conversion")
                        .queryParam("calendarType", "SOLAR").queryParam("solarDate", "2026-02-17")
                        .header(HttpHeaders.IF_NONE_MATCH, updatedConvEtag))
                .andExpect(status().isOk()).andReturn().getResponse().getHeader(HttpHeaders.ETAG))
                .isNotEqualTo(updatedConvEtag);
    }
}
