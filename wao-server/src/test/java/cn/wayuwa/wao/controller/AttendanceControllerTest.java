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
import cn.wayuwa.wao.dto.AttendanceDto;
import cn.wayuwa.wao.service.AttendanceService;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class AttendanceControllerTest {

    private final AttendanceService attendance = mock(AttendanceService.class);
    private final CurrentMember current = mock(CurrentMember.class);
    private MockMvc mvc;

    @BeforeEach
    void setup() {
        when(current.accountId(any())).thenReturn("acc-1");
        when(current.idOr(any(), eq("wg"))).thenReturn("wg");
        mvc = MockMvcBuilders.standaloneSetup(new AttendanceController(attendance, current)).build();
    }

    @Test
    void listSupportsEtag304InvalidationQueryAndAccountIsolation() throws Exception {
        LocalDate from = LocalDate.of(2026, 12, 1);
        LocalDate to = LocalDate.of(2026, 12, 31);
        LocalDate altTo = LocalDate.of(2026, 12, 30);
        AttendanceDto.Config config = new AttendanceDto.Config(
                true, "wg", "vault-1", "READY", "2026-12-31T09:00:00", null, from, from, true);
        AttendanceDto payload1 = new AttendanceDto(
                from, to, config, List.of(), new BigDecimal("168.0"), new BigDecimal("8.0"), 21, List.of());
        AttendanceDto payload2 = new AttendanceDto(
                from, to, config, List.of(), new BigDecimal("176.0"), new BigDecimal("8.0"), 22, List.of());

        when(attendance.attendance("wg", from, to)).thenReturn(payload1);
        when(attendance.attendance("wg", from, altTo)).thenReturn(payload2);

        // First 200 + strong ETag + Cache-Control: private, no-cache
        MvcResult first = mvc.perform(get("/api/attendance").param("from", "2026-12-01").param("to", "2026-12-31"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data.validDays").value(21))
                .andReturn();
        String etag = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(first.getResponse().getHeader(HttpHeaders.CACHE_CONTROL))
                .contains("private").contains("no-cache");

        // Matching If-None-Match -> 304 Not Modified + identical ETag + empty body
        MvcResult cached = mvc.perform(get("/api/attendance")
                        .param("from", "2026-12-01")
                        .param("to", "2026-12-31")
                        .header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, etag))
                .andExpect(content().string(""))
                .andReturn();
        assertThat(cached.getResponse().getHeader(HttpHeaders.CACHE_CONTROL))
                .contains("private").contains("no-cache");

        // Content change -> 200 + new ETag
        when(attendance.attendance("wg", from, to)).thenReturn(payload2);
        MvcResult updated = mvc.perform(get("/api/attendance")
                        .param("from", "2026-12-01")
                        .param("to", "2026-12-31")
                        .header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.validDays").value(22))
                .andReturn();
        String updatedEtag = updated.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(updatedEtag).isNotBlank().isNotEqualTo(etag);

        // Query param change with identical payload -> must not hit 304
        String otherRangeEtag = mvc.perform(get("/api/attendance")
                        .param("from", "2026-12-01")
                        .param("to", "2026-12-30")
                        .header(HttpHeaders.IF_NONE_MATCH, updatedEtag))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(otherRangeEtag).isNotBlank().isNotEqualTo(updatedEtag);

        // Switch account with identical payload -> must not hit 304
        when(current.accountId(any())).thenReturn("acc-2");
        when(current.idOr(any(), eq("wg"))).thenReturn("wd");
        when(attendance.attendance("wd", from, to)).thenReturn(payload2);

        String switchedEtag = mvc.perform(get("/api/attendance")
                        .param("from", "2026-12-01")
                        .param("to", "2026-12-31")
                        .header(HttpHeaders.IF_NONE_MATCH, updatedEtag))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(switchedEtag).isNotBlank().isNotEqualTo(updatedEtag);
    }
}
