package cn.wayuwa.wao.controller;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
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
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class AgendaControllerTest {
    private final CurrentMember current = mock(CurrentMember.class);
    private final AgendaService agenda = mock(AgendaService.class);
    private final AgendaFeedService feeds = mock(AgendaFeedService.class);
    private MockMvc mvc;

    @BeforeEach
    void setup() {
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
}
