package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.dto.AutoEvolveDtos.AutoEvolveCurrentResponse;
import cn.wayuwa.wao.dto.AutoEvolveDtos.AutoEvolveHeartbeatRequest;
import cn.wayuwa.wao.dto.AutoEvolveDtos.AutoEvolveHeartbeatResponse;
import cn.wayuwa.wao.dto.AutoEvolveDtos.AutoEvolveRunDto;
import cn.wayuwa.wao.dto.AutoEvolveDtos.StartAutoEvolveRequest;
import cn.wayuwa.wao.service.AutoEvolveService;
import cn.wayuwa.wao.service.OrcaRelayTokenService;
import cn.wayuwa.wao.service.OrcaRelayTokenService.AuthenticatedRelay;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.util.List;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpHeaders;
import org.springframework.util.StringUtils;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.ModelAttribute;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * WAO「自进化（Auto-Evolve）」REST 控制器（auto-evolve-v1）。
 *
 * <p>全部接口严格校验 {@link CurrentMember}（跨人一律 403）；
 * {@code /heartbeat} 兼容既有 {@code relay:node} Bearer 令牌与当前登录态，0 新令牌体系。
 */
@RestController
@RequestMapping("/api/auto-evolve")
public class AutoEvolveController {
    private final AutoEvolveService service;
    private final CurrentMember current;
    @Autowired(required = false)
    private OrcaRelayTokenService relayTokens;

    @Autowired
    public AutoEvolveController(AutoEvolveService service, CurrentMember current) {
        this.service = service;
        this.current = current;
    }

    @ModelAttribute
    void preventCaching(HttpServletResponse response) {
        response.setHeader(HttpHeaders.CACHE_CONTROL, "no-store");
    }

    private String sessionActor(HttpServletRequest request) {
        String me = current.id(request);
        if (me == null) throw new UnauthorizedException("请先登录");
        return me;
    }

    private String relayOrSessionActor(HttpServletRequest request) {
        String authorization = request.getHeader(HttpHeaders.AUTHORIZATION);
        if (StringUtils.hasText(authorization)) {
            AuthenticatedRelay relay = relayTokens == null ? null : relayTokens.authenticateBearerHeader(authorization);
            if (relay == null || !relay.permits(OrcaRelayTokenService.SCOPE_RELAY_NODE)) {
                throw new UnauthorizedException("Orca 接力令牌无效、已吊销或缺少 relay:node 权限");
            }
            return relay.memberId();
        }
        return sessionActor(request);
    }

    @GetMapping("/current")
    public ApiResponse<AutoEvolveCurrentResponse> current(HttpServletRequest request) {
        return ApiResponse.ok(service.getCurrent(sessionActor(request)));
    }

    @GetMapping("/runs")
    public ApiResponse<List<AutoEvolveRunDto>> listRuns(
            HttpServletRequest request,
            @RequestParam(name = "limit", required = false) Integer limit) {
        return ApiResponse.ok(service.listRuns(sessionActor(request), limit));
    }

    @PostMapping("/runs")
    public ApiResponse<AutoEvolveRunDto> startRun(
            HttpServletRequest request,
            @RequestBody(required = false) StartAutoEvolveRequest req) {
        return ApiResponse.ok(service.startRun(sessionActor(request), req));
    }

    @PostMapping("/runs/{id}/stop")
    public ApiResponse<AutoEvolveRunDto> stopRun(HttpServletRequest request, @PathVariable String id) {
        return ApiResponse.ok(service.stopRun(sessionActor(request), id));
    }

    @PostMapping("/runs/{id}/heartbeat")
    public ApiResponse<AutoEvolveHeartbeatResponse> heartbeat(
            HttpServletRequest request,
            @PathVariable String id,
            @RequestBody(required = false) AutoEvolveHeartbeatRequest req) {
        return ApiResponse.ok(service.heartbeat(relayOrSessionActor(request), id, req));
    }
}
