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
import cn.wayuwa.wao.service.HomeDateReminderService;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class HomeDateReminderControllerTest {

    private final HomeDateReminderService service = mock(HomeDateReminderService.class);
    private final CurrentMember currentMember = mock(CurrentMember.class);
    private MockMvc mvc;

    @BeforeEach
    void setup() {
        when(currentMember.accountId(any())).thenReturn("acc-1");
        when(currentMember.id(any())).thenReturn("m1");
        mvc = MockMvcBuilders.standaloneSetup(new HomeDateReminderController(service, currentMember)).build();
    }

    @Test
    void queueAndSettingsSupportEtag304InvalidationAndAccountIsolation() throws Exception {
        HomeDateReminderService.Notice n1 = new HomeDateReminderService.Notice(
                "k1", "IMPORTANT", "妈妈", "妈妈生日", "2026-12-31", 0, "今天是妈妈生日", "记得打电话", "/calendar", 1);
        HomeDateReminderService.Queue queue1 = new HomeDateReminderService.Queue("2026-12-31", List.of(n1));
        HomeDateReminderService.Queue queue2 = new HomeDateReminderService.Queue("2026-12-31", List.of());
        when(service.queue("m1")).thenReturn(queue1);

        // GET /api/home/date-reminders
        MvcResult firstQueue = mvc.perform(get("/api/home/date-reminders"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data.notices[0].key").value("k1"))
                .andReturn();
        String queueEtag = firstQueue.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(queueEtag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(firstQueue.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        MvcResult cachedQueue = mvc.perform(get("/api/home/date-reminders").header(HttpHeaders.IF_NONE_MATCH, queueEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, queueEtag))
                .andExpect(content().string(""))
                .andReturn();
        assertThat(cachedQueue.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        when(service.queue("m1")).thenReturn(queue2);
        MvcResult updatedQueue = mvc.perform(get("/api/home/date-reminders").header(HttpHeaders.IF_NONE_MATCH, queueEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.notices").isEmpty())
                .andReturn();
        String updatedQueueEtag = updatedQueue.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(updatedQueueEtag).isNotBlank().isNotEqualTo(queueEtag);

        // GET /api/home/date-reminders/settings
        HomeDateReminderService.Settings s1 = new HomeDateReminderService.Settings(true, true, 1L);
        HomeDateReminderService.Settings s2 = new HomeDateReminderService.Settings(true, false, 2L);
        when(service.settings("m1")).thenReturn(s1);

        MvcResult firstSettings = mvc.perform(get("/api/home/date-reminders/settings"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data.revision").value(1))
                .andReturn();
        String settingsEtag = firstSettings.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(settingsEtag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(firstSettings.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        MvcResult cachedSettings = mvc.perform(get("/api/home/date-reminders/settings")
                        .header(HttpHeaders.IF_NONE_MATCH, settingsEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, settingsEtag))
                .andExpect(content().string(""))
                .andReturn();
        assertThat(cachedSettings.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        when(service.settings("m1")).thenReturn(s2);
        MvcResult updatedSettings = mvc.perform(get("/api/home/date-reminders/settings")
                        .header(HttpHeaders.IF_NONE_MATCH, settingsEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.revision").value(2))
                .andReturn();
        String updatedSettingsEtag = updatedSettings.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(updatedSettingsEtag).isNotBlank().isNotEqualTo(settingsEtag);

        // Switch account with identical payloads -> must not hit 304
        when(currentMember.accountId(any())).thenReturn("acc-2");
        when(currentMember.id(any())).thenReturn("m2");
        when(service.queue("m2")).thenReturn(queue2);
        when(service.settings("m2")).thenReturn(s2);

        assertThat(mvc.perform(get("/api/home/date-reminders").header(HttpHeaders.IF_NONE_MATCH, updatedQueueEtag))
                .andExpect(status().isOk()).andReturn().getResponse().getHeader(HttpHeaders.ETAG))
                .isNotEqualTo(updatedQueueEtag);
        assertThat(mvc.perform(get("/api/home/date-reminders/settings").header(HttpHeaders.IF_NONE_MATCH, updatedSettingsEtag))
                .andExpect(status().isOk()).andReturn().getResponse().getHeader(HttpHeaders.ETAG))
                .isNotEqualTo(updatedSettingsEtag);
    }
}
