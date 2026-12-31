package cn.wayuwa.wao.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.service.AgendaFeedService;
import cn.wayuwa.wao.service.AgendaFeedService.FeedSnapshot;
import cn.wayuwa.wao.service.AgendaFeedService.Provider;
import cn.wayuwa.wao.service.AgendaFeedService.Snapshot;
import cn.wayuwa.wao.service.AgendaFeedService.SourceType;
import cn.wayuwa.wao.service.AgendaService;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class AgendaControllerTest {
    private final CurrentMember current = mock(CurrentMember.class);
    private final AgendaService agenda = mock(AgendaService.class);
    private final AgendaFeedService feeds = mock(AgendaFeedService.class);
    private MockMvc mvc;

    @BeforeEach
    void setup() {
        when(current.accountId(any())).thenReturn("acc-1");
        when(current.id(any())).thenReturn("m1");
        mvc = MockMvcBuilders.standaloneSetup(new AgendaController(current, agenda, feeds)).build();
    }

    @Test
    void multiSourceAndLegacyRoutesCoexistWithoutAmbiguity() throws Exception {
        var from = LocalDate.parse("2026-12-01");
        var to = LocalDate.parse("2026-12-31");
        var feed = new FeedSnapshot(
                "feed_abc", Provider.MAC_EVENTKIT, SourceType.MAC_EVENTKIT,
                "Teams - 邮箱 A", "#6957E6", "ek-1", "Exchange", true, 0, false,
                "rev-1", false, Instant.parse("2026-12-19T08:00:00Z"), List.of(), null);
        when(feeds.listFeeds("m1", from, to)).thenReturn(List.of(feed));
        when(feeds.createFeed(eq("m1"), any(), any(), any())).thenReturn(feed);
        when(feeds.updateFeed(eq("m1"), eq("feed_abc"), any(), any(), any())).thenReturn(feed);
        when(feeds.saveSnapshot(eq("m1"), eq("feed_abc"), any(), any(), any())).thenReturn(feed);
        when(feeds.read("m1", Provider.FEISHU, from, to))
                .thenReturn(new Snapshot(Provider.FEISHU, "rev-old", false, null, List.of(), null));
        when(feeds.save(eq("m1"), eq(Provider.FEISHU), any(), eq(from), eq(to)))
                .thenReturn(new Snapshot(Provider.FEISHU, "rev-new", false, null, List.of(), null));

        mvc.perform(get("/api/calendar/agenda/feeds").param("from", "2026-12-01").param("to", "2026-12-31"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[0].id").value("feed_abc"));

        mvc.perform(post("/api/calendar/agenda/feeds")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"provider\":\"MAC_EVENTKIT\",\"sourceType\":\"MAC_EVENTKIT\",\"name\":\"Teams - 邮箱 A\",\"externalKey\":\"ek-1\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.id").value("feed_abc"));

        mvc.perform(put("/api/calendar/agenda/feeds/feed_abc")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"Teams - A\",\"hideTitle\":true}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.id").value("feed_abc"));

        mvc.perform(put("/api/calendar/agenda/feeds/feed_abc/snapshot")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"events\":[]}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.id").value("feed_abc"));

        mvc.perform(delete("/api/calendar/agenda/feeds/feed_abc"))
                .andExpect(status().isOk());
        verify(feeds).deleteFeed("m1", "feed_abc", null);

        // Legacy routes for old iOS clients
        mvc.perform(get("/api/calendar/agenda/feeds/FEISHU").param("from", "2026-12-01").param("to", "2026-12-31"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.revision").value("rev-old"));

        mvc.perform(put("/api/calendar/agenda/feeds/FEISHU")
                        .param("from", "2026-12-01").param("to", "2026-12-31")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"revision\":null,\"source\":\"BEGIN:VCALENDAR\\nEND:VCALENDAR\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.revision").value("rev-new"));

        mvc.perform(delete("/api/calendar/agenda/feeds/FEISHU").param("revision", "rev-new"))
                .andExpect(status().isOk());
        verify(feeds).remove("m1", Provider.FEISHU, "rev-new");
    }

    @Test
    void agendaReadEndpointsSupportEtag304InvalidationAndAccountIsolation() throws Exception {
        var from = LocalDate.parse("2026-12-01");
        var to = LocalDate.parse("2026-12-31");
        var entry1 = new AgendaService.Entry(
                "周会", LocalDateTime.of(2026, 12, 10, 10, 0), LocalDateTime.of(2026, 12, 10, 11, 0),
                false, "会议室 A", "", AgendaService.Frequency.NONE, null, 15);
        var entry2 = new AgendaService.Entry(
                "周会（改期）", LocalDateTime.of(2026, 12, 10, 14, 0), LocalDateTime.of(2026, 12, 10, 15, 0),
                false, "会议室 B", "", AgendaService.Frequency.NONE, null, 15);
        var inst1 = new AgendaService.Instance("ev-1", 1L, 0, LocalDate.parse("2026-12-10"), entry1);
        var inst2 = new AgendaService.Instance("ev-1", 2L, 0, LocalDate.parse("2026-12-10"), entry2);
        when(agenda.list("m1", from, to)).thenReturn(List.of(inst1));

        MvcResult first = mvc.perform(get("/api/calendar/agenda").param("from", "2026-12-01").param("to", "2026-12-31"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data[0].id").value("ev-1"))
                .andReturn();
        String etag = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertStrongPrivateNoCache(first, etag);

        MvcResult cached = mvc.perform(get("/api/calendar/agenda")
                        .param("from", "2026-12-01").param("to", "2026-12-31")
                        .header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, etag))
                .andExpect(content().string(""))
                .andReturn();
        assertPrivateNoCache(cached);

        // Underlying data changed -> 200 with new ETag
        when(agenda.list("m1", from, to)).thenReturn(List.of(inst2));
        MvcResult updated = mvc.perform(get("/api/calendar/agenda")
                        .param("from", "2026-12-01").param("to", "2026-12-31")
                        .header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[0].revision").value(2))
                .andReturn();
        String updatedEtag = updated.getResponse().getHeader(HttpHeaders.ETAG);
        assertStrongPrivateNoCache(updated, updatedEtag);
        assertThat(updatedEtag).isNotEqualTo(etag);

        // Switch account with identical payload -> must not hit 304
        when(current.accountId(any())).thenReturn("acc-2");
        when(current.id(any())).thenReturn("m2");
        when(agenda.list("m2", from, to)).thenReturn(List.of(inst2));
        MvcResult otherAccount = mvc.perform(get("/api/calendar/agenda")
                        .param("from", "2026-12-01").param("to", "2026-12-31")
                        .header(HttpHeaders.IF_NONE_MATCH, updatedEtag))
                .andExpect(status().isOk())
                .andReturn();
        String otherEtag = otherAccount.getResponse().getHeader(HttpHeaders.ETAG);
        assertStrongPrivateNoCache(otherAccount, otherEtag);
        assertThat(otherEtag).isNotEqualTo(updatedEtag);

        // Also cover /feeds and /feeds/{provider} 304 round-trips
        var feed = new FeedSnapshot(
                "feed_abc", Provider.MAC_EVENTKIT, SourceType.MAC_EVENTKIT,
                "Teams - 邮箱 A", "#6957E6", "ek-1", "Exchange", true, 0, false,
                "rev-1", false, Instant.parse("2026-12-19T08:00:00Z"), List.of(), null);
        when(feeds.listFeeds("m2", from, to)).thenReturn(List.of(feed));
        MvcResult feedsFirst = mvc.perform(get("/api/calendar/agenda/feeds")
                        .param("from", "2026-12-01").param("to", "2026-12-31"))
                .andExpect(status().isOk())
                .andReturn();
        String feedsEtag = feedsFirst.getResponse().getHeader(HttpHeaders.ETAG);
        assertStrongPrivateNoCache(feedsFirst, feedsEtag);
        mvc.perform(get("/api/calendar/agenda/feeds")
                        .param("from", "2026-12-01").param("to", "2026-12-31")
                        .header(HttpHeaders.IF_NONE_MATCH, feedsEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, feedsEtag))
                .andExpect(content().string(""));

        when(feeds.read("m2", Provider.FEISHU, from, to))
                .thenReturn(new Snapshot(Provider.FEISHU, "rev-old", false, null, List.of(), null));
        MvcResult legacyFirst = mvc.perform(get("/api/calendar/agenda/feeds/FEISHU")
                        .param("from", "2026-12-01").param("to", "2026-12-31"))
                .andExpect(status().isOk())
                .andReturn();
        String legacyEtag = legacyFirst.getResponse().getHeader(HttpHeaders.ETAG);
        assertStrongPrivateNoCache(legacyFirst, legacyEtag);
        mvc.perform(get("/api/calendar/agenda/feeds/FEISHU")
                        .param("from", "2026-12-01").param("to", "2026-12-31")
                        .header(HttpHeaders.IF_NONE_MATCH, legacyEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, legacyEtag))
                .andExpect(content().string(""));
    }

    private static void assertStrongPrivateNoCache(MvcResult result, String etag) {
        assertThat(etag).isNotBlank().startsWith("\"").endsWith("\"");
        assertPrivateNoCache(result);
    }

    private static void assertPrivateNoCache(MvcResult result) {
        String cacheControl = result.getResponse().getHeader(HttpHeaders.CACHE_CONTROL);
        assertThat(cacheControl).contains("private").contains("no-cache");
    }
}
