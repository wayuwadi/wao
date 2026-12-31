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
import cn.wayuwa.wao.dto.TianrenNotificationDto;
import cn.wayuwa.wao.service.TianrenNotificationService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

class TianrenNotificationControllerTest {
    private CurrentMember member;
    private TianrenNotificationService notifications;
    private MockMvc mvc;

    @BeforeEach
    void setup() {
        member = mock(CurrentMember.class);
        notifications = mock(TianrenNotificationService.class);
        mvc = standaloneSetup(new TianrenNotificationController(member, notifications))
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
    }

    @Test
    void statusSupportsStrongEtag304ContentPathChangeAndAccountIsolation() throws Exception {
        when(member.accountId(any())).thenReturn("acc-1");
        when(member.idOr(any(), eq("wg"))).thenReturn("m1");

        TianrenNotificationDto s1 = new TianrenNotificationDto("pending", "个人群", "等待发送", false);
        TianrenNotificationDto s2 = new TianrenNotificationDto("sent", "个人群", "已送达", false);
        when(notifications.status("m1", "read-1")).thenReturn(s1);
        when(notifications.status("m1", "read-2")).thenReturn(s1);

        MvcResult first = mvc.perform(get("/api/tianren/readings/read-1/notification"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data.state").value("pending"))
                .andReturn();
        String etag1 = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag1).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(first.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        mvc.perform(get("/api/tianren/readings/read-1/notification").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, etag1))
                .andExpect(content().string(""));

        // Different reading id -> must not hit 304
        String otherReadingEtag = mvc.perform(get("/api/tianren/readings/read-2/notification")
                        .header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(otherReadingEtag).isNotBlank().isNotEqualTo(etag1);

        // Content change
        when(notifications.status("m1", "read-1")).thenReturn(s2);
        String etag2 = mvc.perform(get("/api/tianren/readings/read-1/notification")
                        .header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.state").value("sent"))
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag2).isNotBlank().isNotEqualTo(etag1);

        // Account switch -> must not hit 304
        when(member.accountId(any())).thenReturn("acc-2");
        when(member.idOr(any(), eq("wg"))).thenReturn("m2");
        when(notifications.status("m2", "read-1")).thenReturn(s2);

        String otherAccountEtag = mvc.perform(get("/api/tianren/readings/read-1/notification")
                        .header(HttpHeaders.IF_NONE_MATCH, etag2))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(otherAccountEtag).isNotBlank().isNotEqualTo(etag2);
    }
}
