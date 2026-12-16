package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.service.MaterialChatService;
import cn.wayuwa.wao.service.MaterialRecentService;
import jakarta.servlet.http.HttpServletRequest;
import java.util.List;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/materials")
public class MaterialController {
    private final CurrentMember member;
    private final MaterialChatService chat;

    private final MaterialRecentService recent;

    public MaterialController(CurrentMember member, MaterialChatService chat, MaterialRecentService recent) {
        this.recent = recent;
        this.member = member;
        this.chat = chat;
    }

    private String me(HttpServletRequest request) {
        String id = member.id(request);
        if (id == null || id.isBlank()) throw new UnauthorizedException("请先登录");
        return id;
    }

    @GetMapping("/recent")
    public ApiResponse<List<String>> recent(HttpServletRequest request) {
        return ApiResponse.ok(recent.list(me(request)));
    }

    public record Visit(String key) {}

    @PutMapping("/recent")
    public ApiResponse<List<String>> visit(@RequestBody Visit visit, HttpServletRequest request) {
        return ApiResponse.ok(recent.visit(me(request),visit.key()));
    }

    @DeleteMapping("/recent")
    public ApiResponse<Void> clear(HttpServletRequest request) {
        recent.clear(me(request));
        return ApiResponse.ok(null);
    }

    @GetMapping("/chat")
    public ApiResponse<List<MaterialChatService.Item>> list(HttpServletRequest request) {
        return ApiResponse.ok(chat.list(me(request)));
    }

    @PutMapping("/chat/{room}/{seq}/{idx}")
    public ApiResponse<Void> save(@PathVariable String room, @PathVariable long seq,
            @PathVariable int idx, HttpServletRequest request) {
        chat.save(me(request),room,seq,idx);
        return ApiResponse.ok(null);
    }

    @DeleteMapping("/chat/{room}/{seq}/{idx}")
    public ApiResponse<Void> remove(@PathVariable String room, @PathVariable long seq,
            @PathVariable int idx, HttpServletRequest request) {
        chat.remove(me(request),room,seq,idx);
        return ApiResponse.ok(null);
    }
}
