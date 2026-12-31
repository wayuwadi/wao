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
import cn.wayuwa.wao.service.FocusService;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class FocusControllerTest {

    private final FocusService focusService = mock(FocusService.class);
    private final CurrentMember currentMember = mock(CurrentMember.class);
    private MockMvc mvc;

    @BeforeEach
    void setup() {
        when(currentMember.accountId(any())).thenReturn("acc-1");
        when(currentMember.id(any())).thenReturn("m1");
        mvc = MockMvcBuilders.standaloneSetup(new FocusController(focusService, currentMember)).build();
    }

    @Test
    void stateSupportsEtag304IgnoringServerNowInvalidationAndAccountIsolation() throws Exception {
        FocusService.Session active1 = new FocusService.Session();
        active1.id = "0123456789abcdef0123456789abcdef";
        active1.mode = "pomodoro";
        active1.status = "running";
        active1.revision = 1;
        active1.plannedMs = 1_500_000L;

        FocusService.Session active2 = new FocusService.Session();
        active2.id = active1.id;
        active2.mode = "pomodoro";
        active2.status = "paused";
        active2.revision = 2;
        active2.plannedMs = 1_500_000L;

        FocusService.Stats stats = new FocusService.Stats(1, 1_500_000L, 10, 15_000_000L);
        FocusService.State stateAtT1 = new FocusService.State(1_735_640_000_000L, active1, List.of(), stats);
        FocusService.State stateAtT2 = new FocusService.State(1_735_640_005_000L, active1, List.of(), stats);
        FocusService.State statePaused = new FocusService.State(1_735_640_010_000L, active2, List.of(), stats);

        when(focusService.state("m1")).thenReturn(stateAtT1);

        MvcResult first = mvc.perform(get("/api/focus"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data.serverNow").value(1_735_640_000_000L))
                .andExpect(jsonPath("$.data.active.status").value("running"))
                .andReturn();
        String etag = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(first.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        // serverNow advances while active/history/stats remain identical -> must hit 304
        when(focusService.state("m1")).thenReturn(stateAtT2);
        MvcResult cached = mvc.perform(get("/api/focus").header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, etag))
                .andExpect(content().string(""))
                .andReturn();
        assertThat(cached.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        // Session changes -> 200 OK with new ETag
        when(focusService.state("m1")).thenReturn(statePaused);
        MvcResult updated = mvc.perform(get("/api/focus").header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.active.status").value("paused"))
                .andReturn();
        String updatedEtag = updated.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(updatedEtag).isNotBlank().isNotEqualTo(etag);

        // Switch account with identical payload -> must not hit 304
        when(currentMember.accountId(any())).thenReturn("acc-2");
        when(currentMember.id(any())).thenReturn("m2");
        when(focusService.state("m2")).thenReturn(statePaused);
        assertThat(mvc.perform(get("/api/focus").header(HttpHeaders.IF_NONE_MATCH, updatedEtag))
                .andExpect(status().isOk()).andReturn().getResponse().getHeader(HttpHeaders.ETAG))
                .isNotEqualTo(updatedEtag);
    }
}
