package cn.wayuwa.wao.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static org.springframework.test.web.servlet.setup.MockMvcBuilders.standaloneSetup;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.GlobalExceptionHandler;
import cn.wayuwa.wao.dto.SkillDtos;
import cn.wayuwa.wao.service.SkillMarketService;
import java.nio.charset.StandardCharsets;
import java.time.LocalDateTime;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

class PublicSkillControllerTest {
    private SkillMarketService market;
    private CurrentMember currentMember;
    private MockMvc mvc;

    @BeforeEach
    void setup() {
        market = mock(SkillMarketService.class);
        currentMember = mock(CurrentMember.class);
        mvc = standaloneSetup(new PublicSkillController(market, currentMember))
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
    }

    @Test
    void categoriesSupportsStrongEtag304AndContentChange() throws Exception {
        when(market.categories()).thenReturn(List.of(new SkillDtos.Category("dev", "开发效率")));

        MvcResult first = mvc.perform(get("/api/public/skill-categories"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data[0].key").value("dev"))
                .andReturn();
        String etag1 = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag1).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(first.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("no-cache");

        mvc.perform(get("/api/public/skill-categories").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, etag1))
                .andExpect(content().string(""));

        when(market.categories()).thenReturn(List.of(
                new SkillDtos.Category("dev", "开发效率"),
                new SkillDtos.Category("ops", "运维部署")));
        String etag2 = mvc.perform(get("/api/public/skill-categories").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.length()").value(2))
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag2).isNotBlank().isNotEqualTo(etag1);
    }

    @Test
    void skillsSupportsStrongEtag304QueryChangeAndContentChange() throws Exception {
        SkillDtos.Card card1 = sampleCard("s1", "demo-skill", "1.0.0");
        SkillDtos.Card card2 = sampleCard("s1", "demo-skill", "1.1.0");
        when(market.market("ai", "dev", "mac", "newest", 1, 24))
                .thenReturn(new SkillDtos.Page(List.of(card1), 1, 1, 24));
        when(market.market("ai", "dev", "mac", "newest", 2, 24))
                .thenReturn(new SkillDtos.Page(List.of(card1), 1, 2, 24));

        MvcResult first = mvc.perform(get("/api/public/skills")
                        .param("keyword", "ai")
                        .param("category", "dev")
                        .param("platform", "mac"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data.items[0].version").value("1.0.0"))
                .andReturn();
        String etag1 = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag1).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(first.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("no-cache");

        mvc.perform(get("/api/public/skills")
                        .param("keyword", "ai")
                        .param("category", "dev")
                        .param("platform", "mac")
                        .header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, etag1))
                .andExpect(content().string(""));

        // Different query param -> must not hit 304
        String page2Etag = mvc.perform(get("/api/public/skills")
                        .param("keyword", "ai")
                        .param("category", "dev")
                        .param("platform", "mac")
                        .param("page", "2")
                        .header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(page2Etag).isNotBlank().isNotEqualTo(etag1);

        // Content change
        when(market.market("ai", "dev", "mac", "newest", 1, 24))
                .thenReturn(new SkillDtos.Page(List.of(card2), 1, 1, 24));
        String etag2 = mvc.perform(get("/api/public/skills")
                        .param("keyword", "ai")
                        .param("category", "dev")
                        .param("platform", "mac")
                        .header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.items[0].version").value("1.1.0"))
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag2).isNotBlank().isNotEqualTo(etag1);
    }

    @Test
    void detailSupportsPrivateStrongEtag304ContentChangeAndAccountIsolation() throws Exception {
        SkillDtos.Detail detail1 = new SkillDtos.Detail(sampleCard("s1", "demo", "1.0.0"), null, List.of(), false);
        SkillDtos.Detail detail2 = new SkillDtos.Detail(sampleCard("s1", "demo", "1.0.0"), null, List.of(), true);

        when(currentMember.accountId(any())).thenReturn("acc-1");
        when(currentMember.id(any())).thenReturn("m1");
        when(market.detail("alice", "demo", "m1")).thenReturn(detail1);

        MvcResult first = mvc.perform(get("/api/public/skills/alice/demo"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data.favorite").value(false))
                .andReturn();
        String etag1 = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag1).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(first.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        mvc.perform(get("/api/public/skills/alice/demo").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, etag1))
                .andExpect(content().string(""));

        when(market.detail("alice", "demo", "m1")).thenReturn(detail2);
        String etag2 = mvc.perform(get("/api/public/skills/alice/demo").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.favorite").value(true))
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag2).isNotBlank().isNotEqualTo(etag1);

        // Account switch -> must not hit 304 even with identical payload
        when(currentMember.accountId(any())).thenReturn("acc-2");
        when(currentMember.id(any())).thenReturn("m2");
        when(market.detail("alice", "demo", "m2")).thenReturn(detail2);

        String otherEtag = mvc.perform(get("/api/public/skills/alice/demo").header(HttpHeaders.IF_NONE_MATCH, etag2))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(otherEtag).isNotBlank().isNotEqualTo(etag2);
    }

    @Test
    void filePreviewSupportsStrongEtag304AndContentChange() throws Exception {
        SkillDtos.FilePreview preview1 = new SkillDtos.FilePreview("1.0.0", "SKILL.md", 12, true, "# Demo v1", null);
        SkillDtos.FilePreview preview2 = new SkillDtos.FilePreview("1.0.0", "SKILL.md", 12, true, "# Demo v2", null);
        when(market.filePreview(eq("alice"), eq("demo"), eq("1.0.0"), eq("SKILL.md"), anyString())).thenReturn(preview1);

        MvcResult first = mvc.perform(get("/api/public/skills/alice/demo/files")
                        .param("version", "1.0.0")
                        .param("path", "SKILL.md"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data.content").value("# Demo v1"))
                .andReturn();
        String etag1 = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag1).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(first.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("no-cache");

        mvc.perform(get("/api/public/skills/alice/demo/files")
                        .param("version", "1.0.0")
                        .param("path", "SKILL.md")
                        .header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, etag1))
                .andExpect(content().string(""));

        when(market.filePreview(eq("alice"), eq("demo"), eq("1.0.0"), eq("SKILL.md"), anyString())).thenReturn(preview2);
        String etag2 = mvc.perform(get("/api/public/skills/alice/demo/files")
                        .param("version", "1.0.0")
                        .param("path", "SKILL.md")
                        .header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.content").value("# Demo v2"))
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag2).isNotBlank().isNotEqualTo(etag1);
    }

    @Test
    void downloadSupportsStrongEtag304AndContentChange() throws Exception {
        byte[] zip1 = "PK-zip-v1".getBytes(StandardCharsets.UTF_8);
        byte[] zip2 = "PK-zip-v2".getBytes(StandardCharsets.UTF_8);
        when(market.download(eq("alice"), eq("demo"), eq("1.0.0"), anyString()))
                .thenReturn(new SkillMarketService.Download("demo-1.0.0.zip", "sha-v1", zip1));

        MvcResult first = mvc.perform(get("/api/public/skills/alice/demo/download").param("version", "1.0.0"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(header().string("X-Skill-Sha256", "sha-v1"))
                .andExpect(content().bytes(zip1))
                .andReturn();
        String etag1 = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag1).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(first.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("no-cache");

        mvc.perform(get("/api/public/skills/alice/demo/download")
                        .param("version", "1.0.0")
                        .header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, etag1))
                .andExpect(content().bytes(new byte[0]));

        when(market.download(eq("alice"), eq("demo"), eq("1.0.0"), anyString()))
                .thenReturn(new SkillMarketService.Download("demo-1.0.0.zip", "sha-v2", zip2));
        String etag2 = mvc.perform(get("/api/public/skills/alice/demo/download")
                        .param("version", "1.0.0")
                        .header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isOk())
                .andExpect(header().string("X-Skill-Sha256", "sha-v2"))
                .andExpect(content().bytes(zip2))
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag2).isNotBlank().isNotEqualTo(etag1);
    }

    private static SkillDtos.Card sampleCard(String id, String slug, String version) {
        return new SkillDtos.Card(
                id, slug, "Demo Skill", "summary", "dev", List.of("ai"), "published",
                10L, 2L, LocalDateTime.of(2026, 12, 31, 18, 0),
                new SkillDtos.Publisher("alice", "Alice"), version, List.of("mac"));
    }
}
