package cn.wayuwa.wao.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static org.springframework.test.web.servlet.setup.MockMvcBuilders.standaloneSetup;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.GlobalExceptionHandler;
import cn.wayuwa.wao.dto.AskAiModelDtos.AskAiModelCatalogDto;
import cn.wayuwa.wao.dto.AskAiModelDtos.AskAiModelGroupDto;
import cn.wayuwa.wao.dto.AskAiModelDtos.AskAiModelOptionDto;
import cn.wayuwa.wao.service.OrcaModelPoolService;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

class AskAiModelControllerTest {
    private OrcaModelPoolService modelPool;
    private CurrentMember member;
    private MockMvc mvc;

    @BeforeEach
    void setup() {
        modelPool = mock(OrcaModelPoolService.class);
        member = mock(CurrentMember.class);
        mvc = standaloneSetup(new AskAiModelController(modelPool, member))
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
    }

    @Test
    void catalogSupportsStrongEtag304ContentChangeAndAccountIsolation() throws Exception {
        mvc.perform(get("/api/assistant/ask-models"))
                .andExpect(status().isUnauthorized());

        when(member.accountId(any())).thenReturn("acc-1");
        when(member.id(any())).thenReturn("m1");

        AskAiModelOptionDto opt = new AskAiModelOptionDto(
                "antigravity:gemini", "antigravity", "Antigravity", "gemini", "Gemini",
                "desc", true, "medium", List.of("low", "medium"), "available", true, null, 0, null);
        AskAiModelCatalogDto cat1 = new AskAiModelCatalogDto(
                "orca", "auto", true, false, "2026-12-31T10:00:00Z", "ok",
                List.of(new AskAiModelGroupDto("antigravity", "Antigravity", true, List.of(opt))));
        AskAiModelCatalogDto cat2 = new AskAiModelCatalogDto(
                "orca", "auto", true, false, "2026-12-31T10:05:00Z", "refreshed",
                List.of(new AskAiModelGroupDto("antigravity", "Antigravity", true, List.of(opt))));

        when(modelPool.catalog()).thenReturn(cat1);
        when(modelPool.refreshCatalog()).thenReturn(cat2);

        MvcResult first = mvc.perform(get("/api/assistant/ask-models"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data.updatedAt").value("2026-12-31T10:00:00Z"))
                .andReturn();
        String etag1 = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag1).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(first.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        mvc.perform(get("/api/assistant/ask-models").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, etag1))
                .andExpect(content().string(""));

        when(modelPool.catalog()).thenReturn(cat2);
        String etag2 = mvc.perform(get("/api/assistant/ask-models").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.updatedAt").value("2026-12-31T10:05:00Z"))
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag2).isNotBlank().isNotEqualTo(etag1);

        when(member.accountId(any())).thenReturn("acc-2");
        when(member.id(any())).thenReturn("m2");
        String otherEtag = mvc.perform(get("/api/assistant/ask-models").header(HttpHeaders.IF_NONE_MATCH, etag2))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(otherEtag).isNotBlank().isNotEqualTo(etag2);

        mvc.perform(post("/api/assistant/ask-models/refresh"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-store"))
                .andExpect(jsonPath("$.data.statusMessage").value("refreshed"));
    }
}
