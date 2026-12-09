package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.*;
import cn.wayuwa.wao.controller.ConversationController.Selection;
import cn.wayuwa.wao.mapper.ConversationMapper.Message;
import cn.wayuwa.wao.service.AiAssistantService;
import cn.wayuwa.wao.service.ConversationCallService;
import cn.wayuwa.wao.service.ConversationService;
import cn.wayuwa.wao.service.ConversationService.Page;
import jakarta.servlet.http.HttpServletRequest;
import java.util.List;
import org.junit.jupiter.api.Test;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

class ConversationControllerTest {
    private final CurrentMember current = mock(CurrentMember.class);
    private final AiAssistantService ai = mock(AiAssistantService.class);
    private final ConversationService rooms = mock(ConversationService.class);
    private final HttpServletRequest request = mock(HttpServletRequest.class);
    private final ConversationController controller =
            new ConversationController(rooms, current, ai, mock(ConversationCallService.class));
    private final Selection selection = new Selection(3, List.of(2L));

    private Message message(long seq, String body, boolean recalled) {
        return new Message(seq, "a", "甲", body, null, "引用", "附件.png", "image/png", null, 0, recalled, null, null);
    }

    @Test void missingIdentityOrMembershipCannotSummarize() {
        assertThatThrownBy(() -> controller.summary(request, "r", selection)).isInstanceOf(UnauthorizedException.class);
        when(current.id(request)).thenReturn("me");
        when(rooms.page("me", "r", 4, "")).thenThrow(new NotFoundException("已退出"));
        assertThatThrownBy(() -> controller.summary(request, "r", selection)).isInstanceOf(NotFoundException.class);
        verifyNoInteractions(ai);
    }

    @Test void onlySelectedTextReachesModelAndStaleResultIsRejected() {
        when(current.id(request)).thenReturn("me");
        var page = new Page(List.of(message(1, "其他", false), message(2, "计划", false)), List.of());
        var changed = new Page(List.of(message(2, "", true)), List.of());
        when(rooms.page("me", "r", 4, "")).thenReturn(page, changed);
        assertThatThrownBy(() -> controller.summary(request, "r", selection)).isInstanceOf(ConflictException.class);
        verify(ai).summarizeConversation("me", "[2] 甲：计划\n");
        assertThatThrownBy(() -> controller.summary(request, "r", selection)).isInstanceOf(ConflictException.class);
        verifyNoMoreInteractions(ai);
    }
}
