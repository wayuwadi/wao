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
import cn.wayuwa.wao.mapper.FeishuApiUsageMapper;
import cn.wayuwa.wao.mapper.FeishuApiUsageMapper.Usage;
import java.time.LocalDateTime;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class FeishuApiUsageControllerTest {

    private FeishuApiUsageMapper mapper;
    private CurrentMember currentMember;
    private MockMvc mvc;

    @BeforeEach
    void setUp() {
        mapper = mock(FeishuApiUsageMapper.class);
        currentMember = mock(CurrentMember.class);
        mvc = MockMvcBuilders.standaloneSetup(new FeishuApiUsageController(mapper, currentMember))
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
    }

    @Test
    void usageSupportsConditionalEtag304ChangeAndAccountSwitch() throws Exception {
        when(currentMember.accountId(any())).thenReturn("acc-1");
        when(currentMember.id(any())).thenReturn("m1");

        LocalDateTime t1 = LocalDateTime.of(2026, 12, 1, 9, 0);
        LocalDateTime t2 = LocalDateTime.of(2026, 12, 31, 18, 0);
        when(mapper.ranking(any(), any())).thenReturn(List.of(new Usage("/im/v1/chats", 12L, t1, t2)));

        MvcResult first = mvc.perform(get("/api/feishu/chat-sync/api-usage"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data[0].endpoint").value("/im/v1/chats"))
                .andExpect(jsonPath("$.data[0].requests").value(12))
                .andReturn();
        String etag1 = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag1).isNotBlank().startsWith("\"").endsWith("\"");

        mvc.perform(get("/api/feishu/chat-sync/api-usage").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andExpect(header().string(HttpHeaders.ETAG, etag1))
                .andExpect(content().bytes(new byte[0]));

        // Data changed -> 200 with new ETag
        when(mapper.ranking(any(), any())).thenReturn(List.of(new Usage("/im/v1/chats", 25L, t1, t2)));
        MvcResult changed = mvc.perform(get("/api/feishu/chat-sync/api-usage").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andExpect(jsonPath("$.data[0].requests").value(25))
                .andReturn();
        String etag2 = changed.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag2).isNotBlank().isNotEqualTo(etag1);

        // Account switch -> must not hit 304
        when(currentMember.accountId(any())).thenReturn("acc-2");
        when(currentMember.id(any())).thenReturn("m2");
        MvcResult switched = mvc.perform(get("/api/feishu/chat-sync/api-usage").header(HttpHeaders.IF_NONE_MATCH, etag2))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andReturn();
        assertThat(switched.getResponse().getHeader(HttpHeaders.ETAG)).isNotBlank().isNotEqualTo(etag2);
    }
}
