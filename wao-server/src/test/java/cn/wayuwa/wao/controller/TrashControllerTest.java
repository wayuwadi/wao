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
import cn.wayuwa.wao.dto.TrashEntryDto;
import cn.wayuwa.wao.service.DrawingFileService;
import cn.wayuwa.wao.service.KnowledgeService;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class TrashControllerTest {

    private final KnowledgeService knowledge = mock(KnowledgeService.class);
    private final DrawingFileService drawings = mock(DrawingFileService.class);
    private final CurrentMember currentMember = mock(CurrentMember.class);
    private MockMvc mvc;

    @BeforeEach
    void setup() {
        when(currentMember.accountId(any())).thenReturn("acc-1");
        when(currentMember.id(any())).thenReturn("m1");
        mvc = MockMvcBuilders.standaloneSetup(new TrashController(knowledge, drawings, currentMember)).build();
    }

    @Test
    void listSupportsEtag304InvalidationQueryAndAccountIsolation() throws Exception {
        var doc1 = new TrashEntryDto("doc", "d1", "会议纪要", "知识库 · 工作", "2026-12-30T10:00:00", "m1", "2027-01-06T10:00:00");
        var doc2 = new TrashEntryDto("doc", "d2", "方案草稿", "知识库 · 工作", "2026-12-31T10:00:00", "m1", "2027-01-07T10:00:00");
        var draw1 = new TrashEntryDto("drawing", "dr1", "架构图", "草图", "2026-12-30T11:00:00", "m1", "2027-01-06T11:00:00");
        var draw2 = new TrashEntryDto("drawing", "dr2", "流程图", "草图", "2026-12-31T11:00:00", "m1", "2027-01-07T11:00:00");

        when(knowledge.listTrash()).thenReturn(List.of(doc1));
        when(drawings.listTrash("m1")).thenReturn(List.of(draw1));

        // Knowledge trash (default)
        MvcResult firstKb = mvc.perform(get("/api/trash"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data[0].id").value("d1"))
                .andReturn();
        String kbEtag = firstKb.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(kbEtag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(firstKb.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        MvcResult cachedKb = mvc.perform(get("/api/trash").header(HttpHeaders.IF_NONE_MATCH, kbEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, kbEtag))
                .andExpect(content().string(""))
                .andReturn();
        assertThat(cachedKb.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        when(knowledge.listTrash()).thenReturn(List.of(doc1, doc2));
        MvcResult updatedKb = mvc.perform(get("/api/trash").header(HttpHeaders.IF_NONE_MATCH, kbEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.length()").value(2))
                .andReturn();
        String updatedKbEtag = updatedKb.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(updatedKbEtag).isNotBlank().isNotEqualTo(kbEtag);

        // Drawing trash (type=drawing)
        MvcResult firstDraw = mvc.perform(get("/api/trash").queryParam("type", "drawing"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data[0].id").value("dr1"))
                .andReturn();
        String drawEtag = firstDraw.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(drawEtag).isNotBlank().startsWith("\"").endsWith("\"").isNotEqualTo(updatedKbEtag);
        assertThat(firstDraw.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        mvc.perform(get("/api/trash").queryParam("type", "drawing").header(HttpHeaders.IF_NONE_MATCH, drawEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, drawEtag))
                .andExpect(content().string(""));

        when(drawings.listTrash("m1")).thenReturn(List.of(draw1, draw2));
        MvcResult updatedDraw = mvc.perform(get("/api/trash").queryParam("type", "drawing")
                        .header(HttpHeaders.IF_NONE_MATCH, drawEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.length()").value(2))
                .andReturn();
        String updatedDrawEtag = updatedDraw.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(updatedDrawEtag).isNotBlank().isNotEqualTo(drawEtag);

        // Switch account with identical payloads -> must not hit 304
        when(currentMember.accountId(any())).thenReturn("acc-2");
        when(currentMember.id(any())).thenReturn("m2");
        when(drawings.listTrash("m2")).thenReturn(List.of(draw1, draw2));
        assertThat(mvc.perform(get("/api/trash").header(HttpHeaders.IF_NONE_MATCH, updatedKbEtag))
                .andExpect(status().isOk()).andReturn().getResponse().getHeader(HttpHeaders.ETAG))
                .isNotEqualTo(updatedKbEtag);
        assertThat(mvc.perform(get("/api/trash").queryParam("type", "drawing")
                        .header(HttpHeaders.IF_NONE_MATCH, updatedDrawEtag))
                .andExpect(status().isOk()).andReturn().getResponse().getHeader(HttpHeaders.ETAG))
                .isNotEqualTo(updatedDrawEtag);
    }
}
