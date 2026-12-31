package cn.wayuwa.wao.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static org.springframework.test.web.servlet.setup.MockMvcBuilders.standaloneSetup;

import cn.wayuwa.wao.common.GlobalExceptionHandler;
import cn.wayuwa.wao.service.SettingService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

class PublicSiteControllerTest {
    private SettingService settings;
    private MockMvc mvc;

    @BeforeEach
    void setup() {
        settings = mock(SettingService.class);
        mvc = standaloneSetup(new PublicSiteController(settings))
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
    }

    @Test
    void siteInfoSupportsStrongEtag304AndContentChange() throws Exception {
        when(settings.get(eq(SettingService.SITE_NAME), anyString())).thenReturn("WAO Life OS");
        when(settings.get(eq(SettingService.SITE_DESCRIPTION), anyString())).thenReturn("个人事务与 AI 协作系统");
        when(settings.get(eq(SettingService.SITE_ICP_NUMBER), anyString())).thenReturn("ICP-001");
        when(settings.get(eq(SettingService.SITE_ICP_URL), anyString())).thenReturn("https://beian.miit.gov.cn");

        MvcResult first = mvc.perform(get("/api/public/site-info"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data.siteName").value("WAO Life OS"))
                .andReturn();
        String etag1 = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag1).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(first.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("no-cache");

        mvc.perform(get("/api/public/site-info").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, etag1))
                .andExpect(content().string(""));

        when(settings.get(eq(SettingService.SITE_NAME), anyString())).thenReturn("WAO Studio");
        String etag2 = mvc.perform(get("/api/public/site-info").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.siteName").value("WAO Studio"))
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag2).isNotBlank().isNotEqualTo(etag1);
    }
}
