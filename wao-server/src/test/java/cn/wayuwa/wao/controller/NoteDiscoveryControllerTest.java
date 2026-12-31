package cn.wayuwa.wao.controller;
import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.*;
import cn.wayuwa.wao.dto.DocDto;
import cn.wayuwa.wao.service.*;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.*;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;
import static org.springframework.test.web.servlet.setup.MockMvcBuilders.standaloneSetup;
class NoteDiscoveryControllerTest {
    NoteDiscoveryService service;KnowledgeService knowledge;CurrentMember member;MockMvc mvc;
    @BeforeEach void setup(){service=mock(NoteDiscoveryService.class);knowledge=mock(KnowledgeService.class);member=mock(CurrentMember.class);mvc=standaloneSetup(new NoteDiscoveryController(service,knowledge,member)).setControllerAdvice(new GlobalExceptionHandler()).build();}
    @Test void missingMemberNeverFallsBack() throws Exception {mvc.perform(get("/api/note-discoveries/current")).andExpect(status().isUnauthorized());verifyNoInteractions(service);}
    @Test void requestCannotChooseAnotherMember() throws Exception {when(member.id(any())).thenReturn("own");when(service.current("own")).thenReturn(Map.of("automationState","OFF"));mvc.perform(get("/api/note-discoveries/current").param("memberId","foreign")).andExpect(status().isOk()).andExpect(jsonPath("$.data.automationState").value("OFF"));verify(service).current("own");}
    @Test void invalidFeedbackDoesNotReachService() throws Exception {when(member.id(any())).thenReturn("own");for(String body:new String[]{"{\"expectedVersion\":1.5,\"saved\":true}","{\"expectedVersion\":0,\"memberId\":\"foreign\",\"saved\":true}","{\"saved\":true}"})mvc.perform(patch("/api/note-discoveries/items/a/feedback").contentType("application/json").content(body)).andExpect(status().isBadRequest());verifyNoInteractions(service);}
    @Test void independentFeedbackConflictIs409() throws Exception {when(member.id(any())).thenReturn("own");when(service.feedback(eq("own"),eq("a"),eq(0L),anyMap())).thenThrow(new ConflictException("版本变化"));mvc.perform(patch("/api/note-discoveries/items/a/feedback").contentType("application/json").content("{\"expectedVersion\":0,\"saved\":true}")).andExpect(status().isConflict());}
    @Test void privateSourceDenialIs404() throws Exception {when(member.id(any())).thenReturn("own");doThrow(new NotFoundException("来源不可访问")).when(service).requireSource("own","a","foreign-doc");mvc.perform(get("/api/note-discoveries/items/a/sources/foreign-doc")).andExpect(status().isNotFound());}
    @Test void preferenceNeedsBothFieldsAndNonnegativeVersion() throws Exception {when(member.id(any())).thenReturn("own");for(String body:new String[]{"{}","{\"enabled\":true,\"expectedVersion\":-1}"})mvc.perform(put("/api/note-discoveries/preference").contentType("application/json").content(body)).andExpect(status().isBadRequest());verifyNoInteractions(service);}

    @Test
    void readonlyEndpointsSupportStrongEtag304ContentChangeQueryParamsAndAccountIsolation() throws Exception {
        when(member.accountId(any())).thenReturn("acc-1");
        when(member.id(any())).thenReturn("own");

        DocDto doc1 = new DocDto("doc-1", "小记标题1", "own", "2026-12-31T10:00:00+08:00",
                "2026-12-31T10:00:00+08:00", false, List.of(), List.of(), null, List.of(),
                "kb-notes", null, 1, List.of());
        DocDto doc2 = new DocDto("doc-1", "小记标题2", "own", "2026-12-31T10:00:00+08:00",
                "2026-12-31T11:00:00+08:00", false, List.of(), List.of(), null, List.of(),
                "kb-notes", null, 2, List.of());

        when(service.current("own")).thenReturn(Map.of("automationState", "ON", "items", List.of("a")));
        when(service.page("own", true, null, 20)).thenReturn(Map.of("items", List.of("s1")));
        when(service.page("own", true, "c2", 10)).thenReturn(Map.of("items", List.of("s1")));
        when(service.page("own", false, null, 20)).thenReturn(Map.of("items", List.of("l1")));
        when(service.page("own", false, "c3", 5)).thenReturn(Map.of("items", List.of("l1")));
        when(service.preference("own")).thenReturn(Map.of("enabled", true, "version", 1));
        when(service.item("own", "item-1")).thenReturn(Map.of("id", "item-1", "summary", "v1"));
        when(knowledge.getDoc("doc-1")).thenReturn(doc1);

        // 1) GET /api/note-discoveries/current
        MvcResult rCurrent = mvc.perform(get("/api/note-discoveries/current"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data.automationState").value("ON"))
                .andReturn();
        String currentEtag = rCurrent.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(currentEtag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(rCurrent.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");
        mvc.perform(get("/api/note-discoveries/current").header(HttpHeaders.IF_NONE_MATCH, currentEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, currentEtag))
                .andExpect(content().string(""));
        when(service.current("own")).thenReturn(Map.of("automationState", "OFF", "items", List.of("a")));
        String currentEtag2 = mvc.perform(get("/api/note-discoveries/current").header(HttpHeaders.IF_NONE_MATCH, currentEtag))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(currentEtag2).isNotBlank().isNotEqualTo(currentEtag);

        // 2) GET /api/note-discoveries/saved (including query params cursor & limit)
        MvcResult rSaved = mvc.perform(get("/api/note-discoveries/saved"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andReturn();
        String savedEtag = rSaved.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(savedEtag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(rSaved.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");
        mvc.perform(get("/api/note-discoveries/saved").header(HttpHeaders.IF_NONE_MATCH, savedEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, savedEtag))
                .andExpect(content().string(""));
        String savedParamEtag = mvc.perform(get("/api/note-discoveries/saved")
                        .param("cursor", "c2").param("limit", "10")
                        .header(HttpHeaders.IF_NONE_MATCH, savedEtag))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(savedParamEtag).isNotBlank().isNotEqualTo(savedEtag);
        when(service.page("own", true, null, 20)).thenReturn(Map.of("items", List.of("s1", "s2")));
        String savedEtag2 = mvc.perform(get("/api/note-discoveries/saved").header(HttpHeaders.IF_NONE_MATCH, savedEtag))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(savedEtag2).isNotBlank().isNotEqualTo(savedEtag);

        // 3) GET /api/note-discoveries/legacy
        MvcResult rLegacy = mvc.perform(get("/api/note-discoveries/legacy"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andReturn();
        String legacyEtag = rLegacy.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(legacyEtag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(rLegacy.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");
        mvc.perform(get("/api/note-discoveries/legacy").header(HttpHeaders.IF_NONE_MATCH, legacyEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, legacyEtag))
                .andExpect(content().string(""));
        String legacyParamEtag = mvc.perform(get("/api/note-discoveries/legacy")
                        .param("cursor", "c3").param("limit", "5")
                        .header(HttpHeaders.IF_NONE_MATCH, legacyEtag))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(legacyParamEtag).isNotBlank().isNotEqualTo(legacyEtag);
        when(service.page("own", false, null, 20)).thenReturn(Map.of("items", List.of("l2")));
        String legacyEtag2 = mvc.perform(get("/api/note-discoveries/legacy").header(HttpHeaders.IF_NONE_MATCH, legacyEtag))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(legacyEtag2).isNotBlank().isNotEqualTo(legacyEtag);

        // 4) GET /api/note-discoveries/preference
        MvcResult rPref = mvc.perform(get("/api/note-discoveries/preference"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andReturn();
        String prefEtag = rPref.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(prefEtag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(rPref.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");
        mvc.perform(get("/api/note-discoveries/preference").header(HttpHeaders.IF_NONE_MATCH, prefEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, prefEtag))
                .andExpect(content().string(""));
        when(service.preference("own")).thenReturn(Map.of("enabled", false, "version", 2));
        String prefEtag2 = mvc.perform(get("/api/note-discoveries/preference").header(HttpHeaders.IF_NONE_MATCH, prefEtag))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(prefEtag2).isNotBlank().isNotEqualTo(prefEtag);

        // 5) GET /api/note-discoveries/items/{id}
        MvcResult rItem = mvc.perform(get("/api/note-discoveries/items/item-1"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andReturn();
        String itemEtag = rItem.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(itemEtag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(rItem.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");
        mvc.perform(get("/api/note-discoveries/items/item-1").header(HttpHeaders.IF_NONE_MATCH, itemEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, itemEtag))
                .andExpect(content().string(""));
        when(service.item("own", "item-1")).thenReturn(Map.of("id", "item-1", "summary", "v2"));
        String itemEtag2 = mvc.perform(get("/api/note-discoveries/items/item-1").header(HttpHeaders.IF_NONE_MATCH, itemEtag))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(itemEtag2).isNotBlank().isNotEqualTo(itemEtag);

        // 6) GET /api/note-discoveries/items/{id}/sources/{docId}
        MvcResult rSource = mvc.perform(get("/api/note-discoveries/items/item-1/sources/doc-1"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data.title").value("小记标题1"))
                .andReturn();
        String sourceEtag = rSource.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(sourceEtag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(rSource.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");
        mvc.perform(get("/api/note-discoveries/items/item-1/sources/doc-1").header(HttpHeaders.IF_NONE_MATCH, sourceEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, sourceEtag))
                .andExpect(content().string(""));
        when(knowledge.getDoc("doc-1")).thenReturn(doc2);
        String sourceEtag2 = mvc.perform(get("/api/note-discoveries/items/item-1/sources/doc-1").header(HttpHeaders.IF_NONE_MATCH, sourceEtag))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(sourceEtag2).isNotBlank().isNotEqualTo(sourceEtag);

        // Account switch -> none of the 6 endpoints may return 304
        when(member.accountId(any())).thenReturn("acc-2");
        when(member.id(any())).thenReturn("other");
        when(service.current("other")).thenReturn(Map.of("automationState", "OFF", "items", List.of("a")));
        when(service.page("other", true, null, 20)).thenReturn(Map.of("items", List.of("s1", "s2")));
        when(service.page("other", false, null, 20)).thenReturn(Map.of("items", List.of("l2")));
        when(service.preference("other")).thenReturn(Map.of("enabled", false, "version", 2));
        when(service.item("other", "item-1")).thenReturn(Map.of("id", "item-1", "summary", "v2"));

        assertThat(mvc.perform(get("/api/note-discoveries/current").header(HttpHeaders.IF_NONE_MATCH, currentEtag2))
                .andExpect(status().isOk()).andReturn().getResponse().getHeader(HttpHeaders.ETAG))
                .isNotEqualTo(currentEtag2);
        assertThat(mvc.perform(get("/api/note-discoveries/saved").header(HttpHeaders.IF_NONE_MATCH, savedEtag2))
                .andExpect(status().isOk()).andReturn().getResponse().getHeader(HttpHeaders.ETAG))
                .isNotEqualTo(savedEtag2);
        assertThat(mvc.perform(get("/api/note-discoveries/legacy").header(HttpHeaders.IF_NONE_MATCH, legacyEtag2))
                .andExpect(status().isOk()).andReturn().getResponse().getHeader(HttpHeaders.ETAG))
                .isNotEqualTo(legacyEtag2);
        assertThat(mvc.perform(get("/api/note-discoveries/preference").header(HttpHeaders.IF_NONE_MATCH, prefEtag2))
                .andExpect(status().isOk()).andReturn().getResponse().getHeader(HttpHeaders.ETAG))
                .isNotEqualTo(prefEtag2);
        assertThat(mvc.perform(get("/api/note-discoveries/items/item-1").header(HttpHeaders.IF_NONE_MATCH, itemEtag2))
                .andExpect(status().isOk()).andReturn().getResponse().getHeader(HttpHeaders.ETAG))
                .isNotEqualTo(itemEtag2);
        assertThat(mvc.perform(get("/api/note-discoveries/items/item-1/sources/doc-1").header(HttpHeaders.IF_NONE_MATCH, sourceEtag2))
                .andExpect(status().isOk()).andReturn().getResponse().getHeader(HttpHeaders.ETAG))
                .isNotEqualTo(sourceEtag2);
    }
}
