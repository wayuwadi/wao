package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.dto.GroupWebhookCard;
import cn.wayuwa.wao.service.ConversationService;
import com.fasterxml.jackson.annotation.JsonProperty;
import org.springframework.web.bind.annotation.*;

@RestController
public class GroupWebhookController {
    private final ConversationService conversations;
    public GroupWebhookController(ConversationService conversations) { this.conversations = conversations; }

    public record Content(String text) {}
    public record Notification(String text, Content content, @JsonProperty("msg_type") String type, GroupWebhookCard card) {}

    @PostMapping("/api/public/group-hook/{token:[a-f0-9]{64}}")
    public ApiResponse<Long> receive(@PathVariable String token, @RequestBody Notification input) {
        if ("interactive".equals(input.type())) {
            if (input.card() == null) throw new BadRequestException("请提供通知卡片");
            var message = input.card().render();
            return ApiResponse.ok(conversations.notifyBot(token, message.body(), message.richBody()));
        }
        String text = input.text() == null && input.content() != null ? input.content().text() : input.text();
        return ApiResponse.ok(conversations.notifyBot(token, text, null));
    }
}
