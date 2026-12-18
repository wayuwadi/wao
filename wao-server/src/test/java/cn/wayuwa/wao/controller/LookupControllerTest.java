package cn.wayuwa.wao.controller;

import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.GlobalExceptionHandler;
import cn.wayuwa.wao.dto.AiRunAccountDto;
import cn.wayuwa.wao.service.*;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.jdbc.datasource.init.ResourceDatabasePopulator;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class LookupControllerTest {
    @Test void sessionOwnsEveryQueryAndWord() throws Exception {
        var ds = new DriverManagerDataSource("jdbc:h2:mem:" + UUID.randomUUID()
                + ";MODE=MySQL;DB_CLOSE_DELAY=-1", "sa", "");
        new ResourceDatabasePopulator(new ClassPathResource("db/migration/V232__personal_lookup.sql"),
                new ClassPathResource("db/migration/V234__manual_lookup_entries.sql")).execute(ds);
        var book = new WordbookService(new JdbcTemplate(ds));
        var session = mock(CurrentMember.class);
        var accounts = mock(AiAccountService.class);
        var client = mock(DeepSeekApiClient.class);
        when(accounts.defaultDocumentPolishAccount()).thenReturn(new AiRunAccountDto(
                "1","deepseek","test","api_key","","fake","base","model",""));
        when(client.complete(anyString(),anyString(),anyString(),anyString(),anyString(),anyString(),
                eq(DeepSeekPurpose.LOOKUP))).thenReturn("{\"entry\":true,\"answer\":\"发布\"}");
        var service = new LookupService(accounts,client,new ObjectMapper(),book);
        var mvc = MockMvcBuilders.standaloneSetup(new LookupController(session,service,book))
                .setControllerAdvice(new GlobalExceptionHandler()).build();
        var request = post("/api/lookup").contentType("application/json").content("""
                {"requestId":"%s","text":"ship","target":"ZH","translateOnly":false,"accountId":"b"}
                """.formatted(UUID.randomUUID()));
        mvc.perform(request).andExpect(status().isUnauthorized());
        var bookmark = post("/api/lookup/bookmark").contentType("application/json").content("""
                {"requestId":"%s","text":"%s","answer":"goal","accountId":"b"}
                """.formatted(UUID.randomUUID(), "追求目标".repeat(1000)));
        mvc.perform(bookmark).andExpect(status().isUnauthorized());
        verifyNoInteractions(client);
        when(session.accountId(any())).thenReturn("a");
        when(session.id(any())).thenReturn("member-a");
        mvc.perform(request).andExpect(status().isOk()).andExpect(jsonPath("$.data.word.hits").value(1));
        mvc.perform(request).andExpect(jsonPath("$.data.word.hits").value(1));
        var search = post("/api/wordbook/search").contentType("application/json").content("{}");
        mvc.perform(search).andExpect(jsonPath("$.data[0].term").value("ship"));
        String path = "/api/wordbook/" + book.list("a","",false,null,0).get(0).id();
        when(session.accountId(any())).thenReturn("b");
        when(session.id(any())).thenReturn("member-b");
        mvc.perform(search).andExpect(jsonPath("$.data").isEmpty());
        mvc.perform(delete(path).param("revision","1")).andExpect(status().isConflict());
        when(session.accountId(any())).thenReturn("a");
        when(session.id(any())).thenReturn("member-a");
        mvc.perform(patch(path).contentType("application/json").content("{\"revision\":1,\"mastered\":true}"))
                .andExpect(status().isOk());
        mvc.perform(search).andExpect(jsonPath("$.data[0].mastered").value(true));
        mvc.perform(delete(path).param("revision","2")).andExpect(status().isOk());
        mvc.perform(search).andExpect(jsonPath("$.data").isEmpty());
        mvc.perform(bookmark).andExpect(status().isOk()).andExpect(jsonPath("$.data.hits").value(1));
        mvc.perform(bookmark).andExpect(status().isOk()).andExpect(jsonPath("$.data.hits").value(1));
        when(session.accountId(any())).thenReturn("b");
        mvc.perform(search).andExpect(jsonPath("$.data").isEmpty());

        when(session.accountId(any())).thenReturn("a");
        when(client.complete(anyString(),anyString(),anyString(),anyString(),anyString(),anyString(),
                eq(DeepSeekPurpose.LOOKUP))).thenReturn(
                "{\"entry\":true,\"ipa\":\"/slæk/\",\"answer\":\"n. Slack。\",\"explain\":\"团队聊天工具。\",\"example\":\"\"}");
        var refreshReq = post("/api/lookup").contentType("application/json").content("""
                {"requestId":"%s","text":"Slack","target":"ZH","translateOnly":false,"refresh":true}
                """.formatted(UUID.randomUUID()));
        mvc.perform(refreshReq)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.ipa").value("/slæk/"))
                .andExpect(jsonPath("$.data.word.term").value("Slack"));
    }
}
