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
import static org.springframework.test.web.servlet.setup.MockMvcBuilders.standaloneSetup;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.GlobalExceptionHandler;
import cn.wayuwa.wao.dto.SkillDtos;
import cn.wayuwa.wao.service.SkillMarketService;
import java.time.LocalDateTime;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

class SkillReviewControllerTest {
    private SkillMarketService market;
    private CurrentMember currentMember;
    private MockMvc mvc;

    @BeforeEach
    void setup() {
        market = mock(SkillMarketService.class);
        currentMember = mock(CurrentMember.class);
        mvc = standaloneSetup(new SkillReviewController(market, currentMember))
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
    }

    @Test
    void listSupportsStrongEtag304ContentChangeAndAccountIsolation() throws Exception {
        when(currentMember.accountId(any())).thenReturn("acc-admin-1");
        when(currentMember.idOr(any(), eq("wg"))).thenReturn("admin-1");

        SkillDtos.ReviewItem item1 = sampleReviewItem("v1", "pending");
        SkillDtos.ReviewItem item2 = sampleReviewItem("v2", "pending");
        when(market.reviews("admin-1")).thenReturn(List.of(item1));

        MvcResult first = mvc.perform(get("/api/admin/skill-reviews"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data[0].version.id").value("v1"))
                .andReturn();
        String etag1 = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag1).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(first.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        mvc.perform(get("/api/admin/skill-reviews").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, etag1))
                .andExpect(content().string(""));

        when(market.reviews("admin-1")).thenReturn(List.of(item1, item2));
        String etag2 = mvc.perform(get("/api/admin/skill-reviews").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.length()").value(2))
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag2).isNotBlank().isNotEqualTo(etag1);

        // Account switch -> must not hit 304
        when(currentMember.accountId(any())).thenReturn("acc-admin-2");
        when(currentMember.idOr(any(), eq("wg"))).thenReturn("admin-2");
        when(market.reviews("admin-2")).thenReturn(List.of(item1, item2));

        String otherEtag = mvc.perform(get("/api/admin/skill-reviews").header(HttpHeaders.IF_NONE_MATCH, etag2))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(otherEtag).isNotBlank().isNotEqualTo(etag2);
    }

    private static SkillDtos.ReviewItem sampleReviewItem(String versionId, String state) {
        SkillDtos.Version version = new SkillDtos.Version(
                versionId, "1.0.0", "Demo", "sum", state, "init", "MIT",
                List.of("mac"), List.of("mac"), 1024L, 2048L, 3, "sha256",
                List.of(), List.of(), false, "# Demo", null,
                LocalDateTime.of(2026, 12, 31, 18, 0), null);
        SkillDtos.MySkill skill = new SkillDtos.MySkill(
                "s1", "demo", "Demo", "sum", "dev", "pending", 0L, 0L, List.of(version));
        return new SkillDtos.ReviewItem(skill, version, new SkillDtos.Publisher("alice", "Alice"));
    }
}
