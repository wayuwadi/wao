package cn.wayuwa.wao.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.dto.BuiltinMenuRegistryDto;
import cn.wayuwa.wao.dto.ExternalAppRegistryDto;
import cn.wayuwa.wao.dto.FeishuBotActivityDto;
import cn.wayuwa.wao.dto.FeishuWebhookEndpointDto;
import cn.wayuwa.wao.dto.MediaAgentMenuConfigDto;
import cn.wayuwa.wao.dto.NetworkOutageWindowDto;
import cn.wayuwa.wao.dto.SaveNetworkOutageWindowRequest;
import cn.wayuwa.wao.dto.SaveSiteInfoRequest;
import cn.wayuwa.wao.dto.SiteInfoDto;
import cn.wayuwa.wao.feishu.FeishuWebhookNotifier;
import cn.wayuwa.wao.service.ExternalAppRegistryService;
import cn.wayuwa.wao.service.FeishuBotActivityService;
import cn.wayuwa.wao.service.FeishuWebhookConfigService;
import cn.wayuwa.wao.service.SettingService;
import cn.wayuwa.wao.service.NetworkOutageWindowService;
import cn.wayuwa.wao.service.BuiltinMenuRegistryService;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class SettingControllerTest {

    private final SettingService settings = mock(SettingService.class);
    private final ExternalAppRegistryService externalApps = mock(ExternalAppRegistryService.class);
    private final BuiltinMenuRegistryService builtinMenus = mock(BuiltinMenuRegistryService.class);
    private final FeishuWebhookConfigService webhooks = mock(FeishuWebhookConfigService.class);
    private final NetworkOutageWindowService networkOutageWindow = mock(NetworkOutageWindowService.class);
    private final CurrentMember currentMember = mock(CurrentMember.class);
    private final FeishuBotActivityService botActivity = mock(FeishuBotActivityService.class);
    private final SettingController controller = new SettingController(
            settings, externalApps, builtinMenus,
            mock(FeishuWebhookNotifier.class), webhooks, networkOutageWindow, currentMember);

    @Test
    void builtinMenuWritesAreRetired() {
        assertThatThrownBy(() -> controller.saveBuiltinMenuRegistry(null))
                .isInstanceOf(cn.wayuwa.wao.common.BadRequestException.class)
                .hasMessageContaining("统一维护");
    }

    @Test
    void siteInfoUsesPublicDefaultsBeforeFirstSave() {
        when(settings.get(SettingService.SITE_NAME, "WAO Life OS")).thenReturn("WAO Life OS");
        when(settings.get(SettingService.SITE_DESCRIPTION, "个人事务与 AI 协作系统")).thenReturn("个人事务与 AI 协作系统");
        when(settings.get(SettingService.SITE_ICP_NUMBER, "豫ICP备2024105476号-1")).thenReturn("豫ICP备2024105476号-1");
        when(settings.get(SettingService.SITE_ICP_URL, "https://beian.miit.gov.cn")).thenReturn("https://beian.miit.gov.cn");

        SiteInfoDto result = controller.siteInfo(new MockHttpServletRequest()).getBody().data();

        assertThat(result.icpNumber()).isEqualTo("豫ICP备2024105476号-1");
        assertThat(result.icpUrl()).isEqualTo("https://beian.miit.gov.cn");
    }

    @Test
    void saveSiteInfoTrimsAndPersistsAllFields() {
        when(settings.get(SettingService.SITE_NAME, "WAO Life OS")).thenReturn("WAO");
        when(settings.get(SettingService.SITE_DESCRIPTION, "个人事务与 AI 协作系统")).thenReturn("说明");
        when(settings.get(SettingService.SITE_ICP_NUMBER, "豫ICP备2024105476号-1")).thenReturn("豫ICP备2024105476号-1");
        when(settings.get(SettingService.SITE_ICP_URL, "https://beian.miit.gov.cn")).thenReturn("https://beian.miit.gov.cn");

        controller.saveSiteInfo(new SaveSiteInfoRequest(" WAO ", " 说明 ", " 豫ICP备2024105476号-1 ", " https://beian.miit.gov.cn "));

        verify(settings).put(SettingService.SITE_NAME, "WAO");
        verify(settings).put(SettingService.SITE_DESCRIPTION, "说明");
        verify(settings).put(SettingService.SITE_ICP_NUMBER, "豫ICP备2024105476号-1");
        verify(settings).put(SettingService.SITE_ICP_URL, "https://beian.miit.gov.cn");
    }

    @Test
    void rejectsUnsafeFilingUrl() {
        SaveSiteInfoRequest request = new SaveSiteInfoRequest("WAO", "", "备案号", "javascript:alert(1)");

        assertThatThrownBy(() -> controller.saveSiteInfo(request))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("HTTP");
    }


    @Test
    void externalAppRegistryEndpointDelegatesToRegistryService() {
        var expected = new ExternalAppRegistryDto(1, List.of());
        when(externalApps.getRegistry()).thenReturn(expected);

        var result = controller.externalAppRegistry(null).getBody().data();

        assertThat(result).isEqualTo(expected);
    }

    @Test
    void genericWebhookListDelegatesWithoutAddingSecretFields() {
        LocalDateTime now = LocalDateTime.now();
        var expected = new FeishuWebhookEndpointDto(
                "fw1", "WAO 主群", "系统通知", "https://open.feishu.cn/open-apis/bot/v2/hook/••••1234",
                true, true, true, now, now);
        when(webhooks.list()).thenReturn(List.of(expected));

        var result = controller.webhooks(null).getBody().data();

        assertThat(result).containsExactly(expected);
        assertThat(result.get(0).urlMask()).doesNotContain("secret-token");
    }

    @Test
    void networkOutageWindowEndpointDelegatesValidatedConfiguration() {
        var request = new SaveNetworkOutageWindowRequest(true, "00:00", "06:30");
        var expected = new NetworkOutageWindowDto(true, "00:00", "06:30");
        when(networkOutageWindow.save(request)).thenReturn(expected);

        assertThat(controller.saveNetworkOutageWindow(request).data()).isEqualTo(expected);
        verify(networkOutageWindow).save(request);
    }

    @Test
    void nonSecretGetEndpointsSupportEtag304InvalidationAndAccountIsolation() throws Exception {
        ReflectionTestUtils.setField(controller, "botActivity", botActivity);
        when(currentMember.accountId(any())).thenReturn("acc-1");
        when(currentMember.id(any())).thenReturn("m1");
        MockMvc mvc = MockMvcBuilders.standaloneSetup(controller).build();

        LocalDateTime now = LocalDateTime.of(2026, 12, 31, 18, 0);
        var outage1 = new NetworkOutageWindowDto(true, "00:00", "06:30");
        var outage2 = new NetworkOutageWindowDto(true, "01:00", "06:30");
        when(networkOutageWindow.get()).thenReturn(outage1);

        var ep1 = new FeishuWebhookEndpointDto(
                "fw1", "WAO 主群", "系统通知", "https://open.feishu.cn/open-apis/bot/v2/hook/••••1234",
                true, true, true, now, now);
        var ep2 = new FeishuWebhookEndpointDto(
                "fw1", "WAO 主群", "系统通知", "https://open.feishu.cn/open-apis/bot/v2/hook/••••5678",
                true, false, true, now, now);
        when(webhooks.defaultConfig()).thenReturn(Optional.of(ep1));
        when(webhooks.list()).thenReturn(List.of(ep1));

        var act1 = new FeishuBotActivityDto(List.of(), List.of(), List.of(), null, true, "", "");
        var act2 = new FeishuBotActivityDto(List.of(), List.of(), List.of(), null, false, "fw2", "备用群");
        when(botActivity.activity("fw1")).thenReturn(act1);

        when(settings.get(SettingService.SITE_NAME, "WAO Life OS")).thenReturn("WAO Life OS");
        when(settings.get(SettingService.SITE_DESCRIPTION, "个人事务与 AI 协作系统")).thenReturn("个人事务与 AI 协作系统");
        when(settings.get(SettingService.SITE_ICP_NUMBER, "豫ICP备2024105476号-1")).thenReturn("豫ICP备2024105476号-1");
        when(settings.get(SettingService.SITE_ICP_URL, "https://beian.miit.gov.cn")).thenReturn("https://beian.miit.gov.cn");

        when(externalApps.getRegistry()).thenReturn(new ExternalAppRegistryDto(1, List.of()));
        when(builtinMenus.getRegistry()).thenReturn(new BuiltinMenuRegistryDto(1, List.of()));

        String[] paths = {
            "/api/settings/network-outage-window",
            "/api/settings/feishu-webhook",
            "/api/settings/webhooks",
            "/api/settings/webhooks/fw1/activity",
            "/api/settings/site-info",
            "/api/settings/navigation/external-apps",
            "/api/settings/navigation/builtin-menus"
        };
        String[] etags = new String[paths.length];
        for (int i = 0; i < paths.length; i++) {
            MvcResult first = mvc.perform(get(paths[i]))
                    .andExpect(status().isOk())
                    .andExpect(header().exists(HttpHeaders.ETAG))
                    .andExpect(jsonPath("$.code").value(0))
                    .andReturn();
            String etag = first.getResponse().getHeader(HttpHeaders.ETAG);
            assertThat(etag).isNotBlank().startsWith("\"").endsWith("\"");
            assertThat(first.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");
            etags[i] = etag;

            MvcResult cached = mvc.perform(get(paths[i]).header(HttpHeaders.IF_NONE_MATCH, etag))
                    .andExpect(status().isNotModified())
                    .andExpect(header().string(HttpHeaders.ETAG, etag))
                    .andExpect(content().string(""))
                    .andReturn();
            assertThat(cached.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");
        }

        // Content changes -> 200 OK with new ETag for every endpoint
        when(networkOutageWindow.get()).thenReturn(outage2);
        when(webhooks.defaultConfig()).thenReturn(Optional.of(ep2));
        when(webhooks.list()).thenReturn(List.of(ep2));
        when(botActivity.activity("fw1")).thenReturn(act2);
        when(settings.get(SettingService.SITE_NAME, "WAO Life OS")).thenReturn("WAO Updated");
        when(externalApps.getRegistry()).thenReturn(new ExternalAppRegistryDto(2, List.of()));
        when(builtinMenus.getRegistry()).thenReturn(new BuiltinMenuRegistryDto(2, List.of()));

        String[] updatedEtags = new String[paths.length];
        for (int i = 0; i < paths.length; i++) {
            MvcResult updated = mvc.perform(get(paths[i]).header(HttpHeaders.IF_NONE_MATCH, etags[i]))
                    .andExpect(status().isOk())
                    .andReturn();
            String updatedEtag = updated.getResponse().getHeader(HttpHeaders.ETAG);
            assertThat(updatedEtag).isNotBlank().isNotEqualTo(etags[i]);
            updatedEtags[i] = updatedEtag;
        }

        // Switch account with identical payloads -> must not hit 304
        when(currentMember.accountId(any())).thenReturn("acc-2");
        when(currentMember.id(any())).thenReturn("m2");
        for (int i = 0; i < paths.length; i++) {
            String nextAccountEtag = mvc.perform(get(paths[i]).header(HttpHeaders.IF_NONE_MATCH, updatedEtags[i]))
                    .andExpect(status().isOk())
                    .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
            assertThat(nextAccountEtag).isNotBlank().isNotEqualTo(updatedEtags[i]);
        }
    }
}
