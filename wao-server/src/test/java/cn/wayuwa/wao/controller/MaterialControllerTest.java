package cn.wayuwa.wao.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.service.MaterialChatService;
import cn.wayuwa.wao.service.MaterialRecentService;
import java.time.LocalDateTime;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class MaterialControllerTest {

    private final CurrentMember member = mock(CurrentMember.class);
    private final MaterialChatService chat = mock(MaterialChatService.class);
    private final MaterialRecentService recent = mock(MaterialRecentService.class);
    private MockMvc mvc;

    @BeforeEach
    void setup() {
        when(member.accountId(any())).thenReturn("acc-1");
        when(member.id(any())).thenReturn("wg");
        mvc = MockMvcBuilders.standaloneSetup(new MaterialController(member, chat, recent)).build();
    }

    @Test
    void recentAndChatSupportEtag304InvalidationAndAccountIsolation() throws Exception {
        LocalDateTime now = LocalDateTime.of(2026, 12, 31, 18, 0);
        List<String> recent1 = List.of("doc:1", "note:2");
        List<String> recent2 = List.of("doc:1", "note:2", "chat:room-1:10:0");
        List<MaterialChatService.Item> chat1 = List.of(
                new MaterialChatService.Item("room-1", 10L, 0, "brief.pdf", "application/pdf", "娃哥", "核心群", now));
        List<MaterialChatService.Item> chat2 = List.of(
                new MaterialChatService.Item("room-1", 11L, 0, "summary.png", "image/png", "娃哥", "核心群", now.plusMinutes(5)));

        when(recent.list("wg")).thenReturn(recent1);
        when(chat.list("wg")).thenReturn(chat1);

        // GET /api/materials/recent
        MvcResult firstRecent = mvc.perform(get("/api/materials/recent"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data[0]").value("doc:1"))
                .andReturn();
        String recentEtag = firstRecent.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(recentEtag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(firstRecent.getResponse().getHeader(HttpHeaders.CACHE_CONTROL))
                .contains("private").contains("no-cache");

        MvcResult cachedRecent = mvc.perform(get("/api/materials/recent")
                        .header(HttpHeaders.IF_NONE_MATCH, recentEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, recentEtag))
                .andExpect(content().string(""))
                .andReturn();
        assertThat(cachedRecent.getResponse().getHeader(HttpHeaders.CACHE_CONTROL))
                .contains("private").contains("no-cache");

        when(recent.list("wg")).thenReturn(recent2);
        String updatedRecentEtag = mvc.perform(get("/api/materials/recent")
                        .header(HttpHeaders.IF_NONE_MATCH, recentEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.length()").value(3))
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(updatedRecentEtag).isNotBlank().isNotEqualTo(recentEtag);

        // GET /api/materials/chat
        MvcResult firstChat = mvc.perform(get("/api/materials/chat"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data[0].name").value("brief.pdf"))
                .andReturn();
        String chatEtag = firstChat.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(chatEtag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(firstChat.getResponse().getHeader(HttpHeaders.CACHE_CONTROL))
                .contains("private").contains("no-cache");

        MvcResult cachedChat = mvc.perform(get("/api/materials/chat")
                        .header(HttpHeaders.IF_NONE_MATCH, chatEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, chatEtag))
                .andExpect(content().string(""))
                .andReturn();
        assertThat(cachedChat.getResponse().getHeader(HttpHeaders.CACHE_CONTROL))
                .contains("private").contains("no-cache");

        when(chat.list("wg")).thenReturn(chat2);
        String updatedChatEtag = mvc.perform(get("/api/materials/chat")
                        .header(HttpHeaders.IF_NONE_MATCH, chatEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[0].name").value("summary.png"))
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(updatedChatEtag).isNotBlank().isNotEqualTo(chatEtag);

        // Switch account with identical payloads -> must not hit 304
        when(member.accountId(any())).thenReturn("acc-2");
        when(member.id(any())).thenReturn("wd");
        when(recent.list("wd")).thenReturn(recent2);
        when(chat.list("wd")).thenReturn(chat2);

        assertThat(mvc.perform(get("/api/materials/recent")
                        .header(HttpHeaders.IF_NONE_MATCH, updatedRecentEtag))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG))
                .isNotEqualTo(updatedRecentEtag);
        assertThat(mvc.perform(get("/api/materials/chat")
                        .header(HttpHeaders.IF_NONE_MATCH, updatedChatEtag))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG))
                .isNotEqualTo(updatedChatEtag);
    }

    @Test
    void anonymousVisitorCannotReadMaterialEndpoints() {
        MockHttpServletRequest http = new MockHttpServletRequest();
        when(member.id(http)).thenReturn(null);
        MaterialController controller = new MaterialController(member, chat, recent);

        assertThatThrownBy(() -> controller.recent(http))
                .isInstanceOf(UnauthorizedException.class);
        assertThatThrownBy(() -> controller.list(http))
                .isInstanceOf(UnauthorizedException.class);
    }
}
