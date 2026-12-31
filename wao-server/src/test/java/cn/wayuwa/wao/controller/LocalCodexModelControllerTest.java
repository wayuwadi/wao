package cn.wayuwa.wao.controller;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static org.springframework.test.web.servlet.setup.MockMvcBuilders.standaloneSetup;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.GlobalExceptionHandler;
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.service.LocalCodexModelService;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

class LocalCodexModelControllerTest {
    @Test void anonymousRequestsDoNotStartCodex() {
        var service = mock(LocalCodexModelService.class); var member = mock(CurrentMember.class);
        var request = new MockHttpServletRequest();
        var controller = new LocalCodexModelController(service, member);
        assertThatThrownBy(() -> controller.get(request)).isInstanceOf(UnauthorizedException.class);
        verifyNoInteractions(service);
        when(member.id(request)).thenReturn("test-member");
        controller.get(request); verify(service).catalog();
    }

    @Test void getSupportsStrongEtag304ContentChangeAndAccountIsolation() throws Exception {
        var service = mock(LocalCodexModelService.class);
        var member = mock(CurrentMember.class);
        MockMvc mvc = standaloneSetup(new LocalCodexModelController(service, member))
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();

        when(member.accountId(any())).thenReturn("acc-1");
        when(member.id(any())).thenReturn("m1");

        var cat1 = new LocalCodexModelService.Catalog(
                List.of(new LocalCodexModelService.Model("gpt-6-astra", "GPT-6 Astra", List.of("low", "medium"))),
                "2026-12-31T10:00:00Z", false, "ok");
        var cat2 = new LocalCodexModelService.Catalog(
                List.of(new LocalCodexModelService.Model("gpt-6-astra", "GPT-6 Astra", List.of("low", "medium", "high"))),
                "2026-12-31T10:05:00Z", false, "updated");

        when(service.catalog()).thenReturn(cat1);

        MvcResult first = mvc.perform(get("/api/assistant/codex-models"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data.message").value("ok"))
                .andReturn();
        String etag1 = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag1).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(first.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        mvc.perform(get("/api/assistant/codex-models").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, etag1))
                .andExpect(content().string(""));

        when(service.catalog()).thenReturn(cat2);
        String etag2 = mvc.perform(get("/api/assistant/codex-models").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.message").value("updated"))
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag2).isNotBlank().isNotEqualTo(etag1);

        when(member.accountId(any())).thenReturn("acc-2");
        when(member.id(any())).thenReturn("m2");
        String otherEtag = mvc.perform(get("/api/assistant/codex-models").header(HttpHeaders.IF_NONE_MATCH, etag2))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(otherEtag).isNotBlank().isNotEqualTo(etag2);
    }
}
