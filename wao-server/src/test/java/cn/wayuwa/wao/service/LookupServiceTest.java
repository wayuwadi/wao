package cn.wayuwa.wao.service;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;
import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.dto.AiRunAccountDto;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.dao.TransientDataAccessResourceException;

class LookupServiceTest {
    private final AiAccountService accounts = mock(AiAccountService.class);
    private final DeepSeekApiClient api = mock(DeepSeekApiClient.class);
    private final WordbookService book = mock(WordbookService.class);
    private final LookupService service = new LookupService(accounts, api, new ObjectMapper(), book);
    private final UUID id = UUID.randomUUID();

    LookupServiceTest() {
        when(accounts.defaultDocumentPolishAccount()).thenReturn(
                new AiRunAccountDto("1","deepseek","test","api_key","","fake","base","model",""));
    }
    private LookupService.Result ask(String text, String question) {
        return service.lookup("a", new LookupService.Query(id,text,LookupService.Language.ZH,question,null,false));
    }
    @Test void retryIsPrivateAndDoesNotPayTwice() {
        when(api.complete(anyString(),anyString(),anyString(),anyString(),anyString(),anyString(),
                eq(DeepSeekPurpose.LOOKUP))).thenReturn("{\"entry\":true,\"answer\":\"跟进\"}");
        when(book.record("a",id,"follow up","跟进")).thenThrow(new TransientDataAccessResourceException("busy"))
                .thenReturn(new WordbookService.Word("id","follow up","跟进",1,false,1,null,null));
        assertTrue(ask("follow up",null).pending());
        assertThrows(BadRequestException.class, () -> service.retry("b",id));
        assertEquals(1, service.retry("a",id).word().hits());
        verify(accounts).defaultDocumentPolishAccount();
    }
    @Test void repeatedWordUsesOnlyCurrentAccountsMeaning() {
        when(book.savedMeaning("a", "ship")).thenReturn("发布");
        when(book.record("a",id,"ship","发布")).thenReturn(
                new WordbookService.Word("id","ship","发布",2,false,2,null,null));
        assertEquals(2, ask("ship", null).word().hits());
        verifyNoInteractions(accounts, api);
    }

    @Test void ordinaryPhrasesAreCandidatesAndKeepTheirOriginalForm() {
        when(api.complete(anyString(),anyString(),anyString(),anyString(),contains("普通短语"),
                contains("Pursuing goal"),eq(DeepSeekPurpose.LOOKUP)))
                .thenReturn("{\"entry\":true,\"answer\":\"追求目标\"}");
        when(book.record("a",id,"Pursuing goal","追求目标")).thenReturn(
                new WordbookService.Word("id","Pursuing goal","追求目标",1,false,1,null,null));
        assertEquals("Pursuing goal", ask("Pursuing goal",null).word().term());
        verify(book).record("a",id,"Pursuing goal","追求目标");
    }

    @Test void noSentenceOrQuestionIsStored() {
        when(api.complete(anyString(),anyString(),anyString(),anyString(),anyString(),anyString(),
                eq(DeepSeekPurpose.LOOKUP))).thenReturn("明天发货。","例如","{\"entry\":false,\"answer\":\"明天发货\"}","invalid");
        ask("We ship tomorrow.",null);
        ask("ship","例子");
        ask("We ship tomorrow",null);
        assertThrows(BadRequestException.class, () -> ask("flag",null));
        verify(book, never()).record(any(), any(), any(), any());
        verify(book, never()).record(any(), any(), any(), any(), anyBoolean());
    }

    @Test void aggregatesIpaAndExplainAndSupportsRefreshOverwrite() {
        when(api.complete(anyString(),anyString(),anyString(),anyString(),anyString(),anyString(),
                eq(DeepSeekPurpose.LOOKUP))).thenReturn(
                "{\"entry\":true,\"ipa\":\"slæk\",\"answer\":\"n. 松弛；Slack。\",\"explain\":\"常指团队协作即时通讯软件。\",\"example\":\"Slack channel 工作群频道\"}");
        String expectedFormatted = "n. 松弛；Slack。\n解释：常指团队协作即时通讯软件。\n搭配：Slack channel 工作群频道\n音标：/slæk/";
        when(book.record("a", id, "Slack", expectedFormatted, true)).thenReturn(
                new WordbookService.Word("id", "Slack", expectedFormatted, 3, false, 4, null, null));

        var result = service.lookup("a", new LookupService.Query(
                id, "Slack", LookupService.Language.ZH, null, null, false, true));
        assertEquals("/slæk/", result.ipa());
        assertEquals(expectedFormatted, result.answer());
        verify(book, never()).savedMeaning(anyString(), anyString());
        verify(book).record("a", id, "Slack", expectedFormatted, true);
    }

    @Test void translateOnlyShortTermStillReturnsExplainAndIpaWithoutStoring() {
        when(api.complete(anyString(),anyString(),anyString(),anyString(),anyString(),anyString(),
                eq(DeepSeekPurpose.LOOKUP))).thenReturn(
                "{\"entry\":true,\"ipa\":\"/ˈslæk/\",\"answer\":\"n. 松弛；Slack。\",\"explain\":\"团队聊天协作工具。\",\"example\":\"\"}");
        var result = service.lookup("a", new LookupService.Query(
                id, "Slack", LookupService.Language.ZH, null, null, true, false));
        assertNull(result.word());
        assertEquals("/ˈslæk/", result.ipa());
        assertTrue(result.answer().contains("解释：团队聊天协作工具。"));
        verifyNoInteractions(book);
    }
}
