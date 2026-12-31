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
import cn.wayuwa.wao.dto.FeishuChatSyncConfigDto;
import cn.wayuwa.wao.dto.FeishuSenderDto;
import cn.wayuwa.wao.feishu.FeishuOpenApiClient.FeishuChat;
import cn.wayuwa.wao.service.FeishuChatSyncService;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class FeishuChatSyncControllerTest {

    private FeishuChatSyncService service;
    private CurrentMember currentMember;
    private MockMvc mvc;

    @BeforeEach
    void setUp() {
        service = mock(FeishuChatSyncService.class);
        currentMember = mock(CurrentMember.class);
        mvc = MockMvcBuilders.standaloneSetup(new FeishuChatSyncController(service, currentMember))
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
    }

    @Test
    void configSupportsConditionalEtag304ChangeAndAccountSwitch() throws Exception {
        when(currentMember.accountId(any())).thenReturn("acc-1");
        when(currentMember.id(any())).thenReturn("m1");

        FeishuChatSyncConfigDto cfg1 = new FeishuChatSyncConfigDto(
                "cli_demo1", "thg6••••••P78Z", true, "oc_1", "群A", "kb-1",
                List.of(new FeishuSenderDto("ou_1", "成员A")));
        FeishuChatSyncConfigDto cfg2 = new FeishuChatSyncConfigDto(
                "cli_demo1", "thg6••••••P78Z", true, "oc_2", "群B", "kb-1",
                List.of(new FeishuSenderDto("ou_1", "成员A")));
        when(service.config()).thenReturn(cfg1);

        MvcResult first = mvc.perform(get("/api/feishu/chat-sync/config"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andExpect(jsonPath("$.data.appSecretMask").value("thg6••••••P78Z"))
                .andExpect(jsonPath("$.data.chatId").value("oc_1"))
                .andReturn();
        String etag1 = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag1).isNotBlank().startsWith("\"").endsWith("\"");

        mvc.perform(get("/api/feishu/chat-sync/config").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andExpect(header().string(HttpHeaders.ETAG, etag1))
                .andExpect(content().bytes(new byte[0]));

        when(service.config()).thenReturn(cfg2);
        MvcResult changed = mvc.perform(get("/api/feishu/chat-sync/config").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.chatId").value("oc_2"))
                .andReturn();
        String etag2 = changed.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag2).isNotBlank().isNotEqualTo(etag1);

        when(currentMember.accountId(any())).thenReturn("acc-2");
        when(currentMember.id(any())).thenReturn("m2");
        MvcResult switched = mvc.perform(get("/api/feishu/chat-sync/config").header(HttpHeaders.IF_NONE_MATCH, etag2))
                .andExpect(status().isOk())
                .andReturn();
        assertThat(switched.getResponse().getHeader(HttpHeaders.ETAG)).isNotBlank().isNotEqualTo(etag2);
    }

    @Test
    void chatsSupportsConditionalEtag304ChangeAndAccountSwitch() throws Exception {
        when(currentMember.accountId(any())).thenReturn("acc-1");
        when(currentMember.id(any())).thenReturn("m1");

        when(service.chats()).thenReturn(List.of(new FeishuChat("oc_1", "群A")));

        MvcResult first = mvc.perform(get("/api/feishu/chat-sync/chats"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andExpect(jsonPath("$.data[0].chatId").value("oc_1"))
                .andReturn();
        String etag1 = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag1).isNotBlank().startsWith("\"").endsWith("\"");

        mvc.perform(get("/api/feishu/chat-sync/chats").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, etag1))
                .andExpect(content().bytes(new byte[0]));

        when(service.chats()).thenReturn(List.of(new FeishuChat("oc_1", "群A"), new FeishuChat("oc_2", "群B")));
        MvcResult changed = mvc.perform(get("/api/feishu/chat-sync/chats").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.length()").value(2))
                .andReturn();
        String etag2 = changed.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag2).isNotBlank().isNotEqualTo(etag1);

        when(currentMember.accountId(any())).thenReturn("acc-2");
        when(currentMember.id(any())).thenReturn("m2");
        MvcResult switched = mvc.perform(get("/api/feishu/chat-sync/chats").header(HttpHeaders.IF_NONE_MATCH, etag2))
                .andExpect(status().isOk())
                .andReturn();
        assertThat(switched.getResponse().getHeader(HttpHeaders.ETAG)).isNotBlank().isNotEqualTo(etag2);
    }

    @Test
    void membersSupportsConditionalEtag304ParamIsolationAndAccountSwitch() throws Exception {
        when(currentMember.accountId(any())).thenReturn("acc-1");
        when(currentMember.id(any())).thenReturn("m1");

        List<FeishuSenderDto> members1 = List.of(new FeishuSenderDto("ou_1", "成员A"));
        List<FeishuSenderDto> members2 = List.of(new FeishuSenderDto("ou_1", "成员A"), new FeishuSenderDto("ou_2", "成员B"));
        when(service.members("oc_1")).thenReturn(members1);
        when(service.members("oc_2")).thenReturn(members1);

        MvcResult first = mvc.perform(get("/api/feishu/chat-sync/members").param("chatId", "oc_1"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andExpect(jsonPath("$.data[0].id").value("ou_1"))
                .andReturn();
        String etag1 = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag1).isNotBlank().startsWith("\"").endsWith("\"");

        mvc.perform(get("/api/feishu/chat-sync/members").param("chatId", "oc_1").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, etag1))
                .andExpect(content().bytes(new byte[0]));

        // Different query param chatId -> must not hit 304 even with identical payload
        MvcResult otherChat = mvc.perform(get("/api/feishu/chat-sync/members").param("chatId", "oc_2").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isOk())
                .andReturn();
        assertThat(otherChat.getResponse().getHeader(HttpHeaders.ETAG)).isNotBlank().isNotEqualTo(etag1);

        // Content changed -> 200 with new ETag
        when(service.members("oc_1")).thenReturn(members2);
        MvcResult changed = mvc.perform(get("/api/feishu/chat-sync/members").param("chatId", "oc_1").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.length()").value(2))
                .andReturn();
        String etag2 = changed.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag2).isNotBlank().isNotEqualTo(etag1);

        // Account switch -> must not hit 304
        when(currentMember.accountId(any())).thenReturn("acc-2");
        when(currentMember.id(any())).thenReturn("m2");
        MvcResult switched = mvc.perform(get("/api/feishu/chat-sync/members").param("chatId", "oc_1").header(HttpHeaders.IF_NONE_MATCH, etag2))
                .andExpect(status().isOk())
                .andReturn();
        assertThat(switched.getResponse().getHeader(HttpHeaders.ETAG)).isNotBlank().isNotEqualTo(etag2);
    }
}
