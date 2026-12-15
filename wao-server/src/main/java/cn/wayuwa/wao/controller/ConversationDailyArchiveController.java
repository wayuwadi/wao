package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.common.UnauthorizedException;
import jakarta.servlet.http.HttpServletRequest;
import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.dto.ConversationDailyArchiveDto;
import cn.wayuwa.wao.service.ConversationDailyArchiveService;
import org.springframework.web.bind.annotation.*;

/** 仅两位参与成员会话的每日归档开关与状态，不提供手动抓取或补录入口。 */
@RestController
@RequestMapping("/api/conversations/daily-archive")
public class ConversationDailyArchiveController {
    private final ConversationDailyArchiveService service;
    private final CurrentMember current;

    public ConversationDailyArchiveController(ConversationDailyArchiveService service, CurrentMember current) {
        this.service = service;
        this.current = current;
    }

    @ModelAttribute
    void requireParticipant(HttpServletRequest request, jakarta.servlet.http.HttpServletResponse response) {
        response.setHeader("Cache-Control", "no-store");
        String id = current.id(request);
        if (!"wg".equals(id) && !"wd".equals(id)) throw new UnauthorizedException("仅支持双方成员会话");
    }
    @GetMapping
    public ApiResponse<ConversationDailyArchiveDto> state() { return ApiResponse.ok(service.state()); }
    @PutMapping
    public ApiResponse<ConversationDailyArchiveDto> configure(@RequestBody Config request) {
        if (request.enabled() == null || request.expectedEnabled() == null)
            throw new BadRequestException("请指定每日归档开关及读取时的状态");
        return ApiResponse.ok(service.configure(request.enabled(), request.expectedEnabled()));
    }
    public record Config(Boolean enabled, Boolean expectedEnabled) { }
}
