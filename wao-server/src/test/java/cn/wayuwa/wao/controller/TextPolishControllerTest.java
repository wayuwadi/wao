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
import cn.wayuwa.wao.dto.TextPolishRecordDto;
import cn.wayuwa.wao.dto.TextPolishWorkspaceDto;
import cn.wayuwa.wao.service.TextPolishService;
import java.time.LocalDateTime;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class TextPolishControllerTest {

    private final TextPolishService service = mock(TextPolishService.class);
    private final CurrentMember currentMember = mock(CurrentMember.class);
    private MockMvc mvc;

    @BeforeEach
    void setup() {
        when(currentMember.accountId(any())).thenReturn("acc-1");
        when(currentMember.idOr(any(), eq("unknown"))).thenReturn("m1");
        mvc = MockMvcBuilders.standaloneSetup(new TextPolishController(service, currentMember)).build();
    }

    @Test
    void workspaceSupportsEtag304InvalidationAndAccountIsolation() throws Exception {
        TextPolishWorkspaceDto initial = new TextPolishWorkspaceDto(
                "简洁专业",
                List.of(new TextPolishRecordDto("r1", "简洁专业", "原文", "润色后", LocalDateTime.of(2026, 12, 31, 10, 0))));
        when(service.workspace("m1")).thenReturn(initial);

        MvcResult first = mvc.perform(get("/api/text-polish"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data.prompt").value("简洁专业"))
                .andExpect(jsonPath("$.data.records[0].id").value("r1"))
                .andReturn();
        String etag = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(first.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        MvcResult cached = mvc.perform(get("/api/text-polish").header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, etag))
                .andExpect(content().string(""))
                .andReturn();
        assertThat(cached.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        // Prompt / history changed -> 200 with new ETag
        TextPolishWorkspaceDto updatedPayload = new TextPolishWorkspaceDto(
                "更正式",
                initial.records());
        when(service.workspace("m1")).thenReturn(updatedPayload);
        MvcResult updated = mvc.perform(get("/api/text-polish").header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.prompt").value("更正式"))
                .andReturn();
        String updatedEtag = updated.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(updatedEtag).isNotBlank().startsWith("\"").endsWith("\"").isNotEqualTo(etag);
        assertThat(updated.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        // Switch account with identical payload -> must not hit 304
        when(currentMember.accountId(any())).thenReturn("acc-2");
        when(currentMember.idOr(any(), eq("unknown"))).thenReturn("m2");
        when(service.workspace("m2")).thenReturn(updatedPayload);
        MvcResult otherAccount = mvc.perform(get("/api/text-polish").header(HttpHeaders.IF_NONE_MATCH, updatedEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.prompt").value("更正式"))
                .andReturn();
        String otherEtag = otherAccount.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(otherEtag).isNotBlank().startsWith("\"").endsWith("\"").isNotEqualTo(updatedEtag);
    }
}
