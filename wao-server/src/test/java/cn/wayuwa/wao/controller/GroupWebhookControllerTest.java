package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.service.ConversationService;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

class GroupWebhookControllerTest {
    private final ObjectMapper json = new ObjectMapper();
    private final ConversationService conversations = mock(ConversationService.class);
    private final GroupWebhookController controller = new GroupWebhookController(conversations);

    private static final String CARD = """
            {"msg_type":"interactive","text":"旧版摘要","card":{
              "header":{"title":{"tag":"plain_text","content":"WAO 更新"}},
              "elements":[{"tag":"div","text":{"tag":"plain_text","content":"修复 <UI>"}},
                {"tag":"action","actions":[{"tag":"button","text":{"tag":"plain_text","content":"查看 PR"},
                  "url":"https://example.org/pull/12"}]}]}}
            """;

    private void receive(String payload) throws Exception {
        controller.receive("test", json.readValue(payload, GroupWebhookController.Notification.class));
    }

    @Test void rendersInteractiveMessageAndKeepsReadablePreview() throws Exception {
        receive(CARD);
        verify(conversations).notifyBot(eq("test"), eq("WAO 更新\n修复 <UI>\n查看 PR https://example.org/pull/12"),
                argThat(html -> html.contains("修复 &lt;UI&gt;") && html.contains("<a href=\"https://example.org/pull/12\">查看 PR</a>")));
    }

    @Test void rejectsInvalidLinkBeforePosting() {
        assertThatThrownBy(() -> receive(CARD.replace("https://example.org/pull/12", "file:///tmp/example")))
                .isInstanceOf(BadRequestException.class);
        verifyNoInteractions(conversations);
    }

    @Test void acceptsBothExistingTextFormats() throws Exception {
        receive("{\"text\":\"第一条\"}");
        receive("{\"msg_type\":\"text\",\"content\":{\"text\":\"第二条\"}}");
        verify(conversations).notifyBot("test", "第一条", null);
        verify(conversations).notifyBot("test", "第二条", null);
    }
}
