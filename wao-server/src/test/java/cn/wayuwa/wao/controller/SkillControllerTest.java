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
import cn.wayuwa.wao.dto.SkillDtos;
import cn.wayuwa.wao.service.SkillMarketService;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class SkillControllerTest {

    private final SkillMarketService market = mock(SkillMarketService.class);
    private final CurrentMember currentMember = mock(CurrentMember.class);
    private MockMvc mvc;

    @BeforeEach
    void setup() {
        when(currentMember.accountId(any())).thenReturn("acc-1");
        when(currentMember.idOr(any(), eq("wg"))).thenReturn("wg");
        mvc = MockMvcBuilders.standaloneSetup(new SkillController(market, currentMember)).build();
    }

    @Test
    void publisherAndMineSupportEtag304InvalidationAndAccountIsolation() throws Exception {
        SkillDtos.PublisherProfile profile1 = new SkillDtos.PublisherProfile("wao-ge", "娃哥");
        SkillDtos.PublisherProfile profile2 = new SkillDtos.PublisherProfile("wao-ge", "娃哥 Pro");
        SkillDtos.MySkill skill1 = new SkillDtos.MySkill(
                "sk-1", "daily-brief", "每日简报", "自动汇总每日重点", "productivity", "PUBLISHED", 10L, 3L, List.of());
        SkillDtos.MySkill skill2 = new SkillDtos.MySkill(
                "sk-1", "daily-brief", "每日简报 v2", "自动汇总每日重点与待办", "productivity", "PUBLISHED", 12L, 4L, List.of());

        when(market.myPublisher("wg")).thenReturn(profile1);
        when(market.mine("wg")).thenReturn(List.of(skill1));

        // GET /api/skills/publisher/me
        MvcResult firstPub = mvc.perform(get("/api/skills/publisher/me"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data.displayName").value("娃哥"))
                .andReturn();
        String pubEtag = firstPub.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(pubEtag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(firstPub.getResponse().getHeader(HttpHeaders.CACHE_CONTROL))
                .contains("private").contains("no-cache");

        MvcResult cachedPub = mvc.perform(get("/api/skills/publisher/me")
                        .header(HttpHeaders.IF_NONE_MATCH, pubEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, pubEtag))
                .andExpect(content().string(""))
                .andReturn();
        assertThat(cachedPub.getResponse().getHeader(HttpHeaders.CACHE_CONTROL))
                .contains("private").contains("no-cache");

        when(market.myPublisher("wg")).thenReturn(profile2);
        MvcResult updatedPub = mvc.perform(get("/api/skills/publisher/me")
                        .header(HttpHeaders.IF_NONE_MATCH, pubEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.displayName").value("娃哥 Pro"))
                .andReturn();
        String updatedPubEtag = updatedPub.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(updatedPubEtag).isNotBlank().isNotEqualTo(pubEtag);

        // GET /api/skills/mine
        MvcResult firstMine = mvc.perform(get("/api/skills/mine"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data[0].displayName").value("每日简报"))
                .andReturn();
        String mineEtag = firstMine.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(mineEtag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(firstMine.getResponse().getHeader(HttpHeaders.CACHE_CONTROL))
                .contains("private").contains("no-cache");

        MvcResult cachedMine = mvc.perform(get("/api/skills/mine")
                        .header(HttpHeaders.IF_NONE_MATCH, mineEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, mineEtag))
                .andExpect(content().string(""))
                .andReturn();
        assertThat(cachedMine.getResponse().getHeader(HttpHeaders.CACHE_CONTROL))
                .contains("private").contains("no-cache");

        when(market.mine("wg")).thenReturn(List.of(skill2));
        MvcResult updatedMine = mvc.perform(get("/api/skills/mine")
                        .header(HttpHeaders.IF_NONE_MATCH, mineEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[0].displayName").value("每日简报 v2"))
                .andReturn();
        String updatedMineEtag = updatedMine.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(updatedMineEtag).isNotBlank().isNotEqualTo(mineEtag);

        // Switch account with identical payloads -> must not hit 304
        when(currentMember.accountId(any())).thenReturn("acc-2");
        when(currentMember.idOr(any(), eq("wg"))).thenReturn("wd");
        when(market.myPublisher("wd")).thenReturn(profile2);
        when(market.mine("wd")).thenReturn(List.of(skill2));

        assertThat(mvc.perform(get("/api/skills/publisher/me")
                        .header(HttpHeaders.IF_NONE_MATCH, updatedPubEtag))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG))
                .isNotEqualTo(updatedPubEtag);
        assertThat(mvc.perform(get("/api/skills/mine")
                        .header(HttpHeaders.IF_NONE_MATCH, updatedMineEtag))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG))
                .isNotEqualTo(updatedMineEtag);
    }
}
