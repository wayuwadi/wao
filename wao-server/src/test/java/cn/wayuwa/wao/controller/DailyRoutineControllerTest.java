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
import cn.wayuwa.wao.service.DailyRoutineService;
import java.time.LocalDate;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class DailyRoutineControllerTest {

    private final DailyRoutineService routineService = mock(DailyRoutineService.class);
    private final CurrentMember currentMember = mock(CurrentMember.class);
    private MockMvc mvc;

    @BeforeEach
    void setup() {
        when(currentMember.accountId(any())).thenReturn("acc-1");
        when(currentMember.id(any())).thenReturn("m1");
        mvc = MockMvcBuilders.standaloneSetup(new DailyRoutineController(routineService, currentMember)).build();
    }

    @Test
    void rangeAndGetSupportEtag304InvalidationAndAccountIsolation() throws Exception {
        LocalDate from = LocalDate.of(2026, 12, 28);
        LocalDate to = LocalDate.of(2026, 12, 31);
        DailyRoutineService.Revision rev1 = new DailyRoutineService.Revision(
                "rev-1", from, null, "晨间喝水", "MORNING", List.of(1, 2, 3, 4, 5), 1, true, false);
        DailyRoutineService.Revision rev2 = new DailyRoutineService.Revision(
                "rev-2", from, null, "晨间喝水 500ml", "MORNING", List.of(1, 2, 3, 4, 5), 1, true, false);
        DailyRoutineService.Template tpl1 = new DailyRoutineService.Template("tpl-1", 1, rev1, null);
        DailyRoutineService.Template tpl2 = new DailyRoutineService.Template("tpl-1", 2, rev2, null);

        DailyRoutineService.Range range1 = new DailyRoutineService.Range(from, to, List.of(tpl1), List.of());
        DailyRoutineService.Range range2 = new DailyRoutineService.Range(from, to, List.of(tpl2), List.of());
        when(routineService.range(from, to, "m1")).thenReturn(range1);
        when(routineService.get("tpl-1", "m1")).thenReturn(tpl1);

        // GET /api/todo/routines
        MvcResult firstRange = mvc.perform(get("/api/todo/routines")
                        .queryParam("from", "2026-12-28").queryParam("to", "2026-12-31"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data.templates[0].currentRevision.title").value("晨间喝水"))
                .andReturn();
        String rangeEtag = firstRange.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(rangeEtag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(firstRange.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        MvcResult cachedRange = mvc.perform(get("/api/todo/routines")
                        .queryParam("from", "2026-12-28").queryParam("to", "2026-12-31")
                        .header(HttpHeaders.IF_NONE_MATCH, rangeEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, rangeEtag))
                .andExpect(content().string(""))
                .andReturn();
        assertThat(cachedRange.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        when(routineService.range(from, to, "m1")).thenReturn(range2);
        MvcResult updatedRange = mvc.perform(get("/api/todo/routines")
                        .queryParam("from", "2026-12-28").queryParam("to", "2026-12-31")
                        .header(HttpHeaders.IF_NONE_MATCH, rangeEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.templates[0].version").value(2))
                .andReturn();
        String updatedRangeEtag = updatedRange.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(updatedRangeEtag).isNotBlank().isNotEqualTo(rangeEtag);

        // GET /api/todo/routines/{id}
        MvcResult firstGet = mvc.perform(get("/api/todo/routines/tpl-1"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data.version").value(1))
                .andReturn();
        String getEtag = firstGet.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(getEtag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(firstGet.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        MvcResult cachedGet = mvc.perform(get("/api/todo/routines/tpl-1").header(HttpHeaders.IF_NONE_MATCH, getEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, getEtag))
                .andExpect(content().string(""))
                .andReturn();
        assertThat(cachedGet.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        when(routineService.get("tpl-1", "m1")).thenReturn(tpl2);
        MvcResult updatedGet = mvc.perform(get("/api/todo/routines/tpl-1").header(HttpHeaders.IF_NONE_MATCH, getEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.version").value(2))
                .andReturn();
        String updatedGetEtag = updatedGet.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(updatedGetEtag).isNotBlank().isNotEqualTo(getEtag);

        // Switch account with identical payloads -> must not hit 304
        when(currentMember.accountId(any())).thenReturn("acc-2");
        when(currentMember.id(any())).thenReturn("m2");
        when(routineService.range(from, to, "m2")).thenReturn(range2);
        when(routineService.get("tpl-1", "m2")).thenReturn(tpl2);

        assertThat(mvc.perform(get("/api/todo/routines")
                        .queryParam("from", "2026-12-28").queryParam("to", "2026-12-31")
                        .header(HttpHeaders.IF_NONE_MATCH, updatedRangeEtag))
                .andExpect(status().isOk()).andReturn().getResponse().getHeader(HttpHeaders.ETAG))
                .isNotEqualTo(updatedRangeEtag);
        assertThat(mvc.perform(get("/api/todo/routines/tpl-1").header(HttpHeaders.IF_NONE_MATCH, updatedGetEtag))
                .andExpect(status().isOk()).andReturn().getResponse().getHeader(HttpHeaders.ETAG))
                .isNotEqualTo(updatedGetEtag);
    }
}
