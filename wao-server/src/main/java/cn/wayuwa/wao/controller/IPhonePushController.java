package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.auth.NodeSessionBridge;
import cn.wayuwa.wao.common.*;
import cn.wayuwa.wao.service.IPhonePushService;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/conversations/iphone-push")
public class IPhonePushController {
    private final CurrentMember current;
    private final IPhonePushService service;

    public IPhonePushController(CurrentMember current, IPhonePushService service) {
        this.current = current;
        this.service = service;
    }

    private String account(HttpServletRequest request) {
        var session = request.getSession(false);
        if (session == null || session.getAttribute(NodeSessionBridge.ROOT_SESSION) != null ||
                current.id(request) == null) throw new UnauthorizedException("请先登录主站");
        return current.accountId(request);
    }

    @PutMapping
    public ApiResponse<Boolean> register(HttpServletRequest request, @RequestBody IPhonePushService.Registration input) {
        var account = account(request);
        return ApiResponse.ok(service.register(request.getSession(false).getId(), account, input));
    }

    @DeleteMapping
    public ApiResponse<Void> unregister(HttpServletRequest request) {
        var account = account(request);
        service.unregister(request.getSession(false).getId(), account);
        return ApiResponse.ok(null);
    }
}
