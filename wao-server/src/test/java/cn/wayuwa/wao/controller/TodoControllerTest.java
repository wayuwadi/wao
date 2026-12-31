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
import cn.wayuwa.wao.service.TodoDayService;
import cn.wayuwa.wao.service.TodoOperationService;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class TodoControllerTest {

    private final TodoDayService days = mock(TodoDayService.class);
    private final TodoOperationService operations = mock(TodoOperationService.class);
    private final CurrentMember currentMember = mock(CurrentMember.class);
    private final ObjectMapper json = new ObjectMapper().findAndRegisterModules();
    private MockMvc mvc;

    @BeforeEach
    void setup() {
        when(currentMember.accountId(any())).thenReturn("acc-1");
        when(currentMember.id(any())).thenReturn("m1");
        mvc = MockMvcBuilders.standaloneSetup(new TodoController(days, operations, currentMember, json)).build();
    }

    @Test
    void dayEndpointSupportsEtag304InvalidationAndAccountIsolation() throws Exception {
        LocalDate date = LocalDate.parse("2026-12-31");
        var day1 = new TodoDayService.Day(
                date, "2026-01-01T00:00:00Z", "full", List.of(), List.of(),
                new TodoDayService.Summary(3, 1, 2, 1));
        var day2 = new TodoDayService.Day(
                date, "2026-01-01T00:00:00Z", "full", List.of(), List.of(),
                new TodoDayService.Summary(3, 2, 4, 1));
        when(days.day(date, "m1")).thenReturn(day1);

        MvcResult first = mvc.perform(get("/api/todo/days/2026-12-31"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data.summary.finishedCount").value(1))
                .andReturn();
        String etag = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertStrongPrivateNoCache(first, etag);

        MvcResult cached = mvc.perform(get("/api/todo/days/2026-12-31").header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, etag))
                .andExpect(content().string(""))
                .andReturn();
        assertPrivateNoCache(cached);

        // Underlying data changed -> 200 with new ETag
        when(days.day(date, "m1")).thenReturn(day2);
        MvcResult updated = mvc.perform(get("/api/todo/days/2026-12-31").header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.summary.finishedCount").value(2))
                .andReturn();
        String updatedEtag = updated.getResponse().getHeader(HttpHeaders.ETAG);
        assertStrongPrivateNoCache(updated, updatedEtag);
        assertThat(updatedEtag).isNotEqualTo(etag);

        // Switch account with identical payload -> must not hit 304
        when(currentMember.accountId(any())).thenReturn("acc-2");
        when(currentMember.id(any())).thenReturn("m2");
        when(days.day(date, "m2")).thenReturn(day2);
        MvcResult otherAccount = mvc.perform(get("/api/todo/days/2026-12-31")
                        .header(HttpHeaders.IF_NONE_MATCH, updatedEtag))
                .andExpect(status().isOk())
                .andReturn();
        String otherEtag = otherAccount.getResponse().getHeader(HttpHeaders.ETAG);
        assertStrongPrivateNoCache(otherAccount, otherEtag);
        assertThat(otherEtag).isNotEqualTo(updatedEtag);
    }

    @Test
    void monthAndOperationEndpointsSupportEtag304InvalidationAndAccountIsolation() throws Exception {
        LocalDate from = LocalDate.parse("2026-12-01");
        LocalDate to = LocalDate.parse("2026-12-31");
        var month1 = new TodoDayService.Month(from, to, List.of(
                new TodoDayService.DaySummary(LocalDate.parse("2026-12-31"), 3, 1, 2, 1, true)));
        var month2 = new TodoDayService.Month(from, to, List.of(
                new TodoDayService.DaySummary(LocalDate.parse("2026-12-31"), 3, 3, 4, 2, true)));
        when(days.month(from, to, "m1")).thenReturn(month1);

        MvcResult monthFirst = mvc.perform(get("/api/todo/days")
                        .param("from", "2026-12-01")
                        .param("to", "2026-12-31"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.days[0].finishedCount").value(1))
                .andReturn();
        String monthEtag = monthFirst.getResponse().getHeader(HttpHeaders.ETAG);
        assertStrongPrivateNoCache(monthFirst, monthEtag);

        mvc.perform(get("/api/todo/days")
                        .param("from", "2026-12-01")
                        .param("to", "2026-12-31")
                        .header(HttpHeaders.IF_NONE_MATCH, monthEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, monthEtag))
                .andExpect(content().string(""));

        when(days.month(from, to, "m1")).thenReturn(month2);
        MvcResult monthUpdated = mvc.perform(get("/api/todo/days")
                        .param("from", "2026-12-01")
                        .param("to", "2026-12-31")
                        .header(HttpHeaders.IF_NONE_MATCH, monthEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.days[0].finishedCount").value(3))
                .andReturn();
        String monthUpdatedEtag = monthUpdated.getResponse().getHeader(HttpHeaders.ETAG);
        assertStrongPrivateNoCache(monthUpdated, monthUpdatedEtag);
        assertThat(monthUpdatedEtag).isNotEqualTo(monthEtag);

        // Operation receipt endpoint
        String opId = "op-1001";
        var receipt1 = new TodoOperationService.Receipt("applied", opId, "SCHEDULE", Map.of("taskId", "t-1"));
        var receipt2 = new TodoOperationService.Receipt("applied", opId, "SCHEDULE", Map.of("taskId", "t-2"));
        when(operations.receipt(opId, "acc-1", "m1")).thenReturn(receipt1);

        MvcResult opFirst = mvc.perform(get("/api/todo/operations/" + opId))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.operationId").value(opId))
                .andReturn();
        String opEtag = opFirst.getResponse().getHeader(HttpHeaders.ETAG);
        assertStrongPrivateNoCache(opFirst, opEtag);

        mvc.perform(get("/api/todo/operations/" + opId).header(HttpHeaders.IF_NONE_MATCH, opEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, opEtag))
                .andExpect(content().string(""));

        when(operations.receipt(opId, "acc-1", "m1")).thenReturn(receipt2);
        MvcResult opUpdated = mvc.perform(get("/api/todo/operations/" + opId).header(HttpHeaders.IF_NONE_MATCH, opEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.result.taskId").value("t-2"))
                .andReturn();
        String opUpdatedEtag = opUpdated.getResponse().getHeader(HttpHeaders.ETAG);
        assertStrongPrivateNoCache(opUpdated, opUpdatedEtag);
        assertThat(opUpdatedEtag).isNotEqualTo(opEtag);

        // Switch account with identical receipt -> must not hit 304
        when(currentMember.accountId(any())).thenReturn("acc-2");
        when(currentMember.id(any())).thenReturn("m2");
        when(operations.receipt(opId, "acc-2", "m2")).thenReturn(receipt2);
        MvcResult opOtherAccount = mvc.perform(get("/api/todo/operations/" + opId)
                        .header(HttpHeaders.IF_NONE_MATCH, opUpdatedEtag))
                .andExpect(status().isOk())
                .andReturn();
        String opOtherEtag = opOtherAccount.getResponse().getHeader(HttpHeaders.ETAG);
        assertStrongPrivateNoCache(opOtherAccount, opOtherEtag);
        assertThat(opOtherEtag).isNotEqualTo(opUpdatedEtag);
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
