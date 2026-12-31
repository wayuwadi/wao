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
import cn.wayuwa.wao.service.RoutineService;
import java.time.LocalDate;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class RoutineControllerTest {

    private final RoutineService routineService = mock(RoutineService.class);
    private final CurrentMember currentMember = mock(CurrentMember.class);
    private MockMvc mvc;

    @BeforeEach
    void setup() {
        when(currentMember.accountId(any())).thenReturn("acc-1");
        when(currentMember.id(any())).thenReturn("m1");
        mvc = MockMvcBuilders.standaloneSetup(new RoutineController(routineService, currentMember)).build();
    }

    @Test
    void stateAndCalendarDatesSupportEtag304InvalidationAndAccountIsolation() throws Exception {
        RoutineService.State state1 = new RoutineService.State("2026-12-31", "2026-12", List.of(), List.of(), List.of());
        RoutineService.State state2 = new RoutineService.State("2026-12-31", "2026-12", List.of(), List.of(),
                List.of(new RoutineService.Log("h1", "2026-12-31", 1L, 1, 1, "done")));
        when(routineService.state("m1", "2026-12")).thenReturn(state1);

        // GET /api/routines
        MvcResult firstState = mvc.perform(get("/api/routines").queryParam("month", "2026-12"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data.month").value("2026-12"))
                .andReturn();
        String stateEtag = firstState.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(stateEtag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(firstState.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        MvcResult cachedState = mvc.perform(get("/api/routines").queryParam("month", "2026-12")
                        .header(HttpHeaders.IF_NONE_MATCH, stateEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, stateEtag))
                .andExpect(content().string(""))
                .andReturn();
        assertThat(cachedState.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        when(routineService.state("m1", "2026-12")).thenReturn(state2);
        MvcResult updatedState = mvc.perform(get("/api/routines").queryParam("month", "2026-12")
                        .header(HttpHeaders.IF_NONE_MATCH, stateEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.logs[0].habitId").value("h1"))
                .andReturn();
        String updatedStateEtag = updatedState.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(updatedStateEtag).isNotBlank().isNotEqualTo(stateEtag);

        // GET /api/routines/calendar-dates
        List<RoutineService.DateEvent> dates1 = List.of(new RoutineService.DateEvent("r1", "元旦倒计时", "🎉", "2027-01-01"));
        List<RoutineService.DateEvent> dates2 = List.of(
                new RoutineService.DateEvent("r1", "元旦倒计时", "🎉", "2027-01-01"),
                new RoutineService.DateEvent("r2", "春节", "🧧", "2027-02-06"));
        LocalDate from = LocalDate.of(2027, 1, 1);
        LocalDate to = LocalDate.of(2027, 2, 28);
        when(routineService.calendarDates("m1", from, to)).thenReturn(dates1);

        MvcResult firstDates = mvc.perform(get("/api/routines/calendar-dates")
                        .queryParam("from", "2027-01-01").queryParam("to", "2027-02-28"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data[0].id").value("r1"))
                .andReturn();
        String datesEtag = firstDates.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(datesEtag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(firstDates.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        MvcResult cachedDates = mvc.perform(get("/api/routines/calendar-dates")
                        .queryParam("from", "2027-01-01").queryParam("to", "2027-02-28")
                        .header(HttpHeaders.IF_NONE_MATCH, datesEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, datesEtag))
                .andExpect(content().string(""))
                .andReturn();
        assertThat(cachedDates.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        when(routineService.calendarDates("m1", from, to)).thenReturn(dates2);
        MvcResult updatedDates = mvc.perform(get("/api/routines/calendar-dates")
                        .queryParam("from", "2027-01-01").queryParam("to", "2027-02-28")
                        .header(HttpHeaders.IF_NONE_MATCH, datesEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[1].id").value("r2"))
                .andReturn();
        String updatedDatesEtag = updatedDates.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(updatedDatesEtag).isNotBlank().isNotEqualTo(datesEtag);

        // Switch account with identical payloads -> must not hit 304
        when(currentMember.accountId(any())).thenReturn("acc-2");
        when(currentMember.id(any())).thenReturn("m2");
        when(routineService.state("m2", "2026-12")).thenReturn(state2);
        when(routineService.calendarDates("m2", from, to)).thenReturn(dates2);

        assertThat(mvc.perform(get("/api/routines").queryParam("month", "2026-12")
                        .header(HttpHeaders.IF_NONE_MATCH, updatedStateEtag))
                .andExpect(status().isOk()).andReturn().getResponse().getHeader(HttpHeaders.ETAG))
                .isNotEqualTo(updatedStateEtag);
        assertThat(mvc.perform(get("/api/routines/calendar-dates")
                        .queryParam("from", "2027-01-01").queryParam("to", "2027-02-28")
                        .header(HttpHeaders.IF_NONE_MATCH, updatedDatesEtag))
                .andExpect(status().isOk()).andReturn().getResponse().getHeader(HttpHeaders.ETAG))
                .isNotEqualTo(updatedDatesEtag);
    }
}
