package cn.wayuwa.wao.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.List;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.GlobalExceptionHandler;
import cn.wayuwa.wao.dto.AiAccountDto;
import cn.wayuwa.wao.dto.AiAccountFormRequest;
import cn.wayuwa.wao.dto.AiAccountLoginStatusDto;
import cn.wayuwa.wao.dto.AiAccountSyncResultDto;
import cn.wayuwa.wao.service.AiAccountService;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class AiAccountControllerTest {

    private final AiAccountService service = mock(AiAccountService.class);
    private final CurrentMember currentMember = mock(CurrentMember.class);
    private final AiAccountController controller = new AiAccountController(service, currentMember);
    private final MockMvc mvc = MockMvcBuilders.standaloneSetup(controller)
            .setControllerAdvice(new GlobalExceptionHandler())
            .build();

    /** 账号 DTO 字段多，测试只关心 id/provider/label，其余给默认值。 */
    private static AiAccountDto account(String id) {
        return new AiAccountDto(id, "claude", "A", null, true, "manual", null,
                "UNKNOWN", null, null, null, null, null, null, null, null);
    }

    @Test
    void listReturnsServiceResult() {
        List<AiAccountDto> expected = List.of(account("aa-1"));
        when(service.list()).thenReturn(expected);

        assertThat(controller.list(null).getBody().data()).isEqualTo(expected);
    }

    @Test
    void listSupportsConditionalEtag304ChangeAndAccountSwitch() throws Exception {
        when(currentMember.accountId(any())).thenReturn("acc-1");
        when(currentMember.id(any())).thenReturn("m1");

        List<AiAccountDto> list1 = List.of(account("aa-1"));
        List<AiAccountDto> list2 = List.of(account("aa-1"), account("aa-2"));
        when(service.list()).thenReturn(list1);

        MvcResult first = mvc.perform(get("/api/settings/ai-accounts"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data[0].id").value("aa-1"))
                .andReturn();
        String etag1 = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag1).isNotBlank().startsWith("\"").endsWith("\"");

        mvc.perform(get("/api/settings/ai-accounts").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andExpect(header().string(HttpHeaders.ETAG, etag1))
                .andExpect(content().bytes(new byte[0]));

        when(service.list()).thenReturn(list2);
        MvcResult changed = mvc.perform(get("/api/settings/ai-accounts").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.length()").value(2))
                .andReturn();
        String etag2 = changed.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag2).isNotBlank().isNotEqualTo(etag1);

        when(currentMember.accountId(any())).thenReturn("acc-2");
        when(currentMember.id(any())).thenReturn("m2");
        MvcResult switched = mvc.perform(get("/api/settings/ai-accounts").header(HttpHeaders.IF_NONE_MATCH, etag2))
                .andExpect(status().isOk())
                .andReturn();
        assertThat(switched.getResponse().getHeader(HttpHeaders.ETAG)).isNotBlank().isNotEqualTo(etag2);
    }

    @Test
    void createDelegatesToService() {
        AiAccountFormRequest request = new AiAccountFormRequest("claude", "A", null, "{}", true);
        AiAccountDto expected = account("aa-1");
        when(service.create(request)).thenReturn(expected);

        assertThat(controller.create(request).data()).isEqualTo(expected);
    }

    @Test
    void updateDelegatesToService() {
        AiAccountFormRequest request = new AiAccountFormRequest("claude", "A", null, "{}", true);
        AiAccountDto expected = account("aa-1");
        when(service.update("aa-1", request)).thenReturn(expected);

        assertThat(controller.update("aa-1", request).data()).isEqualTo(expected);
    }

    @Test
    void deleteDelegatesToService() {
        assertThat(controller.delete("aa-1").code()).isZero();
        verify(service).delete("aa-1");
    }

    @Test
    void syncDelegatesToService() {
        AiAccountSyncResultDto expected = new AiAccountSyncResultDto("aa-1", "claude",
                "NO_API", "无可用接口", null, null);
        when(service.sync("aa-1")).thenReturn(expected);

        assertThat(controller.sync("aa-1").data()).isEqualTo(expected);
    }

    @Test
    void loginStatusDelegatesToDeviceLoginService() {
        AiAccountLoginStatusDto expected = new AiAccountLoginStatusDto("pending", "等待授权", null);
        when(service.loginStatus("state-1")).thenReturn(expected);

        assertThat(controller.loginStatus("state-1").data()).isEqualTo(expected);
    }
}
