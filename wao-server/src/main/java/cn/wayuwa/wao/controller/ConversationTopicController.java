package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.dto.ConversationTopicDtos.CreateTopicRequest;
import cn.wayuwa.wao.dto.ConversationTopicDtos.SyncTopicOrcaRequest;
import cn.wayuwa.wao.dto.ConversationTopicDtos.TopicDetailDto;
import cn.wayuwa.wao.dto.ConversationTopicDtos.TopicListItemDto;
import cn.wayuwa.wao.dto.ConversationTopicDtos.TopicMetaDto;
import cn.wayuwa.wao.dto.ConversationTopicDtos.UpdateTopicRequest;
import cn.wayuwa.wao.dto.OrcaRelayDtos.OrcaDispatchDto;
import cn.wayuwa.wao.service.ConversationTopicService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.util.List;
import org.springframework.http.HttpHeaders;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.ModelAttribute;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** 聊天话题（Topic）REST 控制器（仅登录成员会话鉴权）。 */
@RestController
@RequestMapping("/api/conversations/topics")
public class ConversationTopicController {
    private final ConversationTopicService service;
    private final CurrentMember current;

    public ConversationTopicController(ConversationTopicService service, CurrentMember current) {
        this.service = service;
        this.current = current;
    }

    @ModelAttribute
    void preventCaching(HttpServletResponse response) {
        response.setHeader(HttpHeaders.CACHE_CONTROL, "no-store");
    }

    private String actor(HttpServletRequest request) {
        String me = current.id(request);
        if (me == null) throw new UnauthorizedException("请先登录");
        return me;
    }

    @PostMapping
    public ApiResponse<TopicDetailDto> create(HttpServletRequest request, @RequestBody CreateTopicRequest req) {
        return ApiResponse.ok(service.createTopic(actor(request), req));
    }

    @GetMapping
    public ApiResponse<List<TopicListItemDto>> list(
            HttpServletRequest request,
            @RequestParam(defaultValue = "all") String status,
            @RequestParam(required = false) String parentRoomId,
            @RequestParam(defaultValue = "50") int limit) {
        return ApiResponse.ok(service.listTopics(actor(request), status, parentRoomId, limit));
    }

    @GetMapping("/{roomId}")
    public ApiResponse<TopicMetaDto> get(HttpServletRequest request, @PathVariable String roomId) {
        return ApiResponse.ok(service.getTopic(actor(request), roomId));
    }

    @PatchMapping("/{roomId}")
    public ApiResponse<TopicMetaDto> update(
            HttpServletRequest request, @PathVariable String roomId, @RequestBody UpdateTopicRequest req) {
        return ApiResponse.ok(service.updateTopic(actor(request), roomId, req));
    }

    @PostMapping("/{roomId}/sync-orca")
    public ApiResponse<OrcaDispatchDto> syncToOrca(
            HttpServletRequest request,
            @PathVariable String roomId,
            @RequestBody(required = false) SyncTopicOrcaRequest req) {
        return ApiResponse.ok(service.syncToOrca(actor(request), roomId, req));
    }
}
