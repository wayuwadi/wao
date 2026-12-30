package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.dto.DirectMediaInboxDto;
import cn.wayuwa.wao.dto.DirectMediaPresenceRequest;
import cn.wayuwa.wao.dto.DirectMediaSignalReceipt;
import cn.wayuwa.wao.dto.DirectMediaSignalRequest;
import cn.wayuwa.wao.dto.DirectMediaStateDto;
import cn.wayuwa.wao.dto.LiveKitTokenDto;
import cn.wayuwa.wao.service.DirectMediaSignalingService;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** 双人私聊伴随摄像头与共享屏幕的内存信令端点；实时事件走 {@code /api/conversations/events} 的 {@code direct-media}。 */
@RestController
public class DirectMediaController {
    /** 信令体上限 64KB，外加请求体其余字段的余量；防止超大 JSON 在解析前耗尽内存。 */
    private static final long MAX_REQUEST_BYTES = 128L * 1024;

    private final CurrentMember member;
    private final DirectMediaSignalingService service;

    public DirectMediaController(CurrentMember member, DirectMediaSignalingService service) {
        this.member = member;
        this.service = service;
    }

    @GetMapping("/api/conversations/{roomId}/media/state")
    public ApiResponse<DirectMediaStateDto> state(HttpServletRequest request, @PathVariable String roomId) {
        return ApiResponse.ok(service.state(currentMember(request), roomId));
    }

    @PostMapping("/api/conversations/{roomId}/media/presence")
    public ApiResponse<DirectMediaStateDto> presence(HttpServletRequest request, @PathVariable String roomId,
            @RequestBody DirectMediaPresenceRequest body) {
        return ApiResponse.ok(service.presence(currentMember(request), roomId, body));
    }

    @PostMapping("/api/conversations/{roomId}/media/signal")
    public ApiResponse<DirectMediaSignalReceipt> signal(HttpServletRequest request, @PathVariable String roomId,
            @RequestBody DirectMediaSignalRequest body) {
        if (request.getContentLengthLong() > MAX_REQUEST_BYTES) throw new BadRequestException("信令内容过大");
        return ApiResponse.ok(service.signal(currentMember(request), roomId, body));
    }

    /**
     * 信令信箱补拉：Mac 原生协议、缓冲代理等收不到 SSE 的客户端在开启/观看期间轮询此端点，
     * 只返回发给自己且属于该私聊的 signal / takeover。
     */
    @GetMapping("/api/conversations/{roomId}/media/signals")
    public ApiResponse<DirectMediaInboxDto> signals(HttpServletRequest request, @PathVariable String roomId,
            @RequestParam(required = false) Long after) {
        return ApiResponse.ok(service.inbox(currentMember(request), roomId, after));
    }

    /** 签发当前双人私聊的短期 LiveKit SFU AccessToken（HS256 JWT）。 */
    @PostMapping("/api/conversations/{conversationId}/media/livekit-token")
    public ApiResponse<LiveKitTokenDto> liveKitToken(HttpServletRequest request, @PathVariable String conversationId) {
        return ApiResponse.ok(service.issueLiveKitToken(currentMember(request), conversationId));
    }

    private String currentMember(HttpServletRequest request) {
        String id = member.id(request);
        if (id == null || id.isBlank()) throw new UnauthorizedException("请先登录");
        return id;
    }
}