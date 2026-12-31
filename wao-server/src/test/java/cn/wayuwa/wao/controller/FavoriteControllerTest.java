package cn.wayuwa.wao.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.dto.FavoriteDto;
import cn.wayuwa.wao.service.FavoriteService;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class FavoriteControllerTest {

    private final FavoriteService favoriteService = mock(FavoriteService.class);
    private final CurrentMember currentMember = mock(CurrentMember.class);
    private MockMvc mvc;

    @BeforeEach
    void setup() {
        when(currentMember.accountId(any())).thenReturn("acc-1");
        when(currentMember.idOr(any(), eq("wg"))).thenReturn("m1");
        mvc = MockMvcBuilders.standaloneSetup(new FavoriteController(favoriteService, currentMember)).build();
    }

    @Test
    void listSupportsEtag304InvalidationAndAccountIsolation() throws Exception {
        List<FavoriteDto> initial = List.of(new FavoriteDto("project", "p1", "研发项目", null));
        when(favoriteService.list("m1")).thenReturn(initial);

        MvcResult first = mvc.perform(get("/api/favorites"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data[0].targetId").value("p1"))
                .andReturn();
        String etag = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(first.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        MvcResult cached = mvc.perform(get("/api/favorites").header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, etag))
                .andExpect(content().string(""))
                .andReturn();
        assertThat(cached.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        // Favorites changed -> 200 with new ETag
        List<FavoriteDto> updatedPayload = List.of(
                new FavoriteDto("project", "p1", "研发项目", null),
                new FavoriteDto("doc", "d1", "架构文档", "kb1"));
        when(favoriteService.list("m1")).thenReturn(updatedPayload);
        MvcResult updated = mvc.perform(get("/api/favorites").header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[1].targetId").value("d1"))
                .andReturn();
        String updatedEtag = updated.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(updatedEtag).isNotBlank().startsWith("\"").endsWith("\"").isNotEqualTo(etag);
        assertThat(updated.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        // Switch account with identical payload -> must not hit 304
        when(currentMember.accountId(any())).thenReturn("acc-2");
        when(currentMember.idOr(any(), eq("wg"))).thenReturn("m2");
        when(favoriteService.list("m2")).thenReturn(updatedPayload);
        MvcResult otherAccount = mvc.perform(get("/api/favorites").header(HttpHeaders.IF_NONE_MATCH, updatedEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[1].targetId").value("d1"))
                .andReturn();
        String otherEtag = otherAccount.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(otherEtag).isNotBlank().startsWith("\"").endsWith("\"").isNotEqualTo(updatedEtag);
        assertThat(otherAccount.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");
    }
}
