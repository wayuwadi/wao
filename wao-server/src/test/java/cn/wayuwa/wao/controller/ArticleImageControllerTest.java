package cn.wayuwa.wao.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.dto.ArticleImageJobDto;
import cn.wayuwa.wao.dto.ArticleImageRequest;
import cn.wayuwa.wao.service.ArticleImageService;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class ArticleImageControllerTest {
    @Test
    void anonymousVisitorCannotCreateOrReadAnImageJob() {
        ArticleImageService service = mock(ArticleImageService.class);
        CurrentMember member = mock(CurrentMember.class);
        MockHttpServletRequest http = new MockHttpServletRequest();
        when(member.id(http)).thenReturn(null);
        ArticleImageController controller = new ArticleImageController(service, member);

        assertThatThrownBy(() -> controller.start(new ArticleImageRequest("正文", "提示词"), http))
                .isInstanceOf(UnauthorizedException.class);
        assertThatThrownBy(() -> controller.get("ac1", http))
                .isInstanceOf(UnauthorizedException.class);
        verify(service, never()).start(any(), any());
        verify(service, never()).get(any(), any());
    }

    @Test
    void getSupportsEtag304InvalidationPathAndAccountIsolation() throws Exception {
        ArticleImageService service = mock(ArticleImageService.class);
        CurrentMember member = mock(CurrentMember.class);
        when(member.accountId(any())).thenReturn("acc-1");
        when(member.id(any())).thenReturn("wg");
        MockMvc mvc = MockMvcBuilders.standaloneSetup(new ArticleImageController(service, member)).build();

        ArticleImageJobDto job1 = new ArticleImageJobDto("ac1", "RUNNING", "生成中", null);
        ArticleImageJobDto job2 = new ArticleImageJobDto("ac1", "DONE", null, "/uploads/ac1.png");

        when(service.get("wg", "ac1")).thenReturn(job1);
        when(service.get("wg", "ac2")).thenReturn(job2);

        // First 200 + strong ETag + Cache-Control: private, no-cache
        MvcResult first = mvc.perform(get("/api/assistant/article-images/ac1"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data.status").value("RUNNING"))
                .andReturn();
        String etag = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(first.getResponse().getHeader(HttpHeaders.CACHE_CONTROL))
                .contains("private").contains("no-cache");

        // Matching If-None-Match -> 304 Not Modified + identical ETag + empty body
        MvcResult cached = mvc.perform(get("/api/assistant/article-images/ac1")
                        .header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, etag))
                .andExpect(content().string(""))
                .andReturn();
        assertThat(cached.getResponse().getHeader(HttpHeaders.CACHE_CONTROL))
                .contains("private").contains("no-cache");

        // Content change -> 200 + new ETag
        when(service.get("wg", "ac1")).thenReturn(job2);
        String updatedEtag = mvc.perform(get("/api/assistant/article-images/ac1")
                        .header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("DONE"))
                .andExpect(jsonPath("$.data.imageUrl").value("/uploads/ac1.png"))
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(updatedEtag).isNotBlank().isNotEqualTo(etag);

        // Different runId with identical payload -> must not hit 304
        String otherRunEtag = mvc.perform(get("/api/assistant/article-images/ac2")
                        .header(HttpHeaders.IF_NONE_MATCH, updatedEtag))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(otherRunEtag).isNotBlank().isNotEqualTo(updatedEtag);

        // Switch account with identical payload -> must not hit 304
        when(member.accountId(any())).thenReturn("acc-2");
        when(member.id(any())).thenReturn("wd");
        when(service.get("wd", "ac1")).thenReturn(job2);

        String switchedEtag = mvc.perform(get("/api/assistant/article-images/ac1")
                        .header(HttpHeaders.IF_NONE_MATCH, updatedEtag))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(switchedEtag).isNotBlank().isNotEqualTo(updatedEtag);
    }
}
