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
import cn.wayuwa.wao.dto.WeReadDtos.DailyBarDto;
import cn.wayuwa.wao.dto.WeReadDtos.PeerReadingBookDto;
import cn.wayuwa.wao.dto.WeReadDtos.WeReadBindingDto;
import cn.wayuwa.wao.dto.WeReadDtos.WeReadBookMetaDto;
import cn.wayuwa.wao.dto.WeReadDtos.WeReadBookNotesDto;
import cn.wayuwa.wao.dto.WeReadDtos.WeReadChapterNotesDto;
import cn.wayuwa.wao.dto.WeReadDtos.WeReadNoteItemDto;
import cn.wayuwa.wao.dto.WeReadDtos.WeReadOverviewDto;
import cn.wayuwa.wao.dto.WeReadDtos.WeReadPeerReadingDto;
import cn.wayuwa.wao.service.WeReadService;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class WeReadControllerTest {

    private final WeReadService service = mock(WeReadService.class);
    private final CurrentMember currentMember = mock(CurrentMember.class);
    private MockMvc mvc;

    @BeforeEach
    void setup() {
        when(currentMember.accountId(any())).thenReturn("acc-1");
        when(currentMember.id(any())).thenReturn("m1");
        mvc = MockMvcBuilders.standaloneSetup(new WeReadController(service, currentMember)).build();
    }

    @Test
    void bindingSupportsEtag304InvalidationAndAccountIsolation() throws Exception {
        var initial = new WeReadBindingDto(true, "wrk-***9f2a", true, "2026-12-31T10:00:00Z");
        when(service.getBinding("m1")).thenReturn(initial);

        MvcResult first = mvc.perform(get("/api/weread/binding"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data.bound").value(true))
                .andExpect(jsonPath("$.data.keyHint").value("wrk-***9f2a"))
                .andReturn();
        String etag = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertStrongPrivateNoCache(first, etag);

        MvcResult cached = mvc.perform(get("/api/weread/binding").header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, etag))
                .andExpect(content().string(""))
                .andReturn();
        assertPrivateNoCache(cached);

        var updatedPayload = new WeReadBindingDto(true, "wrk-***9f2a", false, "2026-12-31T10:05:00Z");
        when(service.getBinding("m1")).thenReturn(updatedPayload);
        MvcResult updated = mvc.perform(get("/api/weread/binding").header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.shareReadingEnabled").value(false))
                .andReturn();
        String updatedEtag = updated.getResponse().getHeader(HttpHeaders.ETAG);
        assertStrongPrivateNoCache(updated, updatedEtag);
        assertThat(updatedEtag).isNotEqualTo(etag);

        when(currentMember.accountId(any())).thenReturn("acc-2");
        when(currentMember.id(any())).thenReturn("m2");
        when(service.getBinding("m2")).thenReturn(updatedPayload);
        MvcResult otherAccount = mvc.perform(get("/api/weread/binding").header(HttpHeaders.IF_NONE_MATCH, updatedEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.shareReadingEnabled").value(false))
                .andReturn();
        String otherEtag = otherAccount.getResponse().getHeader(HttpHeaders.ETAG);
        assertStrongPrivateNoCache(otherAccount, otherEtag);
        assertThat(otherEtag).isNotEqualTo(updatedEtag);
    }

    @Test
    void overviewSupportsEtag304RefreshScopeInvalidationAndAccountIsolation() throws Exception {
        var initial = new WeReadOverviewDto(
                false, null, 7200, 600, 5, 3,
                List.of(new DailyBarDto("2026-12-31", "四", 1800)),
                9, 6, 2, 1, List.of(), List.of(), List.of(),
                "2026-12-31T10:00:00Z", 0);
        when(service.getOverview("m1", false)).thenReturn(initial);

        MvcResult first = mvc.perform(get("/api/weread/overview"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.shelfTotalCount").value(9))
                .andReturn();
        String etag = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertStrongPrivateNoCache(first, etag);

        mvc.perform(get("/api/weread/overview").header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, etag))
                .andExpect(content().string(""));

        // Different query param refresh=true with identical payload must not hit 304
        when(service.getOverview("m1", true)).thenReturn(initial);
        MvcResult refreshed = mvc.perform(get("/api/weread/overview")
                        .param("refresh", "true")
                        .header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isOk())
                .andReturn();
        String refreshEtag = refreshed.getResponse().getHeader(HttpHeaders.ETAG);
        assertStrongPrivateNoCache(refreshed, refreshEtag);
        assertThat(refreshEtag).isNotEqualTo(etag);

        // Underlying data changed -> 200 with new ETag
        var updatedPayload = new WeReadOverviewDto(
                false, null, 9000, 1200, 6, 4,
                List.of(new DailyBarDto("2026-12-31", "四", 3600)),
                10, 7, 2, 1, List.of(), List.of(), List.of(),
                "2026-12-31T11:00:00Z", 0);
        when(service.getOverview("m1", false)).thenReturn(updatedPayload);
        MvcResult updated = mvc.perform(get("/api/weread/overview").header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.shelfTotalCount").value(10))
                .andReturn();
        String updatedEtag = updated.getResponse().getHeader(HttpHeaders.ETAG);
        assertStrongPrivateNoCache(updated, updatedEtag);
        assertThat(updatedEtag).isNotEqualTo(etag);

        // Switch account with identical payload -> must not hit 304
        when(currentMember.accountId(any())).thenReturn("acc-2");
        when(currentMember.id(any())).thenReturn("m2");
        when(service.getOverview("m2", false)).thenReturn(updatedPayload);
        MvcResult otherAccount = mvc.perform(get("/api/weread/overview").header(HttpHeaders.IF_NONE_MATCH, updatedEtag))
                .andExpect(status().isOk())
                .andReturn();
        String otherEtag = otherAccount.getResponse().getHeader(HttpHeaders.ETAG);
        assertStrongPrivateNoCache(otherAccount, otherEtag);
        assertThat(otherEtag).isNotEqualTo(updatedEtag);
    }

    @Test
    void bookNotesAndPeerReadingSupportEtag304InvalidationAndAccountIsolation() throws Exception {
        var meta = new WeReadBookMetaDto("b-1", "纳瓦尔宝典", "埃里克", "https://img/1.jpg", 68, 18000, 0, "https://weread.qq.com/b-1");
        var notes1 = new WeReadBookNotesDto(
                meta,
                List.of(new WeReadChapterNotesDto(1, "第一章", List.of(
                        new WeReadNoteItemDto("n-1", "bookmark", "追求财富", null, "2026-12-30T10:00:00Z")))),
                false, null);
        var notes2 = new WeReadBookNotesDto(
                meta,
                List.of(new WeReadChapterNotesDto(1, "第一章", List.of(
                        new WeReadNoteItemDto("n-1", "bookmark", "追求财富", "新想法", "2026-12-30T10:00:00Z")))),
                false, null);
        when(service.getBookNotes("m1", "b-1", false)).thenReturn(notes1);

        MvcResult notesFirst = mvc.perform(get("/api/weread/books/b-1/notes"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.book.bookId").value("b-1"))
                .andReturn();
        String notesEtag = notesFirst.getResponse().getHeader(HttpHeaders.ETAG);
        assertStrongPrivateNoCache(notesFirst, notesEtag);

        mvc.perform(get("/api/weread/books/b-1/notes").header(HttpHeaders.IF_NONE_MATCH, notesEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, notesEtag))
                .andExpect(content().string(""));

        when(service.getBookNotes("m1", "b-1", false)).thenReturn(notes2);
        MvcResult notesUpdated = mvc.perform(get("/api/weread/books/b-1/notes").header(HttpHeaders.IF_NONE_MATCH, notesEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.chapters[0].items[0].thoughtText").value("新想法"))
                .andReturn();
        String notesUpdatedEtag = notesUpdated.getResponse().getHeader(HttpHeaders.ETAG);
        assertStrongPrivateNoCache(notesUpdated, notesUpdatedEtag);
        assertThat(notesUpdatedEtag).isNotEqualTo(notesEtag);

        // Peer reading endpoint
        var peer1 = new WeReadPeerReadingDto(true, new PeerReadingBookDto(
                "纳瓦尔宝典", "埃里克", 68, "2026-12-31T09:00:00Z", "b-1", "https://img/1.jpg", "https://weread.qq.com/b-1"));
        var peer2 = new WeReadPeerReadingDto(true, new PeerReadingBookDto(
                "纳瓦尔宝典", "埃里克", 75, "2026-12-31T10:00:00Z", "b-1", "https://img/1.jpg", "https://weread.qq.com/b-1"));
        when(service.getPeerReading("m1", "m2")).thenReturn(peer1);

        MvcResult peerFirst = mvc.perform(get("/api/weread/peer/m2/reading"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.book.progress").value(68))
                .andReturn();
        String peerEtag = peerFirst.getResponse().getHeader(HttpHeaders.ETAG);
        assertStrongPrivateNoCache(peerFirst, peerEtag);

        mvc.perform(get("/api/weread/peer/m2/reading").header(HttpHeaders.IF_NONE_MATCH, peerEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, peerEtag))
                .andExpect(content().string(""));

        when(service.getPeerReading("m1", "m2")).thenReturn(peer2);
        MvcResult peerUpdated = mvc.perform(get("/api/weread/peer/m2/reading").header(HttpHeaders.IF_NONE_MATCH, peerEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.book.progress").value(75))
                .andReturn();
        String peerUpdatedEtag = peerUpdated.getResponse().getHeader(HttpHeaders.ETAG);
        assertStrongPrivateNoCache(peerUpdated, peerUpdatedEtag);
        assertThat(peerUpdatedEtag).isNotEqualTo(peerEtag);

        // Switch account with identical payload -> must not hit 304
        when(currentMember.accountId(any())).thenReturn("acc-3");
        when(currentMember.id(any())).thenReturn("m3");
        when(service.getPeerReading("m3", "m2")).thenReturn(peer2);
        MvcResult peerOtherAccount = mvc.perform(get("/api/weread/peer/m2/reading")
                        .header(HttpHeaders.IF_NONE_MATCH, peerUpdatedEtag))
                .andExpect(status().isOk())
                .andReturn();
        String peerOtherEtag = peerOtherAccount.getResponse().getHeader(HttpHeaders.ETAG);
        assertStrongPrivateNoCache(peerOtherAccount, peerOtherEtag);
        assertThat(peerOtherEtag).isNotEqualTo(peerUpdatedEtag);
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
