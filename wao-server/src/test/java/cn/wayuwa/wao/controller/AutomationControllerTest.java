package cn.wayuwa.wao.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.dto.AutomationJobDto;
import cn.wayuwa.wao.dto.CreateJobRequest;
import cn.wayuwa.wao.service.AutomationService;
import cn.wayuwa.wao.service.FeishuNotificationHandler;
import cn.wayuwa.wao.service.NotificationSettingsService;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class AutomationControllerTest {
    private final AutomationService automation = mock(AutomationService.class);
    private final CurrentMember currentMember = mock(CurrentMember.class);
    private final NotificationSettingsService settings = mock(NotificationSettingsService.class);
    private final AutomationController controller = new AutomationController(automation, currentMember, settings);
    private final MockHttpServletRequest http = new MockHttpServletRequest();

    @Test
    void genericAutomationEndpointsCannotBypassReminderAdministratorGuard() {
        when(currentMember.id(http)).thenReturn("member");
        when(automation.getJob("reminder")).thenReturn(new AutomationJobDto(
                "reminder", "提醒", "ri-alarm-line", "每日 08:50", "正常", "尚未运行", "正文", "", "",
                List.of(), List.of(), "0 50 8 * * *", null, FeishuNotificationHandler.NAME));

        assertThatThrownBy(() -> controller.run("reminder", http))
                .isInstanceOf(UnauthorizedException.class)
                .hasMessageContaining("只有管理员");
        assertThatThrownBy(() -> controller.create(new CreateJobRequest(
                "提醒", null, null, "正文", null, null, List.of(), "0 50 8 * * *",
                FeishuNotificationHandler.NAME), http))
                .isInstanceOf(UnauthorizedException.class);

        verify(automation, never()).runJob("reminder", "member");
        verify(automation, never()).createJob(org.mockito.ArgumentMatchers.any());
    }
    @Test
    void knowledgeSyncCannotBeTriggeredByNonAdminThroughGenericAutomation() {
        when(currentMember.id(http)).thenReturn("member");
        when(automation.getJob("sync")).thenReturn(new AutomationJobDto(
                "sync", "同步", "", "", "正常", "", "", "", "",
                List.of(), List.of(), "0 0 2 * * *", null,
                cn.wayuwa.wao.service.WeKnoraSyncService.HANDLER));
        assertThatThrownBy(() -> controller.run("sync", http)).isInstanceOf(UnauthorizedException.class);
        verify(automation, never()).runJob("sync", "member");
    }

    @Test
    void listAndGetSupportEtag304InvalidationAndAccountIsolation() throws Exception {
        when(currentMember.accountId(any())).thenReturn("acc-1");
        when(currentMember.id(any())).thenReturn("m1");
        MockMvc mvc = MockMvcBuilders.standaloneSetup(controller).build();

        AutomationJobDto job1 = new AutomationJobDto(
                "job-1", "晨报", "ri-sun-line", "每日 08:30", "正常", "尚未运行", "正文", "", "",
                List.of(), List.of(), "0 30 8 * * *", null, "generic");
        AutomationJobDto job2 = new AutomationJobDto(
                "job-1", "晨报（更新）", "ri-sun-line", "每日 08:30", "正常", "刚刚运行", "正文", "", "",
                List.of(), List.of(), "0 30 8 * * *", null, "generic");
        when(automation.listJobs()).thenReturn(List.of(job1));
        when(automation.getJob("job-1")).thenReturn(job1);

        // GET /api/jobs
        MvcResult firstList = mvc.perform(get("/api/jobs"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data[0].name").value("晨报"))
                .andReturn();
        String listEtag = firstList.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(listEtag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(firstList.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        MvcResult cachedList = mvc.perform(get("/api/jobs").header(HttpHeaders.IF_NONE_MATCH, listEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, listEtag))
                .andExpect(content().string(""))
                .andReturn();
        assertThat(cachedList.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        when(automation.listJobs()).thenReturn(List.of(job2));
        MvcResult updatedList = mvc.perform(get("/api/jobs").header(HttpHeaders.IF_NONE_MATCH, listEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[0].name").value("晨报（更新）"))
                .andReturn();
        String updatedListEtag = updatedList.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(updatedListEtag).isNotBlank().isNotEqualTo(listEtag);

        // GET /api/jobs/{id}
        MvcResult firstGet = mvc.perform(get("/api/jobs/job-1"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data.name").value("晨报"))
                .andReturn();
        String getEtag = firstGet.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(getEtag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(firstGet.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        MvcResult cachedGet = mvc.perform(get("/api/jobs/job-1").header(HttpHeaders.IF_NONE_MATCH, getEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, getEtag))
                .andExpect(content().string(""))
                .andReturn();
        assertThat(cachedGet.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        when(automation.getJob("job-1")).thenReturn(job2);
        MvcResult updatedGet = mvc.perform(get("/api/jobs/job-1").header(HttpHeaders.IF_NONE_MATCH, getEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.name").value("晨报（更新）"))
                .andReturn();
        String updatedGetEtag = updatedGet.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(updatedGetEtag).isNotBlank().isNotEqualTo(getEtag);

        // Switch account with identical payloads -> must not hit 304
        when(currentMember.accountId(any())).thenReturn("acc-2");
        when(currentMember.id(any())).thenReturn("m2");
        assertThat(mvc.perform(get("/api/jobs").header(HttpHeaders.IF_NONE_MATCH, updatedListEtag))
                .andExpect(status().isOk()).andReturn().getResponse().getHeader(HttpHeaders.ETAG))
                .isNotEqualTo(updatedListEtag);
        assertThat(mvc.perform(get("/api/jobs/job-1").header(HttpHeaders.IF_NONE_MATCH, updatedGetEtag))
                .andExpect(status().isOk()).andReturn().getResponse().getHeader(HttpHeaders.ETAG))
                .isNotEqualTo(updatedGetEtag);
    }

}
