package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.common.ForbiddenException;
import cn.wayuwa.wao.common.GlobalExceptionHandler;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.dto.SharedDocDto;
import cn.wayuwa.wao.dto.SharedTaskDto;
import cn.wayuwa.wao.service.ShareService;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

class ShareControllerTest {

    private ShareService shareService;
    private MockMvc mvc;

    @BeforeEach
    void setUp() {
        shareService = mock(ShareService.class);
        ShareController controller = new ShareController(shareService, "https://share.example");
        mvc = MockMvcBuilders.standaloneSetup(controller)
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
    }

    @Test
    void taskAndSubJsonSupportConditionalEtagAnd304() throws Exception {
        SharedTaskDto taskV1 = new SharedTaskDto(
                "task", "t1", null, "任务标题", "进行中", "P1", "2026-12-31",
                "p1", "项目A", "描述1", List.of(), List.of(), List.of());
        SharedTaskDto taskV2 = new SharedTaskDto(
                "task", "t1", null, "任务标题更新", "已完成", "P1", "2026-12-31",
                "p1", "项目A", "描述2", List.of(), List.of(), List.of());
        when(shareService.shareTask("t1", false)).thenReturn(taskV1);
        when(shareService.shareTask("t1", true)).thenReturn(taskV1);

        MvcResult first = mvc.perform(get("/api/share/tasks/t1"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andExpect(jsonPath("$.data.title").value("任务标题"))
                .andReturn();
        String etag1 = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag1).isNotBlank().startsWith("\"").endsWith("\"");

        mvc.perform(get("/api/share/tasks/t1").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, etag1))
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andExpect(content().bytes(new byte[0]));

        // Query param openOnly=true changes scopeKey even with same payload -> must return 200 + new ETag
        MvcResult openOnlyRes = mvc.perform(get("/api/share/tasks/t1")
                        .param("openOnly", "true")
                        .header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isOk())
                .andReturn();
        assertThat(openOnlyRes.getResponse().getHeader(HttpHeaders.ETAG)).isNotBlank().isNotEqualTo(etag1);

        // Content change -> 200 + new ETag
        when(shareService.shareTask("t1", false)).thenReturn(taskV2);
        MvcResult updated = mvc.perform(get("/api/share/tasks/t1").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.title").value("任务标题更新"))
                .andReturn();
        assertThat(updated.getResponse().getHeader(HttpHeaders.ETAG)).isNotBlank().isNotEqualTo(etag1);

        // Subtask JSON
        SharedTaskDto subV1 = new SharedTaskDto(
                "sub", "t1", "s1", "子任务1", "未完成", null, null,
                "p1", "项目A", "子描述", List.of(), List.of(), List.of());
        SharedTaskDto subV2 = new SharedTaskDto(
                "sub", "t1", "s1", "子任务1-更新", "已完成", null, null,
                "p1", "项目A", "子描述2", List.of(), List.of(), List.of());
        when(shareService.shareSub("t1", "s1")).thenReturn(subV1);

        MvcResult subFirst = mvc.perform(get("/api/share/tasks/t1/subs/s1"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andReturn();
        String subEtag1 = subFirst.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(subEtag1).isNotBlank();

        mvc.perform(get("/api/share/tasks/t1/subs/s1").header(HttpHeaders.IF_NONE_MATCH, subEtag1))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, subEtag1))
                .andExpect(content().bytes(new byte[0]));

        when(shareService.shareSub("t1", "s1")).thenReturn(subV2);
        MvcResult subUpdated = mvc.perform(get("/api/share/tasks/t1/subs/s1").header(HttpHeaders.IF_NONE_MATCH, subEtag1))
                .andExpect(status().isOk())
                .andReturn();
        assertThat(subUpdated.getResponse().getHeader(HttpHeaders.ETAG)).isNotBlank().isNotEqualTo(subEtag1);
    }

    @Test
    void markdownEndpointsSupportConditionalEtagAnd304() throws Exception {
        SharedTaskDto taskDto = new SharedTaskDto(
                "task", "t1", null, "任务", "进行中", "P1", null,
                "p1", "项目", "", List.of(), List.of(), List.of());
        when(shareService.shareTask("t1", false)).thenReturn(taskDto);
        when(shareService.toMarkdown(taskDto, "https://share.example")).thenReturn("# 任务 v1");

        MvcResult first = mvc.perform(get("/api/share/tasks/t1.md"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andExpect(content().contentType("text/markdown;charset=UTF-8"))
                .andExpect(content().string("# 任务 v1"))
                .andReturn();
        String etag1 = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag1).isNotBlank();

        mvc.perform(get("/api/share/tasks/t1.md").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, etag1))
                .andExpect(content().bytes(new byte[0]));

        when(shareService.toMarkdown(taskDto, "https://share.example")).thenReturn("# 任务 v2");
        MvcResult updated = mvc.perform(get("/api/share/tasks/t1.md").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isOk())
                .andExpect(content().string("# 任务 v2"))
                .andReturn();
        assertThat(updated.getResponse().getHeader(HttpHeaders.ETAG)).isNotBlank().isNotEqualTo(etag1);

        // Subtask markdown (normal & iteration)
        SharedTaskDto subDto = new SharedTaskDto(
                "sub", "t1", "s1", "子任务", "未完成", null, null,
                "p1", "项目", "", List.of(), List.of(), List.of());
        when(shareService.shareSub("t1", "s1")).thenReturn(subDto);
        when(shareService.toMarkdown(subDto, "https://share.example")).thenReturn("## 子任务");
        when(shareService.toSubRunMarkdown("t1", "s1", "https://share.example")).thenReturn("## 迭代记录");

        MvcResult subMd1 = mvc.perform(get("/api/share/tasks/t1/subs/s1.md"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andReturn();
        String subMdEtag = subMd1.getResponse().getHeader(HttpHeaders.ETAG);

        mvc.perform(get("/api/share/tasks/t1/subs/s1.md").header(HttpHeaders.IF_NONE_MATCH, subMdEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, subMdEtag))
                .andExpect(content().bytes(new byte[0]));

        MvcResult iterMd = mvc.perform(get("/api/share/tasks/t1/subs/s1.md")
                        .param("iteration", "true")
                        .header(HttpHeaders.IF_NONE_MATCH, subMdEtag))
                .andExpect(status().isOk())
                .andExpect(content().string("## 迭代记录"))
                .andReturn();
        assertThat(iterMd.getResponse().getHeader(HttpHeaders.ETAG)).isNotBlank().isNotEqualTo(subMdEtag);
    }

    @Test
    void docShareChecksAccessBeforeEtagAndSupportsConditionalRead() throws Exception {
        // Security check: access/password/not-found rejection MUST NOT be bypassed by If-None-Match: *
        when(shareService.shareDoc("blocked-doc")).thenThrow(new NotFoundException("分享链接无效或已失效"));
        mvc.perform(get("/api/share/docs/blocked-doc").header(HttpHeaders.IF_NONE_MATCH, "*"))
                .andExpect(status().isNotFound());
        mvc.perform(get("/api/share/docs/blocked-doc.md").header(HttpHeaders.IF_NONE_MATCH, "*"))
                .andExpect(status().isNotFound());

        when(shareService.shareDoc("forbidden-doc")).thenThrow(new ForbiddenException("分享密码错误"));
        mvc.perform(get("/api/share/docs/forbidden-doc").header(HttpHeaders.IF_NONE_MATCH, "*"))
                .andExpect(status().isForbidden());

        // When share service grants access, strong ETag + 304 works on both JSON and Markdown
        SharedDocDto doc1 = new SharedDocDto("d1", "文档1", false, "kb1", "2026-12-31T10:00:00", "正文1");
        SharedDocDto doc2 = new SharedDocDto("d1", "文档1", false, "kb1", "2026-12-31T10:05:00", "正文2");
        when(shareService.shareDoc("d1")).thenReturn(doc1);
        when(shareService.toMarkdown(doc1, "https://share.example")).thenReturn("# 文档1\n\n正文1");
        when(shareService.toMarkdown(doc2, "https://share.example")).thenReturn("# 文档1\n\n正文2");

        MvcResult docRes1 = mvc.perform(get("/api/share/docs/d1"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andReturn();
        String docEtag1 = docRes1.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(docEtag1).isNotBlank();

        mvc.perform(get("/api/share/docs/d1").header(HttpHeaders.IF_NONE_MATCH, docEtag1))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, docEtag1))
                .andExpect(content().bytes(new byte[0]));

        MvcResult docMd1 = mvc.perform(get("/api/share/docs/d1.md"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andReturn();
        String docMdEtag1 = docMd1.getResponse().getHeader(HttpHeaders.ETAG);

        mvc.perform(get("/api/share/docs/d1.md").header(HttpHeaders.IF_NONE_MATCH, docMdEtag1))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, docMdEtag1))
                .andExpect(content().bytes(new byte[0]));

        when(shareService.shareDoc("d1")).thenReturn(doc2);
        MvcResult docRes2 = mvc.perform(get("/api/share/docs/d1").header(HttpHeaders.IF_NONE_MATCH, docEtag1))
                .andExpect(status().isOk())
                .andReturn();
        assertThat(docRes2.getResponse().getHeader(HttpHeaders.ETAG)).isNotBlank().isNotEqualTo(docEtag1);

        MvcResult docMd2 = mvc.perform(get("/api/share/docs/d1.md").header(HttpHeaders.IF_NONE_MATCH, docMdEtag1))
                .andExpect(status().isOk())
                .andReturn();
        assertThat(docMd2.getResponse().getHeader(HttpHeaders.ETAG)).isNotBlank().isNotEqualTo(docMdEtag1);
    }
}
