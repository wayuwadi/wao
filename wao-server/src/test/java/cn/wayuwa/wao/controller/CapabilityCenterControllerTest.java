package cn.wayuwa.wao.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.service.KnowledgeService;
import cn.wayuwa.wao.service.ProjectService;
import cn.wayuwa.wao.service.TaskService;
import cn.wayuwa.wao.service.WorkspaceCapabilityPolicy;
import cn.wayuwa.wao.service.WorkspaceMcpTools;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class CapabilityCenterControllerTest {
    @Test
    void publicCatalogMatchesTheActualToolsAndNeverLoadsMemberData() {
        var json = new ObjectMapper();
        var projects = mock(ProjectService.class);
        var tasks = mock(TaskService.class);
        var knowledge = mock(KnowledgeService.class);
        var tools = new WorkspaceMcpTools(projects, tasks, knowledge, json);
        var members = mock(CurrentMember.class);
        var response = new CapabilityCenterController(tools, members, json).catalog(mock(HttpServletRequest.class));
        assertThat(response.getHeaders().getETag()).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(response.getHeaders().getCacheControl()).contains("private").contains("no-cache");
        var catalog = response.getBody().data().path("capabilities");
        assertThat(catalog).hasSize(tools.list(true, true).path("tools").size() + 10);
        java.util.List<String> names = new java.util.ArrayList<>();
        catalog.forEach(item -> names.add(item.path("name").asText()));
        assertThat(names).doesNotHaveDuplicates().containsExactlyInAnyOrderElementsOf(WorkspaceCapabilityPolicy.ALL);
        catalog.forEach(item -> {
            assertThat(item.path("cli").asText()).startsWith("wao ");
            assertThat(WorkspaceCapabilityPolicy.ALL).contains(item.path("name").asText());
        });
        assertThat(catalog.get(catalog.size() - 1).path("mcp").isNull()).isTrue();
        assertThat(catalog.toString()).contains(
                "update_note_tags", "record_daily_note", "schedule_task", "vault_lookup", "vault_save", "report_agy_quota");
        verifyNoInteractions(projects, tasks, knowledge, members);
    }

    @Test
    void browserResourceChoicesRejectAnonymousRequests() {
        var tools = mock(WorkspaceMcpTools.class);
        var members = mock(CurrentMember.class);
        var controller = new CapabilityCenterController(tools, members, new ObjectMapper());
        assertThatThrownBy(() -> controller.resources(mock(HttpServletRequest.class)))
                .isInstanceOf(UnauthorizedException.class);
        verifyNoInteractions(tools);
    }

    @Test
    void publicCapabilitiesSupportsEtagAnd304() throws Exception {
        var json = new ObjectMapper();
        var tools = new WorkspaceMcpTools(
                mock(ProjectService.class), mock(TaskService.class), mock(KnowledgeService.class), json);
        var members = mock(CurrentMember.class);
        MockMvc mvc = MockMvcBuilders.standaloneSetup(new CapabilityCenterController(tools, members, json)).build();

        MvcResult first = mvc.perform(get("/api/public/capabilities"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data.capabilities").isArray())
                .andReturn();
        String etag = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(first.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        MvcResult cached = mvc.perform(get("/api/public/capabilities").header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, etag))
                .andExpect(content().string(""))
                .andReturn();
        assertThat(cached.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");
        verifyNoInteractions(members);
    }

    @Test
    void resourcesSupportsEtag304InvalidationAndAccountIsolation() throws Exception {
        var json = new ObjectMapper();
        var tools = mock(WorkspaceMcpTools.class);
        var members = mock(CurrentMember.class);
        when(members.accountId(any())).thenReturn("acc-1");
        when(members.id(any())).thenReturn("m1");
        when(tools.call(eq("list_projects"), any(), any())).thenReturn(List.of(Map.of("id", "p1", "name", "Alpha")));
        when(tools.call(eq("list_knowledge_bases"), any(), any())).thenReturn(List.of(Map.of("id", "kb1", "name", "Docs")));
        MockMvc mvc = MockMvcBuilders.standaloneSetup(new CapabilityCenterController(tools, members, json)).build();

        MvcResult first = mvc.perform(get("/api/workspace-mcp/resources"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data.projects[0].id").value("p1"))
                .andReturn();
        String etag = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(first.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        MvcResult cached = mvc.perform(get("/api/workspace-mcp/resources").header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, etag))
                .andExpect(content().string(""))
                .andReturn();
        assertThat(cached.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        // Content mutated -> 200 with new ETag
        when(tools.call(eq("list_projects"), any(), any())).thenReturn(List.of(Map.of("id", "p2", "name", "Beta")));
        MvcResult updated = mvc.perform(get("/api/workspace-mcp/resources").header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.projects[0].id").value("p2"))
                .andReturn();
        String updatedEtag = updated.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(updatedEtag).isNotBlank().startsWith("\"").endsWith("\"").isNotEqualTo(etag);

        // Switch account with same payload -> must not hit 304
        when(members.accountId(any())).thenReturn("acc-2");
        when(members.id(any())).thenReturn("m2");
        MvcResult otherAccount = mvc.perform(get("/api/workspace-mcp/resources")
                        .header(HttpHeaders.IF_NONE_MATCH, updatedEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.projects[0].id").value("p2"))
                .andReturn();
        String otherEtag = otherAccount.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(otherEtag).isNotBlank().startsWith("\"").endsWith("\"").isNotEqualTo(updatedEtag);
    }
}
