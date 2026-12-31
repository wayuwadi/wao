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
import cn.wayuwa.wao.service.NoteOriginalService;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

class NoteOriginalControllerTest {
    private NoteOriginalService sources;
    private CurrentMember member;
    private MockMvc mvc;

    @BeforeEach
    void setup() {
        sources = mock(NoteOriginalService.class);
        member = mock(CurrentMember.class);
        mvc = standaloneSetup(new NoteOriginalController(sources, member))
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
    }

    @Test
    void originalsAndSnapshotSupportStrongEtag304ContentChangeAndAccountIsolation() throws Exception {
        when(member.accountId(any())).thenReturn("acc-1");
        when(member.id(any())).thenReturn("m1");

        NoteOriginalService.Snapshot snap1 = new NoteOriginalService.Snapshot(
                "snap-1", "原稿标题", "正文v1", null, List.of(), List.of(), "USER_INITIAL", 1, "2026-12-31T10:00:00");
        NoteOriginalService.Snapshot snap2 = new NoteOriginalService.Snapshot(
                "snap-1", "原稿标题", "正文v2", null, List.of(), List.of(), "USER_INITIAL", 2, "2026-12-31T11:00:00");
        NoteOriginalService.Originals orig1 = new NoteOriginalService.Originals(snap1, snap1, "说明1", 1);
        NoteOriginalService.Originals orig2 = new NoteOriginalService.Originals(snap2, snap1, "说明2", 2);

        when(sources.originals("m1", "doc-1")).thenReturn(orig1);
        when(sources.get("m1", "doc-1", "snap-1")).thenReturn(snap1);

        // 1) GET /api/docs/notes/{id}/originals
        MvcResult rOrig = mvc.perform(get("/api/docs/notes/doc-1/originals"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data.explanation").value("说明1"))
                .andReturn();
        String origEtag = rOrig.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(origEtag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(rOrig.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        mvc.perform(get("/api/docs/notes/doc-1/originals").header(HttpHeaders.IF_NONE_MATCH, origEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, origEtag))
                .andExpect(content().string(""));

        when(sources.originals("m1", "doc-1")).thenReturn(orig2);
        String origEtag2 = mvc.perform(get("/api/docs/notes/doc-1/originals").header(HttpHeaders.IF_NONE_MATCH, origEtag))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(origEtag2).isNotBlank().isNotEqualTo(origEtag);

        // 2) GET /api/docs/notes/{id}/originals/{snapshot}
        MvcResult rSnap = mvc.perform(get("/api/docs/notes/doc-1/originals/snap-1"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data.markdown").value("正文v1"))
                .andReturn();
        String snapEtag = rSnap.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(snapEtag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(rSnap.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        mvc.perform(get("/api/docs/notes/doc-1/originals/snap-1").header(HttpHeaders.IF_NONE_MATCH, snapEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, snapEtag))
                .andExpect(content().string(""));

        when(sources.get("m1", "doc-1", "snap-1")).thenReturn(snap2);
        String snapEtag2 = mvc.perform(get("/api/docs/notes/doc-1/originals/snap-1").header(HttpHeaders.IF_NONE_MATCH, snapEtag))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(snapEtag2).isNotBlank().isNotEqualTo(snapEtag);

        // Account switch -> must not hit 304
        when(member.accountId(any())).thenReturn("acc-2");
        when(member.id(any())).thenReturn("m2");
        when(sources.originals("m2", "doc-1")).thenReturn(orig2);
        when(sources.get("m2", "doc-1", "snap-1")).thenReturn(snap2);

        assertThat(mvc.perform(get("/api/docs/notes/doc-1/originals").header(HttpHeaders.IF_NONE_MATCH, origEtag2))
                .andExpect(status().isOk()).andReturn().getResponse().getHeader(HttpHeaders.ETAG))
                .isNotEqualTo(origEtag2);
        assertThat(mvc.perform(get("/api/docs/notes/doc-1/originals/snap-1").header(HttpHeaders.IF_NONE_MATCH, snapEtag2))
                .andExpect(status().isOk()).andReturn().getResponse().getHeader(HttpHeaders.ETAG))
                .isNotEqualTo(snapEtag2);
    }
}
