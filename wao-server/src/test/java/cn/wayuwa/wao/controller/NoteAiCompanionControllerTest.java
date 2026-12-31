package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.GlobalExceptionHandler;
import cn.wayuwa.wao.service.NoteAiCompanionService;
import java.util.List;
import java.util.Map;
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

class NoteAiCompanionControllerTest {

    private CurrentMember member;
    private NoteAiCompanionService companion;
    private MockMvc mvc;

    @BeforeEach
    void setUp() {
        member = mock(CurrentMember.class);
        companion = mock(NoteAiCompanionService.class);
        mvc = MockMvcBuilders.standaloneSetup(new NoteAiCompanionController(member, companion))
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
        when(member.accountId(any())).thenReturn("acc-1");
        when(member.id(any())).thenReturn("m1");
    }

    @Test
    void allFourGetEndpointsSupportEtag304ChangeAndAccountSwitch() throws Exception {
        // 1. GET /api/docs/notes/ai-companion
        when(companion.overview("m1")).thenReturn(Map.of("mode", "AUTO", "queued", 1, "running", 0));
        MvcResult ov1 = mvc.perform(get("/api/docs/notes/ai-companion"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andReturn();
        String ovEtag1 = ov1.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(ovEtag1).isNotBlank().startsWith("\"").endsWith("\"");

        mvc.perform(get("/api/docs/notes/ai-companion").header(HttpHeaders.IF_NONE_MATCH, ovEtag1))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, ovEtag1))
                .andExpect(content().bytes(new byte[0]));

        when(companion.overview("m1")).thenReturn(Map.of("mode", "AUTO", "queued", 0, "running", 1));
        MvcResult ov2 = mvc.perform(get("/api/docs/notes/ai-companion").header(HttpHeaders.IF_NONE_MATCH, ovEtag1))
                .andExpect(status().isOk())
                .andReturn();
        String ovEtag2 = ov2.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(ovEtag2).isNotBlank().isNotEqualTo(ovEtag1);

        // 2. GET /api/docs/notes/ai-receipts
        when(companion.receipts("m1")).thenReturn(List.of(Map.of("docId", "n1", "unread", 2)));
        MvcResult rec1 = mvc.perform(get("/api/docs/notes/ai-receipts"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andReturn();
        String recEtag1 = rec1.getResponse().getHeader(HttpHeaders.ETAG);

        mvc.perform(get("/api/docs/notes/ai-receipts").header(HttpHeaders.IF_NONE_MATCH, recEtag1))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, recEtag1))
                .andExpect(content().bytes(new byte[0]));

        when(companion.receipts("m1")).thenReturn(List.of(Map.of("docId", "n1", "unread", 0)));
        MvcResult rec2 = mvc.perform(get("/api/docs/notes/ai-receipts").header(HttpHeaders.IF_NONE_MATCH, recEtag1))
                .andExpect(status().isOk())
                .andReturn();
        String recEtag2 = rec2.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(recEtag2).isNotBlank().isNotEqualTo(recEtag1);

        // 3. GET /api/docs/notes/{docId}/ai-results?cursor=...
        when(companion.results("m1", "n1", null)).thenReturn(Map.of("items", List.of("a1"), "nextCursor", "c1"));
        when(companion.results("m1", "n1", "c1")).thenReturn(Map.of("items", List.of("a2"), "nextCursor", ""));
        MvcResult res1 = mvc.perform(get("/api/docs/notes/n1/ai-results"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andReturn();
        String resEtag1 = res1.getResponse().getHeader(HttpHeaders.ETAG);

        mvc.perform(get("/api/docs/notes/n1/ai-results").header(HttpHeaders.IF_NONE_MATCH, resEtag1))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, resEtag1))
                .andExpect(content().bytes(new byte[0]));

        MvcResult resPage2 = mvc.perform(get("/api/docs/notes/n1/ai-results")
                        .param("cursor", "c1")
                        .header(HttpHeaders.IF_NONE_MATCH, resEtag1))
                .andExpect(status().isOk())
                .andReturn();
        String resEtag2 = resPage2.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(resEtag2).isNotBlank().isNotEqualTo(resEtag1);

        // 4. GET /api/docs/notes/{docId}/ai-conversation
        when(companion.conversation("m1", "n1")).thenReturn(Map.of("messages", List.of("hi"), "runs", List.of()));
        MvcResult conv1 = mvc.perform(get("/api/docs/notes/n1/ai-conversation"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andReturn();
        String convEtag1 = conv1.getResponse().getHeader(HttpHeaders.ETAG);

        mvc.perform(get("/api/docs/notes/n1/ai-conversation").header(HttpHeaders.IF_NONE_MATCH, convEtag1))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, convEtag1))
                .andExpect(content().bytes(new byte[0]));

        when(companion.conversation("m1", "n1")).thenReturn(Map.of("messages", List.of("hi", "reply"), "runs", List.of()));
        MvcResult conv2 = mvc.perform(get("/api/docs/notes/n1/ai-conversation").header(HttpHeaders.IF_NONE_MATCH, convEtag1))
                .andExpect(status().isOk())
                .andReturn();
        String convEtag2 = conv2.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(convEtag2).isNotBlank().isNotEqualTo(convEtag1);

        // Account switch -> must not hit 304 on identical payloads
        when(member.accountId(any())).thenReturn("acc-2");
        when(member.id(any())).thenReturn("m2");
        when(companion.overview("m2")).thenReturn(Map.of("mode", "AUTO", "queued", 0, "running", 1));
        when(companion.receipts("m2")).thenReturn(List.of(Map.of("docId", "n1", "unread", 0)));
        when(companion.results("m2", "n1", "c1")).thenReturn(Map.of("items", List.of("a2"), "nextCursor", ""));
        when(companion.conversation("m2", "n1")).thenReturn(Map.of("messages", List.of("hi", "reply"), "runs", List.of()));

        MvcResult otherOv = mvc.perform(get("/api/docs/notes/ai-companion").header(HttpHeaders.IF_NONE_MATCH, ovEtag2))
                .andExpect(status().isOk()).andReturn();
        MvcResult otherRec = mvc.perform(get("/api/docs/notes/ai-receipts").header(HttpHeaders.IF_NONE_MATCH, recEtag2))
                .andExpect(status().isOk()).andReturn();
        MvcResult otherRes = mvc.perform(get("/api/docs/notes/n1/ai-results").param("cursor", "c1").header(HttpHeaders.IF_NONE_MATCH, resEtag2))
                .andExpect(status().isOk()).andReturn();
        MvcResult otherConv = mvc.perform(get("/api/docs/notes/n1/ai-conversation").header(HttpHeaders.IF_NONE_MATCH, convEtag2))
                .andExpect(status().isOk()).andReturn();

        assertThat(otherOv.getResponse().getHeader(HttpHeaders.ETAG)).isNotBlank().isNotEqualTo(ovEtag2);
        assertThat(otherRec.getResponse().getHeader(HttpHeaders.ETAG)).isNotBlank().isNotEqualTo(recEtag2);
        assertThat(otherRes.getResponse().getHeader(HttpHeaders.ETAG)).isNotBlank().isNotEqualTo(resEtag2);
        assertThat(otherConv.getResponse().getHeader(HttpHeaders.ETAG)).isNotBlank().isNotEqualTo(convEtag2);
    }
}
