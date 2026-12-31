package cn.wayuwa.wao.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.request;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static org.springframework.test.web.servlet.setup.MockMvcBuilders.standaloneSetup;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.GlobalExceptionHandler;
import cn.wayuwa.wao.service.NoteVisualRecapService;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

class NoteVisualRecapControllerTest {
    private CurrentMember members;
    private NoteVisualRecapService service;
    private MockMvc mvc;

    @BeforeEach
    void setup() {
        members = mock(CurrentMember.class);
        service = mock(NoteVisualRecapService.class);
        mvc = standaloneSetup(new NoteVisualRecapController(members, service))
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
    }

    @Test
    void getSupportsStrongEtag304ContentChangeAndAccountIsolation() throws Exception {
        when(members.accountId(any())).thenReturn("acc-1");
        when(members.id(any())).thenReturn("m1");
        when(service.latest("m1", "doc-1")).thenReturn(Map.of("status", "READY", "rev", 1));

        MvcResult first = mvc.perform(get("/api/docs/notes/doc-1/visual-recap"))
                .andExpect(status().isOk())
                .andExpect(request().attribute("wao.private-note-asset", true))
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data.status").value("READY"))
                .andReturn();
        String etag1 = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag1).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(first.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        mvc.perform(get("/api/docs/notes/doc-1/visual-recap").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, etag1))
                .andExpect(content().string(""));

        when(service.latest("m1", "doc-1")).thenReturn(Map.of("status", "READY", "rev", 2));
        String etag2 = mvc.perform(get("/api/docs/notes/doc-1/visual-recap").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.rev").value(2))
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag2).isNotBlank().isNotEqualTo(etag1);

        // Account switch -> must not hit 304
        when(members.accountId(any())).thenReturn("acc-2");
        when(members.id(any())).thenReturn("m2");
        when(service.latest("m2", "doc-1")).thenReturn(Map.of("status", "READY", "rev", 2));

        String otherEtag = mvc.perform(get("/api/docs/notes/doc-1/visual-recap").header(HttpHeaders.IF_NONE_MATCH, etag2))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(otherEtag).isNotBlank().isNotEqualTo(etag2);
    }
}
