package cn.wayuwa.wao.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static org.springframework.test.web.servlet.setup.MockMvcBuilders.standaloneSetup;

import cn.wayuwa.wao.common.GlobalExceptionHandler;
import cn.wayuwa.wao.dto.GroupNotificationDecisionDto;
import cn.wayuwa.wao.service.NotificationSettingsService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

class PublicNotificationSettingsControllerTest {
    private NotificationSettingsService service;
    private MockMvc mvc;

    @BeforeEach
    void setup() {
        service = mock(NotificationSettingsService.class);
        mvc = standaloneSetup(new PublicNotificationSettingsController(service))
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
    }

    @Test
    void jenkinsFailureAndSuccessSupportStrongEtag304AndContentChange() throws Exception {
        when(service.deliveryFailureDecision()).thenReturn(new GroupNotificationDecisionDto(true, "enabled"));
        when(service.deliverySuccessDecision()).thenReturn(new GroupNotificationDecisionDto(true, "enabled"));

        MvcResult failFirst = mvc.perform(get("/api/public/notification-settings/jenkins-failure"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data.allowed").value(true))
                .andReturn();
        String failEtag1 = failFirst.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(failEtag1).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(failFirst.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("no-cache");

        mvc.perform(get("/api/public/notification-settings/jenkins-failure")
                        .header(HttpHeaders.IF_NONE_MATCH, failEtag1))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, failEtag1))
                .andExpect(content().string(""));

        when(service.deliveryFailureDecision()).thenReturn(new GroupNotificationDecisionDto(false, "quiet-hours"));
        String failEtag2 = mvc.perform(get("/api/public/notification-settings/jenkins-failure")
                        .header(HttpHeaders.IF_NONE_MATCH, failEtag1))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.allowed").value(false))
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(failEtag2).isNotBlank().isNotEqualTo(failEtag1);

        // Success endpoint has distinct scope even with identical payload
        MvcResult successFirst = mvc.perform(get("/api/public/notification-settings/jenkins-success")
                        .header(HttpHeaders.IF_NONE_MATCH, failEtag1))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.allowed").value(true))
                .andReturn();
        String successEtag1 = successFirst.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(successEtag1).isNotBlank().startsWith("\"").endsWith("\"").isNotEqualTo(failEtag1);
        assertThat(successFirst.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("no-cache");

        mvc.perform(get("/api/public/notification-settings/jenkins-success")
                        .header(HttpHeaders.IF_NONE_MATCH, successEtag1))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, successEtag1))
                .andExpect(content().string(""));

        when(service.deliverySuccessDecision()).thenReturn(new GroupNotificationDecisionDto(false, "muted"));
        String successEtag2 = mvc.perform(get("/api/public/notification-settings/jenkins-success")
                        .header(HttpHeaders.IF_NONE_MATCH, successEtag1))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.allowed").value(false))
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(successEtag2).isNotBlank().isNotEqualTo(successEtag1);
    }
}
