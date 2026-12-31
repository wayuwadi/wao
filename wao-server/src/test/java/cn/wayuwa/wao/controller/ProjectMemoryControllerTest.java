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
import cn.wayuwa.wao.dto.MemoryDocumentDto;
import cn.wayuwa.wao.dto.ProjectMemoryDto;
import cn.wayuwa.wao.service.ProjectMemoryService;
import cn.wayuwa.wao.service.UnifiedMemoryService;
import java.time.LocalDateTime;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class ProjectMemoryControllerTest {

    private final ProjectMemoryService memories = mock(ProjectMemoryService.class);
    private final UnifiedMemoryService unified = mock(UnifiedMemoryService.class);
    private final CurrentMember currentMember = mock(CurrentMember.class);
    private MockMvc mvc;

    @BeforeEach
    void setup() {
        when(currentMember.accountId(any())).thenReturn("acc-1");
        when(currentMember.idOr(any(), eq("wg"))).thenReturn("m1");
        mvc = MockMvcBuilders.standaloneSetup(new ProjectMemoryController(memories, unified, currentMember)).build();
    }

    @Test
    void listSupportsEtag304InvalidationQueryAndAccountIsolation() throws Exception {
        List<ProjectMemoryDto> initial = List.of(new ProjectMemoryDto(
                "pm-1", "p1", "decision", "数据库选型", "使用 MySQL 9",
                null, null, List.of(), "m1", "2026-12-31T10:00:00", "2026-12-31T10:00:00"));
        when(memories.list("p1", "m1", "MySQL", "decision")).thenReturn(initial);

        MvcResult first = mvc.perform(get("/api/projects/p1/memories")
                        .param("query", "MySQL")
                        .param("category", "decision"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data[0].id").value("pm-1"))
                .andReturn();
        String etag = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(first.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        MvcResult cached = mvc.perform(get("/api/projects/p1/memories")
                        .param("query", "MySQL")
                        .param("category", "decision")
                        .header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, etag))
                .andExpect(content().string(""))
                .andReturn();
        assertThat(cached.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        // Different query params with identical payload -> must not hit 304
        when(memories.list("p1", "m1", "Redis", "decision")).thenReturn(initial);
        MvcResult otherQuery = mvc.perform(get("/api/projects/p1/memories")
                        .param("query", "Redis")
                        .param("category", "decision")
                        .header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[0].id").value("pm-1"))
                .andReturn();
        assertThat(otherQuery.getResponse().getHeader(HttpHeaders.ETAG)).isNotEqualTo(etag);

        // Content changed -> 200 with new ETag
        List<ProjectMemoryDto> updatedPayload = List.of(
                initial.get(0),
                new ProjectMemoryDto("pm-2", "p1", "decision", "迁移策略", "只允许新增迁移",
                        null, null, List.of(), "m1", "2026-12-31T11:00:00", "2026-12-31T11:00:00"));
        when(memories.list("p1", "m1", "MySQL", "decision")).thenReturn(updatedPayload);
        MvcResult updated = mvc.perform(get("/api/projects/p1/memories")
                        .param("query", "MySQL")
                        .param("category", "decision")
                        .header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.length()").value(2))
                .andReturn();
        String updatedEtag = updated.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(updatedEtag).isNotBlank().startsWith("\"").endsWith("\"").isNotEqualTo(etag);

        // Switch account with identical payload -> must not hit 304
        when(currentMember.accountId(any())).thenReturn("acc-2");
        when(currentMember.idOr(any(), eq("wg"))).thenReturn("m2");
        when(memories.list("p1", "m2", "MySQL", "decision")).thenReturn(updatedPayload);
        MvcResult otherAccount = mvc.perform(get("/api/projects/p1/memories")
                        .param("query", "MySQL")
                        .param("category", "decision")
                        .header(HttpHeaders.IF_NONE_MATCH, updatedEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.length()").value(2))
                .andReturn();
        String otherEtag = otherAccount.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(otherEtag).isNotBlank().startsWith("\"").endsWith("\"").isNotEqualTo(updatedEtag);
        assertThat(otherAccount.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");
    }

    @Test
    void candidatesSupportsEtag304InvalidationAndAccountIsolation() throws Exception {
        LocalDateTime now = LocalDateTime.of(2026, 12, 31, 10, 0);
        List<MemoryDocumentDto> initial = List.of(new MemoryDocumentDto(
                "md-1", "project", "p1", "convention", "draft", null, null, "m1", now, now, null));
        when(unified.list("m1", "project", "p1", null, null, "draft")).thenReturn(initial);

        MvcResult first = mvc.perform(get("/api/projects/p1/memories/candidates"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data[0].id").value("md-1"))
                .andReturn();
        String etag = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(first.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        MvcResult cached = mvc.perform(get("/api/projects/p1/memories/candidates")
                        .header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, etag))
                .andExpect(content().string(""))
                .andReturn();
        assertThat(cached.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        // Candidates changed -> 200 with new ETag
        List<MemoryDocumentDto> updatedPayload = List.of(
                initial.get(0),
                new MemoryDocumentDto("md-2", "project", "p1", "decision", "draft", null, null, "m1", now, now.plusMinutes(5), null));
        when(unified.list("m1", "project", "p1", null, null, "draft")).thenReturn(updatedPayload);
        MvcResult updated = mvc.perform(get("/api/projects/p1/memories/candidates")
                        .header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.length()").value(2))
                .andReturn();
        String updatedEtag = updated.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(updatedEtag).isNotBlank().startsWith("\"").endsWith("\"").isNotEqualTo(etag);

        // Switch account with identical payload -> must not hit 304
        when(currentMember.accountId(any())).thenReturn("acc-2");
        when(currentMember.idOr(any(), eq("wg"))).thenReturn("m2");
        when(unified.list("m2", "project", "p1", null, null, "draft")).thenReturn(updatedPayload);
        MvcResult otherAccount = mvc.perform(get("/api/projects/p1/memories/candidates")
                        .header(HttpHeaders.IF_NONE_MATCH, updatedEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.length()").value(2))
                .andReturn();
        String otherEtag = otherAccount.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(otherEtag).isNotBlank().startsWith("\"").endsWith("\"").isNotEqualTo(updatedEtag);
        assertThat(otherAccount.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");
    }
}
