package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.service.ConversationService;
import org.springframework.web.bind.annotation.*;

@RestController
public class GroupWebhookController {
    private final ConversationService conversations;
    public GroupWebhookController(ConversationService conversations) { this.conversations = conversations; }

    public record Content(String text) {}
    public record Notification(String text, Content content) {}

    @PostMapping("/api/public/group-hook/{token:[a-f0-9]{64}}")
    public ApiResponse<Long> receive(@PathVariable String token, @RequestBody Notification input) {
        String text = input.text() == null && input.content() != null ? input.content().text() : input.text();
        return ApiResponse.ok(conversations.notifyBot(token,text));
    }
}
