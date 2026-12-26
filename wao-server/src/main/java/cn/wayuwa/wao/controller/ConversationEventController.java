package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.service.ConversationEventStream;
import cn.wayuwa.wao.service.ConversationPresence;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

/** 会话级实时事件订阅端点，供 Browser 与 iOS 前台订阅消息转存与在线态变化等轻量失效信号。 */
@RestController
public class ConversationEventController {
    private final CurrentMember member;
    private final ConversationEventStream stream;

    public ConversationEventController(CurrentMember member, ConversationEventStream stream) {
        this.member = member;
        this.stream = stream;
    }

    @GetMapping(value = "/api/conversations/events", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    public SseEmitter subscribe(HttpServletRequest request, HttpServletResponse response) {
        String id = member.id(request);
        if (id == null || id.isBlank()) throw new UnauthorizedException("请先登录");
        response.setHeader("Cache-Control", "no-store");
        response.setHeader("X-Accel-Buffering", "no");
        ConversationPresence.ClientContext ctx = new ConversationPresence.ClientContext(
                firstNonBlank(request.getHeader("X-WAO-Device-Id"), request.getParameter("deviceId")),
                request.getHeader("X-WAO-Client-Platform"),
                request.getParameter("platform"),
                request.getParameter("client"),
                request.getHeader("User-Agent"),
                firstNonBlank(request.getHeader("X-WAO-Window-Id"), request.getParameter("window")));
        return stream.subscribe(id, ctx);
    }

    private static String firstNonBlank(String a, String b) {
        if (a != null && !a.isBlank()) return a;
        if (b != null && !b.isBlank()) return b;
        return null;
    }
}
