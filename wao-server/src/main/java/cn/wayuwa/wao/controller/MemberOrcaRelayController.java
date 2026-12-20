package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.dto.OrcaRelayDtos.ClaimRequest;
import cn.wayuwa.wao.dto.OrcaRelayDtos.ClaimedDispatchDto;
import cn.wayuwa.wao.dto.OrcaRelayDtos.CompleteRequest;
import cn.wayuwa.wao.dto.OrcaRelayDtos.CreateDispatchRequest;
import cn.wayuwa.wao.dto.OrcaRelayDtos.CreateDispatchResponse;
import cn.wayuwa.wao.dto.OrcaRelayDtos.HeartbeatRequest;
import cn.wayuwa.wao.dto.OrcaRelayDtos.HeartbeatResponse;
import cn.wayuwa.wao.dto.OrcaRelayDtos.NodesResponse;
import cn.wayuwa.wao.dto.OrcaRelayDtos.OrcaDispatchDto;
import cn.wayuwa.wao.service.MemberOrcaRelayService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.util.List;
import org.springframework.http.HttpHeaders;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.ModelAttribute;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** 属主个人 Orca 执行节点与远程派发接力队列控制器（仅主站成员会话鉴权）。 */
@RestController
@RequestMapping("/api/orca")
public class MemberOrcaRelayController {
    private final MemberOrcaRelayService service;
    private final CurrentMember current;

    public MemberOrcaRelayController(MemberOrcaRelayService service, CurrentMember current) {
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

    @PutMapping("/nodes/heartbeat")
    public ApiResponse<HeartbeatResponse> heartbeat(HttpServletRequest request, @RequestBody HeartbeatRequest req) {
        return ApiResponse.ok(service.heartbeat(actor(request), req));
    }

    @GetMapping("/nodes")
    public ApiResponse<NodesResponse> listNodes(HttpServletRequest request) {
        return ApiResponse.ok(service.listNodes(actor(request)));
    }

    @PostMapping("/dispatches")
    public ApiResponse<CreateDispatchResponse> createDispatch(
            HttpServletRequest request, @RequestBody CreateDispatchRequest req) {
        return ApiResponse.ok(service.createDispatch(actor(request), req));
    }

    @GetMapping("/dispatches")
    public ApiResponse<List<OrcaDispatchDto>> listDispatches(
            HttpServletRequest request,
            @RequestParam(required = false) String roomId,
            @RequestParam(defaultValue = "20") int limit) {
        return ApiResponse.ok(service.listDispatches(actor(request), roomId, limit));
    }

    @PostMapping("/dispatches/{id}/cancel")
    public ApiResponse<OrcaDispatchDto> cancel(HttpServletRequest request, @PathVariable String id) {
        return ApiResponse.ok(service.cancel(actor(request), id));
    }

    @PostMapping("/dispatches/claim")
    public ApiResponse<ClaimedDispatchDto> claim(HttpServletRequest request, @RequestBody ClaimRequest req) {
        return ApiResponse.ok(service.claim(actor(request), req));
    }

    @PostMapping("/dispatches/{id}/complete")
    public ApiResponse<OrcaDispatchDto> complete(
            HttpServletRequest request, @PathVariable String id, @RequestBody CompleteRequest req) {
        return ApiResponse.ok(service.complete(actor(request), id, req));
    }
}
