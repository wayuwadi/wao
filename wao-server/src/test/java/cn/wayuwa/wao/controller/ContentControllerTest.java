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
import cn.wayuwa.wao.service.ContentService;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.List;
import java.util.function.Consumer;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class ContentControllerTest {

    private final ContentService contentService = mock(ContentService.class);
    private final CurrentMember currentMember = mock(CurrentMember.class);
    private final ObjectMapper mapper = new ObjectMapper();
    private MockMvc mvc;

    @BeforeEach
    void setup() {
        when(currentMember.accountId(any())).thenReturn("acc-1");
        when(currentMember.id(any())).thenReturn("m1");
        mvc = MockMvcBuilders.standaloneSetup(new ContentController(contentService, currentMember)).build();
    }

    @Test
    void calendarEventsSupportsEtag304InvalidationAndAccountIsolation() throws Exception {
        verifyEndpoint("/api/calendar/events", nodes -> when(contentService.events()).thenReturn(nodes), "evt-1", "evt-2");
    }

    @Test
    void scheduleSupportsEtag304InvalidationAndAccountIsolation() throws Exception {
        verifyEndpoint("/api/schedule", nodes -> when(contentService.schedule()).thenReturn(nodes), "sch-1", "sch-2");
    }

    @Test
    void suggestionsSupportsEtag304InvalidationAndAccountIsolation() throws Exception {
        verifyEndpoint("/api/suggestions", nodes -> when(contentService.suggestions()).thenReturn(nodes), "sug-1", "sug-2");
    }

    @Test
    void goalsSupportsEtag304InvalidationAndAccountIsolation() throws Exception {
        verifyEndpoint("/api/goals", nodes -> when(contentService.goals()).thenReturn(nodes), "goal-1", "goal-2");
    }

    private void verifyEndpoint(String path, Consumer<List<JsonNode>> stubber, String id1, String id2) throws Exception {
        List<JsonNode> initial = List.of(mapper.readTree("{\"id\":\"" + id1 + "\"}"));
        stubber.accept(initial);

        MvcResult first = mvc.perform(get(path))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data[0].id").value(id1))
                .andReturn();
        String etag = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(first.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        MvcResult cached = mvc.perform(get(path).header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, etag))
                .andExpect(content().string(""))
                .andReturn();
        assertThat(cached.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        // Payload changed -> 200 with new ETag
        List<JsonNode> updatedPayload = List.of(
                mapper.readTree("{\"id\":\"" + id1 + "\"}"),
                mapper.readTree("{\"id\":\"" + id2 + "\"}"));
        stubber.accept(updatedPayload);
        MvcResult updated = mvc.perform(get(path).header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.length()").value(2))
                .andExpect(jsonPath("$.data[1].id").value(id2))
                .andReturn();
        String updatedEtag = updated.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(updatedEtag).isNotBlank().startsWith("\"").endsWith("\"").isNotEqualTo(etag);
        assertThat(updated.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        // Switch account with identical payload -> must not hit 304
        when(currentMember.accountId(any())).thenReturn("acc-2");
        when(currentMember.id(any())).thenReturn("m2");
        MvcResult otherAccount = mvc.perform(get(path).header(HttpHeaders.IF_NONE_MATCH, updatedEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.length()").value(2))
                .andReturn();
        String otherEtag = otherAccount.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(otherEtag).isNotBlank().startsWith("\"").endsWith("\"").isNotEqualTo(updatedEtag);
        assertThat(otherAccount.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");
    }
}
