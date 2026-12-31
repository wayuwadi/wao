package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.GlobalExceptionHandler;
import cn.wayuwa.wao.dto.CodexQuotaAccountDto;
import cn.wayuwa.wao.mapper.MemberMapper;
import cn.wayuwa.wao.service.CodexMembershipService;
import cn.wayuwa.wao.service.CodexMembershipService.AccountMembership;
import cn.wayuwa.wao.service.CodexMembershipService.Membership;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

class CodexMembershipControllerTest {

    private CodexMembershipService service;
    private CurrentMember current;
    private MemberMapper members;
    private MockMvc mvc;

    @BeforeEach
    void setUp() {
        service = mock(CodexMembershipService.class);
        current = mock(CurrentMember.class);
        members = mock(MemberMapper.class);
        mvc = MockMvcBuilders.standaloneSetup(new CodexMembershipController(service, current, members))
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
    }

    @Test
    void listRequiresAuthAndSupportsConditionalEtag304() throws Exception {
        when(current.id(any())).thenReturn(null);
        mvc.perform(get("/api/codex-memberships"))
                .andExpect(status().isUnauthorized());

        when(current.accountId(any())).thenReturn("acc-1");
        when(current.id(any())).thenReturn("m1");

        var acct = new CodexQuotaAccountDto("k1", "demo@example.com", "pro", null, List.of(), List.of("mac"), "2026-12-31T10:00:00", true);
        var item1 = new AccountMembership(acct, new Membership("k1", "2026-01-01", "2027-01-01", "rev-1"));
        var item2 = new AccountMembership(acct, new Membership("k1", "2026-01-01", "2027-02-01", "rev-2"));
        when(service.list()).thenReturn(List.of(item1));

        MvcResult first = mvc.perform(get("/api/codex-memberships"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andReturn();
        String etag1 = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag1).isNotBlank().startsWith("\"").endsWith("\"");

        mvc.perform(get("/api/codex-memberships").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, etag1))
                .andExpect(content().bytes(new byte[0]));

        when(service.list()).thenReturn(List.of(item2));
        MvcResult second = mvc.perform(get("/api/codex-memberships").header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isOk())
                .andReturn();
        String etag2 = second.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag2).isNotBlank().isNotEqualTo(etag1);

        // Account switch -> must not hit 304
        when(current.accountId(any())).thenReturn("acc-2");
        when(current.id(any())).thenReturn("m2");
        MvcResult other = mvc.perform(get("/api/codex-memberships").header(HttpHeaders.IF_NONE_MATCH, etag2))
                .andExpect(status().isOk())
                .andReturn();
        assertThat(other.getResponse().getHeader(HttpHeaders.ETAG)).isNotBlank().isNotEqualTo(etag2);
    }
}
