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
import cn.wayuwa.wao.dto.IdeaDto;
import cn.wayuwa.wao.service.IdeaResearchService;
import cn.wayuwa.wao.service.IdeaService;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class IdeaControllerTest {

    private final IdeaService ideaService = mock(IdeaService.class);
    private final IdeaResearchService researchService = mock(IdeaResearchService.class);
    private final CurrentMember currentMember = mock(CurrentMember.class);
    private MockMvc mvc;

    @BeforeEach
    void setup() {
        when(currentMember.accountId(any())).thenReturn("acc-1");
        when(currentMember.idOr(any(), eq("wg"))).thenReturn("m1");
        mvc = MockMvcBuilders.standaloneSetup(new IdeaController(ideaService, researchService, currentMember)).build();
    }

    private IdeaDto sampleIdea(String id, String title, List<IdeaDto.Iteration> iterations) {
        return new IdeaDto(id, title, "raw", "problem", "outcome", "P1", "DRAFT",
                "m1", "m1", null, null, List.of(), List.of(), iterations, List.of(),
                "2026-12-31T10:00:00", "2026-12-31T10:00:00");
    }

    @Test
    void listAndGetSupportEtag304InvalidationAndAccountIsolation() throws Exception {
        IdeaDto idea1 = sampleIdea("idea-1", "语音记灵感", List.of());
        IdeaDto idea2 = sampleIdea("idea-1", "语音记灵感 v2", List.of());
        when(ideaService.list()).thenReturn(List.of(idea1));
        when(ideaService.get("idea-1")).thenReturn(idea1);

        // GET /api/ideas
        MvcResult firstList = mvc.perform(get("/api/ideas"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data[0].title").value("语音记灵感"))
                .andReturn();
        String listEtag = firstList.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(listEtag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(firstList.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        MvcResult cachedList = mvc.perform(get("/api/ideas").header(HttpHeaders.IF_NONE_MATCH, listEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, listEtag))
                .andExpect(content().string(""))
                .andReturn();
        assertThat(cachedList.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        when(ideaService.list()).thenReturn(List.of(idea2));
        MvcResult updatedList = mvc.perform(get("/api/ideas").header(HttpHeaders.IF_NONE_MATCH, listEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[0].title").value("语音记灵感 v2"))
                .andReturn();
        String updatedListEtag = updatedList.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(updatedListEtag).isNotBlank().isNotEqualTo(listEtag);

        // GET /api/ideas/{id}
        MvcResult firstGet = mvc.perform(get("/api/ideas/idea-1"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data.title").value("语音记灵感"))
                .andReturn();
        String getEtag = firstGet.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(getEtag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(firstGet.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        mvc.perform(get("/api/ideas/idea-1").header(HttpHeaders.IF_NONE_MATCH, getEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, getEtag))
                .andExpect(content().string(""));

        when(ideaService.get("idea-1")).thenReturn(idea2);
        MvcResult updatedGet = mvc.perform(get("/api/ideas/idea-1").header(HttpHeaders.IF_NONE_MATCH, getEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.title").value("语音记灵感 v2"))
                .andReturn();
        String updatedGetEtag = updatedGet.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(updatedGetEtag).isNotBlank().isNotEqualTo(getEtag);

        // Switch account with identical payload -> must not hit 304
        when(currentMember.accountId(any())).thenReturn("acc-2");
        when(currentMember.idOr(any(), eq("wg"))).thenReturn("m2");
        MvcResult otherList = mvc.perform(get("/api/ideas").header(HttpHeaders.IF_NONE_MATCH, updatedListEtag))
                .andExpect(status().isOk())
                .andReturn();
        assertThat(otherList.getResponse().getHeader(HttpHeaders.ETAG)).isNotEqualTo(updatedListEtag);

        MvcResult otherGet = mvc.perform(get("/api/ideas/idea-1").header(HttpHeaders.IF_NONE_MATCH, updatedGetEtag))
                .andExpect(status().isOk())
                .andReturn();
        assertThat(otherGet.getResponse().getHeader(HttpHeaders.ETAG)).isNotEqualTo(updatedGetEtag);
    }

    @Test
    void subResourcesSupportEtag304InvalidationAndAccountIsolation() throws Exception {
        IdeaDto.ResearchRun run1 = new IdeaDto.ResearchRun("run-1", "DONE", null, "doc-1", "m1", "2026-12-31T10:00:00", "2026-12-31T10:05:00");
        IdeaDto.ResearchRun run2 = new IdeaDto.ResearchRun("run-2", "RUNNING", null, null, "m1", "2026-12-31T11:00:00", null);
        when(researchService.list("idea-1")).thenReturn(List.of(run1));

        IdeaDto.Artifact art1 = new IdeaDto.Artifact("art-1", "DOC", "doc-1", "调研报告", "m1", "2026-12-31T10:00:00");
        IdeaDto.Artifact art2 = new IdeaDto.Artifact("art-2", "DOC", "doc-2", "方案评审", "m1", "2026-12-31T11:00:00");
        when(ideaService.listArtifacts("idea-1")).thenReturn(List.of(art1));

        IdeaDto.Iteration iter1 = new IdeaDto.Iteration("iter-1", "t1", null, "验证MVP", "可用", "OPEN", null, null, null, "m1", "2026-12-31T10:00:00", null);
        IdeaDto.Iteration iter2 = new IdeaDto.Iteration("iter-2", "t2", null, "优化体验", "达标", "DONE", null, "完成", null, "m1", "2026-12-31T11:00:00", "2026-12-31T12:00:00");
        when(ideaService.get("idea-1")).thenReturn(sampleIdea("idea-1", "灵感", List.of(iter1)));

        // research-runs
        MvcResult firstRuns = mvc.perform(get("/api/ideas/idea-1/research-runs"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[0].id").value("run-1"))
                .andReturn();
        String runsEtag = firstRuns.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(runsEtag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(firstRuns.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        mvc.perform(get("/api/ideas/idea-1/research-runs").header(HttpHeaders.IF_NONE_MATCH, runsEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, runsEtag))
                .andExpect(content().string(""));

        when(researchService.list("idea-1")).thenReturn(List.of(run1, run2));
        MvcResult updatedRuns = mvc.perform(get("/api/ideas/idea-1/research-runs").header(HttpHeaders.IF_NONE_MATCH, runsEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[1].id").value("run-2"))
                .andReturn();
        String updatedRunsEtag = updatedRuns.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(updatedRunsEtag).isNotEqualTo(runsEtag);

        // artifacts
        MvcResult firstArts = mvc.perform(get("/api/ideas/idea-1/artifacts"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[0].id").value("art-1"))
                .andReturn();
        String artsEtag = firstArts.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(artsEtag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(firstArts.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        mvc.perform(get("/api/ideas/idea-1/artifacts").header(HttpHeaders.IF_NONE_MATCH, artsEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, artsEtag))
                .andExpect(content().string(""));

        when(ideaService.listArtifacts("idea-1")).thenReturn(List.of(art1, art2));
        MvcResult updatedArts = mvc.perform(get("/api/ideas/idea-1/artifacts").header(HttpHeaders.IF_NONE_MATCH, artsEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[1].id").value("art-2"))
                .andReturn();
        String updatedArtsEtag = updatedArts.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(updatedArtsEtag).isNotEqualTo(artsEtag);

        // iterations
        MvcResult firstIters = mvc.perform(get("/api/ideas/idea-1/iterations"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[0].id").value("iter-1"))
                .andReturn();
        String itersEtag = firstIters.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(itersEtag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(firstIters.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        mvc.perform(get("/api/ideas/idea-1/iterations").header(HttpHeaders.IF_NONE_MATCH, itersEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, itersEtag))
                .andExpect(content().string(""));

        when(ideaService.get("idea-1")).thenReturn(sampleIdea("idea-1", "灵感", List.of(iter1, iter2)));
        MvcResult updatedIters = mvc.perform(get("/api/ideas/idea-1/iterations").header(HttpHeaders.IF_NONE_MATCH, itersEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[1].id").value("iter-2"))
                .andReturn();
        String updatedItersEtag = updatedIters.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(updatedItersEtag).isNotEqualTo(itersEtag);

        // Switch account -> none may hit 304
        when(currentMember.accountId(any())).thenReturn("acc-2");
        when(currentMember.idOr(any(), eq("wg"))).thenReturn("m2");

        assertThat(mvc.perform(get("/api/ideas/idea-1/research-runs").header(HttpHeaders.IF_NONE_MATCH, updatedRunsEtag))
                .andExpect(status().isOk()).andReturn().getResponse().getHeader(HttpHeaders.ETAG))
                .isNotEqualTo(updatedRunsEtag);
        assertThat(mvc.perform(get("/api/ideas/idea-1/artifacts").header(HttpHeaders.IF_NONE_MATCH, updatedArtsEtag))
                .andExpect(status().isOk()).andReturn().getResponse().getHeader(HttpHeaders.ETAG))
                .isNotEqualTo(updatedArtsEtag);
        assertThat(mvc.perform(get("/api/ideas/idea-1/iterations").header(HttpHeaders.IF_NONE_MATCH, updatedItersEtag))
                .andExpect(status().isOk()).andReturn().getResponse().getHeader(HttpHeaders.ETAG))
                .isNotEqualTo(updatedItersEtag);
    }
}
