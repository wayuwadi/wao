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
import cn.wayuwa.wao.common.GlobalExceptionHandler;
import cn.wayuwa.wao.domain.MemberEntity;
import cn.wayuwa.wao.dto.TaskExternalOutboundConfigDto;
import cn.wayuwa.wao.mapper.MemberMapper;
import cn.wayuwa.wao.service.ProjectService;
import cn.wayuwa.wao.service.TaskExternalOutboundConfigService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class TaskExternalOutboundConfigControllerTest {

    private CurrentMember currentMember;
    private MemberMapper memberMapper;
    private ProjectService projectService;
    private TaskExternalOutboundConfigService configService;
    private MockMvc mvc;

    @BeforeEach
    void setUp() {
        currentMember = mock(CurrentMember.class);
        memberMapper = mock(MemberMapper.class);
        projectService = mock(ProjectService.class);
        configService = mock(TaskExternalOutboundConfigService.class);
        mvc = MockMvcBuilders.standaloneSetup(new TaskExternalOutboundConfigController(
                        currentMember, memberMapper, projectService, configService))
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
    }

    private static MemberEntity member(String id, String role) {
        MemberEntity m = new MemberEntity();
        m.setId(id);
        m.setRole(role);
        return m;
    }

    @Test
    void getRequiresAdminAndSupportsConditionalEtag304ChangeAndAccountSwitch() throws Exception {
        // 1. Unauthenticated -> 401
        when(currentMember.id(any())).thenReturn(null);
        mvc.perform(get("/api/projects/p1/external-sync/outbound"))
                .andExpect(status().isUnauthorized());

        // 2. Non-admin -> 403
        when(currentMember.accountId(any())).thenReturn("acc-member");
        when(currentMember.id(any())).thenReturn("m-normal");
        when(memberMapper.selectById("m-normal")).thenReturn(member("m-normal", "成员"));
        mvc.perform(get("/api/projects/p1/external-sync/outbound"))
                .andExpect(status().isForbidden());

        // 3. Admin -> 200 with strong ETag & Cache-Control: private, no-cache (masked metadata only)
        when(currentMember.accountId(any())).thenReturn("acc-admin-1");
        when(currentMember.id(any())).thenReturn("m-admin-1");
        when(memberMapper.selectById("m-admin-1")).thenReturn(member("m-admin-1", "管理员"));
        when(memberMapper.selectById("m-admin-2")).thenReturn(member("m-admin-2", "超级管理员"));

        TaskExternalOutboundConfigDto dto1 = new TaskExternalOutboundConfigDto(
                true, "eos_1", "p1", "feishu_bitable", "tbl_1", true,
                "https://open.feishu.cn/open-apis/...9abc", true, 5000, 2,
                "2026-12-31T10:00:00", "2026-12-31T10:00:00");
        TaskExternalOutboundConfigDto dto2 = new TaskExternalOutboundConfigDto(
                true, "eos_1", "p1", "feishu_bitable", "tbl_1", false,
                "https://open.feishu.cn/open-apis/...9abc", true, 6000, 2,
                "2026-12-31T10:00:00", "2026-12-31T11:00:00");
        when(configService.get("p1", null)).thenReturn(dto1);
        when(configService.get("p1", "custom_hook")).thenReturn(dto1);

        MvcResult first = mvc.perform(get("/api/projects/p1/external-sync/outbound"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andExpect(jsonPath("$.data.webhookUrlPreview").value("https://open.feishu.cn/open-apis/...9abc"))
                .andExpect(jsonPath("$.data.hasBearerToken").value(true))
                .andReturn();
        String etag1 = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag1).isNotBlank().startsWith("\"").endsWith("\"");

        // 4. Matching If-None-Match -> 304 empty body & same ETag
        mvc.perform(get("/api/projects/p1/external-sync/outbound").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andExpect(header().string(HttpHeaders.ETAG, etag1))
                .andExpect(content().bytes(new byte[0]));

        // 5. Query param sourceType change -> 200 new ETag
        MvcResult otherSource = mvc.perform(get("/api/projects/p1/external-sync/outbound")
                        .param("sourceType", "custom_hook")
                        .header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isOk())
                .andReturn();
        assertThat(otherSource.getResponse().getHeader(HttpHeaders.ETAG)).isNotBlank().isNotEqualTo(etag1);

        // 6. Config changed -> 200 new ETag
        when(configService.get("p1", null)).thenReturn(dto2);
        MvcResult changed = mvc.perform(get("/api/projects/p1/external-sync/outbound")
                        .header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.timeoutMs").value(6000))
                .andReturn();
        String etag2 = changed.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag2).isNotBlank().isNotEqualTo(etag1);

        // 7. Account switch -> must not hit 304
        when(currentMember.accountId(any())).thenReturn("acc-admin-2");
        when(currentMember.id(any())).thenReturn("m-admin-2");
        MvcResult switched = mvc.perform(get("/api/projects/p1/external-sync/outbound")
                        .header(HttpHeaders.IF_NONE_MATCH, etag2))
                .andExpect(status().isOk())
                .andReturn();
        assertThat(switched.getResponse().getHeader(HttpHeaders.ETAG)).isNotBlank().isNotEqualTo(etag2);
    }
}
