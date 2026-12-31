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
import static org.springframework.test.web.servlet.setup.MockMvcBuilders.standaloneSetup;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.GlobalExceptionHandler;
import cn.wayuwa.wao.dto.NotificationReminderDto;
import cn.wayuwa.wao.dto.NotificationReminderSettingsDto;
import cn.wayuwa.wao.service.NotificationReminderService;
import java.time.LocalDateTime;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

class NotificationReminderControllerTest {
    private NotificationReminderService service;
    private CurrentMember currentMember;
    private MockMvc mvc;

    @BeforeEach
    void setup() {
        service = mock(NotificationReminderService.class);
        currentMember = mock(CurrentMember.class);
        mvc = standaloneSetup(new NotificationReminderController(service, currentMember))
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
    }

    @Test
    void getSupportsStrongEtag304ContentChangeAndAccountIsolation() throws Exception {
        when(currentMember.accountId(any())).thenReturn("acc-1");
        when(currentMember.id(any())).thenReturn("m1");

        NotificationReminderDto r1 = new NotificationReminderDto(
                "r1", "晨会提醒", "准备站会", "09:30", true, true, "ok",
                LocalDateTime.of(2027, 1, 1, 9, 30));
        NotificationReminderDto r2 = new NotificationReminderDto(
                "r1", "晨会提醒", "准备站会", "10:00", true, true, "ok",
                LocalDateTime.of(2027, 1, 1, 10, 0));
        NotificationReminderSettingsDto dto1 = new NotificationReminderSettingsDto(true, List.of(r1));
        NotificationReminderSettingsDto dto2 = new NotificationReminderSettingsDto(true, List.of(r2));

        when(service.get("m1")).thenReturn(dto1);

        MvcResult first = mvc.perform(get("/api/notification-reminders"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data.reminders[0].time").value("09:30"))
                .andReturn();
        String etag1 = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag1).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(first.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        mvc.perform(get("/api/notification-reminders").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, etag1))
                .andExpect(content().string(""));

        when(service.get("m1")).thenReturn(dto2);
        String etag2 = mvc.perform(get("/api/notification-reminders").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.reminders[0].time").value("10:00"))
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag2).isNotBlank().isNotEqualTo(etag1);

        // Account switch -> must not hit 304
        when(currentMember.accountId(any())).thenReturn("acc-2");
        when(currentMember.id(any())).thenReturn("m2");
        when(service.get("m2")).thenReturn(dto2);

        String otherEtag = mvc.perform(get("/api/notification-reminders").header(HttpHeaders.IF_NONE_MATCH, etag2))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(otherEtag).isNotBlank().isNotEqualTo(etag2);
    }
}
