package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.GlobalExceptionHandler;
import cn.wayuwa.wao.service.NoteAiWorkflowService;
import cn.wayuwa.wao.service.NoteAiWorkflowService.Status;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

class NoteAiWorkflowControllerTest {

    private NoteAiWorkflowService workflows;
    private CurrentMember currentMember;
    private MockMvc mvc;

    @BeforeEach
    void setUp() {
        workflows = mock(NoteAiWorkflowService.class);
        currentMember = mock(CurrentMember.class);
        mvc = MockMvcBuilders.standaloneSetup(new NoteAiWorkflowController(workflows, currentMember))
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
    }

    @Test
    void listRequiresAuthAndSupportsConditionalEtag304() throws Exception {
        when(currentMember.id(any())).thenReturn(null);
        mvc.perform(get("/api/docs/notes/ai-workflows"))
                .andExpect(status().isUnauthorized());

        when(currentMember.accountId(any())).thenReturn("acc-1");
        when(currentMember.id(any())).thenReturn("m1");
        Status running = new Status("doc-1", "RUNNING", "PENDING", "SKIPPED", null);
        Status done = new Status("doc-1", "DONE", "DONE", "SKIPPED", null);
        when(workflows.list("m1")).thenReturn(List.of(running));

        MvcResult first = mvc.perform(get("/api/docs/notes/ai-workflows"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andReturn();
        String etag1 = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag1).isNotBlank().startsWith("\"").endsWith("\"");

        mvc.perform(get("/api/docs/notes/ai-workflows").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, etag1))
                .andExpect(content().bytes(new byte[0]));

        when(workflows.list("m1")).thenReturn(List.of(done));
        MvcResult second = mvc.perform(get("/api/docs/notes/ai-workflows").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isOk())
                .andReturn();
        String etag2 = second.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag2).isNotBlank().isNotEqualTo(etag1);

        // Account switch -> must not hit 304
        when(currentMember.accountId(any())).thenReturn("acc-2");
        when(currentMember.id(any())).thenReturn("m2");
        when(workflows.list("m2")).thenReturn(List.of(done));
        MvcResult other = mvc.perform(get("/api/docs/notes/ai-workflows").header(HttpHeaders.IF_NONE_MATCH, etag2))
                .andExpect(status().isOk())
                .andReturn();
        assertThat(other.getResponse().getHeader(HttpHeaders.ETAG)).isNotBlank().isNotEqualTo(etag2);
    }
}
