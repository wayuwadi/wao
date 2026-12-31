package cn.wayuwa.wao.controller;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static org.springframework.test.web.servlet.setup.MockMvcBuilders.standaloneSetup;

import cn.wayuwa.wao.auth.AuthSessionManager;
import cn.wayuwa.wao.common.ForbiddenException;
import cn.wayuwa.wao.common.GlobalExceptionHandler;
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.dto.AuthSessionDto;
import cn.wayuwa.wao.dto.MemberDto;
import cn.wayuwa.wao.service.AccountAuthService;
import cn.wayuwa.wao.service.DeepSeekBudgetService;
import java.time.LocalDate;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

class DeepSeekPolicyControllerTest {
    private final DeepSeekBudgetService budget = mock(DeepSeekBudgetService.class);
    private final AccountAuthService auth = mock(AccountAuthService.class);
    private final AuthSessionManager sessions = mock(AuthSessionManager.class);
    private final DeepSeekPolicyController controller = new DeepSeekPolicyController(budget, auth, sessions);
    private final MockHttpServletRequest request = new MockHttpServletRequest();

    @Test void unauthenticatedAndOrdinaryMembersCannotReadOrChangeGlobalBudget() {
        assertThatThrownBy(() -> controller.get(request)).isInstanceOf(UnauthorizedException.class);
        session("成员");
        assertThatThrownBy(() -> controller.get(request)).isInstanceOf(ForbiddenException.class);
        assertThatThrownBy(() -> controller.save(request, null)).isInstanceOf(ForbiddenException.class);
        verifyNoInteractions(budget);
    }

    @Test void adminCanSavePolicy() {
        session("超级管理员");
        var policy = new DeepSeekBudgetService.Policy(true, 10000000, true, false, false, false, false, 1);
        controller.save(request, policy);
        verify(budget).save(policy);
    }

    @Test void getSupportsStrongEtag304ContentChangeAndAccountIsolation() throws Exception {
        MockMvc mvc = standaloneSetup(controller)
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();

        stubAdmin("a1", "m1");
        var snap1 = new DeepSeekBudgetService.Snapshot(
                new DeepSeekBudgetService.Policy(true, 1000000, true, true, false, false, false, 1),
                LocalDate.of(2026, 12, 31),
                List.of(new DeepSeekBudgetService.Usage("POLISH", 1000, 900, 3)));
        var snap2 = new DeepSeekBudgetService.Snapshot(
                new DeepSeekBudgetService.Policy(true, 2000000, true, true, true, false, false, 2),
                LocalDate.of(2026, 12, 31),
                List.of(new DeepSeekBudgetService.Usage("POLISH", 2000, 1800, 6)));

        when(budget.snapshot()).thenReturn(snap1);

        MvcResult first = mvc.perform(get("/api/settings/deepseek-policy"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data.policy.revision").value(1))
                .andReturn();
        String etag1 = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag1).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(first.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        mvc.perform(get("/api/settings/deepseek-policy").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, etag1))
                .andExpect(content().string(""));

        when(budget.snapshot()).thenReturn(snap2);
        String etag2 = mvc.perform(get("/api/settings/deepseek-policy").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.policy.revision").value(2))
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag2).isNotBlank().isNotEqualTo(etag1);

        stubAdmin("a2", "m2");
        String otherEtag = mvc.perform(get("/api/settings/deepseek-policy").header(HttpHeaders.IF_NONE_MATCH, etag2))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(otherEtag).isNotBlank().isNotEqualTo(etag2);
    }

    private void stubAdmin(String accountId, String memberId) {
        when(sessions.currentAccountId(any())).thenReturn(accountId);
        var value = mock(AuthSessionDto.class);
        var member = mock(MemberDto.class);
        when(value.member()).thenReturn(member);
        when(member.role()).thenReturn("管理员");
        when(member.id()).thenReturn(memberId);
        when(auth.session(accountId)).thenReturn(value);
    }

    private void session(String role) {
        when(sessions.currentAccountId(request)).thenReturn("a1");
        var value = mock(AuthSessionDto.class);
        var member = mock(MemberDto.class);
        when(value.member()).thenReturn(member);
        when(member.role()).thenReturn(role);
        when(auth.session("a1")).thenReturn(value);
    }
}
