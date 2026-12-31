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
import static org.springframework.test.web.servlet.setup.MockMvcBuilders.standaloneSetup;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.GlobalExceptionHandler;
import cn.wayuwa.wao.service.NoteAiSettingsService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

class NoteAiSettingsControllerTest {
    private NoteAiSettingsService settings;
    private CurrentMember member;
    private MockMvc mvc;

    @BeforeEach
    void setup() {
        settings = mock(NoteAiSettingsService.class);
        member = mock(CurrentMember.class);
        mvc = standaloneSetup(new NoteAiSettingsController(settings, member))
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
    }

    @Test
    void getSupportsStrongEtag304ContentChangeAndAccountIsolation() throws Exception {
        when(member.accountId(any())).thenReturn("acc-1");
        when(member.id(any())).thenReturn("m1");

        NoteAiSettingsService.Settings s1 = new NoteAiSettingsService.Settings(
                true, true, true, "parallel", 0, "gpt-6-luna", "medium", "", "", "", 0, 0, 0, "gpt-6-luna", "low");
        NoteAiSettingsService.Settings s2 = new NoteAiSettingsService.Settings(
                true, false, true, "parallel", 0, "gpt-6-luna", "high", "", "", "", 0, 0, 1, "gpt-6-luna", "low");
        NoteAiSettingsService.View view1 = new NoteAiSettingsService.View(s1, "ver-1", true, "ready");
        NoteAiSettingsService.View view2 = new NoteAiSettingsService.View(s2, "ver-2", true, "ready");

        when(settings.get("m1")).thenReturn(view1);

        MvcResult first = mvc.perform(get("/api/docs/notes/ai-settings"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data.version").value("ver-1"))
                .andReturn();
        String etag1 = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag1).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(first.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        mvc.perform(get("/api/docs/notes/ai-settings").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, etag1))
                .andExpect(content().string(""));

        when(settings.get("m1")).thenReturn(view2);
        String etag2 = mvc.perform(get("/api/docs/notes/ai-settings").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.version").value("ver-2"))
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag2).isNotBlank().isNotEqualTo(etag1);

        // Account switch -> must not hit 304
        when(member.accountId(any())).thenReturn("acc-2");
        when(member.id(any())).thenReturn("m2");
        when(settings.get("m2")).thenReturn(view2);

        String otherEtag = mvc.perform(get("/api/docs/notes/ai-settings").header(HttpHeaders.IF_NONE_MATCH, etag2))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(otherEtag).isNotBlank().isNotEqualTo(etag2);
    }
}
