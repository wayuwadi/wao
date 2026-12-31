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
import cn.wayuwa.wao.service.AgentMemoryService;
import cn.wayuwa.wao.service.AgentMemoryService.Entry;
import cn.wayuwa.wao.service.AgentMemoryService.Page;
import java.time.LocalDateTime;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class AgentMemoryControllerTest {

    private final AgentMemoryService memories = mock(AgentMemoryService.class);
    private final CurrentMember currentMember = mock(CurrentMember.class);
    private MockMvc mvc;

    @BeforeEach
    void setup() {
        when(currentMember.accountId(any())).thenReturn("acc-1");
        when(currentMember.id(any())).thenReturn("m1");
        mvc = MockMvcBuilders.standaloneSetup(new AgentMemoryController(memories, currentMember)).build();
    }

    @Test
    void listSupportsEtag304InvalidationQueryAndAccountIsolation() throws Exception {
        LocalDateTime now = LocalDateTime.of(2026, 12, 31, 10, 0);
        Entry e1 = new Entry("am-1", "rev-1", 1, "active", "preference", "代码风格", "保持简洁",
                "wao", "codex", "init", true, now, now);
        Page initial = new Page(List.of(e1), false);
        when(memories.list("m1", "active", "风格", "wao", "codex", 0)).thenReturn(initial);

        MvcResult first = mvc.perform(get("/api/agent-memories")
                        .param("state", "active")
                        .param("query", "风格")
                        .param("project", "wao")
                        .param("source", "codex")
                        .param("offset", "0"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data.items[0].id").value("am-1"))
                .andReturn();
        String etag = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(first.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        MvcResult cached = mvc.perform(get("/api/agent-memories")
                        .param("state", "active")
                        .param("query", "风格")
                        .param("project", "wao")
                        .param("source", "codex")
                        .param("offset", "0")
                        .header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, etag))
                .andExpect(content().string(""))
                .andReturn();
        assertThat(cached.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        // Different query params with identical payload -> must not hit 304
        when(memories.list("m1", "active", "风格", "wao", "codex", 20)).thenReturn(initial);
        MvcResult otherOffset = mvc.perform(get("/api/agent-memories")
                        .param("state", "active")
                        .param("query", "风格")
                        .param("project", "wao")
                        .param("source", "codex")
                        .param("offset", "20")
                        .header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.items[0].id").value("am-1"))
                .andReturn();
        assertThat(otherOffset.getResponse().getHeader(HttpHeaders.ETAG)).isNotEqualTo(etag);

        // Content changed -> 200 with new ETag
        Entry e2 = new Entry("am-2", "rev-2", 1, "active", "experience", "测试约定", "定向验证",
                "wao", "codex", "update", false, now, now.plusMinutes(5));
        Page updatedPayload = new Page(List.of(e1, e2), false);
        when(memories.list("m1", "active", "风格", "wao", "codex", 0)).thenReturn(updatedPayload);
        MvcResult updated = mvc.perform(get("/api/agent-memories")
                        .param("state", "active")
                        .param("query", "风格")
                        .param("project", "wao")
                        .param("source", "codex")
                        .param("offset", "0")
                        .header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.items.length()").value(2))
                .andReturn();
        String updatedEtag = updated.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(updatedEtag).isNotBlank().startsWith("\"").endsWith("\"").isNotEqualTo(etag);

        // Switch account with identical payload -> must not hit 304
        when(currentMember.accountId(any())).thenReturn("acc-2");
        when(currentMember.id(any())).thenReturn("m2");
        when(memories.list("m2", "active", "风格", "wao", "codex", 0)).thenReturn(updatedPayload);
        MvcResult otherAccount = mvc.perform(get("/api/agent-memories")
                        .param("state", "active")
                        .param("query", "风格")
                        .param("project", "wao")
                        .param("source", "codex")
                        .param("offset", "0")
                        .header(HttpHeaders.IF_NONE_MATCH, updatedEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.items.length()").value(2))
                .andReturn();
        String otherEtag = otherAccount.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(otherEtag).isNotBlank().startsWith("\"").endsWith("\"").isNotEqualTo(updatedEtag);
        assertThat(otherAccount.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");
    }

    @Test
    void historySupportsEtag304InvalidationAndAccountIsolation() throws Exception {
        LocalDateTime now = LocalDateTime.of(2026, 12, 31, 10, 0);
        List<Entry> initial = List.of(new Entry(
                "am-1", "rev-1", 1, "active", "preference", "代码风格", "保持简洁",
                "wao", "codex", "init", true, now, now));
        when(memories.history("m1", "am-1")).thenReturn(initial);

        MvcResult first = mvc.perform(get("/api/agent-memories/am-1/history"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data[0].version").value(1))
                .andReturn();
        String etag = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(first.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        MvcResult cached = mvc.perform(get("/api/agent-memories/am-1/history")
                        .header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, etag))
                .andExpect(content().string(""))
                .andReturn();
        assertThat(cached.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        // History changed -> 200 with new ETag
        List<Entry> updatedPayload = List.of(
                initial.get(0),
                new Entry("am-1", "rev-2", 2, "active", "preference", "代码风格", "保持简洁且清晰",
                        "wao", "codex", "v2", true, now.plusMinutes(10), now.plusMinutes(10)));
        when(memories.history("m1", "am-1")).thenReturn(updatedPayload);
        MvcResult updated = mvc.perform(get("/api/agent-memories/am-1/history")
                        .header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.length()").value(2))
                .andReturn();
        String updatedEtag = updated.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(updatedEtag).isNotBlank().startsWith("\"").endsWith("\"").isNotEqualTo(etag);

        // Switch account with identical payload -> must not hit 304
        when(currentMember.accountId(any())).thenReturn("acc-2");
        when(currentMember.id(any())).thenReturn("m2");
        when(memories.history("m2", "am-1")).thenReturn(updatedPayload);
        MvcResult otherAccount = mvc.perform(get("/api/agent-memories/am-1/history")
                        .header(HttpHeaders.IF_NONE_MATCH, updatedEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.length()").value(2))
                .andReturn();
        String otherEtag = otherAccount.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(otherEtag).isNotBlank().startsWith("\"").endsWith("\"").isNotEqualTo(updatedEtag);
        assertThat(otherAccount.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");
    }
}
